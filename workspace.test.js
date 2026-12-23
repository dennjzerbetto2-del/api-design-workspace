import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { Catalog } from './catalog.js';
import assert from 'node:assert/strict';
import { workspace, revisionClient } from './fixture.js';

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

test('MCP validates edits and rejects stale revisions', async t => {
  const { client, call, base } = await workspace(t);
  const read = await client.callTool({ name: 'read_openapi' });
  const original = read.content[0].text;
  const { revision } = read.structuredContent;
  const save = yaml => client.callTool({ name: 'save_openapi', arguments: { yaml, revision } });
  assert.equal((await save('openapi: [')).isError, true);
  assert.equal(await call('read_openapi'), original);
  const edit = original.replace('/projects:', '/designs:');
  const result = await save(edit);
  assert.ok(!result.isError, result.content[0].text);
  assert.notEqual(result.structuredContent.revision, revision);
  assert.equal((await save(original)).isError, true);
  assert.equal(await (await fetch(base + '/openapi.yaml')).text(), edit);
  assert.match(await call('list_operations'), /designs/);
});

test('endpoint tools preserve sibling operations and reject invalid edits', async t => {
  const { client, call } = await workspace(t);
  const read = await client.callTool({ name: 'read_openapi' });
  const initial = read.structuredContent.revision;
  let revision = initial;
  async function edit(action, args = {}) {
    const result = await client.callTool({
      name: action + '_endpoint',
      arguments: { path: '/projects', method: 'POST', revision, ...args }
    });
    if (result.isError) throw Error(result.content[0].text);
    revision = result.structuredContent.revision;
  }
  const operation = { summary: 'Create', operationId: 'createProject', responses: { '201': { description: 'Created' } } };
  await edit('add', { operation });
  const before = await call('read_openapi');
  await assert.rejects(edit('add', { operation }), /already exists/);
  await assert.rejects(edit('delete', { revision: initial }), /conflict/);
  await assert.rejects(edit('delete', { method: 'put' }), /not found/);
  await assert.rejects(edit('update', { changes: { responses: null } }), /Invalid OpenAPI/);
  assert.equal(await call('read_openapi'), before);
  await edit('update', { changes: { summary: null, description: 'New project' } });
  const text = await call('read_openapi');
  assert.match(text, /New project/);
  assert.doesNotMatch(text, /summary: Create/);
  assert.match(text, /createProject/);
  await edit('delete');
  assert.deepEqual(JSON.parse(await call('list_operations')), [
    { method: 'GET', path: '/projects', operationId: 'listProjects' }
  ]);
});

test('schema edits preserve siblings and reject broken references and stale writes', async t => {
  const { client, call } = await workspace(t);
  const read = await client.callTool({ name: 'read_openapi' });
  let revision = read.structuredContent.revision;
  const original = revision;
  async function edit(action, name, args = {}) {
    const result = await client.callTool({
      name: action + '_schema', arguments: { name, revision, ...args }
    });
    if (result.isError) throw Error(result.content[0].text);
    revision = result.structuredContent.revision;
  }
  const schema = { type: 'string', description: 'Old', minLength: 1 };
  await edit('add', 'Project.ID', { schema });
  await edit('add', 'Project', { schema: {
    type: 'object', properties: { id: { $ref: '#/components/schemas/Project.ID' } }
  } });
  const before = await call('read_openapi');
  await assert.rejects(edit('add', 'Project', { schema }), /already exists/);
  await assert.rejects(edit('delete', 'Missing'), /not found/);
  await assert.rejects(edit('delete', 'Project', { revision: original }), /conflict/);
  await assert.rejects(edit('delete', 'Project.ID'), /Invalid OpenAPI/);
  await assert.rejects(edit('update', 'Project.ID', { changes: { type: 'bad' } }), /Invalid OpenAPI/);
  assert.equal(await call('read_openapi'), before);
  await edit('update', 'Project.ID', { changes: { description: null, minLength: 2 } });
  await edit('delete', 'Project');
  const text = await call('read_openapi');
  assert.match(text, /minLength: 2/);
  assert.doesNotMatch(text, /description: Old/);
  await edit('delete', 'Project.ID');
  assert.doesNotMatch(await call('read_openapi'), /components:/);
  assert.match(await call('list_operations'), /listProjects/);
});

