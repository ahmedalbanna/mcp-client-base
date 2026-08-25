import { InMemoryTransport } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';
import { McpClientManager } from '../../src/manager.js';
import { ConsoleLogger } from '../../src/observability/logger.js';
import { createGatewayServer } from '../../src/gateway/gateway.js';
import { Client } from '@modelcontextprotocol/client';
import { createFixtureServer } from '../fixtures/testServer.js';

const logger = new ConsoleLogger({ level: 'silent' });

describe('Gateway', () => {
  it('proxies tools/list and tools/call via aggregated registry', async () => {
    const manager = new McpClientManager({
      clientName: 'test-host',
      clientVersion: '1.0.0',
      logger,
      servers: [
        { name: 'alpha', type: 'stdio', command: 'x' },
        { name: 'beta', type: 'stdio', command: 'x' },
      ],
      transportFactory: () => {
        const [c, s] = InMemoryTransport.createLinkedPair();
        void createFixtureServer().connect(s);
        return c;
      },
    });
    await manager.start();

    const gatewayServer = await createGatewayServer(manager);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await gatewayServer.connect(serverTransport);
    const client = new Client({ name: 'gateway-client', version: '1.0.0' });
    await client.connect(clientTransport);

    const tools = await client.listTools();
    // Should have tools from both alpha and beta, namespaced
    const names = tools.tools.map((t) => t.name);
    expect(names).toContain('alpha/echo');
    expect(names).toContain('beta/echo');

    const result = await client.callTool({ name: 'alpha/echo', arguments: { message: 'via-gateway' } });
    expect(result.content[0]).toMatchObject({ type: 'text', text: 'echo: via-gateway' });

    await client.close();
    await gatewayServer.close();
    await manager.stop();
  });

  it('supports connection pools with least-loaded routing', async () => {
    const manager = new McpClientManager({
      clientName: 'test-host',
      clientVersion: '1.0.0',
      logger,
      servers: [{ name: 'pooled', type: 'stdio', command: 'x', pool: { size: 3, strategy: 'least-loaded' } }],
      transportFactory: () => {
        const [c, s] = InMemoryTransport.createLinkedPair();
        void createFixtureServer().connect(s);
        return c;
      },
    });
    await manager.start();
    expect(manager.getPool('pooled')?.size).toBe(3);
    expect(manager.state('pooled')).toBe('connected');
    const health = await manager.health();
    expect(health.find((h) => h.server === 'pooled')?.healthy).toBe(true);
    // Call via pool should succeed
    const { result } = await manager.callTool('pooled/echo', { message: 'pool-test' });
    expect(result.content[0]).toMatchObject({ type: 'text', text: 'echo: pool-test' });
    await manager.stop();
  });
});
