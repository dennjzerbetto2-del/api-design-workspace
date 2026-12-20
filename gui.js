import express from 'express';

export const app = express();
app.get('/openapi.yaml', (_, res) => res.sendFile(import.meta.dirname + '/openapi.yaml'));
app.get('/', (_, res) => res.sendFile(import.meta.dirname + '/index.html'));
app.use(express.static(import.meta.dirname + '/node_modules/swagger-editor-dist'));

if (import.meta.main) {
  app.listen(8080, '127.0.0.1', () => console.log('http://127.0.0.1:8080'));
}
