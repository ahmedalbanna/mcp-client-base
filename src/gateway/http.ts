import http from 'node:http';
import type { McpClientManager } from '../manager.js';
import { createGatewayServer } from './gateway.js';
import type { McpServer } from '@modelcontextprotocol/server';

export interface GatewayHttpOptions {
  port?: number;
  host?: string;
  path?: string;
}

export async function startGatewayHttp(
  manager: McpClientManager,
  options: GatewayHttpOptions = {},
): Promise<{ server: McpServer; httpServer: http.Server; url: string }> {
  const gatewayServer = await createGatewayServer(manager);
  const port = options.port ?? 0;
  const host = options.host ?? '127.0.0.1';
  const mcpPath = options.path ?? '/mcp';

  // Try to use SDK's createMcpHandler if available for full protocol support,
  // otherwise fall back to a minimal JSON-RPC handler that delegates to manager.
  let fetchHandler: ((req: Request) => Promise<Response>) | undefined;
  try {
    const { createMcpHandler } = await import('@modelcontextprotocol/server');
    const handlerObj = (createMcpHandler as unknown as (factory: () => McpServer) => { fetch: (req: Request) => Promise<Response> })(() => gatewayServer);
    if (handlerObj && typeof (handlerObj as { fetch?: unknown }).fetch === 'function') {
      fetchHandler = (handlerObj as { fetch: (req: Request) => Promise<Response> }).fetch.bind(handlerObj);
    } else if (typeof handlerObj === 'function') {
      fetchHandler = handlerObj as (req: Request) => Promise<Response>;
    }
  } catch {
    // fallback handled below
  }

  const httpServer = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? `${host}:${port}`}`);
    if (url.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', gateway: 'mcp-client-gateway', upstreams: manager.sessionNames }));
      return;
    }

    if (url.pathname !== mcpPath) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
      return;
    }

    if (fetchHandler) {
      // Use SDK handler — convert Node req to Fetch Request
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const body = Buffer.concat(chunks).toString();
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (Array.isArray(v)) headers.set(k, v.join(', '));
        else if (v) headers.set(k, v);
      }
      const request = new Request(`http://${host}:${port}${mcpPath}`, {
        method: req.method,
        headers,
        body: body.length > 0 ? body : undefined,
      });
      try {
        const response = await fetchHandler(request);
        res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
        const text = await response.text();
        res.end(text);
      } catch (error) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: (error as Error).message }));
      }
      return;
    }

    // Fallback minimal JSON-RPC handler
    if (req.method !== 'POST') {
      res.writeHead(405, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'method not allowed' }));
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    let payload: { jsonrpc?: string; id?: string | number; method?: string; params?: unknown };
    try {
      payload = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    } catch {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' } }));
      return;
    }

    const id = payload.id;
    const method = payload.method ?? '';
    // Handle JSON-RPC notifications (no id) — acknowledge with 202
    if (method.startsWith('notifications/') && id === undefined) {
      res.writeHead(202, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', result: {} }));
      return;
    }
    try {
      let result: unknown;
      switch (method) {
        case 'initialize': {
          result = {
            protocolVersion: '2024-11-05',
            capabilities: { tools: { listChanged: true }, resources: { listChanged: true }, prompts: { listChanged: true }, logging: {} },
            serverInfo: { name: 'mcp-client-gateway', version: '2.0.0' },
            instructions: 'Aggregated gateway — upstream tools namespaced as server/tool',
          };
          break;
        }
        case 'tools/list': {
          const snap = await manager.snapshot();
          result = {
            tools: snap.tools.map((t) => ({
              name: t.qualifiedName,
              description: t.tool.description,
              inputSchema: t.tool.inputSchema ?? { type: 'object' },
            })),
          };
          break;
        }
        case 'tools/call': {
          const p = payload.params as { name?: string; arguments?: Record<string, unknown> };
          const { result: r } = await manager.callTool(String(p.name ?? ''), p.arguments as Record<string, unknown>);
          result = r;
          break;
        }
        case 'resources/list': {
          const snap = await manager.snapshot();
          result = { resources: snap.resources.map((r) => r.resource) };
          break;
        }
        case 'resources/read': {
          const p = payload.params as { uri?: string };
          result = await manager.readResource(String(p.uri ?? ''));
          break;
        }
        case 'prompts/list': {
          const snap = await manager.snapshot();
          result = { prompts: snap.prompts.map((p) => p.prompt) };
          break;
        }
        case 'prompts/get': {
          const p = payload.params as { name?: string; arguments?: Record<string, string> };
          result = await manager.getPrompt(String(p.name ?? ''), p.arguments);
          break;
        }
        case 'ping': {
          result = {};
          break;
        }
        default: {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } }));
          return;
        }
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
    } catch (error) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32603, message: (error as Error).message } }));
    }
  });

  await new Promise<void>((resolve) => httpServer.listen(port, host, () => resolve()));
  const address = httpServer.address() as { port: number };
  const url = `http://${host}:${address.port}${mcpPath}`;
  return { server: gatewayServer, httpServer, url };
}
