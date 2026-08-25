import { Client, InMemoryResponseCacheStore, UnauthorizedError, type Transport } from '@modelcontextprotocol/client';
import type {
  ClientBaseOptions,
  ElicitationHandlerInput,
  SamplingHandlerInput,
  ServerConfig,
} from '../types.js';
import { ConsoleLogger, type Logger } from '../observability/logger.js';
import {
  createHttpTransport,
  createStdioTransport,
  type TransportLoggerContext,
} from './transports.js';

export type SessionState = 'idle' | 'connecting' | 'connected' | 'closed';

export type SessionEvent =
  | { type: 'connected'; server: string }
  | { type: 'closed'; server: string; expected: boolean }
  | { type: 'error'; server: string; error: Error };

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
        await client.connect(transportOverride);
      } else {
        await this.openWithTransportFallback();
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
  }

  private async openWithTransportFallback(): Promise<void> {
    const ctx: TransportLoggerContext = { logger: this.log, serverName: this.name };
    const config = this.config;

    if (config.type === 'stdio') {
      this.client = this.createClient();
      const t = createStdioTransport(config, ctx);
      this.transport = t;
      await this.client.connect(t);
      return;
    }

    let lastError: Error | undefined;
    if (config.type === 'http' || config.type === 'auto') {
      try {
        this.client = this.createClient();
        const t = createHttpTransport({ ...config, type: 'http' }, ctx);
        this.transport = t;
        await this.client.connect(t);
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
    const sseTransport = createHttpTransport({ ...config, type: 'sse' }, ctx);
    this.transport = sseTransport;
    try {
      await this.client.connect(sseTransport);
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
