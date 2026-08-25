import { McpClientManager, resolveAuthConfig } from '../src/index.js';
import type { AuthConfig } from '../src/types.js';
import { ConsoleLogger } from '../src/observability/logger.js';
import { createMiddleware } from '@modelcontextprotocol/client';

/**
 * Machine-auth demo — no browser, no user. Uses client-credentials grant
 * and a custom tracing middleware.
 *
 *   MCP_MACHINE_CLIENT_ID=... MCP_MACHINE_CLIENT_SECRET=... npx tsx examples/machine-auth-demo.ts
 */
async function main(): Promise<void> {
  const auth: AuthConfig = {
    kind: 'oauth-client-credentials',
    clientId: process.env['MCP_MACHINE_CLIENT_ID'] ?? 'demo-client',
    clientSecret: process.env['MCP_MACHINE_CLIENT_SECRET'] ?? 'demo-secret',
  };

  // Example custom middleware: inject a request ID header
  const requestIdMiddleware = createMiddleware(async (next, input, init) => {
    const headers = new Headers(init?.headers);
    headers.set('X-Request-Id', crypto.randomUUID());
    return next(input, { ...init, headers });
  });

  // Resolve to verify config before connecting (also shows programmatic use)
  await resolveAuthConfig(auth);

  const manager = new McpClientManager({
    clientName: 'machine-auth-demo',
    clientVersion: '1.0.0',
    logger: new ConsoleLogger({ level: 'info' }),
    fetchMiddlewares: [requestIdMiddleware],
    tracing: { enabled: true, serviceName: 'machine-auth-demo' },
    servers: [
      {
        name: 'machine',
        type: 'http',
        url: process.env['MCP_MACHINE_URL'] ?? 'http://localhost:3000/mcp',
        auth,
      },
    ],
  });

  const { connected } = await manager.start();
  console.log('Connected:', connected);
  console.log('Tools:', (await manager.registry.listTools()).map((t) => t.qualifiedName));
  await manager.stop();
}

main().catch((error: Error) => {
  console.error(error);
  process.exit(1);
});
