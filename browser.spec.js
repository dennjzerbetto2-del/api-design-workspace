import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { workspace, revisionClient } from './fixture.js';

test('Swagger Editor previews, saves and exports edits', { timeout: 60000 }, async t => {
  const { base, catalog, call } = await workspace(t);
  const yaml = await call('read_openapi');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  await page.goto(base);
  await page.getByRole('heading', { name: /Workspace Catalog/ }).waitFor();
  await page.getByRole('button', { name: 'GET /projects List design projects', exact: true }).click();
  await page.locator('.swagger-ui pre').filter({ hasText: 'Inventory' }).first().waitFor();

  const editor = page.locator('.ace_content');
  await editor.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText(yaml.replace('Workspace Catalog', 'Catalog QA'));
  await page.getByRole('heading', { name: /Catalog QA/ }).waitFor();
  await page.getByRole('button', { name: 'Salva openapi.yaml' }).click();
  await page.getByText('Salvato su disco').waitFor();
  const saved = catalog.read('openapi.yaml').yaml;
  assert.match(saved, /title: Catalog QA/);
  assert.equal(await call('read_openapi'), saved);
  await page.reload();
  await page.getByRole('heading', { name: /Catalog QA/ }).waitFor();
  await page.getByText(/^File/).click();
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save as YAML' }).click();
  const download = await pending;
  assert.match(await readFile(await download.path(), 'utf8'), /title: Catalog QA/);
});

test('live MCP updates refresh Swagger Editor without replacing drafts', async t => {
  const { base, client, call } = await workspace(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  await page.goto(base);
  const heading = name => page.getByRole('heading', { name }).waitFor();
  await heading(/Workspace Catalog/);
  const read = await client.callTool({ name: 'read_openapi' });
  const yaml = read.content[0].text.replace('Workspace Catalog', 'MCP Catalog');
  const save = async (yaml, revision) => {
    const result = await client.callTool({ name: 'save_openapi', arguments: { yaml, revision } });
    assert.ok(!result.isError, result.content[0].text);
    return result.structuredContent.revision;
  };
  const revision = await save(yaml, read.structuredContent.revision);
  await heading(/MCP Catalog/);
  await page.locator('.ace_content').getByText(/MCP Catalog/).first().waitFor();
  await page.locator('.ace_content').click();
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText(yaml.replace('MCP Catalog', 'Local draft'));
  await heading(/Local draft/);
  const remote = yaml.replace('MCP Catalog', 'Remote edit');
  await save(remote, revision);
  await page.getByText(/File modificato altrove/).waitFor();
  await heading(/Local draft/);
  await page.getByRole('button', { name: 'Salva openapi.yaml' }).click();
  await page.getByText(/File modificato altrove/).waitFor();
  assert.equal(await call('read_openapi'), remote);
});

test('Swagger Editor follows MCP endpoint creation, update and deletion', async t => {
  const { base, client, call } = await workspace(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  await page.goto(base);
  const button = name => page.getByRole('button', { name, exact: true });
  const projects = button('GET /projects List design projects');
  await projects.waitFor();
  const read = await client.callTool({ name: 'read_openapi' });
  let revision = read.structuredContent.revision;
  async function edit(name, args = {}) {
    const result = await client.callTool({
      name, arguments: { path: '/health', method: 'get', revision, ...args }
    });
    assert.ok(!result.isError, result.content[0].text);
    revision = result.structuredContent.revision;
  }
  await edit('add_endpoint', { operation: {
    summary: 'Check health', responses: { '200': { description: 'Healthy' } }
  } });
  await button('GET /health Check health').waitFor();
  await edit('update_endpoint', { changes: { summary: 'Service status' } });
  const updated = button('GET /health Service status');
  await updated.waitFor();
  await edit('delete_endpoint');
  await updated.waitFor({ state: 'detached' });
  await projects.waitFor();
  assert.doesNotMatch(await call('read_openapi'), /health/);
});

test('Swagger Editor follows MCP schema edits without a reload', async t => {
  const { base, client } = await workspace(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  await page.goto(base);
  await page.getByRole('heading', { name: /Workspace Catalog/ }).waitFor();
  const read = await client.callTool({ name: 'read_openapi' });
  let revision = read.structuredContent.revision;
  async function edit(action, args = {}) {
    const result = await client.callTool({
      name: action + '_schema', arguments: { name: 'Shipment', revision, ...args }
    });
    assert.ok(!result.isError, result.content[0].text);
    revision = result.structuredContent.revision;
  }
  const models = page.locator('.swagger-ui .models');
  const title = models.getByText('Shipment', { exact: true }).first();
  async function checkProperty(name) {
    await title.waitFor();
    const property = models.getByText(name, { exact: true }).first();
    // The preview may remount collapsed after rendering an intermediate model.
    const collapsed = models.locator('.model-toggle.collapsed').first();
    for (let attempt = 0; attempt < 4; attempt++) {
      if (await property.isVisible()) return;
      if (await collapsed.isVisible()) await title.click();
      try {
        await property.waitFor({ timeout: 2000 });
        return;
      } catch (error) {
        if (error.name !== 'TimeoutError' || attempt === 3) {
          console.error(await models.innerHTML());
          throw error;
        }
      }
    }
  }
  await edit('add', { schema: { type: 'object', properties: { trackingCode: { type: 'string' } } } });
  await checkProperty('trackingCode');
  await edit('update', { changes: { properties: { trackingNumber: { type: 'integer' } } } });
  await page.locator('.ace_content').getByText(/trackingNumber/).first().waitFor();
  await models.getByText('trackingCode', { exact: true }).first().waitFor({ state: 'hidden' });
  await checkProperty('trackingNumber');
  await edit('delete');
  await title.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'GET /projects List design projects', exact: true }).waitFor();
});

test('Swagger Editor synchronizes reusable parameters and their operation preview', async t => {
  const { base, client } = await workspace(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  // Keep the entire fixture visible in the virtualized YAML editor.
  const page = await browser.newPage({ viewport: { width: 1440, height: 1280 } });
  page.setDefaultTimeout(12000);
  await page.goto(base);
  const operation = page.getByRole('button', { name: 'GET /projects List design projects', exact: true });
  await operation.waitFor();
  const edit = await revisionClient(client);
  const name = 'PageLimit';
  const parameter = { name: 'limit', in: 'query', description: 'Page size', schema: { type: 'integer' } };
  const editor = page.locator('.ace_content');
  const key = editor.getByText(/PageLimit/).first();
  const endpoint = { path: '/projects', method: 'GET' };
  await edit('add_parameter', { name, parameter });
  await key.waitFor();
  const parameters = [{ $ref: '#/components/parameters/PageLimit' }];
  await edit('update_endpoint', { ...endpoint, changes: { parameters } });
  await editor.getByText(/components\/parameters\/PageLimit/).first().waitFor();
  await operation.click();
  const preview = page.locator('.swagger-ui .opblock');
  await preview.getByText('Page size', { exact: true }).waitFor();
  await edit('update_parameter', { name, changes: { description: 'Maximum items' } });
  await editor.getByText(/Maximum items/).first().waitFor();
  await preview.getByText('Maximum items', { exact: true }).waitFor();
  await edit('update_endpoint', { ...endpoint, changes: { parameters: null } });
  await preview.getByText('No parameters', { exact: true }).waitFor();
  await edit('delete_parameter', { name });
  await key.waitFor({ state: 'detached' });
  await editor.getByText(/listProjects/).first().waitFor();
  await operation.waitFor();
});

test('Swagger Editor follows reusable response edits in an expanded operation', async t => {
  const { base, client } = await workspace(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1280 } });
  page.setDefaultTimeout(12000);
  await page.goto(base);
  const operation = page.getByRole('button', { name: 'GET /projects List design projects', exact: true });
  await operation.waitFor();
  const edit = await revisionClient(client);
  const name = 'ServiceError';
  const editor = page.locator('.ace_content');
  const key = editor.getByText(/ServiceError/).first();
  const preview = page.locator('.swagger-ui .opblock');
  const description = text => preview.getByText(text, { exact: true }).waitFor();
  const endpoint = { path: '/projects', method: 'GET' };
  const success = { '200': { description: 'Project list' } };
  await edit('add_response', { name, response: { description: 'Service unavailable' } });
  await key.waitFor();
  const responses = { ...success, '503': { $ref: '#/components/responses/ServiceError' } };
  await edit('update_endpoint', { ...endpoint, changes: { responses } });
  await editor.getByText(/components\/responses\/ServiceError/).first().waitFor();
  await operation.click();
  await description('Service unavailable');
  await edit('update_response', { name, changes: { description: 'Retry later' } });
  await editor.getByText(/Retry later/).first().waitFor();
  await description('Retry later');
  await edit('update_endpoint', { ...endpoint, changes: { responses: success } });
  await preview.getByText('Retry later', { exact: true }).waitFor({ state: 'detached' });
  await description('Project list');
  await edit('delete_response', { name });
  await key.waitFor({ state: 'detached' });
  await editor.getByText(/listProjects/).first().waitFor();
  await description('Project list');
});

