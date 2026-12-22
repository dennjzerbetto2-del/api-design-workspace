import test from 'node:test';
import assert from 'node:assert/strict';
import { review, compare } from './review.js';

test('3.1 example report follows local references and reports constraints without changing the contract', () => {
  const spec = {
    openapi: '3.1.0', info: { title: 'Demo', version: '1' },
    components: { schemas: {
      Result: { type: 'object', required: ['state'], properties: {
        state: { const: 'ready', examples: ['ready','waiting'] },
        number: { type: ['integer','null'], examples: [1,null] }
      }, 'x-examples': { sample: { state: 'ready' } } }
    } },
    paths: { '/demo': { get: { responses: { 200: { description: 'OK', content: {
      'application/json': { schema: { $ref: '#/components/schemas/Result' },
        examples: { bad: { value: { state: 'waiting' } } } }
    } } } } } }
  };
  const result = review(JSON.stringify(spec));
  assert.equal(result.checked, 6);
  assert.equal(result.warnings.filter(w => w.includes('constant')).length, 2);
  assert.equal(result.edges[0].to, '#/components/schemas/Result');
});

test('comparison flags removed endpoint, narrowed enum and added required fields', () => {
  const changes = compare({ paths: { '/a': { get: {} } }, enum: ['a','b'], description: 'v1' },
    { paths: { '/a': {} }, enum: ['a'], required: ['code'], description: 'v2' });
  assert.equal(changes.filter(c => c.risk).length, 3);
  assert.equal(changes.find(c => c.path.endsWith('description')).risk, false);
});
