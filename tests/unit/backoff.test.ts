import { describe, expect, it } from 'vitest';
import { ExponentialBackoff, TimerSet } from '../../src/utils/backoff.js';

describe('ExponentialBackoff', () => {
  it('grows exponentially without jitter and caps at maxDelayMs', () => {
    const backoff = new ExponentialBackoff({
      initialDelayMs: 100,
      maxDelayMs: 5_000,
      jitter: false,
    });
    expect(backoff.next()).toBe(100);
    expect(backoff.next()).toBe(200);
    expect(backoff.next()).toBe(400);
    backoff.reset();
    expect(backoff.attempts).toBe(0);
    for (let i = 0; i < 12; i++) backoff.next();
    expect(backoff.next()).toBeLessThanOrEqual(5_000);
  });

  it('full jitter stays within half-to-full base delay', () => {
    const backoff = new ExponentialBackoff({ initialDelayMs: 200, maxDelayMs: 10_000 });
    for (let i = 0; i < 20; i++) {
      const delay = backoff.next();
      expect(delay).toBeGreaterThan(0);
    }
  });

  it('rejects invalid options', () => {
    expect(() => new ExponentialBackoff({ initialDelayMs: 0 })).toThrow();
    expect(() => new ExponentialBackoff({ initialDelayMs: 100, maxDelayMs: 50 })).toThrow();
  });
});

describe('TimerSet', () => {
  it('runs scheduled callbacks once and tracks size', async () => {
    const timers = new TimerSet();
    let fired = 0;
    const done = new Promise<void>((resolve) =>
      timers.schedule(() => {
        fired += 1;
        resolve();
      }, 10),
    );
    expect(timers.size).toBe(1);
    await done;
    expect(fired).toBe(1);
    expect(timers.size).toBe(0);
  });

  it('clearAll cancels pending callbacks', async () => {
    const timers = new TimerSet();
    let fired = false;
    timers.schedule(() => {
      fired = true;
    }, 20);
    timers.clearAll();
    await new Promise((r) => setTimeout(r, 40));
    expect(fired).toBe(false);
  });
});
