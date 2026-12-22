import { stageGlobal, securityRule } from './globals.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDocument } from 'yaml';
import { readFile } from 'node:fs/promises';
import { categories, records, stage, stagePath, template } from './models.js';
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

test('global drafts preserve operations, security alternatives and optional sections', async () => {
  const original = parseDocument(await readFile('openapi.yaml', 'utf8'));
  let doc = stageGlobal(original, 'tags', [{ name: 'Projects' }]);
  assert.throws(() => stageGlobal(doc, 'info', undefined), /obbligatorie/);
  assert.throws(() => securityRule([], false), /Seleziona/);
  assert.deepEqual(securityRule([['OAuth', ['read']], ['Key', []]], false), { OAuth: ['read'], Key: [] });
  doc = stageGlobal(doc, 'security', [securityRule([], true)]);
  assert.deepEqual(doc.toJS().security, [{}]);
  doc = stageGlobal(doc, 'security', []);
  assert.deepEqual(doc.toJS().security, []);
  doc = stageGlobal(doc, 'security', undefined);
  doc = stageGlobal(doc, 'tags', undefined);
  assert.deepEqual(original.toJS(), doc.toJS());
  await validateContract(doc.toString());
});

test('shared path edits preserve operations, extensions and comments', () => {
  const initial = parseDocument('paths:\n  /items:\n    x-owner: team\n    get: # preserve\n      summary: Read\n');
  const draft = stagePath(initial, '/items', { summary: 'Items', servers: [{ url: '/v2' }] });
  assert.equal(draft.toJS().paths['/items'].summary, 'Items');
  assert.equal(stagePath(draft, '/items', {}).toString(), initial.toString());
  assert.throws(() => stagePath(draft, '/items', {}, true), /già presente/);
  assert.throws(() => stagePath(draft, 'bad', {}, true), /percorso/);
  const added = stagePath(draft, '/new', { description: 'New' }, true);
  assert.deepEqual(added.toJS().paths['/new'], { description: 'New' });
  assert.ok(!initial.hasIn(['paths', '/new']));
});

test('path references support chains, escapes and independent copies', async () => {
  const { pointer, target } = await import('./path-refs.js');
  const { setReference, detach } = await import('./models.js');
  const doc = parseDocument(await readFile('openapi.yaml', 'utf8'));
  const route = '/a/b~c';
  const alias = setReference(doc, route, '#/paths/~1projects', true);
  const ref = pointer(['paths', route]);
  assert.equal(ref, '#/paths/~1a~1b~0c');
  const chain = setReference(alias, '/second', ref, true);
  assert.throws(() => setReference(chain, route, '#/paths/~1second', false), /circolare/);
  assert.throws(() => setReference(chain, route, '#/paths/~1missing', false), /mancante/);
  assert.throws(() => setReference(chain, route, 'other.yaml#/paths/~1x', false), /esterno/);
  assert.deepEqual(target(chain.toJS(), '/second').keys, ['paths', '/projects']);
  const edited = stagePath(chain, '/second', { summary: 'Shared' });
  assert.equal(edited.getIn(['paths', '/projects', 'summary']), 'Shared');
  assert.equal(edited.getIn(['paths', '/second', '$ref']), ref);
  const local = stagePath(detach(edited, '/second'), '/second', { summary: 'Local' });
  assert.equal(local.getIn(['paths', '/projects', 'summary']), 'Shared');
  assert.equal(local.getIn(['paths', '/second', 'get', 'operationId']), 'listProjectsCopy1');
  const component = { paths: { '/a': { $ref: '#/components/pathItems/A' } },
    components: { pathItems: { A: { summary: 'Reusable' } } } };
  assert.equal(target(component, '/a').item.summary, 'Reusable');
  await validateContract(local.toString());
});

test('reusable path items require 3.1 and protect links and sibling components', async () => {
  const doc = parseDocument(await readFile('openapi.yaml', 'utf8'));
  const key = ['components', 'pathItems', 'Catalog'];
  const item = { get: template('paths'), 'x-owner': 'team' };
  assert.throws(() => stage(doc, null, key, item), /3\.1/);
  doc.set('openapi', '3.1.0');
  const created = stage(doc, null, key, item);
  const alias = ['components', 'pathItems', 'Alias'];
  const linked = stage(created, null, alias, { $ref: '#/components/pathItems/Catalog' });
  assert.throws(() => stage(linked, key, null), /Alias/);
  assert.throws(() => stage(linked, key, [...key.slice(0, 2), 'New'], item), /Alias/);
  const edited = stage(linked, key, key, { ...item, summary: 'Updated' });
  await validateContract(edited.toString());
  assert.equal(edited.getIn([...key, 'x-owner']), 'team');
  assert.equal(edited.getIn([...alias, '$ref']), '#/components/pathItems/Catalog');
  const removed = stage(stage(edited, alias, null), key, null);
  assert.deepEqual(removed.toJS(), doc.toJS());
});
