import { InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it } from 'vitest';
import { McpSession } from '../../src/core/session.js';
import { ConsoleLogger } from '../../src/observability/logger.js';
import type { StdioServerConfig } from '../../src/types.js';
import { createFixtureServer } from '../fixtures/testServer.js';

const logger = new ConsoleLogger({ level: 'silent' });

function stdioConfig(): StdioServerConfig {
  return { name: 'fixture', type: 'stdio', command: 'noop', args: [] };
}

describe('McpSession (in-memory transport)', () => {
  const cleanup: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanup.length) {
      const fn = cleanup.pop();
      await fn?.().catch(() => undefined);
    }
  });

  async function connectSession(): Promise<McpSession> {
    const session = new McpSession('fixture', stdioConfig(), {
      clientName: 'test-client',
      clientVersion: '1.0.0',
      logger,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createFixtureServer();
    await server.connect(serverTransport);
    await session.connect(clientTransport);
    cleanup.push(async () => {
      await session.close();
      await server.close();
    });
    return session;
  }

  it('completes the initialize handshake and exposes server info', async () => {
    const session = await connectSession();
    expect(session.state).toBe('connected');
    expect(session.serverVersion).toMatchObject({ name: 'fixture', version: '1.0.0' });
    const caps = session.serverCapabilities;
    expect(caps?.tools).toBeDefined();
    expect(caps?.resources).toBeDefined();
    expect(caps?.prompts).toBeDefined();
  });

  it('answers pings when connected and fails when not', async () => {
    const session = await connectSession();
    await session.ping(2_000);
    await session.close();
    await expect(session.ping(1_000)).rejects.toThrow(/not connected/);
  });

  it('emits connected and closed events with expected flag', async () => {
    const events: string[] = [];
    const session = new McpSession('fixture', stdioConfig(), {
      clientName: 'test-client',
      clientVersion: '1.0.0',
      logger,
    });
    session.onEvent((event) =>
      events.push(event.type === 'closed' ? `closed:${event.expected}` : event.type),
    );
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createFixtureServer();
    await server.connect(serverTransport);
    await session.connect(clientTransport);
    await session.close();
    expect(events).toEqual(['connected', 'closed:true']);
  });

  it('reports closed:false on unexpected server shutdown', async () => {
    let sawUnexpectedClose = false;
    const session = new McpSession('fixture', stdioConfig(), {
      clientName: 'test-client',
      clientVersion: '1.0.0',
      logger,
    });
    session.onEvent((event) => {
      if (event.type === 'closed') sawUnexpectedClose = !event.expected;
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createFixtureServer();
    await server.connect(serverTransport);
    await session.connect(clientTransport);
    await server.close();
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    expect(sawUnexpectedClose).toBe(true);
    expect(session.state).toBe('closed');
  });

  it('refuses double connect', async () => {
    const session = await connectSession();
    await expect(session.connect()).rejects.toThrow(/already connected/);
  });

  it('close() is idempotent and safe before connect', async () => {
    const fresh = new McpSession('fixture', stdioConfig(), {
      clientName: 't',
      clientVersion: '0',
      logger,
    });
    await fresh.close();
    await fresh.close();
    expect(fresh.state).toBe('closed');
    const connected = await connectSession();
    await connected.close();
    await connected.close();
    expect(connected.state).toBe('closed');
  });

  it('reports negotiated protocol version after handshake', async () => {
    const session = await connectSession();
    const version = session.negotiatedProtocolVersion;
    expect(version).toEqual(expect.any(String));
    expect(version!.length).toBeGreaterThan(0);
  });
});
