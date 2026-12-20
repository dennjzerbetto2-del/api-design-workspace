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
