import { join } from 'node:path';
import { Client, InMemoryResponseCacheStore, UnauthorizedError, type OAuthClientMetadata, type Transport } from '@modelcontextprotocol/client';
import { AuthConfigError } from '../types.js';
import type {
  AuthConfig,
  ClientBaseOptions,
  ElicitationHandlerInput,
  HttpServerConfig,
  SamplingHandlerInput,
  ServerConfig,
} from '../types.js';
import type { OAuthClientProvider } from '@modelcontextprotocol/client';
import { revokeTokens } from '../auth/revoke.js';
import { startLoopbackCallbackListener, type LoopbackListener } from '../auth/loopbackCallback.js';
import { FileOAuthProvider, StatefulOAuthProviderBase } from '../auth/providers.js';
import { KeychainOAuthProvider } from '../auth/keychainProvider.js';
import { ConsoleLogger, type Logger } from '../observability/logger.js';
import { DiscoveryCache } from '../utils/discoveryCache.js';
import { createTracingMiddleware, isTracingEnabled, resolveTracer } from '../observability/tracing.js';
import {
  createHttpTransport,
  createStdioTransport,
  type TransportLoggerContext,
} from './transports.js';

export type SessionState = 'idle' | 'connecting' | 'connected' | 'closed';

export type SessionEvent =
  | { type: 'connected'; server: string }
  | { type: 'closed'; server: string; expected: boolean }
  | { type: 'error'; server: string; error: Error }
  | { type: 'resourceUpdated'; server: string; uri: string; params: unknown }
  | { type: 'loggingMessage'; server: string; level: string; logger?: string; data: unknown };

export type SessionEventHandler = (event: SessionEvent) => void;

export interface McpSessionOptions extends ClientBaseOptions {
  onListChanged?(kind: 'tools' | 'resources' | 'prompts', serverName: string): void;
}

type ElicitParams = {
  mode?: string;
  message?: string;
  requestedSchema?: unknown;
  url?: string;
};

export class McpSession {
  readonly name: string;
  readonly config: ServerConfig;
  private readonly options: McpSessionOptions;
  private readonly log: Logger;
  private client?: Client;
  private transport?: Transport & { terminateSession?: () => Promise<void> };
  private _state: SessionState = 'idle';
  private closingIntentionally = false;
  private suppressCloseEvents = false;
  private handlers = new Set<SessionEventHandler>();

  constructor(name: string, config: ServerConfig, options: McpSessionOptions) {
    this.name = name;
    this.config = config;
    this.options = options;
    this.log = (options.logger as Logger | undefined) ?? new ConsoleLogger();
    if (!options.logger) this.log = this.log.child(`session:${name}`);
  }

  get state(): SessionState {
    return this._state;
  }

  get clientRef(): Client {
    if (!this.client || this._state !== 'connected') {
      throw new Error(`Session "${this.name}" is not connected`);
    }
    return this.client;
  }

  get serverCapabilities() {
    return this.client?.getServerCapabilities();
  }

  get serverVersion() {
    return this.client?.getServerVersion();
  }

  get instructions(): string | undefined {
    return this.client?.getInstructions();
  }

  get negotiatedProtocolVersion(): string | undefined {
    return (
      this.client as unknown as { getNegotiatedProtocolVersion?: () => string } | undefined
    )?.getNegotiatedProtocolVersion?.();
  }

  onEvent(handler: SessionEventHandler): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  private emit(event: SessionEvent): void {
    for (const handler of this.handlers) {
      try {
        handler(event);
      } catch {
        // listener errors must never break session lifecycle
      }
    }
  }

  private get discoveryCache(): DiscoveryCache | undefined {
    const path = this.options.discoveryCachePath;
    if (!path) return undefined;
    return new DiscoveryCache(path);
  }

  private get connectOptions(): { prior?: unknown } | undefined {
    const prior = this.discoveryCache?.load(this.name);
    if (!prior) return undefined;
    return { prior: prior as never };
  }

