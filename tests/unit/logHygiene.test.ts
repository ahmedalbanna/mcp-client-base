import { describe, expect, it } from 'vitest';
import { createHttpFetch } from '../../src/core/transports.js';
import { ConsoleLogger } from '../../src/observability/logger.js';
import type { HttpServerConfig } from '../../src/types.js';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

describe('header redaction / secret hygiene', () => {
  it('logging middleware never emits Authorization headers or tokens', async () => {
    const lines: string[] = [];
    const logger = new ConsoleLogger({ level: 'debug', sink: (l) => lines.push(l) });
    const token = 'super-secret-token-xyz';
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response('ok')) as typeof fetch;
    try {
      const config: HttpServerConfig = {
        name: 't',
        type: 'http',
        url: 'https://api.example.com/mcp',
        headers: { Authorization: `Bearer ${token}`, 'X-Custom': 'keep' },
      };
      const fetchFn = createHttpFetch(config, { logger, serverName: 't' });
      await fetchFn('https://api.example.com/mcp', { method: 'POST', body: '{}' });
    } finally {
      globalThis.fetch = origFetch;
    }
    const blob = lines.join('\n');
    expect(blob).not.toContain('super-secret');
    expect(blob).not.toContain('Authorization');
  });

  it('source files do not contain accidental console.log token leaks', () => {
    function walk(dir: string): string[] {
      const out: string[] = [];
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walk(full));
        else if (entry.name.endsWith('.ts')) out.push(full);
      }
      return out;
    }
    for (const file of walk('src')) {
      const content = readFileSync(file, 'utf8');
      const hasLog = /console\.log\s*\(/.test(content);
      if (hasLog && !file.includes('src/cli.ts')) {
        throw new Error(`${file} contains console.log — use logger instead`);
      }
    }
  });

  it('FileOAuthProvider writes with 0600 (owner-only) permissions', async () => {
    const { mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { FileOAuthProvider } = await import('../../src/auth/providers.js');
    const dir = mkdtempSync(join(tmpdir(), 'mcp-hygiene-'));
    const file = join(dir, 'state.json');
    const p = new FileOAuthProvider({
      filePath: file,
      redirectUrl: 'http://localhost:8090/cb',
      clientMetadata: { client_name: 'x', redirect_uris: ['http://localhost:8090/cb'] },
    });
    await p.saveTokens({ access_token: 'secret', token_type: 'Bearer' });
    const mode = statSync(file).mode & 0o777;
    expect(mode & 0o077).toBe(0);
  });
});
