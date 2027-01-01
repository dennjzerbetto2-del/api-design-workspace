import { administrators } from './permissions.js';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { rateOptions } from './rate-limit.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { originGuard, mcpAuth } from './auth.js';
import { createServer } from './server.js';
import { openCatalog } from './catalog.js';

export function mcpApp(catalog, env = process.env, resolver) {
  administrators(env);
  const app = express();
  const globalLimiter = rateLimit(rateOptions(env, 'MCP', 'RATE', 600, { keyGenerator: () => 'service' }));
  const authLimiter = rateLimit(rateOptions(env, 'MCP', 'AUTH_FAILURE', 60, {
    skipSuccessfulRequests: true, requestWasSuccessful: (_, res) => res.statusCode !== 401
  }));
  const heavyLimiter = rateLimit(rateOptions(env, 'MCP', 'HEAVY', 240));
  app.use(globalLimiter);
  app.use(originGuard(env.MCP_ORIGIN), authLimiter, mcpAuth(env, resolver, catalog));
  app.post('/mcp', heavyLimiter, express.json({ limit: '7mb' }), async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const server = createServer(catalog, env, req.principal, req.generation);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => server.close());
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  app.all('/mcp', (_, res) => res.set('Allow', 'POST').sendStatus(405));
  return app;
}

if (import.meta.main) {
  mcpApp(await openCatalog()).listen(8081, '127.0.0.1', () => console.log('http://127.0.0.1:8081/mcp'));
}
