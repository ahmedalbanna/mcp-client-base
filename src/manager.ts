import type { Transport } from '@modelcontextprotocol/client';
import { McpSession, type SessionEvent, type SessionState } from './core/session.js';
import { Registry, type RegistrySnapshot } from './registry.js';
import { ConsoleLogger, type Logger } from './observability/logger.js';
import { isTracingEnabled, resolveTracer } from './observability/tracing.js';
import { SessionPool } from './pool/sessionPool.js';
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
  private readonly pools = new Map<string, SessionPool>();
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
    const pool = this.pools.get(name);
    if (pool) {
      const anyConnected = pool.connected.length > 0;
      if (anyConnected) return 'connected';
      // Return most relevant state among pooled sessions
      const states = pool.all.map((s) => s.state);
      if (states.includes('connecting')) return 'connecting';
      if (states.includes('closed')) return 'closed';
      return states[0];
    }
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
      if (this.sessions.has(name) || this.pools.has(name)) throw new Error(`Duplicate server name "${name}"`);
      const poolSize = Math.max(1, config.pool?.size ?? 1);
      const strategy = config.pool?.strategy ?? 'round-robin';
      const poolSessions: McpSession[] = [];
      for (let i = 0; i < poolSize; i++) {
        const internalName = poolSize > 1 ? `${name}__pool-${i}` : name;
        const session = new McpSession(internalName, config, {
          clientName: this.options.clientName,
          clientVersion: this.options.clientVersion,
          logger: this.log.child(`session:${internalName}`),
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
          onListChanged: (kind, _server) => {
            this.registry.invalidate(name);
            void kind;
          },
        });
        session.onEvent((event) => void this.handlePooledSessionEvent(event, name));
        poolSessions.push(session);
        this.backoffs.set(internalName, BackoffFromConfig(config));
      }
      const pool = new SessionPool(name, poolSessions, strategy);
      this.pools.set(name, pool);
      const primary = poolSessions[0]!;
      this.sessions.set(name, primary);
      this.registry.register(primary);
    }

    const connected: string[] = [];
    const failed: Array<{ name: string; error: Error }> = [];
    const allSessions = [...this.pools.values()].flatMap((p) => p.all);
    await Promise.all(
      allSessions.map(async (session) => {
        try {
          await this.connectWithRetry(session, true);
          // Track logical name for summary, deduped
          const logical = session.name.includes('__pool-') ? session.name.split('__pool-')[0]! : session.name;
          if (!connected.includes(logical)) {
            // Only count logical once, but track if any session in pool succeeded
            // We'll handle after all connects: check pools
          }
        } catch (error) {
          // Failures tracked per pool later
          void error;
        }
      }),
    );
    // Summarize per logical server: connected if any session in pool connected
    for (const [name, pool] of this.pools) {
      const anyConnected = pool.all.some((s) => s.state === 'connected');
      if (anyConnected) connected.push(name);
      else {
        // Find a representative error (first session's last error is not stored, so generic)
        failed.push({ name, error: new Error(`All ${pool.size} sessions failed for "${name}"`) });
      }
    }
    this.log.info('start complete', {
      connected,
      failed: failed.map((f) => f.name),
    });
    return { connected, failed };
  }

  async restart(serverName: string): Promise<void> {
    const pool = this.pools.get(serverName);
    if (!pool) throw new Error(`Unknown server "${serverName}"`);
    await Promise.all(pool.all.map((s) => this.connectWithRetry(s, false)));
  }

  getPool(name: string): SessionPool | undefined {
    return this.pools.get(name);
  }

  /** Hot-reload servers — zero-downtime diff: added/removed/changed. */
  async reload(newServers: ServerConfig[]): Promise<{ added: string[]; removed: string[]; updated: string[]; unchanged: string[] }> {
    const newByName = new Map<string, ServerConfig>();
    for (const c of newServers) {
      const name = c.name ?? defaultServerName(c);
      if (newByName.has(name)) throw new Error(`Duplicate server name "${name}" in new config`);
      newByName.set(name, { ...c, name });
    }
    const oldNames = new Set([...this.pools.keys()]);
    const newNames = new Set(newByName.keys());

    const added: string[] = [];
    const removed: string[] = [];
    const updated: string[] = [];
    const unchanged: string[] = [];

    // Removed
    for (const name of oldNames) {
      if (!newNames.has(name)) {
        const pool = this.pools.get(name)!;
        await pool.closeAll();
        this.registry.unregister(name);
        this.pools.delete(name);
        this.sessions.delete(name);
        this.backoffs.delete(name);
        // Also delete pooled internal backoffs
        for (const key of [...this.backoffs.keys()]) {
          if (key.startsWith(`${name}__pool-`)) this.backoffs.delete(key);
        }
        removed.push(name);
        this.log.info('server removed', { server: name });
      }
    }

    // Added / updated
    for (const [name, config] of newByName) {
      if (!oldNames.has(name)) {
        // Added
        const poolSize = Math.max(1, config.pool?.size ?? 1);
        const strategy = config.pool?.strategy ?? 'round-robin';
        const poolSessions: McpSession[] = [];
        for (let i = 0; i < poolSize; i++) {
          const internalName = poolSize > 1 ? `${name}__pool-${i}` : name;
          const session = new McpSession(internalName, config, {
            clientName: this.options.clientName,
            clientVersion: this.options.clientVersion,
            logger: this.log.child(`session:${internalName}`),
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
            onListChanged: (kind, _server) => {
              this.registry.invalidate(name);
              void kind;
            },
          });
          session.onEvent((event) => void this.handlePooledSessionEvent(event, name));
          poolSessions.push(session);
          this.backoffs.set(internalName, BackoffFromConfig(config));
        }
        const pool = new SessionPool(name, poolSessions, strategy);
        this.pools.set(name, pool);
        const primary = poolSessions[0]!;
        this.sessions.set(name, primary);
        this.registry.register(primary);
        // Connect all in pool
        await Promise.all(
          poolSessions.map(async (s) => {
            try {
              await this.connectWithRetry(s, true);
            } catch (error) {
              this.log.warn('new server connect failed', { server: s.name, error });
            }
          }),
        );
        added.push(name);
        this.log.info('server added', { server: name, poolSize });
      } else {
        // Check if config changed (deep compare via JSON)
        const oldPool = this.pools.get(name)!;
        const oldConfig = oldPool.all[0]?.config;
        const changed = JSON.stringify(oldConfig) !== JSON.stringify(config);
        if (changed) {
          await oldPool.closeAll();
          this.registry.unregister(name);
          this.pools.delete(name);
          this.sessions.delete(name);
          for (const key of [...this.backoffs.keys()]) {
            if (key === name || key.startsWith(`${name}__pool-`)) this.backoffs.delete(key);
          }
          // Recreate as added
          const poolSize = Math.max(1, config.pool?.size ?? 1);
          const strategy = config.pool?.strategy ?? 'round-robin';
          const poolSessions: McpSession[] = [];
          for (let i = 0; i < poolSize; i++) {
            const internalName = poolSize > 1 ? `${name}__pool-${i}` : name;
            const session = new McpSession(internalName, config, {
              clientName: this.options.clientName,
              clientVersion: this.options.clientVersion,
              logger: this.log.child(`session:${internalName}`),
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
              onListChanged: (kind, _server) => {
                this.registry.invalidate(name);
                void kind;
              },
            });
            session.onEvent((event) => void this.handlePooledSessionEvent(event, name));
            poolSessions.push(session);
            this.backoffs.set(internalName, BackoffFromConfig(config));
          }
          const pool = new SessionPool(name, poolSessions, strategy);
          this.pools.set(name, pool);
          const primary = poolSessions[0]!;
          this.sessions.set(name, primary);
          this.registry.register(primary);
          await Promise.all(
            poolSessions.map(async (s) => {
              try {
                await this.connectWithRetry(s, true);
              } catch (error) {
                this.log.warn('updated server connect failed', { server: s.name, error });
              }
            }),
          );
          updated.push(name);
          this.log.info('server updated', { server: name });
        } else {
          unchanged.push(name);
        }
      }
    }

    return { added, removed, updated, unchanged };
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

  private async handlePooledSessionEvent(event: SessionEvent, logicalName: string): Promise<void> {
    const logical = logicalName ?? (event.server.includes('__pool-') ? event.server.split('__pool-')[0]! : event.server);
    switch (event.type) {
      case 'connected':
        this.emit({ type: 'sessionConnected', server: logical });
        break;
      case 'closed': {
        this.emit({ type: 'sessionClosed', server: logical, expected: event.expected });
        if (!event.expected && !this.stopping) {
          // Find the specific pooled session that closed
          const pool = this.pools.get(logical);
          const target = pool?.all.find((s) => s.name === event.server) ?? this.sessions.get(logical);
          if (target) {
            this.log.info('unexpected close; reconnecting', { server: event.server, logical });
            this.connectWithRetry(target, false).catch(() => {
              this.emit({
                type: 'sessionFailed',
                server: logical,
                error: new Error(`reconnect exhausted for "${logical}"`),
              });
            });
          }
        }
        break;
      }
      case 'resourceUpdated':
        this.emit({ type: 'resourceUpdated', server: logical, uri: event.uri, params: event.params });
        break;
      case 'loggingMessage':
        this.emit({
          type: 'loggingMessage',
          server: logical,
          level: event.level,
          logger: event.logger,
          data: event.data,
        });
        break;
      case 'error':
        break;
    }
  }

  async health(): Promise<Array<{ server: string; healthy: boolean; detail?: string }>> {
    const results = await Promise.all(
      [...this.pools.entries()].map(async ([name, pool]) => {
        const primary = this.sessions.get(name)!;
        if (primary.state !== 'connected' && pool.connected.length === 0) {
          return { server: name, healthy: false, detail: `state=${primary.state} (${pool.state()})` };
        }
        try {
          // Ping via least-loaded pooled session
          const target = pool.connected[0] ?? primary;
          await target.ping(5_000);
          return { server: name, healthy: true };
        } catch (error) {
          return { server: name, healthy: false, detail: (error as Error).message };
        }
      }),
    );
    return results;
  }

  snapshot(): Promise<RegistrySnapshot> {
    return this.registry.snapshot();
  }

  async callTool(
    reference: string,
    args?: Record<string, unknown>,
    options?: number | CallProgressOptions,
  ): Promise<Awaited<ReturnType<Registry['callTool']>>> {
    const opts: CallProgressOptions | undefined =
      typeof options === 'number' ? { timeoutMs: options } : options;
    return this.withSpan('mcp.callTool', { tool: reference }, async () => {
      const resolved = await this.registry.resolveTool(reference);
      if (resolved) {
        const logical = resolved.session.name.includes('__pool-')
          ? resolved.session.name.split('__pool-')[0]!
          : resolved.session.name;
        const pool = this.pools.get(logical);
        if (pool && pool.size > 1) {
          const pooled = pool.acquire();
          try {
            const result = (await pooled.clientRef.callTool(
              { name: resolved.toolName, ...(args !== undefined ? { arguments: args } : {}) },
              this.buildRequestOptions(pooled, opts) as never,
            )) as import('@modelcontextprotocol/client').CallToolResult;
            return { result, server: logical, toolName: resolved.toolName };
          } finally {
            pool.release(pooled);
          }
        }
      }
      return this.registry.callTool(reference, args, opts);
    });
  }

  private buildRequestOptions(session: McpSession, opts?: CallProgressOptions): Record<string, unknown> | undefined {
    const configTimeout = 'timeoutMs' in session.config ? (session.config as { timeoutMs?: number }).timeoutMs : undefined;
    const out: Record<string, unknown> = {};
    const timeout = opts?.timeoutMs ?? configTimeout;
    if (timeout !== undefined) out.timeout = timeout;
    if (opts?.onprogress) out.onprogress = opts.onprogress;
    if (opts?.resetTimeoutOnProgress !== undefined) out.resetTimeoutOnProgress = opts.resetTimeoutOnProgress;
    if (opts?.maxTotalTimeout !== undefined) out.maxTotalTimeout = opts.maxTotalTimeout;
    return Object.keys(out).length > 0 ? out : undefined;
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
    const allSessions = [...this.pools.values()].flatMap((p) => p.all);
    if (this.options.revokeOnStop) {
      await Promise.all(
        allSessions.map(async (session) => {
          const revoked = await session.revokeCredentials().catch(() => false);
          if (revoked) this.log.info('credentials revoked on stop', { server: session.name });
        }),
      );
    }
    await Promise.all(allSessions.map((s) => s.close().catch(() => undefined)));
    for (const name of [...this.pools.keys()]) this.registry.unregister(name);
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
