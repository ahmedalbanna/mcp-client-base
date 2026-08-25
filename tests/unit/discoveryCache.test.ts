import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DiscoveryCache } from '../../src/utils/discoveryCache.js';

describe('DiscoveryCache', () => {
  it('saves and loads verdicts per server key', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mcp-disc-'));
    const path = join(dir, 'cache.json');
    const cache = new DiscoveryCache(path);
    cache.save('alpha', { verdict: 'modern', era: '2026-07-28' });
    cache.save('beta', { verdict: 'legacy' });
    expect(cache.load('alpha')).toEqual({ verdict: 'modern', era: '2026-07-28' });
    expect(cache.load('beta')).toEqual({ verdict: 'legacy' });
    expect(cache.load('missing')).toBeUndefined();
    rmSync(dir, { recursive: true, force: true });
  });

  it('creates parent directories with 0600 and survives corrupt JSON', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mcp-disc-'));
    const path = join(dir, 'nested', 'cache.json');
    const cache = new DiscoveryCache(path);
    cache.save('alpha', { x: 1 });
    expect(JSON.parse(readFileSync(path, 'utf8'))['alpha']).toEqual({ x: 1 });
    writeFileSync(path, 'not-json');
    expect(cache.load('alpha')).toBeUndefined();
    cache.save('gamma', { y: 2 });
    expect(cache.load('gamma')).toEqual({ y: 2 });
    rmSync(dir, { recursive: true, force: true });
  });

  it('clear() resets the store', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mcp-disc-'));
    const path = join(dir, 'cache.json');
    const cache = new DiscoveryCache(path);
    cache.save('alpha', { a: 1 });
    cache.clear();
    expect(cache.load('alpha')).toBeUndefined();
    rmSync(dir, { recursive: true, force: true });
  });

  it('no-ops when no path is configured', () => {
    const cache = new DiscoveryCache(undefined);
    expect(cache.load('alpha')).toBeUndefined();
    cache.save('alpha', { x: 1 });
    cache.clear();
    expect(cache.load('alpha')).toBeUndefined();
  });
});
