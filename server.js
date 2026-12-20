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

tool('read_openapi', 'Read the saved OpenAPI YAML', () => readFile(file, 'utf8'));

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