  async connect(transportOverride?: Transport): Promise<void> {
    if (this._state === 'connecting')
      throw new Error(`Session "${this.name}" is already connecting`);
    if (this._state === 'connected') throw new Error(`Session "${this.name}" is already connected`);
    this.closingIntentionally = false;
    this._state = 'connecting';
    try {
      if (transportOverride) {
        const client = this.createClient();
        this.client = client;
        this.transport = transportOverride as Transport & {
          terminateSession?: () => Promise<void>;
        };
        await client.connect(transportOverride, this.connectOptions as never);
      } else {
        await this.openWithTransportFallback();
      }
      // Persist discovery verdict for hosts in auto mode
      try {
        const verdict = this.client?.getDiscoverResult?.() as unknown;
        if (verdict !== undefined) this.discoveryCache?.save(this.name, verdict as never);
      } catch {
        // best-effort
      }
      // Apply logging level when requested
      if (this.options.loggingLevel) {
        await this.client?.setLoggingLevel(this.options.loggingLevel).catch((error: Error) => {
          this.log.warn('setLoggingLevel failed', { level: this.options.loggingLevel, error });
        });
      }
      this._state = 'connected';
      this.log.info('connected', { server: this.name, version: this.serverVersion });
      this.emit({ type: 'connected', server: this.name });
    } catch (error) {
      this._state = 'closed';
      this.emit({ type: 'error', server: this.name, error: error as Error });
      throw error;
    }
  }

  private createClient(): Client {
    const capabilities: Record<string, unknown> = {};
    if (this.options.samplingHandler) capabilities['sampling'] = {};
    if (this.options.elicitationHandler) capabilities['elicitation'] = { form: {}, url: {} };

    const listChangedConfig = this.options.onListChanged
      ? {
          tools: { onChanged: () => this.options.onListChanged?.('tools', this.name) },
          resources: { onChanged: () => this.options.onListChanged?.('resources', this.name) },
          prompts: { onChanged: () => this.options.onListChanged?.('prompts', this.name) },
        }
      : undefined;

    const cache = this.options.cache;

    const client = new Client(
      { name: this.options.clientName, version: this.options.clientVersion },
      {
        ...(Object.keys(capabilities).length > 0 ? { capabilities } : {}),
        ...(listChangedConfig ? { listChanged: listChangedConfig } : {}),
        ...(this.options.versionNegotiation ? { versionNegotiation: this.options.versionNegotiation } : {}),
        ...(this.options.inputRequiredMaxRounds !== undefined
          ? { inputRequired: { maxRounds: this.options.inputRequiredMaxRounds } }
          : {}),
        ...(this.options.listMaxPages !== undefined ? { listMaxPages: this.options.listMaxPages } : {}),
        ...(cache
          ? {
              responseCacheStore: new InMemoryResponseCacheStore({
                ...(cache.maxEntries !== undefined ? { maxEntries: cache.maxEntries } : {}),
              }),
              ...(cache.ttlMs !== undefined ? { defaultCacheTtlMs: cache.ttlMs } : {}),
              ...(cache.partition !== undefined ? { cachePartition: cache.partition } : {}),
            }
          : {}),
      },
    );
    this.attachClientHandlers(client);
    return client;
  }

