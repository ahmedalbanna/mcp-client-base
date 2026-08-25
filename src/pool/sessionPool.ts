import type { McpSession } from '../core/session.js';

export interface PoolOptions {
  size?: number;
  strategy?: 'round-robin' | 'least-loaded';
}

export class SessionPool {
  readonly name: string;
  private readonly sessions: McpSession[] = [];
  private readonly active = new Map<McpSession, number>();
  private nextIndex = 0;

  constructor(
    name: string,
    sessions: McpSession[],
    private readonly strategy: 'round-robin' | 'least-loaded' = 'round-robin',
  ) {
    this.name = name;
    this.sessions.push(...sessions);
    for (const s of sessions) this.active.set(s, 0);
  }

  get size(): number {
    return this.sessions.length;
  }

  get all(): McpSession[] {
    return [...this.sessions];
  }

  get connected(): McpSession[] {
    return this.sessions.filter((s) => s.state === 'connected');
  }

  acquire(): McpSession {
    const candidates = this.connected.length > 0 ? this.connected : this.sessions;
    if (candidates.length === 0) throw new Error(`No sessions available in pool "${this.name}"`);
    if (this.strategy === 'least-loaded') {
      let best = candidates[0]!;
      let bestLoad = this.active.get(best) ?? 0;
      for (const s of candidates.slice(1)) {
        const load = this.active.get(s) ?? 0;
        if (load < bestLoad) {
          best = s;
          bestLoad = load;
        }
      }
      this.active.set(best, (this.active.get(best) ?? 0) + 1);
      return best;
    }
    const session = candidates[this.nextIndex % candidates.length]!;
    this.nextIndex = (this.nextIndex + 1) % candidates.length;
    this.active.set(session, (this.active.get(session) ?? 0) + 1);
    return session;
  }

  release(session: McpSession): void {
    const count = this.active.get(session) ?? 1;
    this.active.set(session, Math.max(0, count - 1));
  }

  async closeAll(): Promise<void> {
    await Promise.all(this.sessions.map((s) => s.close().catch(() => undefined)));
  }

  state(): string {
    const connected = this.connected.length;
    return `${connected}/${this.sessions.length} connected`;
  }
}
