import test from 'node:test';
import assert from 'node:assert/strict';
import { Catalog } from './catalog.js';
import { createApp } from './gui.js';
import { mcpApp } from './mcp-http.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

function local(t) {
  const db = new Catalog(':memory:');
  t.after(() => db.db.close());
  return db;
}

async function server(t, app) {
  const instance = app.listen(0, '127.0.0.1');
  t.after(() => instance.close());
  await new Promise(resolve => instance.once('listening', resolve));
  return 'http://127.0.0.1:' + instance.address().port;
}

test('cookie session requires unpredictable CSRF token for login, mutation and logout', async t => {
  const db = local(t);
  const base = await server(t, createApp(db, { WEB_AUTH:'apikey', WEB_API_KEY:'secret' }));
  const prelogin = async () => {
    const result = await fetch(base, { headers:{ accept:'text/html' } });
    return {
      cookie: result.headers.get('set-cookie').split(';')[0],
      token: /name="csrf" value="([a-f0-9]{64})"/.exec(await result.text())[1]
    };
  };
  const first = await prelogin(), other = await prelogin();
  assert.notEqual(first.token, other.token);
  const login = (token, cookie = first.cookie) => fetch(base + '/login', {
    method:'POST', redirect:'manual', headers:{ origin:base, cookie },
    body:new URLSearchParams({ key:'secret', csrf:token })
  });
  assert.equal((await login('')).status, 403);
  assert.equal((await login(other.token)).status, 403);
  const result = await login(first.token);
  assert.equal(result.status, 303);
  const cookie = result.headers.get('set-cookie').split(';')[0];
  const authenticated = await fetch(base + '/openapi.yaml', { headers:{ cookie } });
  assert.equal(authenticated.status, 200);
  const original = await authenticated.text();
  const edited = original.replace('Workspace Catalog', 'CSRF protected catalog');
  assert.notEqual(edited, original);
  const etag = authenticated.headers.get('etag');
  const token = authenticated.headers.get('X-Workspace-CSRF');
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.notEqual(token, first.token);
  const write = (headers = {}) => fetch(base + '/openapi.yaml', {
    method:'PUT', body:edited,
    headers:{ origin:base, cookie, 'Content-Type':'text/plain', 'If-Match':etag, ...headers }
  });
  const logout = (headers = {}) => fetch(base + '/logout', {
    method:'POST', headers:{ origin:base, cookie, ...headers }
  });
  for (const action of [write, logout]) {
    assert.equal((await action()).status,403);
    assert.equal((await action({'X-Workspace-CSRF':first.token})).status,403);
    assert.equal((await action({'X-Workspace-CSRF':token, origin:'https://other.invalid'})).status,403);
  }
  assert.equal((await db.read('openapi.yaml')).yaml, original);
  assert.equal((await write({'X-Workspace-CSRF':token})).status,204);
  assert.equal((await db.read('openapi.yaml')).yaml, edited);
  const direct = await fetch(base + '/validate', {method:'POST', body:edited,
    headers:{origin:base,'X-API-Key':'secret','Content-Type':'text/plain'}});
  assert.equal(direct.status,204);
  assert.equal((await logout({'X-Workspace-CSRF':token})).status,204);
  assert.equal((await fetch(base+'/apis',{headers:{cookie}})).status,401);
});

test('static environment Basic and API credentials retain exact matching and reject wrong values', async t => {
  for (const [mode, env, good, bad] of [
    ['basic',{MCP_USER:'alice',MCP_PASSWORD:'long-password'}, {authorization:'Basic '+Buffer.from('alice:long-password').toString('base64')}, {authorization:'Basic '+Buffer.from('alice:wrong').toString('base64')}],
    ['apikey',{MCP_API_KEY:'key-secret'},{'x-api-key':'key-secret'},{'x-api-key':'wrong'}]
  ]) {
    const base = await server(t, mcpApp(local(t), { MCP_AUTH:mode,...env }));
    assert.equal((await fetch(base+'/mcp',{headers:good})).status,405);
    assert.equal((await fetch(base+'/mcp',{headers:bad})).status,401);
    assert.equal((await fetch(base+'/mcp')).status,401);
    const client = new Client({name:'credential-regression',version:'1'});
    await client.connect(new StreamableHTTPClientTransport(new URL(base+'/mcp'),{requestInit:{headers:good}}));
    t.after(() => client.close());
    const result = await client.callTool({name:'read_openapi',arguments:{}});
    assert.ok(!result.isError);
    assert.match(result.content[0].text,/Workspace Catalog/);
  }
});

test('editor attaches tokens only to same-origin writes and refuses redirects', async t => {
  const calls = [];
  const previousFetch = globalThis.fetch;
  globalThis.location = { href:'https://workspace.example/', origin:'https://workspace.example' };
  globalThis.fetch = async (input, init) => {
    calls.push({input, init});
    return new Response(null, { headers:{'X-Workspace-CSRF':'token'} });
  };
  t.after(() => { globalThis.fetch = previousFetch; delete globalThis.location; });
  const { workspaceFetch } = await import('./csrf-client.js');
  await workspaceFetch('/draft');
  await workspaceFetch('/draft',{ method:'PUT', headers:{ 'If-Match':'tag' }, body:'content' });
  assert.equal(calls[1].init.headers.get('X-Workspace-CSRF'),'token');
  assert.equal(calls[1].init.headers.get('If-Match'),'tag');
  assert.equal(calls[1].init.redirect,'error');
  await workspaceFetch('https://external.example/',{ method:'POST' });
  assert.equal(calls[2].init.headers,undefined);
});