test('reusable parameter edits respect references, revisions and sibling components', async t => {
  const { client, call } = await workspace(t);
  const edit = await revisionClient(client);
  const name = 'Page.Limit';
  const parameter = { name: 'limit', in: 'query', description: 'Old limit', schema: { type: 'integer' } };
  const stale = await edit('add_parameter', { name, parameter });
  await edit('add_schema', { name: 'Result', schema: { type: 'string' } });
  await edit('add_parameter', { name: 'Token', parameter: {
    name: 'X-Token', in: 'header', schema: { type: 'string' }
  } });
  const endpoint = { path: '/projects', method: 'GET' };
  const parameters = [{ $ref: '#/components/parameters/Page.Limit' }];
  await edit('update_endpoint', { ...endpoint, changes: { parameters } });
  const before = await call('read_openapi');
  await assert.rejects(edit('add_parameter', { name, parameter }), /already exists/);
  await assert.rejects(edit('delete_parameter', { name: 'Missing' }), /not found/);
  await assert.rejects(edit('delete_parameter', { name, revision: stale }), /conflict/);
  await assert.rejects(edit('delete_parameter', { name }), /Invalid OpenAPI/);
  await assert.rejects(edit('update_parameter', { name, changes: { in: 'body' } }), /Invalid OpenAPI/);
  assert.equal(await call('read_openapi'), before);
  await edit('update_parameter', { name, changes: { description: null, required: true } });
  const updated = await call('read_openapi');
  assert.match(updated, /required: true/);
  assert.match(updated, /name: limit/);
  assert.doesNotMatch(updated, /Old limit/);
  await edit('update_endpoint', { ...endpoint, changes: { parameters: null } });
  await edit('delete_parameter', { name });
  assert.match(await call('read_openapi'), /X-Token/);
  await edit('delete_parameter', { name: 'Token' });
  const final = await call('read_openapi');
  assert.doesNotMatch(final, /parameters:/);
  assert.match(final, /Result:/);
  assert.match(final, /listProjects/);
});

test('response edits validate references, revisions and preserve other components', async t => {
  const { client, call } = await workspace(t);
  const edit = await revisionClient(client);
  const name = 'Project.Error';
  const response = {
    description: 'Unavailable',
    content: { 'application/json': { schema: { type: 'string' } } },
    headers: { 'Retry-After': { schema: { type: 'integer' } } }
  };
  const stale = await edit('add_response', { name, response });
  await edit('add_response', { name: 'Empty', response: { description: 'No content' } });
  await edit('add_schema', { name: 'Project', schema: { type: 'object' } });
  const endpoint = { path: '/projects', method: 'GET' };
  const responses = { '503': { $ref: '#/components/responses/Project.Error' } };
  await edit('update_endpoint', { ...endpoint, changes: { responses } });
  const before = await call('read_openapi');
  await assert.rejects(edit('add_response', { name, response }), /Response already exists/);
  await assert.rejects(edit('delete_response', { name: 'Missing' }), /Response not found/);
  await assert.rejects(edit('delete_response', { name, revision: stale }), /conflict/);
  await assert.rejects(edit('delete_response', { name }), /Invalid OpenAPI/);
  await assert.rejects(edit('update_response', { name, changes: { description: null } }), /Invalid OpenAPI/);
  assert.equal(await call('read_openapi'), before);
  await edit('update_response', { name, changes: { description: 'Retry later', headers: null } });
  const updated = await call('read_openapi');
  assert.match(updated, /Retry later/);
  assert.match(updated, /application\/json/);
  assert.doesNotMatch(updated, /Retry-After/);
  await edit('update_endpoint', { ...endpoint, changes: { responses: { '200': { description: 'OK' } } } });
  await edit('delete_response', { name });
  assert.match(await call('read_openapi'), /No content/);
  await edit('delete_response', { name: 'Empty' });
  const final = await call('read_openapi');
  assert.match(final, /Project:/);
  assert.doesNotMatch(final, /No content|Retry later/);
  assert.match(await call('list_operations'), /listProjects/);
});

test('request body tools validate edits and preserve references and siblings', async t => {
  const { client, call } = await workspace(t);
  const edit = await revisionClient(client);
  const name = 'Project.Input';
  const requestBody = {
    description: 'Original input',
    content: { 'application/json': { schema: { type: 'object' } } }
  };
  const stale = await edit('add_request_body', { name, requestBody });
  await edit('add_request_body', { name: 'OtherInput', requestBody });
  await edit('add_response', { name: 'Created', response: { description: 'Created' } });
  const endpoint = { path: '/projects', method: 'POST' };
  await edit('add_endpoint', { ...endpoint, operation: {
    requestBody: { $ref: '#/components/requestBodies/Project.Input' },
    responses: { '201': { $ref: '#/components/responses/Created' } }
  } });
  const before = await call('read_openapi');
  await assert.rejects(edit('add_request_body', { name, requestBody }), /already exists/);
  await assert.rejects(edit('delete_request_body', { name: 'Missing' }), /not found/);
  await assert.rejects(edit('delete_request_body', { name, revision: stale }), /conflict/);
  await assert.rejects(edit('delete_request_body', { name }), /Invalid OpenAPI/);
  await assert.rejects(edit('update_request_body', { name, changes: { content: null } }), /Invalid OpenAPI/);
  assert.equal(await call('read_openapi'), before);
  await edit('update_request_body', { name, changes: { description: null, required: true } });
  const updated = await call('read_openapi');
  assert.match(updated, /required: true/);
  assert.equal(updated.match(/Original input/g).length, 1);
  assert.match(await call('validate_openapi'), / OK$/);
  await edit('update_endpoint', { ...endpoint, changes: { requestBody: null } });
  await edit('delete_request_body', { name });
  assert.match(await call('read_openapi'), /OtherInput/);
  await edit('delete_request_body', { name: 'OtherInput' });
  const final = await call('read_openapi');
  assert.doesNotMatch(final, /requestBodies:/);
  assert.match(final, /Created:/);
  assert.match(await call('list_operations'), /POST/);
});

