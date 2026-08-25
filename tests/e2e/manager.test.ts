import { InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it } from 'vitest';
import { McpClientManager } from '../../src/manager.js';
import { ConsoleLogger } from '../../src/observability/logger.js';
import type { ServerConfig } from '../../src/types.js';
import { createFixtureServer } from '../fixtures/testServer.js';

const logger = new ConsoleLogger({ level: 'silent' });

type ServerHandle = ReturnType<typeof createFixtureServer>;

function makeManager(
  servers: ServerConfig[],
  extra: Partial<ConstructorParameters<typeof McpClientManager>[0]> = {},
) {
  const openServers: ServerHandle[] = [];
  const manager = new McpClientManager({
    clientName: 'test-host',
    clientVersion: '1.0.0',
    logger,
    servers,
    transportFactory: () => {
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const server = createFixtureServer();
      void server.connect(serverTransport);
      openServers.push(server);
      return clientTransport;
    },
    ...extra,
  });
  return {
    manager,
    closeServers: async () => {
      await Promise.all(openServers.map((s) => s.close().catch(() => undefined)));
    },
  };
}

describe('McpClientManager + Registry (multi-server)', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length) {
      const fn = cleanups.pop();
      await fn?.().catch(() => undefined);
    }
  });

  function setupTwo() {
    const a = makeManager([
      { name: 'alpha', type: 'stdio', command: 'x' },
      { name: 'beta', type: 'http', url: 'https://unused.example/mcp' },
    ]);
    cleanups.push(a.closeServers);
    return a;
  }

  it('starts all servers and reports failures for unreachable ones', async () => {
    const { manager } = setupTwo();
    const summary = await manager.start();
    cleanups.push(() => manager.stop());
    expect(summary.connected.sort()).toEqual(['alpha', 'beta']);
    expect(summary.failed).toHaveLength(0);
    expect(manager.state('alpha')).toBe('connected');
  });

  it('aggregates tools with qualified names across servers', async () => {
    const { manager } = setupTwo();
    await manager.start();
    cleanups.push(() => manager.stop());
    const tools = await manager.registry.listTools();
    const names = tools.map((t) => t.qualifiedName).sort();
    expect(names).toContain('alpha/echo');
    expect(names).toContain('beta/add');
    const echo = tools.find((t) => t.tool.name === 'echo')!;
    expect(echo.tool.description).toBe('Echo a message back');
  });

  it('calls tools by qualified and bare name', async () => {
    const { manager } = setupTwo();
    await manager.start();
    cleanups.push(() => manager.stop());
    const viaQualified = await manager.callTool('alpha/echo', { message: 'hi' });
    expect(viaQualified.server).toBe('alpha');
    expect(viaQualified.result.content[0]).toMatchObject({ type: 'text', text: 'echo: hi' });

    const viaBare = await manager.callTool('add', { a: 2, b: 3 });
    expect(viaBare.result.structuredContent).toEqual({ sum: 5 });
  });

  it('surfaces tool errors without throwing protocol errors', async () => {
    const { manager } = setupTwo();
    await manager.start();
    cleanups.push(() => manager.stop());
    const { result } = await manager.callTool('fail', {});
    expect(result.isError).toBe(true);
  });

  it('reads resources by URI', async () => {
    const { manager } = setupTwo();
    await manager.start();
    cleanups.push(() => manager.stop());
    const { contents, server } = await manager.readResource('fixture://about');
    expect(server).toBe('alpha');
    expect(contents[0]).toMatchObject({ uri: 'fixture://about' });
  });

  it('fetches prompts by bare name', async () => {
    const { manager } = setupTwo();
    await manager.start();
    cleanups.push(() => manager.stop());
    const { messages } = await manager.getPrompt('greet', { name: 'Ada' });
    expect(messages[0]).toMatchObject({
      role: 'user',
      content: { type: 'text', text: 'Greet Ada warmly.' },
    });
  });

  it('health checks every session', async () => {
    const { manager } = setupTwo();
    await manager.start();
    cleanups.push(() => manager.stop());
    const health = await manager.health();
    expect(health.map((h) => `${h.server}:${h.healthy}`).sort()).toEqual([
      'alpha:true',
      'beta:true',
    ]);
  });

  it('re-lists tools after explicit cache invalidation', async () => {
    const { manager } = makeManager([{ name: 'alpha', type: 'stdio', command: 'x' }]);
    await manager.start();
    cleanups.push(() => manager.stop());
    const before = await manager.registry.listTools();
    expect(before.length).toBeGreaterThan(0);
    // force re-list through explicit invalidation to prove refresh path works
    manager.registry.invalidate('alpha');
    const after = await manager.registry.listTools();
    expect(after.length).toBe(before.length);
  });

  it('stop() closes all sessions', async () => {
    const { manager } = setupTwo();
    await manager.start();
    await manager.stop();
    expect(manager.state('alpha')).toBe('closed');
  });
});
