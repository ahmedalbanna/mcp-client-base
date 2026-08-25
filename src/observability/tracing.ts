import type { Tracer } from '../types.js';
import { NoopTracer } from '../types.js';
import { createMiddleware } from '@modelcontextprotocol/client';

let cachedOtelTracer: Tracer | undefined;

function tryLoadOtelTracer(serviceName?: string): Tracer | undefined {
  if (cachedOtelTracer) return cachedOtelTracer;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const otel = require('@opentelemetry/api') as {
      trace?: { getTracer: (name: string) => { startActiveSpan: (name: string, fn: (span: { end: () => void; setAttribute: (k: string, v: unknown) => void; recordException: (e: unknown) => void }) => Promise<unknown>) => Promise<unknown> } };
    };
    const tracer = otel.trace?.getTracer(serviceName ?? 'mcp-client-base');
    if (!tracer) return undefined;
    cachedOtelTracer = {
      async withSpan<T>(name: string, attrs: Record<string, unknown> | undefined, fn: () => Promise<T>): Promise<T> {
        return tracer.startActiveSpan(name, async (span) => {
          try {
            if (attrs) for (const [k, v] of Object.entries(attrs)) span.setAttribute(k, String(v));
            const result = await fn();
            span.end();
            return result as T;
          } catch (error) {
            span.recordException(error as Error);
            span.end();
            throw error;
          }
        }) as Promise<T>;
      },
    };
    return cachedOtelTracer;
  } catch {
    return undefined;
  }
}

export function resolveTracer(serviceName?: string, explicit?: Tracer): Tracer {
  if (explicit) return explicit;
  return tryLoadOtelTracer(serviceName) ?? new NoopTracer();
}

export function isTracingEnabled(tracing: { enabled?: boolean } | undefined): boolean {
  return tracing?.enabled === true;
}

export function createTracingMiddleware(tracer: Tracer, serverName: string): import('@modelcontextprotocol/client').Middleware {
  return createMiddleware(async (next, input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : String(input);
    return tracer.withSpan(`mcp.http ${serverName}`, { 'http.url': url, server: serverName }, () => next(input, init));
  });
}