test('Swagger Editor follows reusable request body edits without reloading', async t => {
  const { base, client } = await workspace(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1280 } });
  page.setDefaultTimeout(12000);
  await page.goto(base);
  await page.getByRole('heading', { name: /Workspace Catalog/ }).waitFor();
  const edit = await revisionClient(client);
  const name = 'ProjectInput';
  const editor = page.locator('.ace_content');
  const key = editor.getByText(/ProjectInput/).first();
  const endpoint = { path: '/projects', method: 'POST' };
  const requestBody = {
    description: 'Initial payload',
    content: { 'application/json': { schema: { type: 'string' } } }
  };
  await edit('add_request_body', { name, requestBody });
  await key.waitFor();
  await edit('add_endpoint', { ...endpoint, operation: {
    summary: 'Create project',
    operationId: 'createProject',
    requestBody: { $ref: '#/components/requestBodies/ProjectInput' },
    responses: { '201': { description: 'Project created' } }
  } });
  await page.getByRole('button', { name: 'POST /projects Create project', exact: true }).click();
  const preview = page.locator('.swagger-ui .opblock-post');
  const text = value => preview.getByText(value, { exact: true });
  await text('Initial payload').waitFor();
  await edit('update_request_body', { name, changes: { description: 'Updated payload', required: true } });
  await editor.getByText(/Updated payload/).first().waitFor();
  await text('Updated payload').waitFor();
  await edit('update_endpoint', { ...endpoint, changes: { requestBody: null } });
  await text('Updated payload').waitFor({ state: 'detached' });
  await text('Project created').waitFor();
  await edit('delete_request_body', { name });
  await key.waitFor({ state: 'detached' });
  await editor.getByText(/createProject/).first().waitFor();
  await text('Project created').waitFor();
});

test('Swagger Editor synchronizes reusable headers in an expanded response', async t => {
  const { base, client } = await workspace(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1280 } });
  page.setDefaultTimeout(12000);
  await page.goto(base);
  const operation = page.getByRole('button', { name: 'GET /projects List design projects', exact: true });
  await operation.waitFor();
  const edit = await revisionClient(client);
  const name = 'RateLimit';
  const editor = page.locator('.ace_content');
  const key = editor.getByText(/RateLimit/).first();
  const preview = page.locator('.swagger-ui .opblock');
  const endpoint = { path: '/projects', method: 'GET' };
  const response = { description: 'Project list' };
  const headers = { 'X-Rate-Limit': { $ref: '#/components/headers/RateLimit' } };
  await edit('add_header', { name, header: {
    description: 'Request quota', schema: { type: 'integer' }
  } });
  await key.waitFor();
  await edit('update_endpoint', { ...endpoint, changes: {
    responses: { '200': { ...response, headers } }
  } });
  await editor.getByText(/components\/headers\/RateLimit/).first().waitFor();
  await operation.click();
  const httpName = preview.getByText('X-Rate-Limit', { exact: true });
  await httpName.waitFor();
  await preview.getByText('Request quota', { exact: true }).waitFor();
  await edit('update_header', { name, changes: { description: 'Hourly quota' } });
  await editor.getByText(/Hourly quota/).first().waitFor();
  await preview.getByText('Hourly quota', { exact: true }).waitFor();
  await edit('update_endpoint', { ...endpoint, changes: { responses: { '200': response } } });
  await httpName.waitFor({ state: 'detached' });
  await edit('delete_header', { name });
  await key.waitFor({ state: 'detached' });
  await editor.getByText(/listProjects/).first().waitFor();
  await preview.getByText('Project list', { exact: true }).waitFor();
});

test('Swagger Editor follows reusable examples in an expanded JSON response', async t => {
  const { base, client } = await workspace(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1280 } });
  page.setDefaultTimeout(12000);
  await page.goto(base);
  const operation = page.getByRole('button', { name: 'GET /projects List design projects', exact: true });
  await operation.waitFor();
  const edit = await revisionClient(client);
  const name = 'ProjectSample';
  const editor = page.locator('.ace_content');
  const key = editor.getByText(/ProjectSample/).first();
  const preview = page.locator('.swagger-ui .opblock');
  const sample = value => preview.locator('pre').filter({ hasText: value }).first();
  const endpoint = { path: '/projects', method: 'GET' };
  const schema = { type: 'object', properties: { name: { type: 'string', example: 'Fallback' } } };
  async function setMedia(media) {
    const responses = { '200': { description: 'Project', content: { 'application/json': media } } };
    await edit('update_endpoint', { ...endpoint, changes: { responses } });
  }
  await edit('add_example', { name, example: { summary: 'Sample', value: { name: 'Atlas' } } });
  await key.waitFor();
  await setMedia({ schema, examples: { project: { $ref: '#/components/examples/ProjectSample' } } });
  await editor.getByText(/components\/examples\/ProjectSample/).first().waitFor();
  await operation.click();
  await sample('Atlas').waitFor();
  await edit('update_example', { name, changes: { value: { name: 'Orion' } } });
  await editor.getByText(/Orion/).first().waitFor();
  await sample('Orion').waitFor();
  await setMedia({ schema });
  await sample('Fallback').waitFor();
  await edit('delete_example', { name });
  await key.waitFor({ state: 'detached' });
  await editor.getByText(/listProjects/).first().waitFor();
  await sample('Fallback').waitFor();
});

test('Swagger Editor synchronizes security schemes in Authorize without a reload', async t => {
  const { base, client } = await workspace(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1280 } });
  page.setDefaultTimeout(12000);
  await page.goto(base);
  const operation = page.getByRole('button', { name: 'GET /projects List design projects', exact: true });
  await operation.waitFor();
  const edit = await revisionClient(client);
  const name = 'ProjectKey';
  const editor = page.locator('.ace_content');
  const key = editor.getByText(/ProjectKey/).first();
  const authorize = page.locator('.swagger-ui .auth-wrapper button.authorize');
  const dialog = page.locator('.swagger-ui .dialog-ux');
  async function checkHeader(header) {
    await authorize.click();
    await dialog.getByText(/ProjectKey/).first().waitFor();
    await dialog.getByText(header, { exact: true }).first().waitFor();
    await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
    await dialog.waitFor({ state: 'hidden' });
  }
  await edit('add_security_scheme', {
    name, securityScheme: { type: 'apiKey', in: 'header', name: 'X-Project-Key' }
  });
  await key.waitFor();
  await checkHeader('X-Project-Key');
  await edit('update_security_scheme', { name, changes: { name: 'X-Updated-Key' } });
  await editor.getByText(/X-Updated-Key/).first().waitFor();
  await checkHeader('X-Updated-Key');
  await edit('delete_security_scheme', { name });
  await key.waitFor({ state: 'detached' });
  await authorize.waitFor({ state: 'hidden' });
  await operation.waitFor();
});

test('Swagger Editor synchronizes reusable links in an expanded response', async t => {
  const { base, client } = await workspace(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1280 } });
  page.setDefaultTimeout(12000);
  await page.goto(base);
  const operation = page.getByRole('button', { name: 'GET /projects List design projects', exact: true });
  await operation.waitFor();
  const edit = await revisionClient(client);
  const name = 'BrowseProjects';
  const editor = page.locator('.ace_content');
  const key = editor.getByText(/BrowseProjects/).first();
  const preview = page.locator('.swagger-ui .opblock');
  const link = preview.locator('.operation-link');
  const endpoint = { path: '/projects', method: 'GET' };
  const response = { description: 'Project list' };
  const links = { browse: { $ref: '#/components/links/BrowseProjects' } };
  await edit('add_link', { name, link: { operationId: 'listProjects', description: 'Browse again' } });
  await key.waitFor();
  await edit('update_endpoint', { ...endpoint, changes: {
    responses: { '200': { ...response, links } }
  } });
  await editor.getByText(/components\/links\/BrowseProjects/).first().waitFor();
  await operation.click();
  await link.getByText('Browse again', { exact: true }).waitFor();
  await link.locator('pre').filter({ hasText: 'listProjects' }).waitFor();
  const operationRef = '#/paths/~1projects/get';
  await edit('update_link', { name, changes: { operationId: null, operationRef, description: 'Reload list' } });
  await editor.getByText(/Reload list/).first().waitFor();
  await link.getByText('Reload list', { exact: true }).waitFor();
  await link.locator('pre').filter({ hasText: operationRef }).waitFor();
  await edit('update_endpoint', { ...endpoint, changes: { responses: { '200': response } } });
  await preview.getByText('No links', { exact: true }).waitFor();
  await edit('delete_link', { name });
  await key.waitFor({ state: 'detached' });
  await editor.getByText(/listProjects/).first().waitFor();
  await preview.getByText('Project list', { exact: true }).waitFor();
});

