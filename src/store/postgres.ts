import type { ConfigStore } from './memory.js';
import type { ServerConfig } from '../types.js';
import { MemoryConfigStore } from './memory.js';

export class PostgresConfigStore implements ConfigStore {
  private pool: unknown;
  private fallback: MemoryConfigStore;
  private ready: Promise<void>;

  constructor(connectionString?: string) {
    this.fallback = new MemoryConfigStore();
    const cs = connectionString ?? process.env['DATABASE_URL'];
    if (!cs) {
      this.pool = null;
      this.ready = Promise.resolve();
      return;
    }
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { Pool } = require('pg') as { Pool: new (opts: { connectionString: string }) => unknown };
      this.pool = new Pool({ connectionString: cs });
      this.ready = this.init();
    } catch {
      this.pool = null;
      this.ready = Promise.resolve();
    }
  }

  private async init(): Promise<void> {
    if (!this.pool) return;
    const pool = this.pool as { query: (sql: string, params?: unknown[]) => Promise<unknown> };
    try {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS mcp_client_configs (
          id SERIAL PRIMARY KEY,
          configs JSONB NOT NULL,
          updated_at TIMESTAMPTZ DEFAULT NOW()
        );
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS mcp_client_audit (
          id SERIAL PRIMARY KEY,
          type TEXT NOT NULL,
          server TEXT NOT NULL,
          detail JSONB,
          timestamp TIMESTAMPTZ DEFAULT NOW()
        );
      `);
    } catch {
      // fallback to memory on init failure
      this.pool = null;
    }
  }

  async load(): Promise<ServerConfig[] | null> {
    await this.ready;
    if (!this.pool) return this.fallback.load();
    try {
      const pool = this.pool as { query: (sql: string) => Promise<{ rows: Array<{ configs: ServerConfig[] }> }> };
      const res = await pool.query('SELECT configs FROM mcp_client_configs ORDER BY id DESC LIMIT 1');
      if (res.rows.length === 0) return null;
      return res.rows[0]!.configs;
    } catch {
      return this.fallback.load();
    }
  }

  async save(configs: ServerConfig[]): Promise<void> {
    await this.ready;
    if (!this.pool) return this.fallback.save(configs);
    try {
      const pool = this.pool as { query: (sql: string, params: unknown[]) => Promise<unknown> };
      await pool.query('INSERT INTO mcp_client_configs (configs) VALUES ($1)', [JSON.stringify(configs)]);
    } catch {
      await this.fallback.save(configs);
    }
  }

  async audit(event: { type: string; server: string; timestamp: string; detail?: unknown }): Promise<void> {
    await this.ready;
    if (!this.pool) return this.fallback.audit(event);
    try {
      const pool = this.pool as { query: (sql: string, params: unknown[]) => Promise<unknown> };
      await pool.query('INSERT INTO mcp_client_audit (type, server, detail, timestamp) VALUES ($1, $2, $3, $4)', [
        event.type,
        event.server,
        event.detail ? JSON.stringify(event.detail) : null,
        event.timestamp,
      ]);
    } catch {
      await this.fallback.audit(event);
    }
  }

  async listAudit(limit = 100): Promise<Array<{ type: string; server: string; timestamp: string; detail?: unknown }>> {
    await this.ready;
    if (!this.pool) return this.fallback.listAudit(limit);
    try {
      const pool = this.pool as { query: (sql: string, params: unknown[]) => Promise<{ rows: unknown[] }> };
      const res = await pool.query('SELECT type, server, detail, timestamp FROM mcp_client_audit ORDER BY id DESC LIMIT $1', [limit]);
      return res.rows as Array<{ type: string; server: string; timestamp: string; detail?: unknown }>;
    } catch {
      return this.fallback.listAudit(limit);
    }
  }
}

export function createConfigStore(connectionString?: string): ConfigStore {
  const cs = connectionString ?? process.env['DATABASE_URL'];
  if (cs) {
    try {
      return new PostgresConfigStore(cs);
    } catch {
      // fall through
    }
  }
  return new MemoryConfigStore();
}
