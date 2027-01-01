import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { generateKeyPair, SignJWT, exportJWK } from 'jose';
import * as oidc from 'openid-client';
import { Catalog, openCatalog } from './catalog.js';
import { createApp } from './gui.js';
import { mcpApp } from './mcp-http.js';

function local(t) {
  const db = new Catalog(':memory:');
  t.after(() => db.db.close());
  return db;
}
async function serve(t, app) {
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}
async function connect(t, base, headers) {
  const client = new Client({ name: 'integration', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers } }));
  t.after(() => client.close());
  return async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, result.content[0].text);
    return result;
  };
}
const basic = { authorization: 'Basic ' + Buffer.from('alice:example').toString('base64') };
const key = { 'x-api-key': 'test-only' };

test('incomplete configuration fails closed, web Basic guards private and published assets', async t => {
  const db = local(t);
  assert.throws(() => mcpApp(db, {}));
  assert.throws(() => mcpApp(db, { MCP_AUTH: 'none' }));
  assert.throws(() => createApp(db, { WEB_AUTH: 'apikey' }));
  await assert.rejects(openCatalog({ DB_DRIVER: 'invalid' }));
  await assert.rejects(openCatalog({ DB_DRIVER: 'postgres' }));
  const base = await serve(t, createApp(db, { WEB_AUTH: 'basic', WEB_USER: 'alice', WEB_PASSWORD: 'example' }));
  for (const path of ['/', '/apis', '/openapi.yaml', '/docs/openapi.yaml/1', '/published/openapi.yaml/1.yaml', '/workspace-ui.js']) {
    assert.equal((await fetch(base + path)).status, 401);
  }
  assert.equal((await fetch(base + '/apis', { headers: key })).status, 401);
  assert.equal((await fetch(base + '/apis', { headers: basic })).status, 200);
});

test('API key form creates a revocable session and supports direct web headers', async t => {
  const base = await serve(t, createApp(local(t), { WEB_AUTH: 'apikey', WEB_API_KEY: 'test-only' }));
  const form = await fetch(base + '/?api=openapi.yaml', { headers: { accept: 'text/html' } });
  const html = await form.text();
  assert.match(html, /type="password"/);
  const csrf = /name="csrf" value="([^"]+)"/.exec(html)[1];
  const post = (path, cookie, value, token = csrf) => fetch(base + path, { method: 'POST', redirect: 'manual',
    headers: { origin: base, cookie, 'X-Workspace-CSRF': token }, body: new URLSearchParams({ key: value, csrf: token }) });
  const first = form.headers.get('set-cookie').split(';')[0];
  assert.equal((await post('/login', first, 'wrong')).status, 401);
  const login = await post('/login', first, 'test-only');
  assert.equal(login.headers.get('location'), '/?api=openapi.yaml');
  const cookie = login.headers.get('set-cookie').split(';')[0];
  assert.notEqual(cookie, first);
  const list = async headers => (await fetch(base + '/apis', { headers })).status;
  assert.equal(await list({ cookie }), 200);
  assert.equal(await list(key), 200);
  const authenticated = await fetch(base + '/apis', { headers: { cookie } });
  await post('/logout', cookie, '', authenticated.headers.get('X-Workspace-CSRF'));
  assert.equal(await list({ cookie }), 401);
});

test('MCP HTTP supports Basic and API key independently and rejects cross-origin requests', async t => {
  for (const [env, headers] of [
    [{ MCP_AUTH: 'basic', MCP_USER: 'alice', MCP_PASSWORD: 'example' }, basic],
    [{ MCP_AUTH: 'apikey', MCP_API_KEY: 'test-only' }, key]
  ]) {
    const base = await serve(t, mcpApp(local(t), env));
    assert.equal((await fetch(base + '/mcp', { method: 'POST' })).status, 401);
    assert.equal((await fetch(base + '/mcp', { method: 'POST', headers: { 'x-api-key': 'wrong', authorization: 'Basic QQ==' } })).status, 401);
    assert.equal((await fetch(base + '/mcp', { method: 'POST', headers: { ...headers, origin: 'https://other.invalid' } })).status, 403);
    const call = await connect(t, base, headers);
    assert.match((await call('read_openapi')).content[0].text, /Workspace Catalog/);
  }
});

