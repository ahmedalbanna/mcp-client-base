import { InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it } from 'vitest';
import { McpSession } from '../../src/core/session.js';
import { ConsoleLogger } from '../../src/observability/logger.js';
import type { StdioServerConfig } from '../../src/types.js';
import { createFixtureServer } from '../fixtures/testServer.js';

const logger = new ConsoleLogger({ level: 'silent' });

function config(): StdioServerConfig {
  return { name: 'fixture', type: 'stdio', command: 'noop' };
}

describe('server-initiated requests (elicitation + sampling)', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length) {
      const fn = cleanups.pop();
      await fn?.().catch(() => undefined);
    }
  });

  function connect(options: {
    elicitationHandler?: ConstructorParameters<typeof McpSession>[2]['elicitationHandler'];
    samplingHandler?: ConstructorParameters<typeof McpSession>[2]['samplingHandler'];
  }) {
    const session = new McpSession('fixture', config(), {
      clientName: 'test-client',
      clientVersion: '1.0.0',
      logger,
      ...options,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createFixtureServer();
    void server.connect(serverTransport);
    cleanups.push(async () => {
      await session.close().catch(() => undefined);
      await server.close().catch(() => undefined);
    });
    return session.connect(clientTransport).then(() => session);
  }

  it('round-trips an elicitation form through the handler', async () => {
    let receivedMessage: string | undefined;
    const session = await connect({
      elicitationHandler: async (input) => {
        expect(input.mode).toBe('form');
        receivedMessage = input.message;
        return { action: 'accept', content: { city: 'Lisbon' } };
      },
    });
    const result = await session.clientRef.callTool({ name: 'ask-city', arguments: {} });
    expect(receivedMessage).toContain('city');
    expect(result.content[0]).toMatchObject({ type: 'text', text: 'shipping to Lisbon' });
  });

  it('propagates decline actions to the server tool', async () => {
    const session = await connect({
      elicitationHandler: async () => ({ action: 'decline' }),
    });
    const result = await session.clientRef.callTool({ name: 'ask-city', arguments: {} });
    expect(result.content[0]).toMatchObject({ type: 'text', text: 'cancelled' });
  });

  it('routes sampling requests to the pluggable model function', async () => {
    let sawMessages = false;
    const session = await connect({
      samplingHandler: async (input) => {
        sawMessages = input.messages.length > 0;
        expect(input.systemPrompt).toBe('Be terse.');
        return {
          model: 'test-model',
          role: 'assistant',
          content: { type: 'text', text: 'short summary' },
        };
      },
    });
    const result = await session.clientRef.callTool({
      name: 'summarize',
      arguments: { text: 'long text here' },
    });
    expect(sawMessages).toBe(true);
    expect(result.content[0]).toMatchObject({ type: 'text', text: 'short summary' });
  });

  it('returns a tool error when a required client capability is absent', async () => {
    const session = await connect({});
    const result = await session.clientRef.callTool({ name: 'ask-city', arguments: {} });
    expect(result.isError).toBe(true);
  });
});
