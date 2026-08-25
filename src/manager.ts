import type { Transport } from '@modelcontextprotocol/client';
import { McpSession, type SessionEvent, type SessionState } from './core/session.js';
import { Registry, type RegistrySnapshot } from './registry.js';
import { ConsoleLogger, type Logger } from './observability/logger.js';
import { isTracingEnabled, resolveTracer } from './observability/tracing.js';
import { ExponentialBackoff, TimerSet } from './utils/backoff.js';
import type { CallProgressOptions, ClientBaseOptions, ServerConfig, Tracer } from './types.js';

export interface ManagerOptions extends ClientBaseOptions {
  servers: ServerConfig[];
  /** Test seam: override transport creation per server config. */
  transportFactory?(config: ServerConfig): Transport | Promise<Transport>;
  /**
   * Best-effort RFC 7009 token revocation on `stop()` for browser-flow
   * sessions that hold OAuth credentials. Default false.
   */
  revokeOnStop?: boolean;
}

export type ManagerEvent =
  | { type: 'sessionConnected'; server: string }
  | { type: 'sessionClosed'; server: string; expected: boolean }
  | { type: 'sessionFailed'; server: string; error: Error }
  | { type: 'sessionReconnecting'; server: string; attempt: number; delayMs: number }
  | { type: 'resourceUpdated'; server: string; uri: string; params: unknown }
  | { type: 'loggingMessage'; server: string; level: string; logger?: string; data: unknown };

export type ManagerEventHandler = (event: ManagerEvent) => void;

export interface StartSummary {
  connected: string[];
  failed: Array<{ name: string; error: Error }>;
}

export class McpClientManager {
  readonly registry: Registry;
  private readonly options: ManagerOptions;
  private readonly log: Logger;
  private readonly sessions = new Map<string, McpSession>();
  private readonly reconnectTimers = new TimerSet();
  private readonly backoffs = new Map<string, ExponentialBackoff>();
  private readonly handlers = new Set<ManagerEventHandler>();
  private readonly tracer: Tracer;
  private started = false;
  private stopping = false;

  constructor(options: ManagerOptions) {
    this.options = options;
    this.log = (options.logger as Logger | undefined) ?? new ConsoleLogger({ scope: 'manager' });
    this.registry = new Registry(this.log);
    this.tracer = resolveTracer(options.tracing?.serviceName, options.tracing?.tracer);
  }

  private withSpan<T>(name: string, attrs: Record<string, unknown> | undefined, fn: () => Promise<T>): Promise<T> {
    if (!isTracingEnabled(this.options.tracing)) return fn();
    return this.tracer.withSpan(name, attrs, fn);
  }

  get sessionNames(): string[] {
    return [...this.sessions.keys()];
  }

  getSession(name: string): McpSession | undefined {
    return this.sessions.get(name);
  }

  state(name: string): SessionState | undefined {
    return this.sessions.get(name)?.state;
  }

  onEvent(handler: ManagerEventHandler): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  private emit(event: ManagerEvent): void {
    for (const handler of this.handlers) {
      try {
        handler(event);
      } catch {
        // listener isolation
      }
    }
  }

