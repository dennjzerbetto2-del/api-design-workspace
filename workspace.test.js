import test from 'node:test';
import assert from 'node:assert/strict';
import { workspace } from './fixture.js';

test('reject unsafe writes and refresh all MCP tools after saving', async t => {
  const { base, call } = await workspace(t);
  const url = base + '/openapi.yaml';
  const response = await fetch(url);
  const yaml = await response.text();
  assert.equal(await call('read_openapi'), yaml);
  const edit = yaml.replace('/projects:', '/designs:').replace('Workspace Catalog', 'New title');
  const headers = { origin: base, 'if-match': response.headers.get('etag') };
  const put = (body, options = headers) => fetch(url, { method: 'PUT', headers: options, body });
  assert.equal((await put(edit, { origin: base })).status, 428);
  assert.equal((await put(edit, { ...headers, origin: 'https://example.org' })).status, 403);
  assert.equal((await put('openapi: [')).status, 422);
  assert.equal((await put('openapi: 3.0.3')).status, 422);
  assert.equal(await call('read_openapi'), yaml);
  const saved = await put(edit);
  assert.equal(saved.status, 204);
  assert.equal((await put(yaml)).status, 412);
  assert.equal(await call('read_openapi'), edit);
  assert.match(await call('validate_openapi'), /New title .* OK$/);
  assert.ok(JSON.parse(await call('list_operations')).some(op =>
    op.method === 'GET' && op.path === '/designs' && op.operationId === 'listProjects'));
  assert.equal((await put(yaml, { ...headers, 'if-match': saved.headers.get('etag') })).status, 204);
});