test('header edits preserve references, siblings and other components', async t => {
  const { client, call } = await workspace(t);
  const edit = await revisionClient(client);
  const name = 'Rate.Limit';
  const header = { description: 'Request quota', schema: { type: 'integer' }, example: 100 };
  const stale = await edit('add_header', { name, header });
  await edit('add_header', { name: 'TraceId', header: { schema: { type: 'string' } } });
  await edit('add_response', { name: 'Limited', response: {
    description: 'Quota exceeded',
    headers: { 'X-Rate-Limit': { $ref: '#/components/headers/Rate.Limit' } }
  } });
  const before = await call('read_openapi');
  await assert.rejects(edit('add_header', { name, header }), /Header already exists/);
  await assert.rejects(edit('delete_header', { name: 'Missing' }), /Header not found/);
  await assert.rejects(edit('delete_header', { name, revision: stale }), /conflict/);
  await assert.rejects(edit('delete_header', { name }), /Invalid OpenAPI/);
  await assert.rejects(edit('update_header', { name, changes: { in: 'header' } }), /Invalid OpenAPI/);
  assert.equal(await call('read_openapi'), before);
  await edit('update_header', { name, changes: { description: 'Hourly quota', example: null } });
  const updated = await call('read_openapi');
  assert.match(updated, /Hourly quota/);
  assert.match(updated, /type: integer/);
  assert.doesNotMatch(updated, /example: 100/);
  await edit('update_response', { name: 'Limited', changes: { headers: null } });
  await edit('delete_header', { name });
  assert.match(await call('read_openapi'), /TraceId/);
  await edit('delete_header', { name: 'TraceId' });
  const final = await call('read_openapi');
  assert.doesNotMatch(final, /headers:/);
  assert.match(final, /Quota exceeded/);
  assert.match(await call('list_operations'), /listProjects/);
});

test('example edits preserve sibling components and reject invalid or stale writes', async t => {
  const { client, call } = await workspace(t);
  const edit = await revisionClient(client);
  const name = 'Project.Sample';
  const example = { summary: 'Sample project', description: 'Old description', value: { name: 'Atlas' } };
  const stale = await edit('add_example', { name, example });
  await edit('add_example', { name: 'Other', example: { value: false } });
  const content = { 'application/json': {
    examples: { project: { $ref: '#/components/examples/Project.Sample' } }
  } };
  await edit('add_response', { name: 'Result', response: { description: 'Project result', content } });
  const before = await call('read_openapi');
  await assert.rejects(edit('add_example', { name, example }), /Example already exists/);
  await assert.rejects(edit('delete_example', { name: 'Missing' }), /Example not found/);
  await assert.rejects(edit('delete_example', { name, revision: stale }), /conflict/);
  await assert.rejects(edit('delete_example', { name }), /Invalid OpenAPI/);
  await assert.rejects(edit('update_example', {
    name, changes: { externalValue: 'https://example.org/project.json' }
  }), /Invalid OpenAPI/);
  assert.equal(await call('read_openapi'), before);
  await edit('update_example', { name, changes: { value: [{ name: 'Orion' }], description: null } });
  const updated = await call('read_openapi');
  assert.match(updated, /Sample project/);
  assert.match(updated, /Orion/);
  assert.doesNotMatch(updated, /Old description|Atlas/);
  await edit('update_response', { name: 'Result', changes: { content: null } });
  await edit('delete_example', { name });
  assert.match(await call('read_openapi'), /value: false/);
  await edit('delete_example', { name: 'Other' });
  const final = await call('read_openapi');
  assert.doesNotMatch(final, /examples:/);
  assert.match(final, /Project result/);
  assert.match(await call('list_operations'), /listProjects/);
});