const issuer = 'https://identity.example';
const sign = (privateKey, claims) => new SignJWT({ iss: issuer, sub: 'user', aud: 'workspace', scope: 'mcp',
  exp: Math.floor(Date.now()/1000) + 600, ...claims }).setProtectedHeader({ alg: 'RS256' }).setIssuedAt().sign(privateKey);

test('MCP checks JWT signature, issuer, expiration, audience and scope', async t => {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const base = await serve(t, mcpApp(local(t), {
    MCP_AUTH: 'openid', MCP_OIDC_ISSUER: issuer, MCP_OIDC_AUDIENCE: 'workspace'
  }, async () => publicKey));
  for (const claims of [{ exp: 1 }, { aud: 'web' }, { iss: 'other' }, { scope: 'openid' }]) {
    const authorization = 'Bearer ' + await sign(privateKey, claims);
    assert.equal((await fetch(base + '/mcp', { method: 'POST', headers: { authorization } })).status, 401);
  }
  const bad = await sign((await generateKeyPair('RS256')).privateKey, {});
  assert.equal((await fetch(base + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + bad } })).status, 401);
  const call = await connect(t, base, { authorization: 'Bearer ' + await sign(privateKey, {}) });
  assert.equal((await call('my_permissions')).structuredContent.principal, 'oidc:' + issuer + '#user');
  assert.match((await call('list_apis')).content[0].text, /openapi.yaml/);
});

test('web OIDC authorization code with PKCE, state, signed ID token and nonce', async t => {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const config = new oidc.Configuration({ issuer, authorization_endpoint: issuer + '/authorize',
    token_endpoint: issuer + '/token', jwks_uri: issuer + '/keys' }, 'web', 'test-secret');
  oidc.enableNonRepudiationChecks(config);
  let params;
  config[oidc.customFetch] = async (url, options) => {
    if (String(url).endsWith('/keys')) return Response.json({ keys: [await exportJWK(publicKey)] });
    const body = new URLSearchParams(options.body);
    assert.equal(await oidc.calculatePKCECodeChallenge(body.get('code_verifier')), params.get('code_challenge'));
    return Response.json({ token_type: 'Bearer', access_token: 'test',
      id_token: await sign(privateKey, { aud: 'web', nonce: params.get('nonce') }) });
  };
  const base = await serve(t, createApp(local(t), { WEB_AUTH: 'openid', WEB_OIDC_ISSUER: issuer,
    WEB_OIDC_CLIENT_ID: 'web', WEB_OIDC_CLIENT_SECRET: 'test-secret' }, config));
  for (const valid of [false, true]) {
    const start = await fetch(base + '/', { redirect: 'manual', headers: { accept: 'text/html' } });
    params = new URL(start.headers.get('location')).searchParams;
    const cookie = start.headers.get('set-cookie').split(';')[0];
    const callback = await fetch(base + '/auth/callback?code=ok&state=' + (valid ? params.get('state') : 'bad'),
      { redirect: 'manual', headers: { cookie } });
    assert.equal(callback.status, valid ? 303 : 401);
    if (valid) assert.equal((await fetch(base + '/apis', { headers: {
      cookie: callback.headers.get('set-cookie').split(';')[0] } })).status, 200);
  }
});