  private attachClientHandlers(client: Client): void {
    client.onclose = () => {
      if (this._state === 'closed' || this.suppressCloseEvents) return;
      this._state = 'closed';
      this.log.warn('connection closed', {
        server: this.name,
        intentional: this.closingIntentionally,
      });
      this.emit({ type: 'closed', server: this.name, expected: this.closingIntentionally });
    };
    client.onerror = (error) => {
      this.log.error('client error', { error });
      this.emit({ type: 'error', server: this.name, error });
    };

    if (this.options.elicitationHandler) {
      const handlerFn = this.options.elicitationHandler;
      client.setRequestHandler('elicitation/create', async (request) =>
        handlerFn(normalizeElicitParams(request.params as unknown as ElicitParams)),
      );
    }

    if (this.options.samplingHandler) {
      const handlerFn = this.options.samplingHandler;
      client.setRequestHandler('sampling/createMessage', async (request) => {
        const params = request.params as unknown as SamplingHandlerInput & Record<string, unknown>;
        return handlerFn({
          messages: params.messages ?? [],
          ...(params.systemPrompt !== undefined ? { systemPrompt: params.systemPrompt } : {}),
          ...(params.maxTokens !== undefined ? { maxTokens: params.maxTokens } : {}),
        });
      });
    }

    // Forward server log messages to the configured handler + structured logger
    const loggingCb = this.options.onLoggingMessage;
    if (loggingCb || this.options.loggingLevel) {
      try {
        (client as unknown as { setNotificationHandler: (m: string, h: (n: unknown) => void) => void }).setNotificationHandler(
          'notifications/message',
          (notification: unknown) => {
            const params = (notification as { params?: { level?: string; logger?: string; data?: unknown } }).params ?? {};
            const level = String(params.level ?? 'info');
            const entry = { server: this.name, level, logger: params.logger, data: params.data };
            this.log.debug('server log', entry as unknown as Record<string, unknown>);
            loggingCb?.({ level: level as never, logger: params.logger, data: params.data, server: this.name });
            this.emit({ type: 'loggingMessage', server: this.name, level, logger: params.logger, data: params.data });
          },
        );
      } catch {
        // server does not advertise logging — ignore
      }
    }

    // Surface resource update notifications as session events
    try {
      (client as unknown as { setNotificationHandler: (m: string, h: (n: unknown) => void) => void }).setNotificationHandler(
        'notifications/resources/updated',
        (notification: unknown) => {
          const params = (notification as { params?: { uri?: string } }).params ?? {};
          const uri = String(params.uri ?? '');
          this.emit({ type: 'resourceUpdated', server: this.name, uri, params });
        },
      );
    } catch {
      // ignore
    }
  }

  /**
   * End-user OAuth flow for `auth.kind: "oauth-browser"`:
   * loopback listener → (SDK drives discovery/DCR/redirect during connect) →
   * browser opens → callback captured → state validated → finishAuth on the
   * failed transport → reconnect once on a fresh transport with stored tokens.
   */
  private async openWithBrowserFlow(ctx: TransportLoggerContext): Promise<void> {
    const config = this.config as HttpServerConfig;
    const authCfg = config.auth as Extract<AuthConfig, { kind: 'oauth-browser' }>;
    if (config.type === 'sse') throw new Error('auth.kind "oauth-browser" requires an http/auto transport');

    const redirectPort = authCfg.redirectPort ?? 8090;
    const redirectPath = authCfg.redirectPath ?? '/callback';
    const host = new URL(config.url).host;

    const provider = this.buildBrowserAuthProvider(authCfg, host);
    this.oauthProvider = provider;

    // Start listening before the first connect attempt so the authorize URL is
    // live the moment the SDK redirects. Skipped when stored tokens exist.
    const alreadyAuthorized = ((await provider.tokens())?.access_token?.length ?? 0) > 0;
    let listener: LoopbackListener | undefined;
    if (!alreadyAuthorized) {
      listener = await startLoopbackCallbackListener({
        preferredPort: redirectPort,
        path: redirectPath,
        timeoutMs: this.options.browserAuth?.timeoutMs,
      });
      this.log.info('waiting for browser authorization', {
        server: this.name,
        callbackUrl: listener.url.href,
      });
    }

    try {
      await this.connectBrowserAttempt(provider, ctx);
      return;
    } catch (error) {
      if (!(error instanceof UnauthorizedError)) throw error;
      if (!listener) {
        // Tokens existed but were rejected (expired/revoked) — start listener now for re-auth.
        listener = await startLoopbackCallbackListener({
          preferredPort: redirectPort,
          path: redirectPath,
          timeoutMs: this.options.browserAuth?.timeoutMs,
        });
        this.log.info('re-authorization required; waiting on loopback', {
          server: this.name,
          callbackUrl: listener.url.href,
        });
      }
      this.log.info('authorization required; completing browser flow', { server: this.name });

      const authorizeUrl = provider.lastRedirectUrl;
      if (authorizeUrl) this.handleAuthorizeRedirect(authorizeUrl);

      const params = await listener.waitForCallback();

      const expectedState = provider.lastState;
      if (expectedState && params.get('state') !== expectedState) {
        throw new AuthConfigError('OAuth state mismatch — aborting (possible mix-up attack)');
      }

      const finisher = this.transport as unknown as { finishAuth?: (p: URLSearchParams) => Promise<void> };
      if (typeof finisher.finishAuth !== 'function') {
        throw new Error('Transport does not support finishAuth; cannot complete browser flow');
      }
      await finisher.finishAuth(params);
      // Fresh transport + client — a started transport cannot be restarted.
      await this.abandonClient();
      await this.connectBrowserAttempt(provider, ctx);
    } finally {
      await listener?.close().catch(() => undefined);
    }
  }

