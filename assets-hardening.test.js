import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { Catalog } from './catalog.js';
import { createApp } from './gui.js';

test('serve only Swagger browser assets and reject dependency metadata and demos', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'adw-assets-'));
  const catalog = new Catalog(join(dir, 'workspace.sqlite'));
  const http = createApp(catalog, {}).listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise(resolve => http.close(resolve));
    catalog.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  await once(http, 'listening');
  const base = 'http://127.0.0.1:' + http.address().port;
  const assets = [
    ['/swagger-editor.css', /text\/css/],
    ['/swagger-editor-bundle.js', /javascript/],
    ['/swagger-editor-standalone-preset.js', /javascript/],
    ['/oauth2-redirect.html', /text\/html/],
    ['/ui/swagger-ui.css', /text\/css/],
    ['/ui/swagger-ui-bundle.js', /javascript/],
  ];
  for (const [path, contentType] of assets) {
    const response = await fetch(base + path);
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get('Content-Type'), contentType);
    assert.ok((await response.arrayBuffer()).byteLength > 0, path);
  }
  for (const path of [
    '/README.md', '/package.json', '/index.html', '/swagger-editor-bundle.js.map',
    '/swagger-editor-es-bundle.js', '/ui/', '/ui/README.md', '/ui/package.json',
    '/ui/index.html', '/ui/swagger-initializer.js', '/ui/swagger-ui-bundle.js.map',
    '/ui/swagger-ui-standalone-preset.js', '/ui/%70ackage.json',
    '/ui/swagger-ui-bundle.js/extra',
  ]) {
    const response = await fetch(base + path, { redirect: 'manual' });
    assert.equal(response.status, 404, path);
    await response.arrayBuffer();
  }
});