  async start(): Promise<StartSummary> {
    if (this.started) throw new Error('Manager already started');
    this.started = true;
    this.stopping = false;

    const configs = this.options.servers;
    for (const config of configs) {
      const name = config.name ?? defaultServerName(config);
      if (this.sessions.has(name)) throw new Error(`Duplicate server name "${name}"`);
      const session = new McpSession(name, config, {
        clientName: this.options.clientName,
        clientVersion: this.options.clientVersion,
        logger: this.log.child(`session:${name}`),
        elicitationHandler: this.options.elicitationHandler,
        samplingHandler: this.options.samplingHandler,
        inputRequiredMaxRounds: this.options.inputRequiredMaxRounds,
        listMaxPages: this.options.listMaxPages,
        browserAuth: this.options.browserAuth,
        cache: this.options.cache,
        versionNegotiation: this.options.versionNegotiation,
        discoveryCachePath: this.options.discoveryCachePath,
        loggingLevel: this.options.loggingLevel,
        onLoggingMessage: this.options.onLoggingMessage,
        fetchMiddlewares: this.options.fetchMiddlewares,
        tracing: this.options.tracing,
        onListChanged: (kind, server) => {
          this.registry.invalidate(server);
          void kind;
        },
      });
      session.onEvent((event) => void this.handleSessionEvent(event));
      this.sessions.set(name, session);
      this.registry.register(session);
      this.backoffs.set(name, BackoffFromConfig(config));
    }

    const connected: string[] = [];
    const failed: Array<{ name: string; error: Error }> = [];
    await Promise.all(
      [...this.sessions.values()].map(async (session) => {
        try {
          await this.connectWithRetry(session, true);
          connected.push(session.name);
        } catch (error) {
          failed.push({ name: session.name, error: error as Error });
        }
      }),
    );
    this.log.info('start complete', {
      connected,
      failed: failed.map((f) => f.name),
    });
    return { connected, failed };
  }

  async restart(serverName: string): Promise<void> {
    const session = this.sessions.get(serverName);
    if (!session) throw new Error(`Unknown server "${serverName}"`);
    await this.connectWithRetry(session, false);
  }

  private async connectWithRetry(session: McpSession, initial: boolean): Promise<void> {
    const config = session.config;
    const policy = config.reconnect ?? {};
    const enabled = policy.enabled !== false;
    const maxRetries = policy.maxRetries ?? (initial ? 0 : Infinity);

    let attempt = 0;
    for (;;) {
      try {
        const transportOverride = this.options.transportFactory
          ? await this.options.transportFactory(config)
          : undefined;
        await session.connect(transportOverride);
        this.backoffs.get(session.name)?.reset();
        return;
      } catch (error) {
        if (!enabled || attempt >= maxRetries || this.stopping) throw error;
        attempt += 1;
        const delayMs = this.backoffs.get(session.name)!.next();
        this.log.warn('connect failed; scheduling retry', {
          server: session.name,
          attempt,
          delayMs,
          error,
        });
        this.emit({
          type: 'sessionReconnecting',
          server: session.name,
          attempt,
          delayMs,
        });
        await new Promise<void>((resolve) => this.reconnectTimers.schedule(resolve, delayMs));
        if (this.stopping) throw error;
      }
    }
  }

  private async handleSessionEvent(event: SessionEvent): Promise<void> {
    switch (event.type) {
      case 'connected':
        this.emit({ type: 'sessionConnected', server: event.server });
        break;
      case 'closed':
        this.emit({ type: 'sessionClosed', server: event.server, expected: event.expected });
        if (!event.expected && !this.stopping) {
          const session = this.sessions.get(event.server);
          if (session) {
            this.log.info('unexpected close; reconnecting', { server: event.server });
            this.connectWithRetry(session, false).catch(() => {
              this.emit({
                type: 'sessionFailed',
                server: event.server,
                error: new Error(`reconnect exhausted for "${event.server}"`),
              });
            });
          }
        }
        break;
      case 'resourceUpdated':
        this.emit({ type: 'resourceUpdated', server: event.server, uri: event.uri, params: event.params });
        break;
      case 'loggingMessage':
        this.emit({
          type: 'loggingMessage',
          server: event.server,
          level: event.level,
          logger: event.logger,
          data: event.data,
        });
        break;
      case 'error':
        // transport-level noise is logged by sessions; surfaced via events only
        break;
    }
  }

