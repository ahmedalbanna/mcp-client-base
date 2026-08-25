import {
  SSEClientTransport,
  StreamableHTTPClientTransport,
  applyMiddlewares,
  createMiddleware,
  type AuthProvider,
  type FetchLike,
  type OAuthClientProvider,
  type Transport,
} from '@modelcontextprotocol/client';
import type { HttpServerConfig, StdioServerConfig } from '../types.js';
import { resolveAuthConfig } from '../types.js';
import type { Logger } from '../observability/logger.js';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

export interface TransportLoggerContext {
  logger: Logger;
  serverName: string;
}

function headerMiddleware(headers: Record<string, string>): ReturnType<typeof createMiddleware> {
  return createMiddleware(async (next, input, init) => {
    const merged = new Headers(init?.headers);
    for (const [key, value] of Object.entries(headers)) merged.set(key, value);
    return next(input, { ...init, headers: merged });
  });
}

function loggingMiddleware(ctx: TransportLoggerContext): ReturnType<typeof createMiddleware> {
  const log = ctx.logger.child('http');
  return createMiddleware(async (next, input, init) => {
    const start = Date.now();
    try {
      const response = await next(input, init);
      log.debug('request', {
        url: String(input),
        status: response.status,
        durationMs: Date.now() - start,
      });
      return response;
    } catch (error) {
      log.warn('request failed', { url: String(input), durationMs: Date.now() - start, error });
      throw error;
    }
  });
}

export function createHttpFetch(config: HttpServerConfig, ctx: TransportLoggerContext): FetchLike {
  const middlewares = [headerMiddleware(config.headers ?? {}), loggingMiddleware(ctx)];
  return applyMiddlewares(...middlewares)(fetch) as unknown as FetchLike;
}

export function createStdioTransport(
  config: StdioServerConfig,
  ctx: TransportLoggerContext,
): StdioClientTransport {
  const log = ctx.logger.child('stdio');
  const transport = new StdioClientTransport({
    command: config.command,
    ...(config.args ? { args: config.args } : {}),
    ...(config.env ? { env: config.env } : {}),
    ...(config.cwd ? { cwd: config.cwd } : {}),
    stderr: 'pipe',
  });
  transport.stderr?.on('data', (chunk: Buffer) => {
    const text = chunk.toString().trimEnd();
    if (text.length > 0) log.debug(text, { server: ctx.serverName });
  });
  transport.onerror = (error) => log.error('transport error', { error, server: ctx.serverName });
  return transport;
}

export async function createHttpTransport(
  config: HttpServerConfig,
  ctx: TransportLoggerContext,
  authOverride?: AuthProvider | OAuthClientProvider,
): Promise<Transport> {
  let authProvider: AuthProvider | OAuthClientProvider | undefined = authOverride;
  if (!authProvider && config.auth && config.auth.kind !== 'oauth-browser') {
    authProvider = await resolveAuthConfig(config.auth);
  }
  const fetchFn = createHttpFetch(config, ctx);
  if (config.type === 'sse') {
    return new SSEClientTransport(new URL(config.url), {
      ...(authProvider ? { authProvider } : {}),
      fetch: fetchFn,
    });
  }
  return new StreamableHTTPClientTransport(new URL(config.url), {
    ...(authProvider ? { authProvider } : {}),
    fetch: fetchFn,
  });
}
