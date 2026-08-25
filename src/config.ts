import { readFileSync } from 'node:fs';
import type { ServerConfig, ServersFile } from './types.js';

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export function expandEnvVars(value: string): string {
  return value.replace(
    /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g,
    (_match, name: string, fallback?: string) => {
      const resolved = process.env[name];
      if (resolved !== undefined) return resolved;
      if (fallback !== undefined) return fallback;
      throw new ConfigError(
        `Environment variable "${name}" is not set and no fallback was provided`,
      );
    },
  );
}

function expandDeep<T>(value: T): T {
  if (typeof value === 'string') return expandEnvVars(value) as unknown as T;
  if (Array.isArray(value)) return value.map((item) => expandDeep(item)) as unknown as T;
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) out[key] = expandDeep(item);
    return out as T;
  }
  return value;
}

const VALID_HTTP_TYPES = new Set(['http', 'sse', 'auto']);

export function parseServersConfig(raw: unknown): ServerConfig[] {
  if (raw === null || typeof raw !== 'object') {
    throw new ConfigError('Config root must be an object with an "mcpServers" key');
  }
  const root = raw as Partial<ServersFile> & Record<string, unknown>;
  const servers = root['mcpServers'];
  if (
    servers === undefined ||
    servers === null ||
    typeof servers !== 'object' ||
    Array.isArray(servers)
  ) {
    throw new ConfigError('Config must contain an "mcpServers" object keyed by server name');
  }

  const configs: ServerConfig[] = [];
  for (const [name, entryRaw] of Object.entries(servers as Record<string, unknown>)) {
    if (!/^[A-Za-z0-9_-]+$/.test(name)) {
      throw new ConfigError(`Server name "${name}" may only contain letters, digits, "_" and "-"`);
    }
    if (entryRaw === null || typeof entryRaw !== 'object') {
      throw new ConfigError(`Server "${name}" must be an object`);
    }
    const entry = expandDeep(entryRaw) as Record<string, unknown>;
    const type =
      entry['type'] ?? ('command' in entry ? 'stdio' : 'url' in entry ? 'http' : undefined);
    if (type === 'stdio') {
      const command = entry['command'];
      if (typeof command !== 'string' || command.length === 0) {
        throw new ConfigError(`Server "${name}": stdio config requires a non-empty "command"`);
      }
      configs.push({
        name,
        type: 'stdio',
        command,
        ...(Array.isArray(entry['args']) ? { args: entry['args'].map(String) } : {}),
        ...(entry['env'] && typeof entry['env'] === 'object'
          ? {
              env: Object.fromEntries(
                Object.entries(entry['env'] as object).map(([k, v]) => [k, String(v)]),
              ),
            }
          : {}),
        ...(typeof entry['cwd'] === 'string' ? { cwd: entry['cwd'] } : {}),
      });
      continue;
    }
    if (typeof type === 'string' && VALID_HTTP_TYPES.has(type)) {
      const url = entry['url'];
      if (typeof url !== 'string' || !/^https?:\/\//.test(url)) {
        throw new ConfigError(`Server "${name}": ${type} config requires an http(s) "url"`);
      }
      configs.push({
        name,
        type: type as 'http' | 'sse' | 'auto',
        url,
        ...(entry['headers'] && typeof entry['headers'] === 'object'
          ? {
              headers: Object.fromEntries(
                Object.entries(entry['headers'] as object).map(([k, v]) => [k, String(v)]),
              ),
            }
          : {}),
        ...(entry['auth'] && typeof entry['auth'] === 'object'
          ? { auth: entry['auth'] as never }
          : {}),
      });
      continue;
    }
    throw new ConfigError(
      `Server "${name}": expected "type":"stdio" with "command", or "type":"http"|"sse"|"auto" with "url"`,
    );
  }
  return configs;
}

export function loadServersConfig(path: string): ServerConfig[] {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    throw new ConfigError(`Cannot read config file "${path}": ${(error as Error).message}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new ConfigError(`Config file "${path}" is not valid JSON: ${(error as Error).message}`);
  }
  return parseServersConfig(raw);
}

export function defaultConfigPath(): string {
  return process.env['MCP_CLIENT_CONFIG'] ?? './mcp-servers.json';
}
