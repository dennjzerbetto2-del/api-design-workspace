import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { app } from './gui.js';

test('GUI and MCP share a valid contract', async t => {
  const http = app.listen(0, '127.0.0.1');
  t.after(() => http.close());
  await once(http, 'listening');
  const base = 'http://127.0.0.1:' + http.address().port;
  assert.match(await (await fetch(base)).text(), /url: '\/openapi.yaml'/);
  const yaml = await (await fetch(base + '/openapi.yaml')).text();

  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['server.js'] }));
  t.after(() => client.close());
  async function call(name) {
    const result = await client.callTool({ name, arguments: {} });
    assert.ok(!result.isError, result.content[0].text);
    return result.content[0].text;
  }
  assert.equal(await call('read_openapi'), yaml);
  assert.match(await call('validate_openapi'), / OK$/);
  assert.ok(JSON.parse(await call('list_operations')).some(op =>
    op.method === 'GET' && op.path === '/projects' && op.operationId === 'listProjects'));
});
