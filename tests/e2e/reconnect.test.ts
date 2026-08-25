import { InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it } from 'vitest';
import { McpClientManager } from '../../src/manager.js';
import { ConsoleLogger } from '../../src/observability/logger.js';
import type { ServerConfig } from '../../src/types.js';
import { createFixtureServer } from '../fixtures/testServer.js';

const logger = new ConsoleLogger({ level: 'silent' });

describe('reconnect behavior', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length) {
      const fn = cleanups.pop();
      await fn?.().catch(() => undefined);
    }
  });

  it('retries with backoff until the transport factory succeeds', async () => {
    let attempts = 0;
    const manager = new McpClientManager({
      clientName: 'test-host',
      clientVersion: '1.0.0',
      logger,
      servers: [
        {
          name: 'flaky',
          type: 'stdio',
          command: 'x',
          reconnect: { enabled: true, maxRetries: 3, initialDelayMs: 10, maxDelayMs: 20 },
        },
      ],
      transportFactory: () => {
        attempts += 1;
        if (attempts < 3) throw new Error('not yet');
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        void createFixtureServer().connect(serverTransport);
        return clientTransport;
      },
    });
    cleanups.push(() => manager.stop());

    const events: string[] = [];
    manager.onEvent((event) => events.push(event.type));
    const summary = await manager.start();
    expect(summary.connected).toEqual(['flaky']);
    expect(attempts).toBe(3);
    expect(events).toContain('sessionReconnecting');
  });

  it('reports failure when retries are exhausted', async () => {
    let attempts = 0;
    const manager = new McpClientManager({
      clientName: 'test-host',
      clientVersion: '1.0.0',
      logger,
      servers: [
        {
          name: 'down',
          type: 'stdio',
          command: 'x',
          reconnect: { enabled: true, maxRetries: 1, initialDelayMs: 5 },
        },
      ],
      transportFactory: () => {
        attempts += 1;
        throw new Error('unreachable');
      },
    });
    const summary = await manager.start();
    expect(summary.connected).toEqual([]);
    expect(summary.failed[0]).toMatchObject({ name: 'down' });
    expect(attempts).toBe(2); // initial + maxRetries=1
    // factory threw before any connection attempt, so the session never left idle
    expect(manager.state('down')).toBe('idle');
  });

  it('auto-reconnects after an unexpected close', async () => {
    const servers: Array<Awaited<ReturnType<typeof createFixtureServer>>> = [];
    let generation = 0;
    const manager = new McpClientManager({
      clientName: 'test-host',
      clientVersion: '1.0.0',
      logger,
      servers: [
        {
          name: 'churn',
          type: 'stdio',
          command: 'x',
          reconnect: { enabled: true, maxRetries: 2, initialDelayMs: 10 },
        },
      ],
      transportFactory: () => {
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        const server = createFixtureServer();
        void server.connect(serverTransport);
        servers.push(server);
        if (generation === 0) {
          // first connection drops shortly after start
          setTimeout(() => {
            void server.close();
            generation = 1;
          }, 50);
        }
        return clientTransport;
      },
    });
    cleanups.push(() => manager.stop());
    cleanups.push(async () => Promise.all(servers.map((s) => s.close().catch(() => undefined))));

    const connectedEvents: number[] = [];
    manager.onEvent((event) => {
      if (event.type === 'sessionConnected') connectedEvents.push(Date.now());
    });
    await manager.start();

    // wait for the drop + scheduled reconnect
    await new Promise<void>((resolve, reject) => {
      const started = Date.now();
      setInterval(() => {
        if (connectedEvents.length >= 2) {
          resolve();
        } else if (Date.now() - started > 5000) {
          reject(new Error('expected a second sessionConnected event'));
        }
      }, 25);
    });
    expect(generation).toBe(1);
    expect(connectedEvents.length).toBeGreaterThanOrEqual(2);
  });

  it('restart() re-establishes a closed server', async () => {
    const manager = new McpClientManager({
      clientName: 'test-host',
      clientVersion: '1.0.0',
      logger,
      servers: [{ name: 'alpha', type: 'stdio', command: 'x' }],
      transportFactory: () => {
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        void createFixtureServer().connect(serverTransport);
        return clientTransport;
      },
    });
    cleanups.push(() => manager.stop());
    await manager.start();
    await manager.getSession('alpha')!.close();
    expect(manager.state('alpha')).toBe('closed');
    await manager.restart('alpha');
    expect(manager.state('alpha')).toBe('connected');
  });
});

// keep ServerConfig import used for typing in future cases
export type { ServerConfig };
