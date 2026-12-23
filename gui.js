import { Worker } from 'node:worker_threads';
import express from 'express';
import { webAuth, originGuard } from './auth.js';
import { Catalog, openCatalog } from './catalog.js';
import { validateContract, SaveError } from './contract.js';

export function createApp(catalog = new Catalog(), env = process.env, provider) {
  const app = express();
  app.use(originGuard(env.WEB_ORIGIN, true));
  webAuth(app, env, provider);
  const plain = express.text({ limit: '1mb' });
  app.get('/repository', async (_, res) => res.set('Cache-Control', 'no-store').json({
    entries: await catalog.entries(), namespaces: await catalog.namespaces()
  }));
  app.post('/repository/:action', express.json({ limit: '4kb' }), async (req, res) => {
    if (!req.body || typeof req.body !== 'object') return res.sendStatus(400);
    res.json(await catalog.manage(req.params.action, req.body));
  });
  app.get('/apis', async (_, res) => res.set('Cache-Control', 'no-store').json(await catalog.list()));
  app.post('/apis/:name', plain, async (req, res) => {
    if (!req.is('text/plain')) return res.sendStatus(415);
    await catalog.create(req.params.name, req.body);
    res.sendStatus(201);
  });
  const drafts = ['/openapi.yaml', '/apis/:name/draft'];
  app.get(drafts, async (req, res) => {
    const { yaml, tag, id } = await catalog.read(req.params.name ?? await catalog.defaultPath());
    res.set('X-Api-Id', id).set('Cache-Control', 'no-store').set('ETag', tag).type('text/plain').send(yaml);
  });
  app.put(drafts, plain, async (req, res) => {
    if (!req.is('text/plain')) return res.sendStatus(415);
    if (!req.get('if-match')) return res.sendStatus(428);
    const tag = await catalog.save(req.params.name ?? await catalog.defaultPath(), req.body, req.get('if-match'));
    res.set('ETag', tag).status(204).end();
  });
  app.get('/apis/:name/releases', async (req, res) => {
    res.set('Cache-Control', 'no-store').json(await catalog.history(req.params.name));
  });
  app.post('/apis/:name/releases', async (req, res) => {
    if (!req.get('if-match')) return res.sendStatus(428);
    await catalog.publish(req.params.name, req.get('if-match'));
    res.sendStatus(201);
  });
  app.get('/published/:name/:version.yaml', async (req, res) => {
    res.set('X-Content-Type-Options', 'nosniff').type('text/plain')
      .send(await catalog.published(req.params.name, req.params.version));
  });
  app.get('/docs/:name/:version', async (req, res) => {
    await catalog.published(req.params.name, req.params.version);
    res.sendFile(import.meta.dirname + '/docs.html');
  });
  app.post('/apis/:name/review', plain, async (req, res) => {
    if (!req.is('text/plain')) return res.sendStatus(415);
    await validateContract(req.body);
    const previous = req.query.version ? await catalog.release(req.params.name, req.query.version) : null;
    // Keep user-defined schema patterns and compilation off the HTTP event loop.
    const worker = new Worker(new URL('./review-worker.js', import.meta.url), {
      execArgv: [], workerData: { text: req.body, previous }, resourceLimits: { maxOldGenerationSizeMb: 128 }
    });
    const timer = setTimeout(() => worker.terminate(), 5000);
    worker.once('message', data => res.json(data));
    worker.once('error', () => res.sendStatus(422));
    worker.once('exit', () => {
      clearTimeout(timer);
      if (!res.headersSent) res.sendStatus(503);
    });
  });
  app.post('/validate', plain, async (req, res) => {
    if (!req.is('text/plain')) return res.sendStatus(415);
    await validateContract(req.body);
    res.sendStatus(204);
  });
  app.use((error, req, res, next) => {
    if (error instanceof SaveError) return res.status(error.status).type('text/plain').send(error.message);
    next(error);
  });

  app.use('/yaml', express.static(import.meta.dirname + '/node_modules/yaml/browser'));
  app.use('/ui', express.static(import.meta.dirname + '/node_modules/swagger-ui-dist'));
  app.use('/ace', express.static(import.meta.dirname + '/node_modules/ace-builds/src-min-noconflict'));
  for (const asset of ['preview.js', 'schema-form.js', 'workspace-ui.js', 'path-refs.js', 'operation.js', 'globals.js', 'forms.js', 'models.js', 'forms.css', 'designer.js', 'designer.css', 'sections.js']) {
    app.get('/' + asset, (_, res) => res.sendFile(import.meta.dirname + '/' + asset));
  }
  app.get('/', async (req, res) => {
    const path = await catalog.defaultPath();
    if (!req.query.api && path !== 'openapi.yaml') return res.redirect('/?api=' + encodeURIComponent(path));
    res.sendFile(import.meta.dirname + '/index.html');
  });
  app.use(express.static(import.meta.dirname + '/node_modules/swagger-editor-dist'));
  return app;
}

if (import.meta.main) {
  createApp(await openCatalog()).listen(8080, '127.0.0.1', () => console.log('http://127.0.0.1:8080'));
}
