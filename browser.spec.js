import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { app } from './gui.js';

test('Swagger Editor previews and exports edits', { timeout: 60000 }, async t => {
  const http = app.listen(0, '127.0.0.1');
  t.after(() => http.close());
  await once(http, 'listening');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  await page.goto('http://127.0.0.1:' + http.address().port);
  await page.getByRole('heading', { name: /Workspace Catalog/ }).waitFor();
  await page.getByRole('button', { name: /GET .*projects List design projects/ }).click();
  await page.locator('.swagger-ui pre').filter({ hasText: 'Inventory' }).first().waitFor();

  const editor = page.locator('.ace_content');
  await editor.click();
  await page.keyboard.press('Control+a');
  const yaml = await readFile('openapi.yaml', 'utf8');
  await page.keyboard.insertText(yaml.replace('Workspace Catalog', 'Catalog QA'));
  await page.getByRole('heading', { name: /Catalog QA/ }).waitFor();
  await page.getByText('File', { exact: true }).click();
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save as YAML' }).click();
  const download = await pending;
  assert.match(await readFile(await download.path(), 'utf8'), /title: Catalog QA/);
});
