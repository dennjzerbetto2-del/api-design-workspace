import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { workspace } from './fixture.js';

test('Swagger Editor previews, saves and exports edits', { timeout: 60000 }, async t => {
  const { base, file, call } = await workspace(t);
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
  const saved = await readFile(file, 'utf8');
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