test('Swagger Editor synchronizes reusable callbacks without a reload', async t => {
  const { base, client } = await workspace(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1280 } });
  page.setDefaultTimeout(12000);
  await page.goto(base);
  const operation = page.getByRole('button', { name: 'GET /projects List design projects', exact: true });
  await operation.waitFor();
  const edit = await revisionClient(client);
  const name = 'ProjectEvents';
  const editor = page.locator('.ace_content');
  const key = editor.getByText(/ProjectEvents/).first();
  const endpoint = { path: '/projects', method: 'GET' };
  const expression = '{$request.query.callbackUrl}';
  const callback = summary => ({
    [expression]: { post: { summary, responses: { '204': { description: 'Accepted' } } } }
  });
  await edit('add_callback', { name, callback: callback('Notify client') });
  await key.waitFor();
  await edit('update_endpoint', { ...endpoint, changes: {
    parameters: [{ name: 'callbackUrl', in: 'query', schema: { type: 'string', format: 'uri' } }],
    callbacks: { onEvent: { $ref: '#/components/callbacks/ProjectEvents' } }
  } });
  await editor.getByText(/components\/callbacks\/ProjectEvents/).first().waitFor();
  await operation.click();
  const tab = page.getByText('Callbacks', { exact: true });
  const panel = page.locator('.callbacks-container');
  await tab.click();
  await panel.getByText('Notify client', { exact: true }).waitFor();
  await edit('update_callback', { name, changes: callback('Send event') });
  await editor.getByText(/Send event/).first().waitFor();
  // Swagger can return to Parameters while rebuilding the operation.
  await tab.click();
  await panel.getByText('Send event', { exact: true }).waitFor().catch(async error => {
    console.error(await page.locator('.swagger-ui').innerText());
    throw error;
  });
  await page.getByText('Parameters', { exact: true }).first().click();
  await edit('update_endpoint', { ...endpoint, changes: { callbacks: null } });
  await tab.waitFor({ state: 'hidden' });
  await edit('delete_callback', { name });
  await key.waitFor({ state: 'detached' });
  await editor.getByText(/listProjects/).first().waitFor();
  await operation.waitFor();
});

