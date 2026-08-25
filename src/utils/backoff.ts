export interface BackoffOptions {
  initialDelayMs?: number;
  maxDelayMs?: number;
  factor?: number;
  jitter?: boolean;
}

export class ExponentialBackoff {
  private readonly initialDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly factor: number;
  private readonly jitter: boolean;
  private attempt = 0;

  constructor(options: BackoffOptions = {}) {
    this.initialDelayMs = options.initialDelayMs ?? 500;
    this.maxDelayMs = options.maxDelayMs ?? 30_000;
    this.factor = options.factor ?? 2;
    this.jitter = options.jitter ?? true;
    if (this.initialDelayMs <= 0) throw new Error('initialDelayMs must be positive');
    if (this.maxDelayMs < this.initialDelayMs)
      throw new Error('maxDelayMs must be >= initialDelayMs');
  }

  next(): number {
    const base = Math.min(
      this.maxDelayMs,
      this.initialDelayMs * Math.pow(this.factor, this.attempt),
    );
    this.attempt += 1;
    if (!this.jitter) return base;
    return Math.round(base / 2 + Math.random() * (base / 2));
  }

  get attempts(): number {
    return this.attempt;
  }

  reset(): void {
    this.attempt = 0;
  }
}

export class TimerSet {
  private timers = new Set<NodeJS.Timeout>();

  schedule(fn: () => void, delayMs: number): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      fn();
    }, delayMs);
    timer.unref?.();
    this.timers.add(timer);
  }

  clearAll(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }

  get size(): number {
    return this.timers.size;
  }
}
