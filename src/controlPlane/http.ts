import http from 'node:http';
import type { McpClientManager } from '../manager.js';
import type { Logger } from '../observability/logger.js';

export interface ControlPlaneHttpOptions {
  port?: number;
  host?: string;
}

export function startControlPlaneHttp(
  manager: McpClientManager,
  options: ControlPlaneHttpOptions = {},
  logger?: Logger,
): http.Server {
  const log = logger?.child('control-plane') ?? (manager as unknown as { log: Logger }).log.child('control-plane');
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
    res.setHeader('content-type', 'application/json');
    res.setHeader('access-control-allow-origin', '*');

    if (req.method === 'GET' && url.pathname === '/health') {
      const health = await manager.health();
      const healthy = health.every((h) => h.healthy);
      res.writeHead(healthy ? 200 : 503);
      res.end(JSON.stringify({ status: healthy ? 'ok' : 'degraded', health }));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/admin/servers') {
      const snapshot = await manager.snapshot();
      res.writeHead(200);
      res.end(
        JSON.stringify({
          servers: manager.sessionNames,
          pools: [...(manager as unknown as { pools: Map<string, { size: number; state: () => string }> }).pools.entries()].map(
            ([name, pool]) => ({ name, size: pool.size, state: pool.state() }),
          ),
          tools: snapshot.tools.length,
          resources: snapshot.resources.length,
          prompts: snapshot.prompts.length,
        }),
      );
      return;
    }

    if (req.method === 'POST' && url.pathname === '/admin/reload') {
      try {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
        const { loadServersConfig, parseServersConfig } = await import('../config.js');
        const configs = body.path ? loadServersConfig(body.path) : parseServersConfig(body);
        const result = await manager.reload(configs);
        res.writeHead(200);
        res.end(JSON.stringify({ reloaded: true, ...result }));
      } catch (error) {
        res.writeHead(400);
        res.end(JSON.stringify({ error: (error as Error).message }));
      }
      return;
    }

    res.writeHead(404);
    res.end(JSON.stringify({ error: 'not found' }));
  });

  const port = options.port ?? 0;
  const host = options.host ?? '127.0.0.1';
  server.listen(port, host, () => {
    const addr = server.address() as { port: number };
    log.info('control plane listening', { host, port: addr.port });
  });

  return server;
}