test('PostgreSQL shares revisions, namespaces and immutable publications across web and MCP', {
  skip: !process.env.TEST_DATABASE_URL
}, async t => {
  const env = { DB_DRIVER: 'postgres', DATABASE_URL: process.env.TEST_DATABASE_URL };
  const db = await openCatalog(env);
  t.after(() => db.pool.end());
  const second = await openCatalog(env);
  t.after(() => second.pool.end());
  const base = await serve(t, createApp(db, { WEB_AUTH: 'basic', WEB_USER: 'alice', WEB_PASSWORD: 'example' }));
  const mcp = await serve(t, mcpApp(second, { MCP_AUTH: 'apikey', MCP_API_KEY: 'test-only', WEB_ORIGIN: base }));
  const call = await connect(t, mcp, key);
  const name = 'Test_' + crypto.randomUUID();
  const apiFile = name + '/orders.yaml';
  const original = (await call('create_api', { apiFile, title: 'First' })).structuredContent;
  const url = base + '/apis/' + encodeURIComponent(apiFile) + '/draft';
  const draft = await fetch(url, { headers: basic });
  const headers = { ...basic, origin: base, 'if-match': draft.headers.get('etag') };
  const body = (await draft.text()).replace('First','Edited');
  assert.equal((await fetch(url, { method: 'PUT', headers, body })).status, 204);
  assert.equal((await fetch(url, { method: 'PUT', headers, body })).status, 412);
  const saved = await call('read_openapi', { apiFile });
  assert.notEqual(saved.structuredContent.revision, original.revision);
  assert.equal(saved.content[0].text, body);
  const release = (await call('publish_api', { apiFile, ...saved.structuredContent })).structuredContent;
  await call('rename_namespace', { name, newName: name + 'New' });
  await call('create_namespace', { name });
  await call('move_api', { apiFile: name + 'New/orders.yaml', destination: name });
  await call('delete_namespace', { name: name + 'New' });
  assert.equal((await db.namespaces()).find(row => row.name === name).count, 1);
  assert.equal((await db.history(apiFile))[0].version, 1);
  assert.equal(await (await fetch(release.url, { headers: basic })).text(), body);
  const revisions = (await call('list_revisions', { apiFile })).structuredContent.revisions;
  assert.equal(revisions.length, 2);
  assert.equal(revisions[0].actor, 'web:basic:alice');
  const compare = (await call('compare_revisions', { apiFile, from: 1, to: 2 })).structuredContent;
  assert.match(compare.changes.join(' '), /info/);
  await call('restore_revision', { apiFile, number: 1, ...saved.structuredContent });
  assert.match((await db.read(apiFile)).yaml, /First/);
  assert.equal(await (await fetch(release.url, { headers: basic })).text(), body);
  await assert.rejects(db.pool.query('DELETE FROM draft_revisions WHERE api_id=$1', [apiFile]), /Immutable revision/);
  const log = (await call('list_audit_log', { apiFile })).structuredContent.events;
  assert.equal(log.filter(row => row.action === 'save_openapi').length, 1);
  assert.equal(log.find(row => row.action === 'save_openapi').actor, 'web:basic:alice');
  assert.equal(log.find(row => row.action === 'publish_api').channel, 'MCP HTTP');
  assert.ok(log.some(row => row.action === 'rename_namespace' && row.namespace === name));
  assert.ok(log.some(row => row.action === 'move_api' && row.destination === name));
  await assert.rejects(db.pool.query('DELETE FROM audit_events WHERE api_id=$1', [apiFile]), /Immutable audit/);
  await assert.rejects(db.pool.query('UPDATE releases SET yaml=$1 WHERE id=$2', ['bad',apiFile]), /Immutable/);
});

