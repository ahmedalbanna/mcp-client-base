import type { ServerConfig } from '../types.js';

export interface ConfigStore {
  load(): Promise<ServerConfig[] | null>;
  save(configs: ServerConfig[]): Promise<void>;
  audit(event: { type: string; server: string; timestamp: string; detail?: unknown }): Promise<void>;
  listAudit(limit?: number): Promise<Array<{ type: string; server: string; timestamp: string; detail?: unknown }>>;
}

export class MemoryConfigStore implements ConfigStore {
  private configs: ServerConfig[] | null = null;
  private audits: Array<{ type: string; server: string; timestamp: string; detail?: unknown }> = [];

  async load(): Promise<ServerConfig[] | null> {
    return this.configs ? [...this.configs] : null;
  }

  async save(configs: ServerConfig[]): Promise<void> {
    this.configs = [...configs];
  }

  async audit(event: { type: string; server: string; timestamp: string; detail?: unknown }): Promise<void> {
    this.audits.push(event);
    if (this.audits.length > 1000) this.audits.shift();
  }

  async listAudit(limit = 100): Promise<Array<{ type: string; server: string; timestamp: string; detail?: unknown }>> {
    return this.audits.slice(-limit);
  }
}