test('security schemes respect global and operation requirements and stale revisions', async t => {
  const { client, call } = await workspace(t);
  const edit = await revisionClient(client);
  const name = 'Project.Key';
  const securityScheme = { type: 'apiKey', in: 'header', name: 'X-Project-Key' };
  const stale = await edit('add_security_scheme', { name, securityScheme });
  await edit('add_security_scheme', { name: 'Bearer', securityScheme: { type: 'http', scheme: 'bearer' } });
  const endpoint = { path: '/projects', method: 'GET' };
  await edit('update_endpoint', { ...endpoint, changes: { security: [{}, { [name]: [], Bearer: [] }] } });
  const before = await call('read_openapi');
  await assert.rejects(edit('add_security_scheme', { name, securityScheme }), /already exists/);
  await assert.rejects(edit('delete_security_scheme', { name: 'Missing' }), /not found/);
  await assert.rejects(edit('delete_security_scheme', { name, revision: stale }), /conflict/);
  await assert.rejects(edit('update_security_scheme', { name, changes: { in: null } }), /Invalid OpenAPI/);
  await assert.rejects(edit('delete_security_scheme', { name }), /security scheme/);
  assert.equal(await call('read_openapi'), before);
  await edit('update_security_scheme', { name, changes: { name: 'X-Updated-Key' } });
  await edit('update_endpoint', { ...endpoint, changes: { security: [] } });
  const updated = await call('read_openapi');
  assert.match(updated, /X-Updated-Key/);
  assert.match(updated, /type: apiKey/);
  await edit('save_openapi', { yaml: updated + '\nsecurity:\n  - Project.Key: []\n' });
  await assert.rejects(edit('delete_security_scheme', { name }), /security scheme/);
  await edit('save_openapi', { yaml: updated });
  await edit('delete_security_scheme', { name });
  assert.match(await call('read_openapi'), /scheme: bearer/);
  await edit('delete_security_scheme', { name: 'Bearer' });
  assert.doesNotMatch(await call('read_openapi'), /securitySchemes:/);
  assert.match(await call('list_operations'), /listProjects/);
});

test('link tools preserve response references and require a single operation target', async t => {
  const { client, call } = await workspace(t);
  const edit = await revisionClient(client);
  const name = 'Project.List';
  const link = { operationId: 'listProjects', description: 'Original link' };
  const stale = await edit('add_link', { name, link });
  await edit('add_link', { name: 'Other', link });
  const links = { browse: { $ref: '#/components/links/Project.List' } };
  await edit('add_response', { name: 'Created', response: { description: 'Created project', links } });
  const before = await call('read_openapi');
  await assert.rejects(edit('add_link', { name, link }), /Link already exists/);
  await assert.rejects(edit('update_link', { name: 'Missing', changes: link }), /Link not found/);
  await assert.rejects(edit('delete_link', { name, revision: stale }), /conflict/);
  await assert.rejects(edit('delete_link', { name }), /Invalid OpenAPI/);
  const operationRef = '#/paths/~1projects/get';
  await assert.rejects(edit('update_link', { name, changes: { operationRef } }), /Invalid OpenAPI/);
  await assert.rejects(edit('update_link', { name, changes: { operationId: null } }), /Invalid OpenAPI/);
  assert.equal(await call('read_openapi'), before);
  await edit('update_link', { name, changes: { operationId: null, operationRef } });
  const updated = await call('read_openapi');
  assert.ok(updated.includes(operationRef));
  assert.equal(updated.match(/Original link/g).length, 2);
  await edit('update_response', { name: 'Created', changes: { links: null } });
  await edit('delete_link', { name });
  assert.match(await call('read_openapi'), /Other:/);
  await edit('delete_link', { name: 'Other' });
  const final = await call('read_openapi');
  assert.doesNotMatch(final, /links:/);
  assert.match(final, /Created project/);
  assert.match(await call('list_operations'), /listProjects/);
});

test('callback tools preserve other expressions and reject broken references', async t => {
  const { client, call } = await workspace(t);
  const edit = await revisionClient(client);
  const name = 'Project.Events';
  const expr = '{$request.query.callbackUrl}';
  const path = { post: { summary: 'Notify client', responses: { '204': { description: 'Accepted' } } } };
  const callback = { [expr]: path };
  const stale = await edit('add_callback', { name, callback });
  await edit('add_callback', { name: 'Other', callback });
  const endpoint = { path: '/projects', method: 'GET' };
  const callbacks = { onEvent: { $ref: '#/components/callbacks/Project.Events' } };
  await edit('update_endpoint', { ...endpoint, changes: { callbacks } });
  const before = await call('read_openapi');
  await assert.rejects(edit('add_callback', { name, callback }), /Callback already exists/);
  await assert.rejects(edit('delete_callback', { name: 'Missing' }), /Callback not found/);
  await assert.rejects(edit('delete_callback', { name, revision: stale }), /conflict/);
  await assert.rejects(edit('delete_callback', { name }), /Invalid OpenAPI/);
  await assert.rejects(edit('update_callback', { name, changes: { [expr]: { post: {} } } }), /Invalid OpenAPI/);
  assert.equal(await call('read_openapi'), before);
  const second = '{$request.query.auditUrl}';
  await edit('update_callback', { name, changes: { [second]: path } });
  await edit('update_callback', { name, changes: { [expr]: { post: { ...path.post, summary: 'Send event' } } } });
  const updated = await call('read_openapi');
  assert.match(updated, /Send event/);
  assert.ok(updated.includes(second));
  await edit('update_callback', { name, changes: { [second]: null } });
  assert.ok(!(await call('read_openapi')).includes(second));
  await edit('update_endpoint', { ...endpoint, changes: { callbacks: null } });
  await edit('delete_callback', { name });
  assert.match(await call('read_openapi'), /Other:/);
  await edit('delete_callback', { name: 'Other' });
  assert.doesNotMatch(await call('read_openapi'), /callbacks:/);
  assert.match(await call('list_operations'), /listProjects/);
});

