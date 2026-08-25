import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export type DiscoveryVerdict = unknown;

export class DiscoveryCache {
  constructor(private readonly filePath?: string) {}

  load(serverKey: string): DiscoveryVerdict | undefined {
    if (!this.filePath) return undefined;
    try {
      const raw = JSON.parse(readFileSync(this.filePath, 'utf8')) as Record<string, unknown>;
      return raw[serverKey] as DiscoveryVerdict | undefined;
    } catch {
      return undefined;
    }
  }

  save(serverKey: string, verdict: DiscoveryVerdict): void {
    if (!this.filePath) return;
    let data: Record<string, unknown> = {};
    try {
      data = JSON.parse(readFileSync(this.filePath, 'utf8')) as Record<string, unknown>;
    } catch {
      // start fresh
    }
    data[serverKey] = verdict;
    mkdirSync(dirname(this.filePath), { recursive: true });
    writeFileSync(this.filePath, JSON.stringify(data, null, 2), { mode: 0o600 });
  }

  clear(): void {
    if (!this.filePath) return;
    try {
      writeFileSync(this.filePath, JSON.stringify({}), { mode: 0o600 });
    } catch {
      // ignore
    }
  }
}
