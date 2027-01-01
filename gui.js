import { scoped, administrators } from './permissions.js';
import { Worker } from 'node:worker_threads';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { rateOptions } from './rate-limit.js';
import { webAuth, originGuard } from './auth.js';
import { Catalog, openCatalog } from './catalog.js';
import { validateContract, SaveError } from './contract.js';

export function createApp(catalog = new Catalog(), env = process.env, provider) {
  const app = express();
  const globalLimiter = rateLimit(rateOptions(env, 'WEB', 'RATE', 1800, { keyGenerator: () => 'service' }));
  const heavyLimiter = rateLimit(rateOptions(env, 'WEB', 'HEAVY', 240));
  app.use(globalLimiter);
  app.use(originGuard(env.WEB_ORIGIN, true));
  webAuth(app, env, provider, catalog);
  const admins = administrators(env);
  app.use((req, res, next) => {
    req.store = scoped(catalog, req.principal, admins, req.generation);
    next();
  });
  const plain = express.text({ limit: '1mb' });
  app.get('/repository', async (req, res) => res.set('Cache-Control', 'no-store').json(await req.store.repository()));
  app.post('/audit', heavyLimiter, express.json({ limit: '8kb' }), async (req, res) => {
    res.set('Cache-Control', 'no-store').json(await req.store.audit(req.body || {}));
  });
  app.post('/directory/:action', heavyLimiter, express.json({ limit: '4kb' }), async (req, res) => {
    res.set('Cache-Control', 'no-store').json(await req.store.directory(req.params.action, req.body || {}));
  });
  app.post('/roles/:action', heavyLimiter, express.json({ limit: '4kb' }), async (req, res) => {
    res.json(await req.store.permissions(req.params.action, req.body || {}));
  });
  app.post('/repository/:action', heavyLimiter, express.json({ limit: '4kb' }), async (req, res) => {
    if (!req.body || typeof req.body !== 'object') return res.sendStatus(400);
    res.json(await req.store.manage(req.params.action, req.body));
  });
  app.get('/apis', async (req, res) => res.set('Cache-Control', 'no-store').json(await req.store.list()));
  app.post('/apis/:name', heavyLimiter, plain, async (req, res) => {
    if (!req.is('text/plain')) return res.sendStatus(415);
    await req.store.create(req.params.name, req.body, req.get('X-Draft-Source'));
    res.sendStatus(201);
  });
  const drafts = ['/openapi.yaml', '/apis/:name/draft'];
  app.get(drafts, async (req, res) => {
    const { yaml, tag, id } = await req.store.read(req.params.name ?? await req.store.defaultPath(), { request: true, etag: req.get('if-none-match') });
    res.set('X-Api-Id', id).set('Cache-Control', 'no-store').set('ETag', tag).type('text/plain').send(yaml);
  });
  app.put(drafts, heavyLimiter, plain, async (req, res) => {
    if (!req.is('text/plain')) return res.sendStatus(415);
    if (!req.get('if-match')) return res.sendStatus(428);
    const tag = await req.store.save(req.params.name ?? await req.store.defaultPath(), req.body, req.get('if-match'));
    res.set('ETag', tag).status(204).end();
  });
  app.get('/apis/:name/revisions', async (req, res) => {
    const { before, limit } = req.query;
    res.set('Cache-Control', 'no-store').json(await req.store.revisions(req.params.name,
      before === undefined ? undefined : Number(before), limit === undefined ? undefined : Number(limit)));
  });
  app.get('/apis/:name/compare', heavyLimiter, async (req, res) => {
    res.set('Cache-Control', 'no-store').json(await req.store.compare(req.params.name, Number(req.query.from), Number(req.query.to)));
  });
  app.get('/apis/:name/revisions/:number', async (req, res) => {
    res.set('Cache-Control', 'no-store').json(await req.store.revision(req.params.name, Number(req.params.number)));
  });
  app.post('/apis/:name/revisions/:number/restore', heavyLimiter, async (req, res) => {
    if (!req.get('if-match')) return res.sendStatus(428);
    res.json(await req.store.restore(req.params.name, Number(req.params.number), req.get('if-match')));
  });
  app.get('/apis/:name/releases', async (req, res) => {
    res.set('Cache-Control', 'no-store').json(await req.store.history(req.params.name));
  });
  app.post('/apis/:name/releases', heavyLimiter, async (req, res) => {
    if (!req.get('if-match')) return res.sendStatus(428);
    await req.store.publish(req.params.name, req.get('if-match'));
    res.sendStatus(201);
  });
  app.get('/published/:name/:version.yaml', async (req, res) => {
    res.set('X-Content-Type-Options', 'nosniff').type('text/plain')
      .send(await req.store.published(req.params.name, req.params.version));
  });
  app.get('/docs/:name/:version', async (req, res) => {
    await req.store.published(req.params.name, req.params.version, true);
    res.sendFile(import.meta.dirname + '/docs.html');
  });
  let reviewWorkers = 0;
  app.post('/apis/:name/review', heavyLimiter, plain, async (req, res) => {
    if (!req.is('text/plain')) return res.sendStatus(415);
    if (reviewWorkers >= 4) return res.set('Retry-After', '5').sendStatus(429);
    reviewWorkers++;
    let worker;
    try {
      await validateContract(req.body);
      await req.store.read(req.params.name);
      const previous = req.query.version ? await req.store.release(req.params.name, req.query.version) : null;
      // Keep user-defined schema patterns and compilation off the HTTP event loop.
      if (res.destroyed) { reviewWorkers--; return; }
      worker = new Worker(new URL('./review-worker.js', import.meta.url), {
        execArgv: [], workerData: { text: req.body, previous }, resourceLimits: { maxOldGenerationSizeMb: 128 }
      });
      const timer = setTimeout(() => worker.terminate(), 5000);
      res.once('close', () => { if (!res.writableFinished) worker.terminate(); });
      worker.once('message', data => { if (!res.destroyed && !res.headersSent) res.json(data); });
      worker.once('error', () => { if (!res.destroyed && !res.headersSent) res.sendStatus(422); });
      worker.once('exit', () => {
        clearTimeout(timer);
        reviewWorkers--;
        if (!res.destroyed && !res.headersSent) res.sendStatus(503);
      });
    } catch (error) {
      reviewWorkers--;
      throw error;
    }
  });
  app.post('/validate', heavyLimiter, plain, async (req, res) => {
    if (!req.is('text/plain')) return res.sendStatus(415);
    await validateContract(req.body);
    res.sendStatus(204);
  });
  app.use((error, req, res, next) => {
    if (error instanceof SaveError) return res.status(error.status).type('text/plain').send(error.message);
    next(error);
  });

  app.use('/yaml', express.static(import.meta.dirname + '/node_modules/yaml/browser'));
  // Only serve the browser preview assets; package metadata, source maps,
  // upstream demo pages and unused bundles are not public resources.
  for (const asset of ['swagger-ui.css', 'swagger-ui-bundle.js']) {
    app.get('/ui/' + asset, (_, res) => res.sendFile(import.meta.dirname + '/node_modules/swagger-ui-dist/' + asset));
  }
  app.use('/ace', express.static(import.meta.dirname + '/node_modules/ace-builds/src-min-noconflict'));
  for (const asset of ['csrf-client.js', 'revision-ui.js', 'audit-ui.js', 'directory.js', 'preview.js', 'schema-form.js', 'workspace-ui.js', 'path-refs.js', 'operation.js', 'globals.js', 'forms.js', 'models.js', 'forms.css', 'designer.js', 'designer.css', 'sections.js']) {
    app.get('/' + asset, (_, res) => res.sendFile(import.meta.dirname + '/' + asset));
  }
  app.get('/', async (req, res) => {
    const visible = await req.store.list();
    if (!visible.length) return res.sendFile(import.meta.dirname + '/index.html');
    const preferred = await catalog.defaultPath();
    const path = visible.includes(preferred) ? preferred : visible[0];
    if (!req.query.api && path !== 'openapi.yaml') return res.redirect('/?api=' + encodeURIComponent(path));
    res.sendFile(import.meta.dirname + '/index.html');
  });
  // The integrated editor uses the bundled runtime and its OAuth callback;
  // never mount the entire dependency directory at the application root.
  for (const asset of ['swagger-editor.css', 'swagger-editor-bundle.js', 'swagger-editor-standalone-preset.js', 'oauth2-redirect.html']) {
    app.get('/' + asset, (_, res) => res.sendFile(import.meta.dirname + '/node_modules/swagger-editor-dist/' + asset));
  }
  return app;
}

if (import.meta.main) {
  createApp(await openCatalog()).listen(8080, '127.0.0.1', () => console.log('http://127.0.0.1:8080'));
}