test('targeted MCP reads and atomic edits support metadata, arrays and literal route keys', async t => {
  const { client, call } = await workspace(t);
  const read = async (path, name = 'get_entry') => {
    const result = await client.callTool({ name, arguments: { path } });
    assert.ok(!result.isError, result.content[0].text);
    return result.structuredContent;
  };
  assert.ok((await read([], 'list_entries')).value.includes('info'));
  const edit = await revisionClient(client);
  const path = ['paths', '/projects', 'get', 'summary'];
  const revision = await edit('edit_entries', { edits: [
    { action: 'replace', path, value: 'Browse' },
    { action: 'add', path: ['servers'], value: [{ url: '/v1' }] },
    { action: 'add', path: ['servers', 1], value: { url: '/v2' } },
    { action: 'remove', path: ['servers', 0] },
    { action: 'add', path: ['tags'], value: [{ name: 'Catalog' }] },
    { action: 'add', path: ['security'], value: [] }
  ] });
  assert.deepEqual(await read(path), { revision, value: 'Browse' });
  assert.equal((await read(['servers', 0, 'url'])).value, '/v2');
  const before = await call('read_openapi');
  await assert.rejects(edit('edit_entries', { edits: [
    { action: 'replace', path, value: 'Discard' },
    { action: 'remove', path: ['info', 'title'] }
  ] }), /Invalid OpenAPI/);
  assert.equal(await call('read_openapi'), before);
});

test('targeted updates accept unquoted HTTP status keys without creating duplicates', async t => {
  const { client, call } = await workspace(t);
  const edit = await revisionClient(client);
  const yaml = (await call('read_openapi')).replace("'200':", '200:');
  await edit('save_openapi', { yaml });
  const path = ['paths', '/projects', 'get', 'responses', '200'];
  await edit('edit_entries', { edits: [{ action: 'replace', path: [...path, 'description'], value: 'Updated' }] });
  await assert.rejects(edit('edit_entries', { edits: [{ action: 'add', path, value: {} }] }), /already exists/);
  assert.match(await call('read_openapi'), /description: Updated/);
});

test('SQLite isolates YAML revisions and enforces immutable, independent releases', async t => {
  const { base, catalog, call, client } = await workspace(t);
  const yaml = await call('read_openapi');
  const apiFile = 'other.yml';
  const api = base + '/apis/' + apiFile;
  const post = (body, origin = base) => fetch(api, { method: 'POST', headers: { origin }, body });
  assert.equal((await post(yaml, 'https://example.org')).status, 403);
  assert.equal((await post('bad')).status, 422);
  assert.equal((await post(yaml)).status, 201);
  assert.equal((await post(yaml)).status, 409);
  assert.ok(JSON.parse(await call('list_apis')).includes(apiFile));
  const other = catalog.read(apiFile);
  const original = catalog.read('openapi.yaml');
  assert.notEqual(other.tag, original.tag);
  const publish = tag => fetch(api + '/releases', { method: 'POST', headers: { origin: base, 'if-match': tag } });
  assert.equal((await publish(original.tag)).status, 412);
  assert.equal((await publish(other.tag)).status, 201);
  assert.equal((await publish(other.tag)).status, 409);
  const result = await client.callTool({ name: 'update_endpoint', arguments: {
    apiFile, revision: other.tag.slice(1, -1), path: '/projects', method: 'get', changes: { summary: 'Only other' }
  } });
  assert.ok(!result.isError);
  assert.match(catalog.read(apiFile).yaml, /Only other/);
  assert.equal(await call('read_openapi'), yaml);
  assert.equal((await publish(other.tag)).status, 412);
  const url = base + '/published/other.yml/1.yaml';
  assert.equal((await fetch(url, { method: 'PUT', headers: { origin: base }, body: 'changed' })).status, 404);
  assert.throws(() => catalog.db.exec('DELETE FROM releases'), /Immutable/);
  assert.throws(() => catalog.db.exec("UPDATE releases SET yaml='changed'"), /Immutable/);
  assert.equal(await (await fetch(url)).text(), yaml);
  assert.deepEqual(catalog.history('openapi.yaml'), []);
});

