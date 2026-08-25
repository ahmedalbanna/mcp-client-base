import { McpClientManager } from '../src/index.js';
import { ConsoleLogger } from '../src/observability/logger.js';
import type { Tracer } from '../src/types.js';

/**
 * Minimal console tracer — no @opentelemetry/api needed. Demonstrates the
 * `tracing` hook points (span per session/call + HTTP fetch middleware).
 *
 *   npx tsx examples/tracing-demo.ts
 *
 * For real OTel, pass `tracer: trace.getTracer('my-service')` instead.
 */
const consoleTracer: Tracer = {
  async withSpan<T>(name: string, attrs: Record<string, unknown> | undefined, fn: () => Promise<T>): Promise<T> {
    const start = Date.now();
    console.log(`[trace:open] ${name}`, attrs ?? {});
    try {
      const result = await fn();
      console.log(`[trace:close] ${name} ${Date.now() - start}ms ok`);
      return result;
    } catch (error) {
      console.log(`[trace:close] ${name} ${Date.now() - start}ms error ${(error as Error).message}`);
      throw error;
    }
  },
};

async function main(): Promise<void> {
  const manager = new McpClientManager({
    clientName: 'tracing-demo',
    clientVersion: '1.0.0',
    logger: new ConsoleLogger({ level: 'info' }),
    tracing: { enabled: true, tracer: consoleTracer, serviceName: 'tracing-demo' },
    servers: [{ name: 'demo', type: 'stdio', command: process.execPath, args: ['--import', 'tsx', 'examples/demo-stdio-server.ts'] }],
  });

  await manager.start();
  await manager.callTool('demo/roll-dice', { sides: 6 });
  await manager.health();
  await manager.stop();
}

main().catch((error: Error) => {
  console.error(error);
  process.exit(1);
});
