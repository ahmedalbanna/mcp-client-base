import { describe, expect, it } from 'vitest';
import { MemoryConfigStore } from '../../src/store/memory.js';
import { createConfigStore } from '../../src/store/postgres.js';

describe('ConfigStore', () => {
  it('MemoryConfigStore save/load and audit', async () => {
    const store = new MemoryConfigStore();
    expect(await store.load()).toBeNull();
    const configs = [{ name: 'a', type: 'stdio' as const, command: 'x' }];
    await store.save(configs);
    expect(await store.load()).toEqual(configs);
    await store.audit({ type: 'test', server: 'a', timestamp: new Date().toISOString() });
    expect((await store.listAudit()).length).toBe(1);
  });

  it('createConfigStore falls back to memory when DATABASE_URL not set', async () => {
    delete process.env['DATABASE_URL'];
    const store = createConfigStore();
    expect(store).toBeInstanceOf(MemoryConfigStore);
    await store.save([{ name: 'x', type: 'stdio' as const, command: 'y' }]);
    expect(await store.load()).toHaveLength(1);
  });

  it('PostgresConfigStore falls back gracefully on invalid connection', async () => {
    const store = createConfigStore('postgres://invalid:invalid@localhost:1/db');
    // Should not throw, should fallback to memory behavior
    await store.save([{ name: 'a', type: 'stdio' as const, command: 'x' }]);
    const loaded = await store.load();
    expect(loaded).toEqual([{ name: 'a', type: 'stdio', command: 'x' }]);
  });
});