  private buildBrowserAuthProvider(
    authCfg: Extract<AuthConfig, { kind: 'oauth-browser' }>,
    host: string,
  ): StatefulOAuthProviderBase {
    const redirectPort = authCfg.redirectPort ?? 8090;
    const redirectPath = authCfg.redirectPath ?? '/callback';
    const redirectUrl = `http://127.0.0.1:${redirectPort}${redirectPath}`;
    const clientMetadata: OAuthClientMetadata = {
      client_name: authCfg.clientName ?? this.options.clientName,
      redirect_uris: [redirectUrl],
      application_type: 'native',
      ...(authCfg.scope ? { scope: authCfg.scope } : {}),
    };
    const onRedirect = (url: URL): void => this.handleAuthorizeRedirect(url);

    if ((authCfg.tokenStore ?? 'file') === 'keychain') {
      return new KeychainOAuthProvider({
        service: 'mcp-client-base',
        account: authCfg.tokenStoreAccount ?? host,
        clientMetadata,
        redirectUrl,
        onRedirect,
      });
    }
    return new FileOAuthProvider({
      filePath: authCfg.tokenStorePath ?? join('.tokens', `${host}.json`),
      clientMetadata,
      redirectUrl,
      onRedirect,
    });
  }

  private extraMiddlewares(): ReturnType<typeof createTracingMiddleware>[] {
    const extras: ReturnType<typeof createTracingMiddleware>[] = [...((this.options.fetchMiddlewares ?? []) as ReturnType<typeof createTracingMiddleware>[])];
    if (isTracingEnabled(this.options.tracing)) {
      const tracer = resolveTracer(this.options.tracing?.serviceName, this.options.tracing?.tracer);
      extras.push(createTracingMiddleware(tracer, this.name));
    }
    return extras;
  }

  private async connectBrowserAttempt(
    provider: OAuthClientProvider,
    ctx: TransportLoggerContext,
  ): Promise<void> {
    const config = this.config as HttpServerConfig;
    this.client = this.createClient();
    const t = await createHttpTransport({ ...config, type: 'http' }, ctx, provider, this.extraMiddlewares());
    this.transport = t;
    await this.client.connect(t, this.connectOptions as never);
  }

  private oauthProvider: StatefulOAuthProviderBase | undefined;

  private handleAuthorizeRedirect(url: URL): void {
    const opener = this.options.browserAuth?.openBrowser;
    if (opener) void opener(url);
    else console.error(`\n[oauth] Open this URL to authorize:\n${url.toString()}\n`);
  }

