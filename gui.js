import express from 'express';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { load, JSON_SCHEMA } from 'js-yaml';
import SwaggerParser from '@apidevtools/swagger-parser';

const revision = text => '"' + createHash('sha256').update(text).digest('hex') + '"';

export function createApp(file = import.meta.dirname + '/openapi.yaml') {
  const app = express();
  let saving = false;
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
    if (saving) return res.sendStatus(409);
    saving = true;
    const temp = file + '.' + randomUUID();
    try {
      try {
        const document = load(req.body, { schema: JSON_SCHEMA });
        if (!document?.openapi) return res.sendStatus(422);
        await SwaggerParser.validate(document, { resolve: { external: false } });
      } catch {
        return res.sendStatus(422);
      }
      await writeFile(temp, req.body, { flag: 'wx' });
      if (revision(await readFile(file, 'utf8')) !== req.get('if-match')) {
        return res.sendStatus(412);
      }
      await rename(temp, file);
      res.set('ETag', revision(req.body)).status(204).end();
    } finally {
      saving = false;
      await rm(temp, { force: true });
    }
  });

  app.get('/', (_, res) => res.sendFile(import.meta.dirname + '/index.html'));
  app.use(express.static(import.meta.dirname + '/node_modules/swagger-editor-dist'));
  return app;
}

export const app = createApp();
if (import.meta.main) {
  app.listen(8080, '127.0.0.1', () => console.log('http://127.0.0.1:8080'));
}
