import express from 'express';
import { readFile } from 'node:fs/promises';
import { revision, saveContract, validateContract, SaveError } from './contract.js';

export function createApp(file = import.meta.dirname + '/openapi.yaml') {
  const app = express();
  app.get('/openapi.yaml', async (_, res) => {
    const text = await readFile(file, 'utf8');
    res.set('Cache-Control', 'no-store').set('ETag', revision(text)).type('text/plain').send(text);
  });

  app.put('/openapi.yaml', express.text({ limit: '1mb' }), async (req, res) => {
    const host = '127.0.0.1:' + req.socket.localPort;
    if (req.get('host') !== host || req.get('origin') !== 'http://' + host) {
      return res.sendStatus(403);
    }
    if (!req.is('text/plain')) return res.sendStatus(415);
    if (!req.get('if-match')) return res.sendStatus(428);
    try {
      const tag = await saveContract(file, req.body, req.get('if-match'));
      res.set('ETag', tag).status(204).end();
    } catch (error) {
      if (error instanceof SaveError) return res.sendStatus(error.status);
      throw error;
    }
  });

  app.post('/validate', express.text({ limit: '1mb' }), async (req, res) => {
    if (!req.is('text/plain')) return res.sendStatus(415);
    try {
      await validateContract(req.body);
      res.sendStatus(204);
    } catch (error) {
      if (error instanceof SaveError) return res.status(error.status).send(error.message);
      throw error;
    }
  });

  app.use('/yaml', express.static(import.meta.dirname + '/node_modules/yaml/browser'));
  for (const asset of ['path-refs.js', 'operation.js', 'globals.js', 'forms.js', 'models.js', 'forms.css', 'designer.js', 'designer.css', 'sections.js']) {
    app.get('/' + asset, (_, res) => res.sendFile(import.meta.dirname + '/' + asset));
  }
  app.get('/', (_, res) => res.sendFile(import.meta.dirname + '/index.html'));
  app.use(express.static(import.meta.dirname + '/node_modules/swagger-editor-dist'));
  return app;
}

export const app = createApp();
if (import.meta.main) {
  app.listen(8080, '127.0.0.1', () => console.log('http://127.0.0.1:8080'));
}
