import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDocument } from 'yaml';
import { readFile } from 'node:fs/promises';
import { categories, records, stage, template } from './models.js';
import { validateContract } from './contract.js';

test('visual templates support each component, moves and sibling methods', async () => {
  const original = parseDocument(await readFile('openapi.yaml', 'utf8'));
  let doc = original;
  for (const section of Object.keys(categories)) {
    const path = section === 'paths' ? ['paths', '/projects', 'post'] : ['components', section, 'Sample'];
    const value = template(section, 'listProjects');
    doc = stage(doc, null, path, value);
    assert.throws(() => stage(doc, null, path, value), /esiste/);
    assert.ok(records(doc, section).some(item => item.path.at(-1) === path.at(-1)));
  }
  await validateContract(doc.toString());
  const post = ['paths', '/projects', 'post'];
  const moved = ['paths', '/other', 'put'];
  doc = stage(doc, post, moved, template('paths'));
  assert.ok(doc.hasIn(['paths', '/projects', 'get']));
  doc = stage(doc, moved, null);
  assert.ok(!doc.hasIn(['paths', '/other']));
  for (const section of Object.keys(categories).slice(1)) {
    doc = stage(doc, ['components', section, 'Sample'], null);
  }
  await validateContract(doc.toString());
  assert.deepEqual(doc.toJS().paths, original.toJS().paths);
});
