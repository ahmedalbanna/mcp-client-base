import { describe, expect, it } from 'vitest';
import { createHttpFetch } from '../../src/core/transports.js';
import { ConsoleLogger } from '../../src/observability/logger.js';
import type { HttpServerConfig } from '../../src/types.js';
import { createMiddleware } from '@modelcontextprotocol/client';

const silentLogger = new ConsoleLogger({ level: 'silent' });

describe('retry middleware (declarative)', () => {
  it('retries on configured status codes', async () => {
    let calls = 0;
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls < 3) return new Response('err', { status: 503 });
      return new Response('ok', { status: 200 });
    }) as typeof fetch;
    try {
      const config: HttpServerConfig = {
        name: 't',
        type: 'http',
        url: 'https://api.example.com/mcp',
        retry: { maxRetries: 3, initialDelayMs: 1, maxDelayMs: 2, retryOn: [503] },
      };
      const fetchFn = createHttpFetch(config, { logger: silentLogger, serverName: 't' });
      const res = await fetchFn('https://api.example.com/mcp', { method: 'POST' });
      expect(res.status).toBe(200);
      expect(calls).toBe(3);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('merges user-supplied fetch middlewares', async () => {
    const seen: string[] = [];
    const custom = createMiddleware(async (next, input, init) => {
      seen.push('custom');
      return next(input, init);
    });
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response('ok')) as typeof fetch;
    try {
      const config: HttpServerConfig = { name: 't', type: 'http', url: 'https://api.example.com/mcp' };
      const fetchFn = createHttpFetch(config, { logger: silentLogger, serverName: 't' }, [custom]);
      await fetchFn('https://api.example.com/mcp', {});
      expect(seen).toContain('custom');
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe('tracing hook (Noop)', () => {
  it('withSpan runs the function even when tracing disabled', async () => {
    const { NoopTracer } = await import('../../src/types.js');
    const tracer = new NoopTracer();
    const result = await tracer.withSpan('test', { a: 1 }, async () => 42);
    expect(result).toBe(42);
  });

  it('manager tracing wraps callTool when enabled', async () => {
    const { InMemoryTransport } = await import('@modelcontextprotocol/client');
    const { McpClientManager } = await import('../../src/manager.js');
    const { createFixtureServer } = await import('../fixtures/testServer.js');
    const calls: string[] = [];
    const tracer = {
      async withSpan<T>(name: string, _attrs: unknown, fn: () => Promise<T>): Promise<T> {
        calls.push(name);
        return fn();
      },
    };
    const manager = new McpClientManager({
      clientName: 'test',
      clientVersion: '1.0.0',
      logger: silentLogger,
      tracing: { enabled: true, tracer },
      servers: [{ name: 'alpha', type: 'stdio', command: 'x' }],
      transportFactory: () => {
        const [c, s] = InMemoryTransport.createLinkedPair();
        void createFixtureServer().connect(s);
        return c;
      },
    });
    await manager.start();
    await manager.callTool('echo', { message: 'hi' });
    expect(calls).toContain('mcp.callTool');
    await manager.stop();
  });
});