  async health(): Promise<Array<{ server: string; healthy: boolean; detail?: string }>> {
    const results = await Promise.all(
      [...this.sessions.values()].map(async (session) => {
        if (session.state !== 'connected') {
          return { server: session.name, healthy: false, detail: `state=${session.state}` };
        }
        try {
          await session.ping(5_000);
          return { server: session.name, healthy: true };
        } catch (error) {
          return { server: session.name, healthy: false, detail: (error as Error).message };
        }
      }),
    );
    return results;
  }

  snapshot(): Promise<RegistrySnapshot> {
    return this.registry.snapshot();
  }

  callTool(
    reference: string,
    args?: Record<string, unknown>,
    options?: number | CallProgressOptions,
  ): Promise<Awaited<ReturnType<Registry['callTool']>>> {
    const opts: CallProgressOptions | undefined =
      typeof options === 'number' ? { timeoutMs: options } : options;
    return this.withSpan('mcp.callTool', { tool: reference }, () => this.registry.callTool(reference, args, opts));
  }

  readResource(uri: string) {
    return this.withSpan('mcp.readResource', { uri }, () => this.registry.readResource(uri));
  }

  getPrompt(name: string, args?: Record<string, string>) {
    return this.withSpan('mcp.getPrompt', { prompt: name }, () => this.registry.getPrompt(name, args));
  }

  subscribeResource(uri: string, serverHint?: string) {
    return this.registry.subscribeResource(uri, serverHint);
  }

  unsubscribeResource(uri: string, serverHint?: string) {
    return this.registry.unsubscribeResource(uri, serverHint);
  }

  complete(params: import('@modelcontextprotocol/client').CompleteRequest['params'], serverHint?: string) {
    return this.registry.complete(params, serverHint);
  }

  async setLoggingLevel(level: import('@modelcontextprotocol/client').LoggingLevel, serverHint?: string): Promise<void> {
    const targets = serverHint ? [this.sessions.get(serverHint)].filter(Boolean) as McpSession[] : [...this.sessions.values()];
    if (serverHint && targets.length === 0) throw new Error(`Unknown server "${serverHint}"`);
    await Promise.all(targets.filter((s) => s.state === 'connected').map((s) => s.setLoggingLevel(level)));
  }

  listTasks(server: string, options?: CallProgressOptions) {
    return this.registry.listTasks(server, options);
  }

  getTask(server: string, taskId: string, options?: CallProgressOptions) {
    return this.registry.getTask(server, taskId, options);
  }

  getTaskPayload(server: string, taskId: string, options?: CallProgressOptions) {
    return this.registry.getTaskPayload(server, taskId, options);
  }

  cancelTask(server: string, taskId: string, options?: CallProgressOptions) {
    return this.registry.cancelTask(server, taskId, options);
  }

  pollTask(
    server: string,
    taskId: string,
    options?: { intervalMs?: number; timeoutMs?: number; onprogress?: (task: unknown) => void },
  ) {
    return this.registry.pollTask(server, taskId, options);
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.reconnectTimers.clearAll();
    if (this.options.revokeOnStop) {
      await Promise.all(
        [...this.sessions.values()].map(async (session) => {
          const revoked = await session.revokeCredentials().catch(() => false);
          if (revoked) this.log.info('credentials revoked on stop', { server: session.name });
        }),
      );
    }
    await Promise.all([...this.sessions.values()].map((s) => s.close().catch(() => undefined)));
    for (const name of [...this.sessions.keys()]) this.registry.unregister(name);
    this.started = false;
    this.log.info('stopped');
  }
}

function defaultServerName(config: ServerConfig): string {
  if ('command' in config) return `${config.command}`;
  return new URL(config.url).host;
}

function BackoffFromConfig(config: ServerConfig): ExponentialBackoff {
  const policy = config.reconnect ?? {};
  return new ExponentialBackoff({
    ...(policy.initialDelayMs !== undefined ? { initialDelayMs: policy.initialDelayMs } : {}),
    ...(policy.maxDelayMs !== undefined ? { maxDelayMs: policy.maxDelayMs } : {}),
  });
}
