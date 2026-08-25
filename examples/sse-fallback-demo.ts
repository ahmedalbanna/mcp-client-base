import { McpClientManager } from '../src/index.js';
import { ConsoleLogger } from '../src/observability/logger.js';

/**
 * SSE fallback demo — `type: "auto"` tries Streamable HTTP first,
 * then falls back to legacy SSE if the server speaks only SSE.
 *
 * Point it at any SSE-only server to see the fallback in the logs
 * (enable --log-level debug to observe the switch).
 *
 *   npx tsx examples/sse-fallback-demo.ts
 */
async function main(): Promise<void> {
  const url = process.env['MCP_SSE_URL'] ?? 'http://localhost:3001/sse';
  const manager = new McpClientManager({
    clientName: 'sse-demo',
    clientVersion: '1.0.0',
    logger: new ConsoleLogger({ level: 'debug' }),
    servers: [{ name: 'sse-server', type: 'auto', url }],
  });

  const { connected, failed } = await manager.start();
  console.log({ connected, failed: failed.map((f) => f.name) });
  if (connected.length > 0) {
    console.log('Snapshot:', await manager.snapshot().then((s) => s.tools.map((t) => t.qualifiedName)));
  }
  await manager.stop();
}

main().catch((error: Error) => {
  console.error(error);
  process.exit(1);
});
