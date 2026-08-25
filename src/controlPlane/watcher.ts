import { watch } from 'node:fs';
import type { McpClientManager } from '../manager.js';
import { loadServersConfig } from '../config.js';
import type { Logger } from '../observability/logger.js';

export interface WatchOptions {
  intervalMs?: number;
  logger?: Logger;
}

export function watchConfigFile(
  manager: McpClientManager,
  filePath: string,
  options: WatchOptions = {},
): { close: () => void } {
  const logger = options.logger?.child('control-plane') ?? manager['log'].child('control-plane');
  let debounce: NodeJS.Timeout | undefined;

  const watcher = watch(filePath, async (event) => {
    if (event !== 'change') return;
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(async () => {
      try {
        const configs = loadServersConfig(filePath);
        await manager.reload(configs);
        logger.info('config reloaded', { path: filePath, servers: configs.map((c) => c.name) });
      } catch (error) {
        logger.error('config reload failed', { error, path: filePath });
      }
    }, 300);
    debounce?.unref?.();
  });

  return {
    close: () => {
      if (debounce) clearTimeout(debounce);
      watcher.close();
    },
  };
}

export function watchRemoteConfig(
  manager: McpClientManager,
  url: string,
  options: WatchOptions = {},
): { close: () => void } {
  const intervalMs = options.intervalMs ?? 30_000;
  const logger = options.logger?.child('control-plane') ?? manager['log'].child('control-plane');
  let stopped = false;
  let lastHash: string | undefined;

  const poll = async (): Promise<void> => {
    if (stopped) return;
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      const hash = text.slice(0, 100);
      if (hash === lastHash) return;
      lastHash = hash;
      const json = JSON.parse(text);
      // Support both { mcpServers: {...} } and { servers: [...] } shapes
      const { parseServersConfig } = await import('../config.js');
      const configs = parseServersConfig(json);
      await manager.reload(configs);
      logger.info('remote config reloaded', { url, servers: configs.map((c) => c.name) });
    } catch (error) {
      logger.warn('remote config poll failed', { url, error });
    } finally {
      if (!stopped) setTimeout(poll, intervalMs).unref?.();
    }
  };

  void poll();

  return {
    close: () => {
      stopped = true;
    },
  };
}