test('web and MCP roles filter the catalog, guard every action and follow stable links', async t => {
  const db = local(t);
  const apiFile = 'Ops/orders.yaml';
  const yaml = db.read('openapi.yaml').yaml;
  const tag = await db.create(apiFile, yaml);
  await db.publish(apiFile, tag);
  await db.create('Secret/private.yaml', yaml);
  const env = {
    RBAC_ADMINS: '["web:basic:alice","mcp:apikey:root"]',
    WEB_AUTH: 'basic', WEB_ACCOUNTS: JSON.stringify({ alice: 'example', bob: 'reader' }),
    MCP_AUTH: 'apikey', MCP_ACCOUNTS: JSON.stringify({ root: 'admin-key', agent: 'test-only' })
  };
  const base = await serve(t, createApp(db, env));
  const remote = await serve(t, mcpApp(db, env));
  const admin = await connect(t, remote, { 'x-api-key': 'admin-key' });
  const call = await connect(t, remote, key);
  const bob = { authorization: 'Basic ' + Buffer.from('bob:reader').toString('base64') };
  const post = (path, data, who = basic) => fetch(base + path, { method: 'POST',
    headers: { ...who, origin: base, 'content-type': 'application/json' }, body: JSON.stringify(data) });
  const read = path => fetch(base + path, { headers: bob });
  const subject = 'mcp:apikey:agent';
  const grant = role => post('/roles/set', { space: 'Ops', subject, role });
  const denied = async (name, args) => assert.rejects(call(name, args), /Accesso negato/);
  assert.deepEqual(JSON.parse((await call('list_apis')).content[0].text), []);
  assert.equal((await call('my_permissions')).structuredContent.principal, subject);
  assert.equal((await post('/roles/set', { space: 'Ops', subject, role: 'admin' }, bob)).status, 403);
  assert.equal((await grant('viewer')).status, 200);
  assert.equal((await grant('invalid')).status, 400);
  assert.deepEqual(JSON.parse((await call('list_apis')).content[0].text), [apiFile]);
  await denied('read_openapi', {});
  assert.equal((await call('read_openapi', { apiFile })).content[0].text, yaml);
  await denied('read_openapi', { apiFile: 'Secret/private.yaml' });
  assert.equal((await call('list_revisions', { apiFile })).structuredContent.revisions.length, 1);
  await denied('read_revision', { apiFile: 'Secret/private.yaml', number: 1 });
  await denied('compare_revisions', { apiFile: 'Secret/private.yaml', from: 1, to: 1 });
  await denied('restore_revision', { apiFile, number: 1, revision: tag.slice(1,-1) });
  await denied('create_api', { apiFile: 'Ops/new.yaml' });
  await denied('save_openapi', { apiFile, yaml, revision: tag.slice(1,-1) });
  await denied('set_namespace_roles', { namespace: 'Ops', subject, role: 'admin' });
  await admin('set_namespace_roles', { namespace: 'Ops', subject: 'web:basic:bob', role: 'viewer' });
  assert.equal((await admin('list_namespace_roles', { namespace: 'Ops' })).structuredContent.grants.length, 2);
  assert.deepEqual(await (await read('/apis')).json(), [apiFile]);
  assert.equal((await read('/openapi.yaml')).status, 403);
  const path = '/apis/' + encodeURIComponent(apiFile);
  for (const suffix of ['/draft','/releases']) assert.equal((await read('/apis/Secret%2Fprivate.yaml' + suffix)).status, 403);
  const headers = { ...bob, origin: base, 'if-match': tag };
  assert.equal((await read(path + '/revisions/1')).status, 200);
  assert.equal((await read('/apis/Secret%2Fprivate.yaml/revisions')).status, 403);
  assert.equal((await fetch(base + path + '/revisions/1/restore', { method: 'POST', headers })).status, 403);
  assert.equal((await fetch(base + path + '/draft', { method: 'PUT', headers, body: yaml })).status, 403);
  assert.equal((await fetch(base + path + '/releases', { method: 'POST', headers })).status, 403);
  const link = '/published/Ops%2Forders.yaml/1.yaml';
  assert.equal((await read(link)).status, 200);
  await grant('editor');
  const created = (await call('create_api', { apiFile: 'Ops/new.yaml' })).structuredContent;
  await denied('publish_api', created);
  await grant('publisher');
  await call('publish_api', created);
  await grant('admin');
  await denied('list_audit_log', {});
  assert.equal((await post('/audit', {}, bob)).status, 403);
  const rolesLog = (await admin('list_audit_log', { namespace: 'Ops' })).structuredContent.events;
  assert.ok(rolesLog.some(e => e.details.subject === subject && e.details.role === 'viewer'));
  await denied('move_api', { apiFile, destination: 'Secret' });
  await admin('set_namespace_roles', { namespace: 'Secret', subject, role: 'admin' });
  await call('move_api', { apiFile, destination: 'Secret' });
  assert.equal((await read(link)).status, 403);
  assert.equal((await read('/docs/Ops%2Forders.yaml/1')).status, 403);
  assert.equal((await fetch(base + link, { headers: basic })).status, 200);
  await admin('rename_namespace', { name: 'Ops', newName: 'Renamed' });
  assert.deepEqual(await (await read('/apis')).json(), ['Renamed/new.yaml']);
  await admin('revoke_namespace_roles', { namespace: 'Renamed', subject: 'web:basic:bob' });
  assert.deepEqual(await (await read('/apis')).json(), []);
  const anonymous = await serve(t, createApp(db, {}));
  assert.deepEqual(await (await fetch(anonymous + '/apis')).json(), []);
});

