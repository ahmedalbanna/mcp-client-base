import { describe, expect, it } from 'vitest';
import { SessionPool } from '../../src/pool/sessionPool.js';
import type { McpSession } from '../../src/core/session.js';

function fakeSession(name: string, state: string = 'connected'): McpSession {
  return { name, state } as unknown as McpSession;
}

describe('SessionPool', () => {
  it('round-robin cycles through sessions', () => {
    const s1 = fakeSession('s1');
    const s2 = fakeSession('s2');
    const pool = new SessionPool('alpha', [s1, s2], 'round-robin');
    expect(pool.acquire()).toBe(s1);
    pool.release(s1);
    expect(pool.acquire()).toBe(s2);
    pool.release(s2);
    expect(pool.acquire()).toBe(s1);
  });

  it('least-loaded picks session with lowest active count', () => {
    const s1 = fakeSession('s1');
    const s2 = fakeSession('s2');
    const pool = new SessionPool('alpha', [s1, s2], 'least-loaded');
    const first = pool.acquire(); // s1
    expect(first).toBe(s1);
    // s1 has 1 active, s2 has 0, next should be s2
    expect(pool.acquire()).toBe(s2);
  });

  it('reports state as connected ratio', () => {
    const s1 = fakeSession('s1', 'connected');
    const s2 = fakeSession('s2', 'closed');
    const pool = new SessionPool('alpha', [s1, s2]);
    expect(pool.state()).toBe('1/2 connected');
    expect(pool.connected.length).toBe(1);
  });

  it('throws when no sessions available', () => {
    const pool = new SessionPool('empty', [], 'round-robin');
    expect(() => pool.acquire()).toThrow(/No sessions/);
  });
});
