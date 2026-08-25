import { McpClientManager } from '../src/index.js';
import { ConsoleLogger } from '../src/observability/logger.js';

/**
 * Example: connecting to a remote HTTP MCP server with bearer auth
 * and a declarative retry policy. Run a local server (or mcp-server-base)
 * on http://localhost:3000 first.
 *
 *   npx tsx examples/remote-http-demo.ts
 */
async function main(): Promise<void> {
  const manager = new McpClientManager({
    clientName: 'remote-http-demo',
    clientVersion: '1.0.0',
    logger: new ConsoleLogger({ level: 'info' }),
    servers: [
      {
        name: 'remote',
        type: 'http',
        url: process.env['MCP_DEMO_URL'] ?? 'http://localhost:3000/mcp',
        headers: { 'X-Demo': 'remote-http' },
        auth: process.env['MCP_DEMO_TOKEN']
          ? { kind: 'bearer', token: process.env['MCP_DEMO_TOKEN'] }
          : undefined,
        retry: { maxRetries: 3, initialDelayMs: 300 },
      },
    ],
  });

  const summary = await manager.start();
  console.log('Connected:', summary.connected);

  const tools = await manager.registry.listTools();
  console.log('Tools:', tools.map((t) => t.qualifiedName));

  // Progress callback example
  const { result } = await manager.callTool(tools[0]!.qualifiedName, {}, {
    onprogress: (p) => console.log('progress:', p),
  });
  console.log('Call result error?', result.isError);

  await manager.stop();
}

main().catch((error: Error) => {
  console.error(error);
  process.exit(1);
});