test('MCP creates, imports and publishes only the requested revision', async t => {
  const { base, client, call } = await workspace(t);
  const apiFile = 'orders.yaml';
  const invoke = (name, args = {}) => client.callTool({ name, arguments: { apiFile, ...args } });
  const result = async (name, args) => {
    const response = await invoke(name, args);
    assert.ok(!response.isError, response.content[0].text);
    return response.structuredContent;
  };
  const created = await result('create_api', { title: 'Orders', version: '2.0' });
  assert.match((await invoke('read_openapi')).content[0].text, /title: Orders/);
  assert.deepEqual((await result('list_versions')).versions, []);
  assert.ok((await invoke('create_api')).isError);
  assert.ok((await invoke('import_api', { yaml: await call('read_openapi') })).isError);
  assert.ok((await invoke('import_api', { apiFile: 'invalid.yaml', yaml: 'bad' })).isError);
  for (const invalid of ['../test.yaml', '/test.yaml', 'a/b/test.yaml', 'a%2Fb/test.yaml', 'a'.repeat(65) + '/test.yaml']) {
    assert.ok((await invoke('create_api', { apiFile: invalid })).isError);
  }
  assert.ok((await invoke('list_versions', { apiFile: 'invalid.yaml' })).isError);
  assert.ok((await invoke('publish_api')).isError);
  const yaml = '# preserved\n' + await call('read_openapi');
  const imported = await result('import_api', { apiFile: 'shop.yml', yaml });
  assert.ok((await invoke('publish_api', { revision: imported.revision })).isError);
  const first = await result('publish_api', imported);
  assert.equal(first.version, 1);
  assert.equal(await (await fetch(base + new URL(first.url).pathname)).text(), yaml);
  assert.ok((await invoke('publish_api', imported)).isError);
  const edited = await result('save_openapi', { ...imported, yaml: yaml.replace('Workspace Catalog', 'Shop') });
  assert.ok((await invoke('publish_api', imported)).isError);
  const second = await result('publish_api', { apiFile: imported.apiFile, revision: edited.revision });
  assert.equal(second.version, 2);
  assert.deepEqual((await result('list_versions', { apiFile: imported.apiFile })).versions, [second, first]);
  assert.equal((await invoke('read_version', { apiFile: imported.apiFile, version: 1 })).content[0].text, yaml);
  assert.ok((await invoke('read_version', { version: 1 })).isError);
  assert.equal((await result('publish_api', created)).version, 1);
});

test('namespace lifecycle preserves immutable URLs and isolates reused paths', async t => {
  const { base, client, catalog } = await workspace(t);
  const run = async (name, args = {}, reject = false) => {
    const result = await client.callTool({ name, arguments: args });
    assert.equal(!!result.isError, reject, result.content[0].text);
    return result.structuredContent;
  };
  const name = 'Ops_A';
  await run('create_namespace', { name });
  await run('create_namespace', { name }, true);
  await run('create_namespace', { name: '../' }, true);
  await run('update_namespace', { name, description: 'First' });
  assert.deepEqual((await run('list_namespaces')).namespaces, [{ name, description: 'First', count: 0 }]);
  const original = await run('create_api', { apiFile: 'Ops_A/x.yaml', title: 'Original' });
  const first = await run('publish_api', original);
  const path = new URL(first.url).pathname;
  await run('delete_namespace', { name }, true);
  await run('create_api', { apiFile: 'Shop/x.yaml' });
  await run('rename_namespace', { name, newName: 'Shop' }, true);
  await run('move_api', { apiFile: original.apiFile, destination: 'Shop' }, true);
  await run('move_api', { apiFile: original.apiFile, destination: 'Missing' }, true);
  await run('rename_namespace', { name, newName: 'Orders' });
  const moved = await run('move_api', { apiFile: 'Orders/x.yaml', destination: '' });
  await run('delete_namespace', { name: 'Orders' });
  const replacement = await run('create_api', { apiFile: original.apiFile, title: 'Replacement' });
  const second = await run('publish_api', replacement);
  assert.notEqual(first.url, second.url);
  assert.match(await (await fetch(base + path)).text(), /Original/);
  assert.match(await (await fetch(base + new URL(second.url).pathname)).text(), /Replacement/);
  assert.equal((await fetch(base + path.replace('/published/', '/docs/').slice(0, -5))).status, 200);
  assert.equal((await run('list_versions', { apiFile: moved.apiFile })).versions[0].url, first.url);
  await run('publish_api', moved, true);
  const tag = await catalog.save(moved.apiFile, catalog.read(moved.apiFile).yaml.replace('Original', 'Updated'), '"' + moved.revision + '"');
  assert.equal((await run('publish_api', { apiFile: moved.apiFile, revision: tag.slice(1,-1) })).version, 2);
  assert.match(await (await fetch(base + path)).text(), /Original/);
});

