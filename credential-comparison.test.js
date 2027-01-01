import test from 'node:test';
import assert from 'node:assert/strict';
import { equal, mcpAuth } from './auth.js';

test('fixed-size credential comparison preserves exact UTF-16 strings and lengths', () => {
  for (const secret of ['', 'secret', 'a\0b', 'é', 'e\u0301', '\ud800', '\ufffd', '🔑', 'a'.repeat(16384)]) {
    assert.equal(equal(secret, secret), true);
    assert.equal(equal(secret, secret + '\0'), false);
  }
  assert.equal(equal('a', 'a\0'), false);
  assert.equal(equal('\ud800', '\ufffd'), false);
  assert.equal(equal('é', 'e\u0301'), false);
  assert.equal(equal('a'.repeat(16385), 'a'.repeat(16385)), false);
  assert.equal(equal(null, null), false);
  assert.equal(equal(['secret'], 'secret'), false);
});

test('static oversized credentials are rejected during configuration', () => {
  assert.throws(() => mcpAuth({ MCP_AUTH:'apikey', MCP_API_KEY:'a'.repeat(16385) }), /troppo lunghe/);
  assert.throws(() => mcpAuth({ MCP_AUTH:'basic', MCP_USER:'user', MCP_PASSWORD:'a'.repeat(16384) }), /troppo lunghe/);
  assert.throws(() => mcpAuth({ MCP_AUTH:'managed', MCP_API_KEY:'a'.repeat(16385), RBAC_ADMINS:'[]' }), /troppo lunghe/);
  assert.throws(() => mcpAuth({ MCP_AUTH:'basic', MCP_USER:'user', MCP_PASSWORD:'\ud800' }), /Unicode non valide/);
});
