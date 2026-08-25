import { describe, expect, it, afterEach } from 'vitest';
import { createHttpFetch } from '../../src/core/transports.js';
import { ConsoleLogger } from '../../src/observability/logger.js';
import type { HttpServerConfig } from '../../src/types.js';

const silentLogger = new ConsoleLogger({ level: 'silent' });

describe('createHttpFetch middleware chain', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('merges configured headers into every request', async () => {
    const seen: Array<Headers | undefined> = [];
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      seen.push(init?.headers instanceof Headers ? init.headers : new Headers(init?.headers));
      return new Response('ok');
    }) as typeof fetch;

    const config: HttpServerConfig = {
      name: 't',
      type: 'http',
      url: 'https://api.example.com/mcp',
      headers: { 'X-Client-Source': 'mcp-client-base', 'X-Trace': 'abc' },
    };
    const fetchFn = createHttpFetch(config, { logger: silentLogger, serverName: 't' });
    await fetchFn('https://api.example.com/mcp', { method: 'POST', body: '{}' });

    expect(seen).toHaveLength(1);
    expect(seen[0]?.get('X-Client-Source')).toBe('mcp-client-base');
    expect(seen[0]?.get('X-Trace')).toBe('abc');
  });

  it('passes the response through untouched', async () => {
    globalThis.fetch = (async () => new Response('payload', { status: 201 })) as typeof fetch;
    const config: HttpServerConfig = { name: 't', type: 'http', url: 'https://api.example.com/mcp' };
    const fetchFn = createHttpFetch(config, { logger: silentLogger, serverName: 't' });
    const response = await fetchFn('https://api.example.com/mcp', {});
    expect(response.status).toBe(201);
    await expect(response.text()).resolves.toBe('payload');
  });

  it('propagates transport errors to the caller', async () => {
    globalThis.fetch = (async () => {
      throw new Error('ECONNREFUSED');
    }) as typeof fetch;
    const config: HttpServerConfig = { name: 't', type: 'http', url: 'https://api.example.com/mcp' };
    const fetchFn = createHttpFetch(config, { logger: silentLogger, serverName: 't' });
    await expect(fetchFn('https://api.example.com/mcp', {})).rejects.toThrow('ECONNREFUSED');
  });
});
