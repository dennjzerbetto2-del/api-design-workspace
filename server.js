import { z } from 'zod';
import { revision, saveContract } from './contract.js';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import SwaggerParser from '@apidevtools/swagger-parser';
import { readFile } from 'node:fs/promises';

const file = new URL('./openapi.yaml', import.meta.url);
const server = new McpServer({ name: 'api-design-workspace', version: '0.1.0' });

function tool(name, description, run) {
  server.registerTool(name, { description, annotations: { readOnlyHint: true } }, async () => ({
    content: [{ type: 'text', text: await run() }]
  }));
}

server.registerTool('read_openapi', {
  description: 'Read YAML and its revision for save_openapi',
  annotations: { readOnlyHint: true }
}, async () => {
  const text = await readFile(file, 'utf8');
  return {
    content: [{ type: 'text', text }],
    structuredContent: { revision: revision(text).slice(1, -1) }
  };
});

server.registerTool('save_openapi', {
  description: 'Replace openapi.yaml with the complete edited YAML after validation. Read first.',
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  inputSchema: {
    yaml: z.string().describe('Complete updated OpenAPI document'),
    revision: z.string().regex(/^[a-f0-9]{64}$/).describe('Revision from read_openapi')
  }
}, async ({ yaml, revision }) => {
  const tag = await saveContract(fileURLToPath(file), yaml, '"' + revision + '"');
  return {
    content: [{ type: 'text', text: 'Saved openapi.yaml ' + tag }],
    structuredContent: { revision: tag.slice(1, -1) }
  };
});

tool('validate_openapi', 'Validate the saved single-file contract', async () => {
  const api = await SwaggerParser.validate(fileURLToPath(file), { resolve: { external: false } });
  return api.info.title + ' ' + api.info.version + ' OK';
});

tool('list_operations', 'List HTTP methods, paths and operation IDs', async () => {
  const api = await SwaggerParser.parse(fileURLToPath(file));
  const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];
  return JSON.stringify(Object.entries(api.paths).flatMap(([path, item]) =>
    methods.filter(method => item[method]).map(method => ({
      method: method.toUpperCase(), path, operationId: item[method].operationId
    }))
  ));
});

await server.connect(new StdioServerTransport());