test('structured editor saves a title and a new field visible to MCP', async t => {
  const { base, client, call } = await workspace(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  await page.goto(base);
  const button = name => page.getByRole('button', { name, exact: true });
  await page.getByRole('heading', { name: /Workspace Catalog/ }).waitFor();
  await button('Struttura API').click();
  await page.locator('#filter').fill('title');
  await button('title').click();
  await page.getByLabel('Testo', { exact: true }).fill('Catalogo prodotti');
  await button('Conferma voce').click();
  await page.locator('#filter').fill('');
  await button('info').click();
  await button('Aggiungi voce').click();
  await page.getByLabel('Chiave').fill('description');
  await page.getByLabel('Valore YAML').fill('Descrizione di prova');
  await button('Conferma voce').click();
  await button('Applica all’editor').click();
  await page.getByRole('heading', { name: /Catalogo prodotti/ }).waitFor();
  assert.match(await call('read_openapi'), /Workspace Catalog/);
  await button('Salva openapi.yaml').click();
  await page.getByText('Salvato su disco').waitFor();
  const result = await client.callTool({ name: 'get_entry', arguments: { path: ['info'] } });
  assert.equal(result.structuredContent.value.title, 'Catalogo prodotti');
  assert.equal(result.structuredContent.value.description, 'Descrizione di prova');
});

test('visual forms exchange endpoint and component changes with live MCP', { timeout: 90000 }, async t => {
  const { base, client, call } = await workspace(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  await page.goto(base);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const field = name => page.getByLabel(name, { exact: true });
  const save = async () => {
    await click('Applica all’editor');
    await page.locator('#forms').waitFor({ state: 'hidden' });
    await click('Salva openapi.yaml');
    await page.getByText('Salvato su disco').waitFor();
  };
  const category = name => page.locator('#category').selectOption(name);
  await page.getByRole('heading', { name: /Workspace Catalog/ }).waitFor();
  await click('Moduli API');
  await category('responses');
  await field('Nome componente').fill('Created');
  await field('Valore description').fill('Project created');
  await click('Conferma voce');
  await category('paths');
  await field('Metodo').selectOption('post');
  await field('Percorso').fill('/projects');
  await field('Riepilogo endpoint').fill('Create project');
  await field('Tipo di 200').selectOption('ref');
  await field('Valore 200').selectOption('#/components/responses/Created');
  await click('Conferma voce');
  await save();
  assert.match(await call('list_operations'), /POST/);
  assert.match(await call('read_openapi'), /Project created/);
  const edit = await revisionClient(client);
  await edit('update_response', { name: 'Created', changes: { description: 'From MCP' } });
  await page.getByText('Aggiornato da disco').waitFor();
  await click('Moduli API');
  await category('responses');
  await click('Created');
  assert.equal(await field('Valore description').inputValue(), 'From MCP');
  await field('Valore description').fill('From GUI');
  await click('Conferma voce');
  await category('paths');
  await click('POST /projects');
  await field('Riepilogo endpoint').fill('Updated operation');
  await click('Conferma voce');
  await save();
  assert.match(await call('read_openapi'), /From GUI/);
  assert.match(await call('read_openapi'), /Updated operation/);
  page.on('dialog', dialog => dialog.accept());
  await click('Moduli API');
  await category('responses');
  await click('Created');
  await click('Elimina voce');
  await click('Applica all’editor');
  await page.getByText(/Contratto non valido/).waitFor();
  await category('paths');
  await click('POST /projects');
  await click('Elimina voce');
  await save();
  assert.doesNotMatch(await call('read_openapi'), /Created|Updated operation/);
  assert.match(await call('list_operations'), /listProjects/);
});

test('global forms synchronize all five sections with live MCP', { timeout: 90000 }, async t => {
  const { base, client } = await workspace(t);
  const edit = await revisionClient(client);
  await edit('add_security_scheme', {
    name: 'CatalogKey', securityScheme: { type: 'apiKey', in: 'header', name: 'X-Key' }
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  await page.goto(base);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const field = name => page.getByLabel(name, { exact: true });
  const category = name => page.locator('#category').selectOption(name);
  const confirm = () => click('Conferma voce');
  const save = async () => {
    await click('Applica all’editor');
    await page.locator('#forms').waitFor({ state: 'hidden' });
    await click('Salva openapi.yaml');
    await page.getByText('Salvato su disco').waitFor();
  };
  const read = async path => {
    const result = await client.callTool({ name: 'get_entry', arguments: { path } });
    assert.ok(!result.isError, result.content[0].text);
    return result.structuredContent.value;
  };
  await page.getByRole('heading', { name: /Workspace Catalog/ }).waitFor();
  await click('Moduli API');
  await category('info');
  await field('Titolo API').fill('Catalogo globale');
  await field('Versione API').fill('2.0.0');
  await confirm();
  await category('servers');
  await click('+ Aggiungi server');
  await field('URL server').fill('/v1');
  await click('+ Aggiungi server');
  await field('URL server').last().fill('/v2');
  await page.getByRole('button', { name: 'Sposta su' }).last().click();
  await confirm();
  await category('tags');
  await click('+ Aggiungi tag');
  await field('Nome tag').fill('Projects');
  await confirm();
  await category('security');
  await click('+ Aggiungi alternativa');
  await field('CatalogKey').check();
  await confirm();
  await category('externalDocs');
  await field('URL documentazione').fill('https://example.org/docs');
  await confirm();
  await save();
  const root = await read([]);
  assert.equal(root.info.title, 'Catalogo globale');
  assert.equal(root.info.version, '2.0.0');
  assert.deepEqual(root.servers, [{ url: '/v2' }, { url: '/v1' }]);
  assert.deepEqual(root.tags, [{ name: 'Projects' }]);
  assert.deepEqual(root.security, [{ CatalogKey: [] }]);
  assert.equal(root.externalDocs.url, 'https://example.org/docs');
  const remote = await revisionClient(client);
  await remote('edit_entries', { edits: [
    { action: 'replace', path: ['info', 'title'], value: 'Catalogo MCP' },
    { action: 'replace', path: ['tags', 0, 'name'], value: 'Remote' }
  ] });
  await page.getByRole('heading', { name: /Catalogo MCP/ }).waitFor();
  await click('Moduli API');
  await category('info');
  assert.equal(await field('Titolo API').inputValue(), 'Catalogo MCP');
  await category('tags');
  assert.equal(await field('Nome tag').inputValue(), 'Remote');
  await click('Rimuovi tag');
  await confirm();
  await category('externalDocs');
  page.once('dialog', dialog => dialog.accept());
  await click('Elimina voce');
  await save();
  const updated = await read([]);
  assert.deepEqual(updated.tags, []);
  assert.ok(!Object.hasOwn(updated, 'externalDocs'));
  assert.deepEqual(updated.security, root.security);
});

test('endpoint forms round-trip parameters, body, responses and security through MCP', { timeout: 90000 }, async t => {
  const { base, client } = await workspace(t);
  const edit = await revisionClient(client);
  await edit('add_security_scheme', {
    name: 'WriteKey', securityScheme: { type: 'apiKey', in: 'header', name: 'X-Write' }
  });
  await edit('edit_entries', { edits: [{ action: 'add', path: ['security'], value: [{ WriteKey: [] }] }] });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  await page.goto(base);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const field = name => page.getByLabel(name, { exact: true });
  const save = async () => {
    await click('Conferma voce');
    await click('Applica all’editor');
    await page.locator('#forms').waitFor({ state: 'hidden' });
    await click('Salva openapi.yaml');
    await page.getByText('Salvato su disco').waitFor();
  };
  const read = async () => {
    const result = await client.callTool({ name: 'get_entry', arguments: { path: ['paths', '/projects'] } });
    return result.structuredContent.value;
  };
  const previous = await read();
  await page.getByRole('heading', { name: /Workspace Catalog/ }).waitFor();
  await click('Moduli API');
  await field('Metodo').selectOption('post');
  await field('Percorso').fill('/projects');
  await field('Riepilogo endpoint').fill('Create project');
  await click('+ Aggiungi parametro');
  await field('Nome parametro').fill('trace');
  await field('Posizione').selectOption('header');
  await field('Parametro obbligatorio').selectOption('true');
  await field('Tipo di corpo richiesta').selectOption('inline');
  await field('Descrizione corpo').fill('Input');
  await field('Corpo obbligatorio').selectOption('true');
  await field('Codice HTTP').fill('201');
  await field('Descrizione risposta').fill('Created');
  await field('Sicurezza').selectOption('custom');
  await click('+ Aggiungi alternativa');
  await field('WriteKey').check();
  await save();
  const { get, post } = await read();
  assert.deepEqual(get, previous.get);
  assert.deepEqual(post.parameters, [{ name: 'trace', in: 'header', required: true, schema: { type: 'string' } }]);
  assert.equal(post.requestBody.content['application/json'].schema.type, 'object');
  assert.equal(post.requestBody.required, true);
  assert.equal(post.responses['201'].description, 'Created');
  assert.deepEqual(post.security, [{ WriteKey: [] }]);
  const remote = await revisionClient(client);
  await remote('update_endpoint', { path: '/projects', method: 'post', changes: {
    parameters: [{ ...post.parameters[0], name: 'X-Trace' }],
    requestBody: { ...post.requestBody, description: 'From MCP' },
    responses: { '202': { description: 'Accepted' } }, security: []
  } });
  await page.getByText('Aggiornato da disco').waitFor();
  await click('Moduli API');
  await click('POST /projects');
  assert.equal(await field('Nome parametro').inputValue(), 'X-Trace');
  assert.equal(await field('Descrizione corpo').inputValue(), 'From MCP');
  assert.equal(await field('Codice HTTP').inputValue(), '202');
  assert.equal(await field('Sicurezza').inputValue(), 'public');
  await click('Rimuovi parametro');
  await field('Tipo di corpo richiesta').selectOption('none');
  await field('Sicurezza').selectOption('inherit');
  await click('Rimuovi risposta');
  await click('Conferma voce');
  await page.getByText('Aggiungi almeno una risposta.').waitFor();
  await click('+ Aggiungi risposta');
  await field('Codice HTTP').fill('204');
  await field('Descrizione risposta').fill('Done');
  await save();
  const final = await read();
  assert.deepEqual(final.get, previous.get);
  assert.deepEqual(final.post, { summary: 'Create project', responses: { '204': { description: 'Done' } } });
});

test('endpoint examples, headers, links and callbacks round-trip through MCP', { timeout: 90000 }, async t => {
  const { base, client } = await workspace(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
  page.setDefaultTimeout(10000);
  await page.goto(base);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const field = name => page.getByRole('textbox', { name, exact: true });
  const save = async () => {
    await click('Conferma voce');
    await click('Applica all’editor');
    await page.locator('#forms').waitFor({ state: 'hidden' });
    await click('Salva openapi.yaml');
    await page.getByText('Salvato su disco').waitFor();
  };
  const read = async () => {
    const reply = await client.callTool({ name: 'get_entry', arguments: { path: ['paths', '/projects'] } });
    return reply.structuredContent.value;
  };
  const original = await read();
  await page.getByRole('heading', { name: /Workspace Catalog/ }).waitFor();
  await click('Moduli API');
  await click('GET /projects');
  await click('+ Aggiungi esempio');
  await field('Nome esempio').fill('sample');
  await field('Valore value').fill('Atlas');
  await click('+ Aggiungi header');
  await field('Nome header').fill('X-Trace');
  await field('Descrizione header').fill('Trace identifier');
  await click('+ Aggiungi link');
  await field('Nome link').fill('browse');
  await page.getByLabel('Operazione collegata', { exact: true }).fill('listProjects');
  await click('+ Aggiungi callback');
  await field('Nome callback').fill('onEvent');
  await field('Riepilogo callback').fill('Notify');
  await save();
  const op = (await read()).get;
  const response = op.responses['200'];
  const expr = '{$request.query.callbackUrl}';
  assert.equal(response.content['application/json'].examples.sample.value, 'Atlas');
  assert.equal(response.headers['X-Trace'].description, 'Trace identifier');
  assert.equal(response.links.browse.operationId, 'listProjects');
  assert.equal(op.callbacks.onEvent[expr].post.summary, 'Notify');
  const edit = await revisionClient(client);
  const root = ['paths', '/projects', 'get'];
  const prefix = [...root, 'responses', '200'];
  await edit('edit_entries', { edits: [
    { action: 'replace', path: [...prefix, 'content', 'application/json', 'examples', 'sample', 'value'], value: 'Orion' },
    { action: 'replace', path: [...prefix, 'headers', 'X-Trace', 'description'], value: 'Remote trace' },
    { action: 'add', path: [...prefix, 'links', 'browse', 'description'], value: 'Remote link' },
    { action: 'replace', path: [...root, 'callbacks', 'onEvent', expr, 'post', 'summary'], value: 'Remote event' }
  ] });
  await page.getByText('Aggiornato da disco').waitFor();
  await click('Moduli API');
  await click('GET /projects');
  assert.equal(await field('Valore value').inputValue(), 'Orion');
  assert.equal(await field('Descrizione header').inputValue(), 'Remote trace');
  assert.equal(await field('Descrizione link').inputValue(), 'Remote link');
  assert.equal(await field('Riepilogo callback').inputValue(), 'Remote event');
  for (const kind of ['esempio', 'header', 'link', 'callback']) await click('Rimuovi ' + kind);
  await save();
  assert.deepEqual(await read(), original);
});

test('endpoint metadata, tags, servers and docs round-trip without changing global or sibling settings', { timeout: 90000 }, async t => {
  const { base, client } = await workspace(t);
  const edit = await revisionClient(client);
  const globals = {
    tags: [{ name: 'Catalog' }], servers: [{ url: '/global' }],
    externalDocs: { url: 'https://example.org/global' }
  };
  await edit('edit_entries', { edits: [
    ...Object.entries(globals).map(([key, value]) => ({ action: 'add', path: [key], value })),
    { action: 'add', path: ['paths', '/projects', 'servers'], value: [{ url: '/shared' }] },
    { action: 'add', path: ['paths', '/projects', 'post'], value: {
      operationId: 'createProject', responses: { '201': { description: 'Created' } }
    } }
  ] });
  const read = async () => {
    const reply = await client.callTool({ name: 'get_entry', arguments: { path: [] } });
    return reply.structuredContent.value;
  };
  const original = await read();
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  await page.goto(base);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const field = name => page.getByLabel(name, { exact: true });
  const open = async () => {
    await click('Moduli API');
    await click('GET /projects');
  };
  const save = async () => {
    await click('Conferma voce');
    await click('Applica all’editor');
    await page.locator('#forms').waitFor({ state: 'hidden' });
    await click('Salva openapi.yaml');
    await page.getByText('Salvato su disco').waitFor();
  };
  await page.getByRole('heading', { name: /Workspace Catalog/ }).waitFor();
  await open();
  await field('ID operazione').fill('createProject');
  await click('Conferma voce');
  await page.getByText(/ID operazione già usato/).waitFor();
  await field('ID operazione').fill('browseProjects');
  await field('Riepilogo endpoint').fill('Browse');
  await field('Descrizione endpoint').fill('First line\nSecond line');
  await field('Deprecato').selectOption('true');
  await click('+ Aggiungi tag');
  await field('Tag endpoint').fill('Catalog');
  await click('+ Aggiungi tag');
  await field('Tag endpoint').last().fill('Catalog');
  await click('Conferma voce');
  await page.getByText(/nomi dei tag devono essere univoci/).waitFor();
  await field('Tag endpoint').last().fill('Local');
  await field('Server endpoint').selectOption('local');
  await click('+ Aggiungi server');
  await field('URL server').fill('/local');
  await field('Documentazione endpoint').selectOption('local');
  await field('URL documentazione').fill('https://example.org/local');
  await save();
  const saved = await read();
  assert.deepEqual(saved.paths['/projects'].get, {
    ...original.paths['/projects'].get, operationId: 'browseProjects', summary: 'Browse',
    description: 'First line\nSecond line', deprecated: true, tags: ['Catalog', 'Local'],
    servers: [{ url: '/local' }], externalDocs: { url: 'https://example.org/local' }
  });
  const remote = await revisionClient(client);
  await remote('update_endpoint', { path: '/projects', method: 'get', changes: {
    summary: 'Remote summary', tags: ['Remote'], servers: [{ url: '/remote' }],
    externalDocs: { url: 'https://example.org/remote' }, deprecated: false
  } });
  await page.getByText('Aggiornato da disco').waitFor();
  await open();
  assert.equal(await field('Riepilogo endpoint').inputValue(), 'Remote summary');
  assert.equal(await field('Deprecato').inputValue(), 'false');
  assert.equal(await field('Tag endpoint').inputValue(), 'Remote');
  assert.equal(await field('URL server').inputValue(), '/remote');
  assert.equal(await field('URL documentazione').inputValue(), 'https://example.org/remote');
  await field('ID operazione').fill('listProjects');
  await field('Riepilogo endpoint').fill(original.paths['/projects'].get.summary);
  await field('Descrizione endpoint').fill('');
  await field('Deprecato').selectOption({ value: '' });
  await click('Rimuovi tag');
  await field('Server endpoint').selectOption('off');
  await field('Documentazione endpoint').selectOption('off');
  await save();
  assert.deepEqual(await read(), original);
});

test('shared path forms synchronize with MCP while preserving method overrides', { timeout: 90000 }, async t => {
  const { base, client } = await workspace(t);
  const edit = await revisionClient(client);
  await edit('add_parameter', { name: 'Limit', parameter: { name: 'limit', in: 'query', schema: { type: 'integer' } } });
  await edit('add_endpoint', { path: '/projects', method: 'POST', operation: {
    servers: [{ url: '/private' }], parameters: [{ name: 'trace', in: 'header', schema: { type: 'integer' } }],
    responses: { '201': { description: 'Created' } }
  } });
  await edit('edit_entries', { edits: [{ action: 'add', path: ['servers'], value: [{ url: '/global' }] }] });
  const read = async () => {
    const result = await client.callTool({ name: 'get_entry', arguments: { path: [] } });
    return result.structuredContent.value;
  };
  const initial = await read();
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  await page.goto(base);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const field = name => page.getByLabel(name, { exact: true });
  const open = async () => {
    await click('Moduli API');
    await field('Categoria').selectOption('sharedPaths');
    await click('/projects');
  };
  const save = async () => {
    await click('Applica all’editor');
    await page.locator('#forms').waitFor({ state: 'hidden' });
    await click('Salva openapi.yaml');
    await page.getByText('Salvato su disco').waitFor();
  };
  await page.getByRole('heading', { name: /Workspace Catalog/ }).waitFor();
  await open();
  await field('Riepilogo percorso').fill('Projects');
  await field('Descrizione percorso').fill('Shared\nsettings');
  await field('Server percorso').selectOption('local');
  await click('+ Aggiungi server');
  await field('URL server').fill('/v1');
  await click('+ Aggiungi server');
  await field('URL server').last().fill('/v2');
  await page.getByRole('button', { name: 'Sposta su' }).last().click();
  await click('+ Aggiungi parametro');
  await field('Nome parametro').fill('trace');
  await field('Posizione').selectOption('header');
  await click('+ Aggiungi parametro');
  await field('Tipo di parametro').last().selectOption('ref');
  await field('Valore parametro').last().selectOption('#/components/parameters/Limit');
  await click('Conferma voce');
  await save();
  const saved = await read();
  assert.deepEqual(saved.paths['/projects'], {
    ...initial.paths['/projects'], summary: 'Projects', description: 'Shared\nsettings',
    servers: [{ url: '/v2' }, { url: '/v1' }],
    parameters: [{ name: 'trace', in: 'header', schema: { type: 'string' } }, { $ref: '#/components/parameters/Limit' }]
  });
  const remote = await revisionClient(client);
  const prefix = ['paths', '/projects'];
  await remote('edit_entries', { edits: [
    { action: 'replace', path: [...prefix, 'summary'], value: 'Remote' },
    { action: 'replace', path: [...prefix, 'servers', 0, 'url'], value: '/remote' },
    { action: 'replace', path: [...prefix, 'parameters', 0, 'name'], value: 'X-Remote' }
  ] });
  await page.getByText('Aggiornato da disco').waitFor();
  await open();
  assert.equal(await field('Riepilogo percorso').inputValue(), 'Remote');
  assert.equal(await field('URL server').first().inputValue(), '/remote');
  assert.equal(await field('Nome parametro').first().inputValue(), 'X-Remote');
  page.once('dialog', dialog => dialog.accept());
  await click('Rimuovi impostazioni condivise');
  await save();
  assert.deepEqual(await read(), initial);
});

test('path references synchronize with MCP and can be detached', { timeout: 90000 }, async t => {
  const { base, client, call } = await workspace(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  await page.goto(base);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const field = name => page.getByLabel(name, { exact: true });
  const open = async () => {
    await click('Moduli API');
    await field('Categoria').selectOption('sharedPaths');
  };
  const save = async () => {
    await click('Applica all’editor');
    await page.locator('#forms').waitFor({ state: 'hidden' });
    await click('Salva openapi.yaml');
    await page.getByText('Salvato su disco').waitFor();
  };
  const paths = async () => (await client.callTool({ name: 'get_entry', arguments: { path: ['paths'] } })).structuredContent.value;
  await page.getByRole('heading', { name: /Workspace Catalog/ }).waitFor();
  await open();
  await field('Percorso').fill('/alias');
  await field('Riferimento percorso').fill('#/paths/~1projects');
  await click('Conferma voce');
  await field('Riepilogo percorso').fill('Shared title');
  await click('Conferma voce');
  await save();
  assert.equal((await paths())['/projects'].summary, 'Shared title');
  assert.deepEqual((await paths())['/alias'], { $ref: '#/paths/~1projects' });
  assert.ok(JSON.parse(await call('list_operations')).some(op => op.path === '/alias' && op.method === 'GET'));
  const edit = await revisionClient(client);
  await edit('update_endpoint', { path: '/alias', method: 'GET', changes: { summary: 'Remote edit' } });
  await page.getByText('Aggiornato da disco').waitFor();
  await click('Moduli API');
  await click('GET /alias');
  assert.equal(await field('Riepilogo endpoint').inputValue(), 'Remote edit');
  await field('Riepilogo endpoint').fill('Via alias');
  await click('Conferma voce');
  await save();
  assert.equal((await paths())['/projects'].get.summary, 'Via alias');
  await open();
  await click('/alias');
  await click('Crea copia indipendente');
  await field('Riepilogo percorso').fill('Local title');
  await click('Conferma voce');
  await save();
  const result = await paths();
  assert.equal(result['/alias'].summary, 'Local title');
  assert.equal(result['/projects'].summary, 'Shared title');
  assert.equal(result['/alias'].get.operationId, 'listProjectsCopy1');
});

test('reusable path items synchronize with MCP in OpenAPI 3.1', { timeout: 90000 }, async t => {
  const { base, client, call } = await workspace(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  page.on('dialog', dialog => dialog.accept());
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const field = name => page.getByLabel(name, { exact: true });
  const open = async () => {
    await click('Moduli API');
    await field('Categoria').selectOption('pathItems');
  };
  const save = async () => {
    await click('Applica all’editor');
    await page.locator('#forms').waitFor({ state: 'hidden' });
    await click('Salva openapi.yaml');
    await page.getByText('Salvato su disco').waitFor();
  };
  const path = ['components', 'pathItems', 'Catalog'];
  const read = async () => (await client.callTool({ name: 'get_entry', arguments: { path } })).structuredContent.value;
  await page.goto(base);
  await click('Moduli API');
  assert.equal(await page.locator('#category option[value="pathItems"]').count(), 0);
  await page.keyboard.press('Escape');
  const upgrade = await revisionClient(client);
  await upgrade('save_openapi', { yaml: (await call('read_openapi')).replace('3.0.3', '3.1.0') });
  await page.getByText('Aggiornato da disco').waitFor();
  await open();
  await field('Nome componente').fill('Catalog');
  await field('Riepilogo percorso').fill('Shared catalog');
  await click('Aggiungi metodo');
  await field('Riepilogo endpoint').fill('Read catalog');
  await click('Conferma voce');
  await field('Categoria').selectOption('sharedPaths');
  await field('Percorso').fill('/catalog');
  await field('Riferimento percorso').fill('#/components/pathItems/Catalog');
  await click('Conferma voce');
  await save();
  assert.equal((await read()).get.summary, 'Read catalog');
  const edit = await revisionClient(client);
  await edit('update_endpoint', { path: '/catalog', method: 'GET', changes: { summary: 'Remote catalog' } });
  await page.getByText('Aggiornato da disco').waitFor();
  await open();
  await click('Catalog');
  await click('Elimina voce');
  await page.getByText('Prima scollega i percorsi /catalog').waitFor();
  await page.locator('#fields summary').filter({ hasText: /^GET$/ }).click();
  assert.equal(await field('Riepilogo endpoint').inputValue(), 'Remote catalog');
  await field('Riepilogo percorso').fill('Updated catalog');
  await click('Conferma voce');
  await save();
  assert.equal((await read()).summary, 'Updated catalog');
  assert.equal((await read()).get.summary, 'Remote catalog');
  await open();
  await field('Categoria').selectOption('sharedPaths');
  await click('/catalog');
  await click('Crea copia indipendente');
  await field('Categoria').selectOption('pathItems');
  await click('Catalog');
  await click('Elimina voce');
  await save();
  assert.doesNotMatch(await call('read_openapi'), /pathItems:/);
  assert.ok(JSON.parse(await call('list_operations')).some(op => op.path === '/catalog'));
});

test('create, publish and switch independent drafts with live MCP edits', async t => {
  const { base, client, call } = await workspace(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  await page.goto(base);
  await click('Nuova API');
  const apiFile = 'orders.yaml';
  await page.getByLabel('Nome file').fill(apiFile);
  await click('Crea bozza');
  await page.waitForURL(base + '/?api=orders.yaml');
  await click('Pubblicazione');
  await click('Pubblica versione');
  const url = await page.getByRole('link', { name: /Versione 1/ }).getAttribute('href');
  const first = await (await fetch(base + url)).text();
  assert.match(first, /title: orders/);
  await click('Torna alla definizione');
  const read = await client.callTool({ name: 'read_openapi', arguments: { apiFile } });
  const result = await client.callTool({ name: 'edit_entries', arguments: {
    apiFile, revision: read.structuredContent.revision,
    edits: [{ action: 'replace', path: ['info', 'title'], value: 'Orders updated' }]
  } });
  assert.ok(!result.isError);
  await page.getByText('Aggiornato da disco').waitFor();
  await click('Pubblicazione');
  await click('Pubblica versione');
  const second = await page.getByRole('link', { name: /Versione 2/ }).getAttribute('href');
  assert.match(await (await fetch(base + second)).text(), /Orders updated/);
  assert.equal(await (await fetch(base + url)).text(), first);
  await click('Torna alla definizione');
  await page.getByLabel('API selezionata').selectOption('openapi.yaml');
  await page.waitForURL(base + '/?api=openapi.yaml');
  assert.match(await call('read_openapi'), /Workspace Catalog/);
  await click('Pubblicazione');
  await page.getByText('Nessuna versione pubblicata.').waitFor();
});

test('MCP catalog and publications synchronize with the open GUI', async t => {
  const { base, client, call } = await workspace(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  const apiFile = 'live.yml';
  const invoke = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: { apiFile, ...args } });
    assert.ok(!result.isError, result.content[0].text);
    return result;
  };
  const click = name => page.getByRole('button', { name, exact: true }).click();
  await page.goto(base);
  const selector = page.getByLabel('API selezionata');
  await selector.locator('option[value="openapi.yaml"]').waitFor({ state: 'attached' });
  await invoke('create_api', { apiFile: 'extra.yaml' });
  const yaml = (await call('read_openapi')).replace('Workspace Catalog', 'Live orders');
  const imported = await invoke('import_api', { yaml });
  await selector.locator('option[value="extra.yaml"]').waitFor({ state: 'attached' });
  assert.equal(await selector.inputValue(), 'openapi.yaml');
  await selector.selectOption(apiFile);
  await page.getByRole('heading', { name: /Live orders/ }).waitFor();
  await click('Pubblicazione');
  await page.getByText('Nessuna versione pubblicata.').waitFor();
  await invoke('publish_api', imported.structuredContent);
  const link = page.getByRole('link', { name: /Versione 1/ });
  assert.equal(await (await fetch(base + await link.getAttribute('href'))).text(), yaml);
  await click('Torna alla definizione');
  await invoke('save_openapi', { ...imported.structuredContent, yaml: yaml.replace('Live orders', 'Updated orders') });
  await page.getByText('Aggiornato da disco').waitFor();
  await click('Pubblicazione');
  await click('Pubblica versione');
  await page.getByRole('link', { name: /Versione 2/ }).waitFor();
  assert.match((await invoke('read_version', { version: 2 })).content[0].text, /Updated orders/);
  assert.equal((await invoke('read_version', { version: 1 })).content[0].text, yaml);
});

test('3.1 preview, typed schema controls, release review and live MCP stay in sync', { timeout: 90000 }, async t => {
  const { base, client } = await workspace(t);
  const apiFile = 'sample31.yaml';
  const invoke = async (name, args = {}) => {
    const response = await client.callTool({ name, arguments: { apiFile, ...args } });
    assert.ok(!response.isError, response.content[0].text);
    return response;
  };
  const doc = {
    openapi: '3.1.0', info: { title: 'Workflow', version: '1', summary: 'Overview' },
    paths: { '/state': { get: { summary: 'State', responses: {
      200: { description: 'OK', content: { 'application/json': {
        schema: { $ref: '#/components/schemas/Result' },
        examples: { mismatch: { value: { status: 'pending' } } }
      } } }
    } } } },
    components: { schemas: { Result: { type: 'object', properties: {
      status: { type: ['string','null'], const: 'ready', examples: ['ready'], pattern: '^r' }
    }, 'x-examples': { sample: { status: 'ready' } }, 'x-owner': 'Team' } } }
  };
  const created = await invoke('import_api', { yaml: JSON.stringify(doc) });
  await invoke('publish_api', created.structuredContent);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const field = name => page.getByLabel(name, { exact: true });
  await page.goto(base + '/?api=' + apiFile);
  await page.getByText('OpenAPI 3.1.0 · Documento valido').waitFor();
  await page.locator('#preview31 .opblock').waitFor();
  assert.equal(await page.locator('.errors-wrapper').count(), 0);
  await click('Moduli API');
  await field('Categoria').selectOption('info');
  await field('Riepilogo API').fill('Edited summary');
  await click('Conferma voce');
  await field('Categoria').selectOption('schemas');
  await page.locator('#records').getByText('Result', { exact: true }).click();
  await page.locator('summary').filter({ hasText: /^status$/ }).first().click();
  const prop = page.locator('#fields details.field').filter({ has: field('Nome proprietà') }).first();
  await prop.getByText('Vincoli e riferimento', { exact: true }).click();
  await prop.getByLabel('Espressione regolare').fill('^ready$');
  await click('Conferma voce');
  await click('Applica all’editor');
  await click('Salva ' + apiFile);
  await page.getByText('Salvato su disco').waitFor();
  const saved = await invoke('read_openapi');
  doc.info.summary = 'Edited summary';
  doc.components.schemas.Result.properties.status.pattern = '^ready$';
  const { parse } = await import('yaml');
  assert.deepEqual(parse(saved.content[0].text), doc);
  await click('Pubblicazione');
  await page.locator('#report').filter({ hasText: /3 esempi verificati/ }).waitFor();
  assert.match(await page.locator('#report').textContent(), /1 potenzialmente incompatibili/);
  const url = await page.getByRole('link', { name: /Documentazione/ }).getAttribute('href');
  await click('Torna alla definizione');
  await invoke('update_endpoint', { revision: saved.structuredContent.revision,
    path: '/state', method: 'get', changes: { summary: 'Remote summary' } });
  await page.locator('#preview31 .opblock').filter({ hasText: 'Remote summary' }).waitFor();
  await page.goto(base + url);
  await page.locator('.opblock').filter({ hasText: 'State' }).waitFor();
  assert.doesNotMatch(await page.locator('#documentation').innerText(), /Remote summary/);
  assert.equal(await page.locator('.try-out').count(), 0);
});

test('File > Import file switches from 3.0 to 3.1 before saving the active draft', async t => {
  const { base, call, client } = await workspace(t);
  const original = await call('read_openapi');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  await page.goto(base);
  await page.locator('#save:enabled').waitFor();
  const imported = `openapi: 3.1.0
info:
  title: Imported catalog
  version: '1'
  summary: Live preview
paths:
  /catalog:
    get:
      summary: Read catalog
      responses:
        '200':
          description: OK
components:
  schemas:
    State:
      type: string
      const: ready
      examples: [ready]
`;
  await page.getByText(/^File/).click();
  const picker = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Import file', exact: true }).click();
  await (await picker).setFiles({ name: 'catalog.yaml', mimeType: 'text/yaml', buffer: Buffer.from(imported) });
  await page.getByText('OpenAPI 3.1.0 · Documento valido').waitFor();
  await page.locator('#preview31 .opblock').filter({ hasText: 'Read catalog' }).waitFor();
  assert.equal(await page.locator('.errors-wrapper').count(), 0);
  assert.equal(await call('read_openapi'), original);
  await page.locator('#visual').click();
  await page.locator('#records').getByText('GET /catalog', { exact: true }).waitFor();
  await page.locator('#closeForms').click();
  await page.locator('#save').click();
  await page.getByText('Salvato su disco').waitFor();
  assert.equal(await call('read_openapi'), imported);
  await page.locator('#menu31').getByText('File', { exact: true }).waitFor();
  const edit = await revisionClient(client);
  await edit('update_endpoint', { path: '/catalog', method: 'get', changes: { summary: 'Updated via MCP' } });
  await page.locator('#preview31 .opblock').filter({ hasText: 'Updated via MCP' }).waitFor();
});

test('OpenAPI 3.1 keeps Swagger Editor menus, draft downloads and Insert actions', async t => {
  const { base, client, call } = await workspace(t);
  const apiFile = 'menus.yaml';
  const yaml = (await call('read_openapi')).replace('3.0.3', '3.1.0');
  await client.callTool({ name: 'import_api', arguments: { apiFile, yaml } });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  await page.goto(base + '/?api=' + apiFile);
  const menu = page.locator('#menu31');
  const click = label => menu.getByText(label, { exact: true }).click();
  const download = async label => {
    await click('File');
    const pending = page.waitForEvent('download');
    await click(label);
    return readFile(await (await pending).path(), 'utf8');
  };
  await menu.getByText('Edit', { exact: true }).waitFor();
  await menu.getByText('About', { exact: true }).waitFor();
  assert.equal(await download('Save as YAML'), yaml);
  await click('File');
  const pending = page.waitForEvent('filechooser');
  await click('Import file');
  const imported = yaml.replace('Workspace Catalog', 'Imported draft');
  await (await pending).setFiles({ name: 'draft.yaml', mimeType: 'text/yaml', buffer: Buffer.from(imported) });
  await page.locator('#preview31').filter({ hasText: 'Imported draft' }).waitFor();
  await click('Insert');
  await click('Add Path Item');
  await menu.locator('input').first().fill('/extra');
  await menu.getByRole('button', { name: 'Add Path', exact: true }).click();
  const result = JSON.parse(await download('Convert and save as JSON'));
  assert.equal(result.info.title, 'Imported draft');
  assert.ok(result.paths['/extra']);
  assert.ok(result.paths['/projects']);
  assert.equal(result.openapi, '3.1.0');
  const read = () => client.callTool({ name: 'read_openapi', arguments: { apiFile } });
  assert.equal((await read()).content[0].text, yaml);
  await page.locator('#save').click();
  await page.getByText('Salvato su disco').waitFor();
  assert.match((await read()).content[0].text, /\/extra/);
});

test('namespaces isolate identical filenames across the GUI, MCP and releases', async t => {
  const { base, client } = await workspace(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  const apiFile = 'Provisioning/orders.yaml';
  const invoke = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, result.content[0].text);
    return result;
  };
  await page.goto(base);
  await page.click('#newApi');
  await page.fill('#destination', 'Provisioning');
  await page.fill('#filename', 'orders.yaml');
  await page.click('#createDraft');
  await page.waitForURL(/Provisioning%2Forders.yaml/);
  await page.waitForSelector('#save:enabled');
  assert.equal(await page.inputValue('#namespace'), 'Provisioning');
  const read = await invoke('read_openapi', { apiFile });
  const published = await invoke('publish_api', { apiFile, revision: read.structuredContent.revision });
  const path = new URL(published.structuredContent.url).pathname;
  assert.equal(await (await fetch(base + path)).text(), read.content[0].text);
  const other = 'Ecommerce/orders.yaml';
  await invoke('create_api', { apiFile: other, title: 'Shop' });
  await page.selectOption('#namespace', 'Ecommerce');
  await page.waitForURL(/Ecommerce%2Forders.yaml/);
  await page.waitForSelector('#save:enabled');
  assert.equal(await page.inputValue('#apiFile'), other);
  assert.deepEqual((await invoke('list_versions', { apiFile: other })).structuredContent.versions, []);
  await page.selectOption('#namespace', '');
  await page.waitForURL(/api=openapi.yaml/);
});

test('manage empty namespaces and follow the active draft across GUI and MCP moves', async t => {
  const { base, client, call } = await workspace(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  await page.goto(base);
  await page.waitForSelector('#apiFile option', { state: 'attached' });
  await page.click('#manageSpaces');
  await page.fill('#spaceName', 'Ops');
  await page.fill('#spaceDescription', 'First');
  await page.click('#addSpace');
  await page.waitForSelector('#describeSpace:visible');
  await page.fill('#spaceDescription', 'Updated');
  await page.click('#describeSpace');
  await page.waitForSelector('#describeSpace:enabled');
  assert.equal(JSON.parse(await call('list_namespaces')).namespaces[0].description, 'Updated');
  await page.fill('#spaceName', 'Ops2');
  await page.click('#renameSpace');
  await page.selectOption('#moveTarget', 'Ops2');
  await page.click('#moveApi');
  await page.waitForURL(/Ops2%2Fopenapi.yaml/);
  assert.ok(await page.isDisabled('#removeSpace'));
  await page.getByRole('button', { name: 'Chiudi', exact: true }).click();
  await page.locator('.ace_content').click();
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText((await call('read_openapi')).replace('Workspace Catalog', 'Pending draft'));
  await page.getByRole('heading', { name: /Pending draft/ }).waitFor();
  const result = await client.callTool({ name: 'move_api', arguments: { apiFile: 'Ops2/openapi.yaml', destination: '' } });
  assert.ok(!result.isError);
  await page.waitForURL(/api=openapi.yaml/);
  await page.click('#save');
  await page.getByText('Salvato su disco').waitFor();
  assert.match(await call('read_openapi'), /Pending draft/);
  await page.click('#manageSpaces');
  await page.selectOption('#managedSpace', 'Ops2');
  page.once('dialog', dialog => dialog.accept());
  await page.click('#removeSpace');
  await page.waitForSelector('#managedSpace option[value="Ops2"]', { state: 'detached' });
  assert.deepEqual(JSON.parse(await call('list_namespaces')).namespaces, []);
});

test('repository switches layouts and browses multiple files in a namespace', async t => {
  const { base, client } = await workspace(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  await page.goto(base);
  await page.waitForSelector('#apiFile option', { state: 'attached' });
  await page.click('#menuPosition');
  for (const apiFile of ['Ops/a.yaml', 'Ops/b.yml']) {
    await client.callTool({ name: 'create_api', arguments: { apiFile } });
  }
  await page.fill('#fileFilter', 'b.yml');
  await page.getByRole('button', { name: 'b.yml', exact: true }).click();
  await page.waitForURL(/Ops%2Fb.yml/);
  await page.waitForSelector('#fileList [aria-current=page]');
  assert.equal(await page.textContent('#fileList [aria-current=page]'), 'b.yml');
  assert.ok(await page.isVisible('#fileList button[title="Ops/a.yaml"]'));
  const box = await page.locator('#swagger-editor').boundingBox();
  assert.ok(box.x >= 230 && box.width > 600);
  await page.getByRole('button', { name: 'Nuova API in Ops' }).click();
  assert.equal(await page.inputValue('#destination'), 'Ops');
  await page.keyboard.press('Escape');
  await page.click('#fileList button[title="Ops/a.yaml"]');
  await page.waitForURL(/Ops%2Fa.yaml/);
  await page.waitForSelector('#fileList [aria-current=page]');
  await page.click('#menuPosition');
  await page.reload();
  await page.waitForSelector('#apiFile option', { state: 'attached' });
  assert.equal(await page.inputValue('#apiFile'), 'Ops/a.yaml');
  assert.equal(await page.locator('#apiFile option').count(), 2);
  assert.ok(!await page.isVisible('#fileList'));
});

test('web API key login opens the editor and logout revokes the browser session', async t => {
  const { createApp } = await import('./gui.js');
  const { catalog } = await workspace(t);
  const server = createApp(catalog, { WEB_AUTH: 'apikey', WEB_API_KEY: 'test-only' }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise(resolve => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  await page.goto(base);
  await page.getByLabel('API key', { exact: true }).fill('test-only');
  await page.getByRole('button', { name: 'Accedi' }).click();
  await page.getByRole('heading', { name: /Workspace Catalog/ }).waitFor();
  assert.equal((await page.request.get(base + '/apis')).status(), 200);
  const button = name => page.getByRole('button', { name, exact: true });
  await button('Struttura API').click();
  await page.locator('#filter').fill('title');
  await button('title').click();
  await page.getByLabel('Testo', { exact: true }).fill('Authenticated Catalog');
  await button('Conferma voce').click();
  await button('Applica all’editor').click();
  await button('Salva openapi.yaml').click();
  await page.getByText('Salvato su disco').waitFor();
  assert.match(catalog.read('openapi.yaml').yaml, /title: Authenticated Catalog/);
  await page.click('#logout');
  await page.getByLabel('API key', { exact: true }).waitFor();
  assert.equal((await page.request.get(base + '/apis')).status(), 401);
});

test('GUI assigns and revokes namespace access while another user is connected', async t => {
  const { createApp } = await import('./gui.js');
  const { catalog } = await workspace(t);
  await catalog.create('Ops/orders.yaml', catalog.read('openapi.yaml').yaml);
  const server = createApp(catalog, {
    WEB_AUTH: 'basic', WEB_ACCOUNTS: '{"admin":"owner","anna":"reader"}', RBAC_ADMINS: '["web:basic:admin"]'
  }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise(resolve => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const open = async (username, password) => {
    const page = await browser.newPage({ httpCredentials: { username, password } });
    page.setDefaultTimeout(15000);
    await page.goto(base);
    return page;
  };
  const owner = await open('admin','owner');
  await owner.click('#roles');
  await owner.selectOption('#roleSpace', 'Ops');
  await owner.fill('#subject', 'web:basic:anna');
  await owner.click('#roleForm .primary');
  await owner.getByText(/web:basic:anna · Lettore/).waitFor();
  const anna = await open('anna','reader');
  await anna.getByText('web:basic:anna · Lettore').waitFor();
  assert.equal(await anna.inputValue('#apiFile'), 'Ops/orders.yaml');
  assert.equal(await anna.locator('#namespace option').count(), 1);
  await anna.waitForSelector('#readerPreview .swagger-ui');
  assert.ok(!await anna.isVisible('#swagger-editor'));
  await anna.click('#revisionHistory');
  await anna.getByText('YAML integrale · r1').waitFor();
  assert.ok(!await anna.isVisible('#restoreRevision'));
  await anna.click('#closeRevisions');
  assert.ok(!await anna.isVisible('#save'));
  assert.ok(!await anna.isVisible('#roles'));
  await owner.click('#grants button');
  await owner.selectOption('#role', 'editor');
  await owner.click('#roleForm .primary');
  await anna.waitForSelector('#save:visible');
  await anna.click('#publication');
  assert.ok(!await anna.isVisible('#publish'));
  owner.once('dialog', dialog => dialog.accept());
  await owner.getByRole('button', { name: 'Revoca' }).click();
  await anna.getByText('web:basic:anna · Nessun accesso').waitFor();
  assert.equal(await anna.locator('#apiFile option').count(), 0);
});

test('global admin creates users and keys, assigns namespace roles and revokes credentials in the GUI', async t => {
  const { createApp } = await import('./gui.js');
  const { catalog } = await workspace(t);
  await catalog.create('Ops/orders.yaml', catalog.read('openapi.yaml').yaml);
  const server = createApp(catalog, {
    WEB_AUTH: 'managed', WEB_USER: 'admin', WEB_PASSWORD: 'owner', RBAC_ADMINS: '["web:basic:admin"]'
  }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise(resolve => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const open = async (username, password) => {
    const page = await browser.newPage();
    page.setDefaultTimeout(12000);
    await page.goto(base);
    if (username) {
      await page.getByLabel('Utente').fill(username);
      await page.getByLabel('Password').fill(password);
      await page.getByText('Accedi con password').click();
    } else {
      await page.getByLabel('API key', { exact: true }).fill(password);
      await page.getByText('Accedi', { exact: true }).click();
    }
    await page.waitForSelector('#identity:visible');
    return page;
  };
  const page = await open('admin','owner');
  for (const kind of ['user','key']) {
    await page.click('#directory');
    await page.selectOption('#accountType', kind);
    const name = kind === 'user' ? 'anna' : 'pipeline';
    await page.fill('#accountName', name);
    await page.click('#createAccount');
    await page.waitForSelector('#issuedSecret:visible');
    const secret = await page.inputValue('#issuedSecret');
    assert.ok(secret.length > 32);
    await page.click('#assignAccount');
    await page.selectOption('#roleSpace', 'Ops');
    await page.selectOption('#role', 'viewer');
    await page.click('#roleForm .primary');
    await page.locator('#grants li').filter({ hasText: name }).waitFor();
    assert.equal(await page.inputValue('#issuedSecret'), '');
    const viewer = await open(kind === 'user' ? name : '', secret);
    assert.equal(await viewer.inputValue('#apiFile'), 'Ops/orders.yaml');
    assert.ok(!await viewer.isVisible('#directory'));
    await page.locator('#roleForm button[type=button]').click();
    await page.click('#directory');
    await page.selectOption('#accountType', kind);
    await page.waitForSelector('#accountActions:visible');
    assert.equal(await page.inputValue('#issuedSecret'), '');
    page.once('dialog', dialog => dialog.accept());
    await page.click('#removeAccount');
    await page.waitForFunction(() => document.getElementById('accountActions').hidden);
    await viewer.getByLabel('API key', { exact: true }).waitFor();
    await viewer.close();
    await page.locator('#directoryPanel > button').click();
  }
});

test('audit dialog filters GUI and MCP changes by actor, namespace and permanent API', async t => {
  const { base, client } = await workspace(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  await page.goto(base);
  await page.getByRole('heading', { name: /Workspace Catalog/ }).waitFor();
  await page.click('#newApi');
  await page.fill('#destination', 'Ops');
  await page.fill('#filename', 'orders.yaml');
  await page.click('#createDraft');
  await page.waitForURL(/Ops%2Forders.yaml/);
  const apiFile = 'Ops/orders.yaml';
  const invoke = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, result.content[0].text);
    return result;
  };
  const draft = await invoke('read_openapi', { apiFile });
  await invoke('save_openapi', { apiFile, ...draft.structuredContent,
    yaml: draft.content[0].text.replace('orders','Revised title') });
  await page.click('#audit');
  const rows = page.locator('#auditResults tr');
  await rows.filter({ hasText: 'save_openapi' }).waitFor();
  await rows.filter({ hasText: 'create_api' }).waitFor();
  await page.fill('#auditActor', 'stdio:local');
  await page.fill('#auditNamespace', 'Ops');
  await page.fill('#auditApi', apiFile);
  await page.click('#auditFilters button.primary');
  await rows.filter({ hasText: 'create_api' }).waitFor({ state: 'detached' });
  await rows.filter({ hasText: 'save_openapi' }).waitFor();
  assert.equal(await rows.count(), 2);
  assert.match(await rows.first().innerText(), /~ info/);
  await rows.first().getByRole('button').click();
  await rows.filter({ hasText: 'create_api' }).waitFor();
  assert.equal(await page.inputValue('#auditApi'), 'id:' + apiFile);
  await page.fill('#auditActor', 'anonymous');
  await page.click('#auditFilters button.primary');
  await rows.filter({ hasText: 'save_openapi' }).waitFor({ state: 'detached' });
  await rows.filter({ hasText: 'create_api' }).waitFor();
  assert.match(await rows.first().innerText(), /GUI/);
});

test('GUI compares revisions and restores saved YAML in both directions with MCP', async t => {
  const { base, client } = await workspace(t);
  const apiFile = 'openapi.yaml';
  const invoke = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: { apiFile, ...args } });
    assert.ok(!result.isError, result.content[0].text);
    return result;
  };
  const draft = await invoke('read_openapi');
  const original = draft.content[0].text;
  const changed = '# comment\n' + original.replace('Workspace Catalog', 'New title');
  const second = await invoke('save_openapi', { ...draft.structuredContent, yaml: changed });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  await page.goto(base);
  const heading = name => page.getByRole('heading', { name }).waitFor();
  await heading(/New title/);
  await page.click('#revisionHistory');
  await page.waitForSelector('#restoreRevision:enabled');
  assert.match((await page.locator('#revisionContent .added').allTextContents()).join(''), /New title/);
  assert.match(await page.textContent('#revisionSummary'), /info/);
  await page.click('#showRevision');
  await page.getByText('YAML integrale · r1').waitFor();
  assert.equal(await page.textContent('#revisionContent'), original);
  page.once('dialog', dialog => dialog.accept());
  await page.click('#restoreRevision');
  await heading(/Workspace Catalog/);
  const restored = await invoke('read_openapi');
  assert.equal(restored.content[0].text, original);
  const latest = (await invoke('list_revisions')).structuredContent.revisions[0];
  assert.equal(latest.channel, 'GUI');
  assert.equal(latest.restoredFrom, 1);
  await invoke('restore_revision', { number: 2, ...restored.structuredContent });
  await heading(/New title/);
  assert.equal((await invoke('read_openapi')).structuredContent.revision, second.structuredContent.revision);
  await page.locator('.ace_content').click();
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText(changed.replace('New title','Unsaved title'));
  await heading(/Unsaved title/);
  await page.click('#revisionHistory');
  await page.getByText('Salva le modifiche locali prima di ripristinare.').waitFor();
  assert.ok(await page.isDisabled('#restoreRevision'));
  await page.click('#closeRevisions');
  await heading(/Unsaved title/);
});
