import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Catalog } from './catalog.js';
import { createApp } from './gui.js';
import { mcpApp } from './mcp-http.js';

function local(t) {
  const db = new Catalog(':memory:');
  t.after(() => db.db.close());
  return db;
}
async function serve(t, app) {
  const server = app.listen(0,'127.0.0.1');
  t.after(() => server.close());
  await once(server,'listening');
  return 'http://127.0.0.1:' + server.address().port;
}
const credentials = user => ({authorization:'Basic ' + Buffer.from(user + ':example').toString('base64')});
const wait = ms => new Promise(resolve => setTimeout(resolve,ms));

test('GUI service throttle precedes auth and cannot be bypassed with forwarded IP; recovers', async t => {
  const base = await serve(t, createApp(local(t),{
    WEB_AUTH:'basic', WEB_USER:'alice',WEB_PASSWORD:'example',
    WEB_RATE_LIMIT:'2', RATE_LIMIT_WINDOW_MS:'1000'
  }));
  assert.equal((await fetch(base+'/apis')).status,401);
  assert.equal((await fetch(base+'/apis',{headers:credentials('alice')})).status,200);
  const rejected = await fetch(base+'/apis',{headers:{...credentials('alice'),'X-Forwarded-For':'8.8.8.8'}});
  assert.equal(rejected.status,429);
  assert.ok(rejected.headers.get('retry-after'));
  await wait(1100);
  assert.equal((await fetch(base+'/apis',{headers:credentials('alice')})).status,200);
});

test('GUI auth failure budget works across credentials; successful auth does not consume it', async t => {
  const base = await serve(t,createApp(local(t), {
    WEB_AUTH:'basic', WEB_ACCOUNTS:JSON.stringify({alice:'example',bob:'example'}),
    WEB_AUTH_FAILURE_LIMIT:'2'
  }));
  for (let i=0;i<5;i++) assert.equal((await fetch(base+'/apis',{headers:credentials('alice')})).status,200);
  assert.equal((await fetch(base+'/apis',{headers:credentials('fake')})).status,401);
  assert.equal((await fetch(base+'/apis',{headers:{...credentials('other'),'X-Forwarded-For':'8.8.4.4'}})).status,401);
  // Never grants permission to an alternate account; throttles the peer.
  assert.equal((await fetch(base+'/apis',{headers:credentials('bob')})).status,429);
});

test('login and heavy GUI endpoints have separate budgets; none mode remains usable', async t => {
  const secure = await serve(t,createApp(local(t),{
    WEB_AUTH:'apikey',WEB_API_KEY:'sample',WEB_LOGIN_LIMIT:'1'
  }));
  const form = await fetch(secure+'/', {headers:{accept:'text/html'}});
  const cookie = form.headers.get('set-cookie').split(';')[0];
  const csrf = /name="csrf" value="([^"]+)"/.exec(await form.text())[1];
  const post = () => fetch(secure+'/login',{method:'POST',redirect:'manual',headers:{origin:secure,cookie},
    body:new URLSearchParams({key:'wrong',csrf})});
  assert.equal((await post()).status,401);
  assert.equal((await post()).status,429);
  const base = await serve(t,createApp(local(t),{WEB_HEAVY_LIMIT:'1'}));
  const validate = () => fetch(base+'/validate',{method:'POST',headers:{origin:base,'Content-Type':'text/plain'},body:'bad yaml'});
  assert.equal((await validate()).status,422);
  assert.equal((await validate()).status,429);
  assert.equal((await fetch(base+'/apis')).status,200);
});

test('MCP authentication remains mandatory and service rate cap covers every HTTP method',async t => {
  const base = await serve(t,mcpApp(local(t),{
    MCP_AUTH:'apikey',MCP_API_KEY:'sample',MCP_RATE_LIMIT:'3'
  }));
  assert.equal((await fetch(base+'/mcp',{method:'POST'})).status,401);
  assert.equal((await fetch(base+'/mcp',{method:'GET',headers:{'x-api-key':'sample'}})).status,405);
  assert.equal((await fetch(base+'/mcp',{method:'GET'})).status,401);
  assert.equal((await fetch(base+'/mcp',{method:'GET',headers:{'x-api-key':'sample','X-Forwarded-For':'9.9.9.9'}})).status,429);
});

test('bad rate configuration fails closed',t=>{
  for(const value of ['0','NaN','1.5','999999999']) assert.throws(()=>createApp(local(t),{WEB_RATE_LIMIT:value}),/WEB_RATE_LIMIT/);
});

test('review concurrency is bounded and slots recover when workers exit', { timeout: 15000 }, async t => {
  const db = local(t);
  const original = db.read.bind(db);
  const yaml = original('openapi.yaml').yaml;
  let entered = 0;
  let unblock, allEntered;
  const blocked = new Promise(resolve => { unblock = resolve; });
  const ready = new Promise(resolve => { allEntered = resolve; });
  db.read = async path => {
    if (++entered === 4) allEntered();
    await blocked;
    return original(path);
  };
  t.after(unblock);
  const base = await serve(t,createApp(db,{}));
  const review = () => fetch(base+'/apis/openapi.yaml/review',{method:'POST',
    headers:{origin:base,'Content-Type':'text/plain'},body:yaml});
  const pending = Array.from({length:4},review);
  try {
    await ready;
    const rejected = await review();
    assert.equal(rejected.status,429);
    assert.ok(rejected.headers.get('retry-after'));
  } finally { unblock(); }
  for(const response of await Promise.all(pending)) assert.equal(response.status,200);
  // Response precedes worker exit. Poll until the slot is released.
  let recovered;
  for(let i=0;i<20;i++) {
    recovered = await review();
    if(recovered.status!==429) break;
    await wait(100);
  }
  assert.equal(recovered.status,200);
});
