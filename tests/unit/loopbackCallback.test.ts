import { describe, expect, it } from 'vitest';
import { startLoopbackCallbackListener } from '../../src/auth/loopbackCallback.js';

describe('startLoopbackCallbackListener', () => {
  it('captures redirect query params', async () => {
    const listener = await startLoopbackCallbackListener({ preferredPort: 0, path: '/callback' });
    const wait = listener.waitForCallback();
    const res = await fetch(`${listener.url.href}?code=abc123&state=xyz`);
    await res.text();
    const params = await wait;
    expect(params.get('code')).toBe('abc123');
    expect(params.get('state')).toBe('xyz');
    await listener.close();
  });

  it('ignores unrelated paths', async () => {
    const listener = await startLoopbackCallbackListener({ preferredPort: 0, path: '/callback' });
    const wait = listener.waitForCallback();
    // hit wrong path first - should 404 and not resolve
    const wrong = await fetch(`${listener.url.origin}/other?code=nope`);
    expect(wrong.status).toBe(404);
    // still pending, now hit correct
    fetch(`${listener.url.href}?code=good`).catch(() => {});
    const params = await wait;
    expect(params.get('code')).toBe('good');
    await listener.close();
  });

  it('times out when no callback arrives', async () => {
    const listener = await startLoopbackCallbackListener({ preferredPort: 0, timeoutMs: 120 });
    await expect(listener.waitForCallback()).rejects.toThrow(/Timed out/);
    await listener.close();
  });

  it('rejects when port is already in use', async () => {
    const first = await startLoopbackCallbackListener({ preferredPort: 0 });
    const port = first.url.port;
    await expect(startLoopbackCallbackListener({ preferredPort: Number(port) })).rejects.toThrow(/already in use/);
    await first.close();
  });

  it('is idempotent on close', async () => {
    const listener = await startLoopbackCallbackListener({ preferredPort: 0 });
    await listener.close();
    await listener.close();
    await expect(listener.waitForCallback()).rejects.toThrow(/already closed/);
  });
});
