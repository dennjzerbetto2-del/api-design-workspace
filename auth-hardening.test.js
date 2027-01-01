import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { webAuth, originGuard, mcpAuth } from './auth.js';

async function server(t, app) {
  const instance = app.listen(0, '127.0.0.1');
  t.after(() => instance.close());
  await new Promise(resolve => instance.once('listening', resolve));
  return 'http://127.0.0.1:' + instance.address().port;
}

test('cookie session requires unpredictable CSRF token for login, mutation and logout', async t => {
  const app = express();
  app.use(originGuard(undefined, true));
  webAuth(app, { WEB_AUTH:'apikey', WEB_API_KEY:'secret' });
  app.get('/', (_, res) => res.send('ready'));
  app.post('/mutation', (_, res) => res.sendStatus(204));
  const base = await server(t, app);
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
  const authenticated = await fetch(base, { headers:{ cookie } });
  const token = authenticated.headers.get('X-Workspace-CSRF');
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.notEqual(token, first.token);
  const post = (path, headers = {}) => fetch(base + path, {
    method:'POST', headers:{ origin:base, cookie, ...headers }
  });
  for (const path of ['/mutation','/logout']) {
    assert.equal((await post(path)).status,403);
    assert.equal((await post(path, {'X-Workspace-CSRF':first.token})).status,403);
    assert.equal((await post(path, {'X-Workspace-CSRF':token, origin:'https://other.invalid'})).status,403);
  }
  assert.equal((await post('/mutation',{'X-Workspace-CSRF':token})).status,204);
  assert.equal((await fetch(base+'/mutation',{method:'POST',headers:{origin:base,'X-API-Key':'secret'}})).status,204);
  assert.equal((await post('/logout',{'X-Workspace-CSRF':token})).status,204);
  assert.equal((await fetch(base,{headers:{cookie}})).status,401);
});

test('static environment Basic and API credentials retain exact matching and reject wrong values', async t => {
  for (const [mode, env, good, bad] of [
    ['basic',{MCP_USER:'alice',MCP_PASSWORD:'long-password'}, {authorization:'Basic '+Buffer.from('alice:long-password').toString('base64')}, {authorization:'Basic '+Buffer.from('alice:wrong').toString('base64')}],
    ['apikey',{MCP_API_KEY:'key-secret'},{'x-api-key':'key-secret'},{'x-api-key':'wrong'}]
  ]) {
    const app = express();
    app.use(mcpAuth({ MCP_AUTH:mode,...env }));
    app.get('/', (req,res) => res.send(req.principal));
    const base=await server(t,app);
    assert.equal((await fetch(base,{headers:good})).status,200);
    assert.equal((await fetch(base,{headers:bad})).status,401);
    assert.equal((await fetch(base)).status,401);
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