test('PostgreSQL grants survive new connections, follow renames and invalidate stale operations', {
  skip: !process.env.TEST_DATABASE_URL
}, async t => {
  const { Pool } = await import('pg');
  const { scoped } = await import('./permissions.js');
  const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const schema = 'rbac_' + crypto.randomUUID().replaceAll('-', '');
  await pool.query('CREATE SCHEMA ' + schema);
  const stores = [];
  t.after(async () => {
    await Promise.all(stores.map(db => db.pool.end()));
    await pool.query('DROP SCHEMA ' + schema + ' CASCADE');
    await pool.end();
  });
  const url = new URL(process.env.TEST_DATABASE_URL);
  url.searchParams.set('options', '-c search_path=' + schema);
  const env = { DB_DRIVER: 'postgres', DATABASE_URL: url.href, RBAC_ADMINS: '["stdio:local"]' };
  const db = await openCatalog(env);
  stores.push(db);
  const owner = scoped(db, 'stdio:local', ['stdio:local']);
  const issued = await owner.directory('create_api_key', { name: 'test' });
  await owner.permissions('set', { space: '', subject: issued.subject, role: 'editor' });
  const rotated = await owner.directory('rotate_api_key', { subject: issued.subject });
  assert.notEqual(rotated.secret, issued.secret);
  assert.equal((await owner.directory('list_api_keys')).items[0].subject, issued.subject);
  await owner.directory('revoke_api_key', { subject: issued.subject });
  assert.deepEqual(await db.assignments(''), []);
  await owner.manage('create_namespace', { name: 'Team' });
  await owner.permissions('set', { space: 'Team', subject: 'web:basic:bob', role: 'editor' });
  const second = await openCatalog({ ...env, RBAC_ADMINS: undefined });
  stores.push(second);
  const user = scoped(second, 'web:basic:bob', []);
  const yaml = (await owner.read('openapi.yaml')).yaml;
  await user.create('Team/test.yaml', yaml);
  await owner.manage('rename_namespace', { name: 'Team', newName: 'New' });
  assert.deepEqual(await user.list(), ['New/test.yaml']);
  await assert.rejects(user.read('openapi.yaml'), { status: 403 });
  const stale = Object.create(second);
  stale.permissionStamp = (await second.permissions('web:basic:bob')).stamp;
  await owner.permissions('revoke', { space: 'New', subject: 'web:basic:bob' });
  await assert.rejects(stale.create('New/stale.yaml', yaml), { status: 409 });
  await assert.rejects(user.read('New/test.yaml'), { status: 403 });
  await assert.rejects(owner.permissions('set', {
    space: 'Team2', role: 'viewer', subject: 'web:basic:bob'
  }), { status: 404 });
});

