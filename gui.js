import express from 'express';
import { Catalog, defaultApi } from './catalog.js';
import { validateContract, SaveError } from './contract.js';

export function createApp(catalog = new Catalog()) {
  const app = express();
  app.use((req, res, next) => {
    const host = '127.0.0.1:' + req.socket.localPort;
    if (req.get('host') !== host) return res.sendStatus(403);
    if (!['GET', 'HEAD'].includes(req.method) && req.get('origin') !== 'http://' + host) return res.sendStatus(403);
    next();
  });
  const plain = express.text({ limit: '1mb' });
  app.get('/apis', (_, res) => res.set('Cache-Control', 'no-store').json(catalog.list()));
  app.post('/apis/:name', plain, async (req, res) => {
    if (!req.is('text/plain')) return res.sendStatus(415);
    await catalog.create(req.params.name, req.body);
    res.sendStatus(201);
  });
  const drafts = ['/openapi.yaml', '/apis/:name/draft'];
  app.get(drafts, (req, res) => {
    const { yaml, tag } = catalog.read(req.params.name ?? defaultApi);
    res.set('Cache-Control', 'no-store').set('ETag', tag).type('text/plain').send(yaml);
  });
  app.put(drafts, plain, async (req, res) => {
    if (!req.is('text/plain')) return res.sendStatus(415);
    if (!req.get('if-match')) return res.sendStatus(428);
    const tag = await catalog.save(req.params.name ?? defaultApi, req.body, req.get('if-match'));
    res.set('ETag', tag).status(204).end();
  });
  app.get('/apis/:name/releases', (req, res) => {
    res.set('Cache-Control', 'no-store').json(catalog.history(req.params.name));
  });
  app.post('/apis/:name/releases', async (req, res) => {
    if (!req.get('if-match')) return res.sendStatus(428);
    await catalog.publish(req.params.name, req.get('if-match'));
    res.sendStatus(201);
  });
  app.get('/published/:name/:version.yaml', (req, res) => {
    res.set('X-Content-Type-Options', 'nosniff').type('text/plain')
      .send(catalog.release(req.params.name, req.params.version));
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
  for (const asset of ['workspace-ui.js', 'path-refs.js', 'operation.js', 'globals.js', 'forms.js', 'models.js', 'forms.css', 'designer.js', 'designer.css', 'sections.js']) {
    app.get('/' + asset, (_, res) => res.sendFile(import.meta.dirname + '/' + asset));
  }
  app.get('/', (_, res) => res.sendFile(import.meta.dirname + '/index.html'));
  app.use(express.static(import.meta.dirname + '/node_modules/swagger-editor-dist'));
  return app;
}

if (import.meta.main) {
  createApp().listen(8080, '127.0.0.1', () => console.log('http://127.0.0.1:8080'));
}