  private async openWithTransportFallback(): Promise<void> {
    const ctx: TransportLoggerContext = { logger: this.log, serverName: this.name };
    const config = this.config;

    if (config.type === 'stdio') {
      this.client = this.createClient();
      const t = createStdioTransport(config, ctx);
      this.transport = t;
      await this.client.connect(t, this.connectOptions as never);
      return;
    }

    if (config.auth?.kind === 'oauth-browser') {
      await this.openWithBrowserFlow(ctx);
      return;
    }

    let lastError: Error | undefined;
    if (config.type === 'http' || config.type === 'auto') {
      try {
        this.client = this.createClient();
        const t = await createHttpTransport({ ...config, type: 'http' }, ctx, undefined, this.extraMiddlewares());
        this.transport = t;
        await this.client.connect(t, this.connectOptions as never);
        return;
      } catch (error) {
        lastError = error as Error;
        if (error instanceof UnauthorizedError || config.type === 'http') throw error;
        this.log.info('streamable HTTP failed; falling back to SSE', {
          server: this.name,
          error: (error as Error).message,
        });
        await this.abandonClient().catch(() => undefined);
      }
    }

    this.client = this.createClient();
    const sseTransport = await createHttpTransport({ ...config, type: 'sse' }, ctx, undefined, this.extraMiddlewares());
    this.transport = sseTransport;
    try {
      await this.client.connect(sseTransport, this.connectOptions as never);
    } catch (error) {
      throw lastError ?? error;
    }
  }

  private async abandonClient(): Promise<void> {
    const client = this.client;
    const transport = this.transport;
    this.client = undefined;
    this.transport = undefined;
    if (!client) return;
    this.suppressCloseEvents = true;
    try {
      await client.close();
    } catch {
      // ignore
    } finally {
      this.suppressCloseEvents = false;
    }
    void transport;
  }

  async ping(timeoutMs = 10_000): Promise<void> {
    await this.clientRef.ping({ timeout: timeoutMs });
  }

  async setLoggingLevel(level: import('@modelcontextprotocol/client').LoggingLevel): Promise<void> {
    await this.clientRef.setLoggingLevel(level);
  }

  /**
   * Best-effort RFC 7009 revocation of stored OAuth tokens (browser flow only).
   * Returns `true` when the server confirmed; never throws.
   */
  async revokeCredentials(): Promise<boolean> {
    const provider = this.oauthProvider;
    if (!provider) return false;
    const tokens = await provider.tokens();
    if (!tokens) return false;
    const discovery = (await provider.discoveryState()) as unknown as {
      authorizationServerMetadata?: { issuer?: string };
    };
    const issuer = discovery?.authorizationServerMetadata?.issuer;
    if (!issuer) return false;
    const clientInfo = await provider.clientInformation({ issuer }).catch(() => undefined);
    const clientId =
      clientInfo && 'client_id' in clientInfo ? String(clientInfo.client_id) : undefined;
    if (!clientId) return false;
    const revoked = await revokeTokens({
      issuerUrl: issuer,
      token: String(tokens.access_token),
      clientId,
    });
    if (revoked) {
      await provider.invalidateCredentials('tokens');
      this.log.info('oauth tokens revoked', { server: this.name });
    }
    return revoked;
  }

  async close(): Promise<void> {
    if (!this.client && !this.transport) {
      this._state = 'closed';
      return;
    }
    this.closingIntentionally = true;
    const client = this.client;
    const transport = this.transport;
    this.client = undefined;
    this.transport = undefined;
    try {
      await transport?.terminateSession?.();
    } catch {
      // best-effort
    }
    if (client) {
      // client.onclose fires here and emits the expected-close event
      await client.close().catch(() => undefined);
    }
    this._state = 'closed';
  }
}

function normalizeElicitParams(params: ElicitParams): ElicitationHandlerInput {
  return {
    mode: params.mode === 'url' ? 'url' : 'form',
    ...(params.message !== undefined ? { message: params.message } : {}),
    ...(params.requestedSchema !== undefined ? { requestedSchema: params.requestedSchema } : {}),
    ...(params.url !== undefined ? { url: params.url } : {}),
  };
}