test('managed users and keys work across web and MCP with independent permissions and revocable sessions', async t => {
  const db = local(t);
  const env = {
    WEB_AUTH: 'managed', WEB_USER: 'alice', WEB_PASSWORD: 'example',
    MCP_AUTH: 'managed', MCP_API_KEY: 'test-only',
    RBAC_ADMINS: '["web:basic:alice","mcp:apikey:default"]'
  };
  const base = await serve(t, createApp(db, env));
  const remote = await serve(t, mcpApp(db, env));
  const admin = await connect(t, remote, key);
  const change = async (action, data, headers = basic) => fetch(base + '/directory/' + action, {
    method: 'POST', headers: { origin: base, 'content-type': 'application/json', ...headers }, body: JSON.stringify(data)
  });
  const login = async fields => {
    const form = await fetch(base + '/', { headers: { accept: 'text/html' } });
    const csrf = /name="csrf" value="([^"]+)"/.exec(await form.text())[1];
    const res = await fetch(base + '/login', { method: 'POST', redirect: 'manual',
      headers: { origin: base, cookie: form.headers.get('set-cookie').split(';')[0] },
      body: new URLSearchParams({ ...fields, csrf }) });
    assert.equal(res.status, 303);
    const cookie = res.headers.get('set-cookie').split(';')[0];
    const authenticated = await fetch(base + '/apis', { headers: { cookie } });
    return { cookie, 'X-Workspace-CSRF': authenticated.headers.get('X-Workspace-CSRF') };
  };
  const get = headers => fetch(base + '/apis', { headers });
  const user = (await admin('create_user', { name: 'anna' })).structuredContent;
  assert.ok(user.secret);
  assert.equal((await change('create_user', { name: 'anna' })).status, 409);
  const userSession = await login({ username: 'anna', password: user.secret });
  assert.deepEqual(await (await get(userSession)).json(), []);
  assert.equal((await change('list_users', {}, userSession)).status, 403);
  const grant = (subject, role) => admin('set_namespace_roles', { namespace: '', subject, role });
  await grant(user.subject, 'viewer');
  assert.deepEqual(await (await get(userSession)).json(), ['openapi.yaml']);
  const auth = password => ({ authorization: 'Basic ' + Buffer.from('anna:' + password).toString('base64') });
  const userClient = await connect(t, remote, auth(user.secret));
  await assert.rejects(userClient('list_api_keys'), /Accesso negato/);
  const reset = await (await change('reset_password', { subject: user.subject })).json();
  assert.equal((await get(userSession)).status, 401);
  assert.equal((await get(auth(user.secret))).status, 401);
  assert.equal((await get(auth(reset.secret))).status, 200);
  const apiKey = await (await change('create_api_key', { name: 'automation' })).json();
  const apiSession = await login({ key: apiKey.secret });
  const client = await connect(t, remote, { 'x-api-key': apiKey.secret });
  assert.equal((await client('my_permissions')).structuredContent.principal, apiKey.subject);
  await grant(apiKey.subject, 'editor');
  await client('create_api', { apiFile: 'automation.yaml' });
  const rotated = (await admin('rotate_api_key', { subject: apiKey.subject })).structuredContent;
  assert.notEqual(rotated.secret, apiKey.secret);
  assert.equal((await get(apiSession)).status, 401);
  assert.equal((await get({ 'x-api-key': apiKey.secret })).status, 401);
  const fresh = { 'x-api-key': rotated.secret };
  assert.deepEqual(await (await get(fresh)).json(), ['automation.yaml', 'openapi.yaml']);
  await admin('update_api_key', { subject: apiKey.subject, enabled: false });
  assert.equal((await get(fresh)).status, 401);
  await admin('update_api_key', { subject: apiKey.subject, name: 'jobs', enabled: true });
  assert.equal((await get(fresh)).status, 200);
  for (const action of ['list_users','list_api_keys']) {
    const result = await admin(action);
    assert.doesNotMatch(JSON.stringify(result), /secret|verifier|generation/);
  }
  assert.ok(!JSON.stringify(db.db.prepare('SELECT * FROM identities').all()).includes(rotated.secret));
  await admin('revoke_api_key', { subject: apiKey.subject });
  await admin('delete_user', { subject: user.subject });
  assert.equal((await get(fresh)).status, 401);
  assert.equal((await get(auth(reset.secret))).status, 401);
  assert.deepEqual(db.assignments(''), []);
  const events = (await admin('list_audit_log')).structuredContent.events;
  assert.ok(events.some(e => e.details.subject === apiKey.subject && e.action === 'rotate_api_key'));
  assert.ok(events.some(e => e.actorName === 'automation' && e.actor === apiKey.subject));
  for (const value of [user.secret, apiKey.secret, rotated.secret, reset.secret, 'test-only', 'verifier'])
    assert.ok(!JSON.stringify(events).includes(value));
  assert.notEqual((await admin('create_user', { name: 'anna' })).structuredContent.subject, user.subject);
});
