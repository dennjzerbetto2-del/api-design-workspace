import { mkdtemp, copyFile, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Catalog } from './catalog.js';
import { createApp } from './gui.js';

export async function workspace(t) {
  // Keep the copy under the project so the server resolves its dependencies.
  const dir = await mkdtemp(import.meta.dirname + '/.fixture-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = dir + '/openapi.yaml';
  await copyFile('openapi.yaml', file);
  await copyFile('revisions.js', dir + '/revisions.js');
  await copyFile('audit.js', dir + '/audit.js');
  await copyFile('server.js', dir + '/server.js');
  await copyFile('contract.js', dir + '/contract.js');
  await copyFile('sections.js', dir + '/sections.js');
  await copyFile('path-refs.js', dir + '/path-refs.js');
  await copyFile('catalog.js', dir + '/catalog.js');
  await copyFile('identities.js', dir + '/identities.js');
  await copyFile('permissions.js', dir + '/permissions.js');
  const catalog = new Catalog(dir + '/workspace.sqlite');
  t.after(() => catalog.db.close());
  const http = createApp(catalog).listen(0, '127.0.0.1');
  t.after(() => http.close());
  await once(http, 'listening');
  const base = 'http://127.0.0.1:' + http.address().port;
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [dir + '/server.js']
  }));
  t.after(() => client.close());
  async function call(name) {
    const result = await client.callTool({ name, arguments: {} });
    if (result.isError) throw Error(result.content[0].text);
    return result.content[0].text;
  }
  return { base, catalog, call, client };
}

export async function revisionClient(client) {
  const read = await client.callTool({ name: 'read_openapi' });
  let revision = read.structuredContent.revision;
  return async (name, args) => {
    const result = await client.callTool({ name, arguments: { revision, ...args } });
    if (result.isError) throw Error(result.content[0].text);
    revision = result.structuredContent.revision;
    return revision;
  };
}