test('legacy SQLite paths migrate once and retain releases after restart', t => {
  const dir = mkdtempSync(tmpdir() + '/catalog-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = dir + '/legacy.sqlite';
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE drafts(name TEXT PRIMARY KEY, yaml TEXT NOT NULL, tag TEXT NOT NULL);
    CREATE TABLE releases(name TEXT REFERENCES drafts(name), version INTEGER NOT NULL,
      yaml TEXT NOT NULL, tag TEXT NOT NULL, created TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY(name,version), UNIQUE(name,tag));
    INSERT INTO drafts VALUES ('openapi.yaml','default','"a"'),('Ops/x.yaml','current','"b"');
    INSERT INTO releases(name,version,yaml,tag) VALUES ('Ops/x.yaml',1,'snapshot','"c"')`);
  db.close();
  const first = new Catalog(file);
  assert.equal(first.namespaces()[0].name, 'Ops');
  first.manage('rename_namespace', { name: 'Ops', newName: 'New' });
  first.manage('move_api', { apiFile: 'openapi.yaml', destination: 'New' });
  first.manage('create_namespace', { name: 'Empty', description: 'Kept' });
  first.db.close();
  const next = new Catalog(file);
  t.after(() => next.db.close());
  assert.deepEqual(next.list(), ['New/openapi.yaml', 'New/x.yaml']);
  assert.equal(next.defaultPath(), 'New/openapi.yaml');
  assert.equal(next.namespaces()[0].description, 'Kept');
  assert.equal(next.published('Ops/x.yaml', 1), 'snapshot');
  assert.equal(next.release('New/x.yaml', 1), 'snapshot');
  assert.equal(next.read('New/x.yaml').yaml, 'current');
  assert.deepEqual(next.db.prepare("SELECT yaml FROM draft_revisions WHERE api_id='Ops/x.yaml' ORDER BY seq")
    .all().map(row => row.yaml), ['snapshot','current']);
});

test('stdio respects persisted root grants and revocation without restarting', async t => {
  const { catalog, client, call } = await workspace(t);
  const subject = 'stdio:local';
  catalog.permissions(null, true);
  assert.equal(JSON.parse(await call('my_permissions')).principal, subject);
  assert.deepEqual(JSON.parse(await call('list_apis')), []);
  catalog.assign('', subject, 'viewer');
  assert.match(await call('read_openapi'), /Workspace Catalog/);
  const read = await client.callTool({ name: 'read_openapi' });
  const result = await client.callTool({ name: 'update_endpoint', arguments: {
    revision: read.structuredContent.revision, path: '/projects', method: 'get', changes: { summary: 'Denied' }
  } });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /Accesso negato/);
  catalog.assign('', subject, null);
  await assert.rejects(call('read_openapi'), /Accesso negato/);
  catalog.manage('create_namespace', { name: 'Old' });
  catalog.assign('Old', subject, 'admin');
  catalog.manage('delete_namespace', { name: 'Old' });
  catalog.manage('create_namespace', { name: 'Old' });
  assert.deepEqual(JSON.parse(await call('list_namespaces')).namespaces, []);
});

test('audit tracks stable API history, filters, pagination, rollback and immutable records', async t => {
  const { base, catalog, client } = await workspace(t);
  const invoke = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, result.content[0].text);
    return result.structuredContent;
  };
  const page = args => invoke('list_audit_log', args);
  const apiFile = 'Ops/test.yaml';
  const yaml = catalog.read('openapi.yaml').yaml;
  const original = await invoke('import_api', { apiFile, yaml });
  const changed = await invoke('update_endpoint', { ...original, method: 'get', path: '/projects',
    changes: { summary: 'Never record this value' } });
  await invoke('publish_api', { apiFile, revision: changed.revision });
  await invoke('move_api', { apiFile, destination: '' });
  await invoke('create_api', { apiFile });
  const history = (await page({ apiFile: 'test.yaml' })).events;
  assert.deepEqual(history.map(e => e.action), ['move_api','publish_api','update_endpoint','import_api']);
  assert.ok(history.every(e => e.actor === 'stdio:local' && e.channel === 'MCP stdio' && e.apiId === apiFile));
  assert.equal(history[1].details.version, 1);
  assert.equal(history[2].revision, changed.revision);
  assert.equal(history[2].details.previous, original.revision);
  assert.match(history[2].details.changes.join(' '), /projects/);
  assert.doesNotMatch(JSON.stringify(history), /Never record this value/);
  assert.equal((await page({ apiFile })).events.length, 1);
  const filters = { actor: 'stdio:local', namespace: 'Ops', apiId: apiFile, limit: 2 };
  const first = await page(filters);
  const next = await page({ ...filters, before: first.next });
  assert.deepEqual([...first.events, ...next.events], history);
  assert.equal(next.next, null);
  const draft = catalog.read('test.yaml');
  const put = body => fetch(base + '/apis/test.yaml/draft', {
    method: 'PUT', headers: { origin: base, 'if-match': draft.tag }, body
  });
  assert.equal((await put(yaml)).status, 204);
  assert.equal((await put(yaml)).status, 412);
  const release = await fetch(base + '/published/' + encodeURIComponent(apiFile) + '/1.yaml');
  assert.equal(release.status, 200);
  const gui = (await page({ actor: 'anonymous', namespace: '' })).events;
  assert.deepEqual(gui.map(e => e.action), ['read_version', 'save_openapi']);
  assert.equal(gui[0].revision, changed.revision);
  assert.throws(() => catalog.db.exec('DELETE FROM audit_events'), /Immutable audit/);
  assert.throws(() => catalog.db.exec("UPDATE audit_events SET actor='other'"), /Immutable audit/);
  catalog.db.exec("CREATE TRIGGER fail_log BEFORE INSERT ON audit_events BEGIN SELECT RAISE(ABORT, 'no audit'); END");
  const failed = await client.callTool({ name: 'create_api', arguments: { apiFile: 'rollback.yaml' } });
  assert.ok(failed.isError);
  assert.ok(!catalog.list().includes('rollback.yaml'));
});

test('draft revisions preserve YAML, follow moves and restore atomically without republishing', async t => {
  const { base, catalog, client } = await workspace(t);
  let apiFile = 'Ops/projects.yaml';
  const invoke = async (name, args = {}, reject = false) => {
    const result = await client.callTool({ name, arguments: { apiFile, ...args } });
    assert.equal(!!result.isError, reject, result.content[0].text);
    return result;
  };
  const data = async (name, args) => (await invoke(name,args)).structuredContent;
  const yaml = '# original\n' + catalog.read('openapi.yaml').yaml;
  const first = await data('import_api', { yaml });
  const second = await data('update_endpoint', { revision: first.revision, path: '/projects',
    method: 'get', changes: { summary: 'Updated summary' } });
  const published = await data('publish_api', { revision: second.revision });
  const changed = (await invoke('read_openapi')).content[0].text;
  await data('save_openapi', { revision: second.revision, yaml: changed });
  const diff = await data('compare_revisions', { from: 1, to: 2 });
  assert.match(diff.changes.join(' '), /projects/);
  assert.equal(diff.blocks.filter(b => b.type !== 'added').map(b => b.text).join(''), yaml);
  assert.equal(diff.blocks.filter(b => b.type !== 'removed').map(b => b.text).join(''), changed);
  assert.equal((await data('list_revisions')).revisions.length, 2);
  await invoke('restore_revision', { number: 1, revision: first.revision }, true);
  await invoke('restore_revision', { number: 2, revision: second.revision }, true);
  await invoke('read_revision', { number: 99 }, true);
  await data('move_api', { destination: '' });
  const prior = apiFile;
  apiFile = 'projects.yaml';
  const restored = await data('restore_revision', { number: 1, revision: second.revision });
  assert.equal(restored.revision, first.revision);
  assert.equal(catalog.read(apiFile).yaml, yaml);
  assert.equal((await invoke('read_revision', { number: 2 })).content[0].text, changed);
  assert.equal(await (await fetch(base + new URL(published.url).pathname)).text(), changed);
  assert.equal((await data('list_versions')).versions.length, 1);
  const page = await data('list_revisions', { limit: 1 });
  assert.equal(page.revisions[0].number, 3);
  assert.equal(page.revisions[0].restoredFrom, 1);
  assert.equal(page.revisions[0].actor, 'stdio:local');
  assert.deepEqual((await data('list_revisions', { before: page.next })).revisions.map(r => r.number), [2,1]);
  assert.throws(() => catalog.db.exec('DELETE FROM draft_revisions'), /Immutable revision/);
  assert.throws(() => catalog.db.exec("UPDATE draft_revisions SET yaml='bad'"), /Immutable revision/);
  await data('create_api', { apiFile: prior });
  assert.equal((await data('list_revisions', { apiFile: prior })).revisions.length, 1);
  const log = (await data('list_audit_log')).events.find(e => e.action === 'restore_revision');
  assert.equal(log.details.restoredFrom, 1);
  catalog.db.exec("CREATE TRIGGER broken_snapshot BEFORE INSERT ON draft_revisions BEGIN SELECT RAISE(ABORT, 'no snapshot'); END");
  await invoke('restore_revision', { number: 2, revision: restored.revision }, true);
  assert.equal(catalog.read(apiFile).yaml, yaml);
  assert.equal((await data('list_revisions')).revisions.length, 3);
});
