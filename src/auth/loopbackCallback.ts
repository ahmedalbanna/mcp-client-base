import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface LoopbackListenerOptions {
  /** Preferred port; `0` picks a random free port. Default 8090. */
  preferredPort?: number;
  /** Path that carries the authorization response. Default `/callback`. */
  path?: string;
  /** Give up waiting after this long. Default 300_000 ms. */
  timeoutMs?: number;
}

export interface LoopbackListener {
  /** Actual `http://127.0.0.1:<port><path>` the listener serves. */
  readonly url: URL;
  /** Resolves with the redirect query parameters; rejects on timeout. */
  waitForCallback(): Promise<URLSearchParams>;
  /** Idempotent shutdown. Called automatically once a callback is delivered. */
  close(): Promise<void>;
}

const SUCCESS_PAGE = `<!doctype html><title>MCP sign-in complete</title>
<body style="font-family:sans-serif;text-align:center;padding-top:4rem">
<h2>&#10003; Authorization complete</h2>
<p>You can close this tab and return to your terminal.</p></body>`;

function send(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' });
  res.end(body);
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/**
 * Local HTTP listener that captures the OAuth authorization-code redirect
 * (RFC 8252 §7.3 loopback pattern). Unrelated paths get a 404 so browser
 * prefetches/favicons don't consume the response.
 */
export function startLoopbackCallbackListener(
  options: LoopbackListenerOptions = {},
): Promise<LoopbackListener> {
  const preferredPort = options.preferredPort ?? 8090;
  const path = normalizePath(options.path ?? '/callback');
  const timeoutMs = options.timeoutMs ?? 300_000;

  let server: Server | undefined;
  let timer: NodeJS.Timeout | undefined;
  let pendingResolve: ((params: URLSearchParams) => void) | undefined;
  let pendingReject: ((error: Error) => void) | undefined;
  let closed = false;

  async function cleanup(): Promise<void> {
    if (closed) return;
    closed = true;
    if (timer) clearTimeout(timer);
    timer = undefined;
    const s = server;
    server = undefined;
    if (!s) return;
    await new Promise<void>((done) => s.close(() => done()));
  }

  return new Promise<LoopbackListener>((resolveStart, rejectStart) => {
    server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      if (url.pathname !== path) {
        send(res, 404, 'not found');
        return;
      }
      const params = url.searchParams;
      const error = params.get('error');
      send(res, 200, error ? `<title>Sign-in failed</title><p>Sign-in failed: ${escapeHtml(error)}</p>` : SUCCESS_PAGE);
      const resolve = pendingResolve;
      pendingResolve = undefined;
      pendingReject = undefined;
      void cleanup();
      resolve?.(params);
    });

    server.once('error', (error: NodeJS.ErrnoException) => {
      void cleanup();
      rejectStart(
        error.code === 'EADDRINUSE'
          ? new Error(`Loopback port ${preferredPort} is already in use; set "redirectPort" in the auth config`)
          : error,
      );
    });

    server.listen(preferredPort, '127.0.0.1', () => {
      const address = server!.address() as AddressInfo;
      const url = new URL(path, `http://127.0.0.1:${address.port}`);
      timer = setTimeout(() => {
        const reject = pendingReject;
        pendingResolve = undefined;
        pendingReject = undefined;
        void cleanup();
        reject?.(new Error(`Timed out after ${timeoutMs} ms waiting for the OAuth redirect on ${url.href}`));
      }, timeoutMs);

      resolveStart({
        url,
        waitForCallback: () =>
          new Promise<URLSearchParams>((res, rej) => {
            if (closed) {
              rej(new Error('Loopback listener already closed'));
              return;
            }
            pendingResolve = res;
            pendingReject = rej;
          }),
        close: () => cleanup(),
      });
    });
  });
}

function normalizePath(p: string): string {
  if (!p.startsWith('/')) p = `/${p}`;
  return p.replace(/\/+$/, '') || '/';
}
