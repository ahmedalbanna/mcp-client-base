import { afterEach, describe, expect, it } from 'vitest';
import { McpSession } from '../../src/core/session.js';
import { ConsoleLogger } from '../../src/observability/logger.js';

const logger = new ConsoleLogger({ level: 'silent' });

describe('McpSession over real stdio', () => {
  const sessions: McpSession[] = [];

  afterEach(async () => {
    for (const session of sessions.splice(0)) await session.close().catch(() => undefined);
  });

  function stdioDemoSession(): McpSession {
    const session = new McpSession('demo-stdio', {
      name: 'demo-stdio',
      type: 'stdio',
      command: process.execPath,
      args: ['--import', 'tsx', 'examples/demo-stdio-server.ts'],
      cwd: process.cwd(),
    }, {
      clientName: 'stdio-test',
      clientVersion: '1.0.0',
      logger,
    });
    sessions.push(session);
    return session;
  }

  it('spawns the server, completes the handshake, and lists tools', async () => {
    const session = stdioDemoSession();
    await session.connect();
    expect(session.state).toBe('connected');
    expect(session.serverVersion).toMatchObject({ name: 'demo', version: '1.0.0' });
    const tools = await session.clientRef.listTools();
    expect(tools.tools.map((t) => t.name)).toContain('roll-dice');
  });

  it('calls a tool and receives structured output over stdio', async () => {
    const session = stdioDemoSession();
    await session.connect();
    const result = await session.clientRef.callTool({
      name: 'roll-dice',
      arguments: { sides: 6 },
    });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({ roll: expect.any(Number) });
  });

  it('close() terminates the spawned child process', async () => {
    const session = stdioDemoSession();
    await session.connect();
    const pid = (session as unknown as { transport?: { _process?: { pid: number } } }).transport?._process?.pid;
    expect(pid).toBeGreaterThan(0);
    await session.close();
    expect(session.state).toBe('closed');
    // child is gone
    let exited = false;
    try {
      process.kill(pid!, 0);
    } catch {
      exited = true;
    }
    expect(exited).toBe(true);
  });
});
