import { readFileSync } from 'node:fs';
import {
  ClientCredentialsProvider,
  CrossAppAccessProvider,
  PrivateKeyJwtProvider,
  type AssertionCallback,
  type AuthProvider,
  type LoggingLevel,
  type Middleware,
  type OAuthClientProvider,
  type ProgressCallback,
  type VersionNegotiationOptions,
} from '@modelcontextprotocol/client';

export type TransportKind = 'stdio' | 'http' | 'sse' | 'auto';

interface ServerConfigBase {
  /** Unique local name used for namespacing tools/resources/prompts. */
  name?: string;
  timeoutMs?: number;
  reconnect?: {
    enabled?: boolean;
    maxRetries?: number;
    initialDelayMs?: number;
    maxDelayMs?: number;
  };
  /** Connection pool — multiple sessions per upstream for horizontal scale. */
  pool?: {
    size?: number;
    strategy?: 'round-robin' | 'least-loaded';
  };
}

export interface StdioServerConfig extends ServerConfigBase {
  type: 'stdio';
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

export type StaticAuthConfig = {
  kind: 'bearer';
  token: string;
};

export type ClientCredentialsAuthConfig = {
  kind: 'oauth-client-credentials';
  clientId: string;
  clientSecret: string;
  expectedIssuer?: string;
  scope?: string;
};

export type PrivateKeyJwtAuthConfig = {
  kind: 'oauth-private-key-jwt';
  clientId: string;
  /**
   * PEM string, or one of the alternative sources below.
   * Prefer `privateKeyFile` / `privateKeyEnv` over inlining secrets in config.
   */
  privateKey?: string;
  privateKeyFile?: string;
  /** Environment variable holding the PEM. */
  privateKeyEnv?: string;
  /** Inline JWK object (private key). */
  jwk?: Record<string, unknown>;
  algorithm?: string;
  scope?: string;
};

/**
 * End-user browser flow via authorization code + loopback redirect
 * (`http://localhost:<redirectPort><redirectPath>`). The session completes
 * `finishAuth` automatically and reconnects — zero code beyond config when the
 * host supplies `browserAuth.openBrowser`.
 */
export type BrowserAuthConfig = {
  kind: 'oauth-browser';
  /** `file` (default) persists to `tokenStorePath`; `keychain` uses the OS keychain. */
  tokenStore?: 'file' | 'keychain';
  /** File path for the `file` store. Default `.tokens/<host>.json`. */
  tokenStorePath?: string;
  /** Keychain service/account suffix for the `keychain` store. Default host. */
  tokenStoreAccount?: string;
  clientName?: string;
  redirectPort?: number;
  redirectPath?: string;
  scope?: string;
};

/**
 * Enterprise managed authorization (SEP-990). The `assertion` callback is a
 * function, so this kind is only constructible programmatically — JSON config
 * cannot carry it.
 */
export type CrossAppAccessAuthConfig = {
  kind: 'cross-app-access';
  clientId: string;
  clientSecret: string;
  assertion: AssertionCallback;
  expectedIssuer?: string;
};

export type AuthConfig =
  | StaticAuthConfig
  | ClientCredentialsAuthConfig
  | PrivateKeyJwtAuthConfig
  | BrowserAuthConfig
  | CrossAppAccessAuthConfig;

export interface HttpServerConfig extends ServerConfigBase {
  type: 'http' | 'sse' | 'auto';
  url: string;
  headers?: Record<string, string>;
  auth?: AuthConfig;
  /** Declarative retry policy — merged as a fetch middleware. */
  retry?: {
    maxRetries?: number;
    initialDelayMs?: number;
    maxDelayMs?: number;
    retryOn?: number[];
  };
}

export type ServerConfig = StdioServerConfig | HttpServerConfig;

export interface ServersFile {
  mcpServers: Record<string, Omit<ServerConfig, 'name'>>;
}

export interface ElicitationHandlerInput {
  mode: 'url' | 'form';
  message?: string;
  requestedSchema?: unknown;
  url?: string;
}

export type ElicitationContentValue = string | number | boolean | string[];

export interface SamplingHandlerInput {
  messages: unknown[];
  systemPrompt?: string;
  maxTokens?: number;
}

export interface CallProgressOptions {
  timeoutMs?: number;
  onprogress?: ProgressCallback;
  resetTimeoutOnProgress?: boolean;
  maxTotalTimeout?: number;
}

export interface ClientBaseOptions {
  clientName: string;
  clientVersion: string;
  logger?: import('./observability/logger.js').Logger;
  elicitationHandler?(input: ElicitationHandlerInput): Promise<{
    action: 'accept' | 'decline' | 'cancel';
    content?: Record<string, ElicitationContentValue>;
  }>;
  samplingHandler?(
    input: SamplingHandlerInput,
  ): Promise<{ model: string; role: 'assistant'; content: { type: 'text'; text: string } }>;
  inputRequiredMaxRounds?: number;
  listMaxPages?: number;
  /** Opt-in response caching for list/read verbs, backed by an in-memory LRU store. */
  cache?: {
    /** Default TTL for cached responses in ms (SDK `defaultCacheTtlMs`). */
    ttlMs?: number;
    /** Cache partition key to isolate entries (SDK `cachePartition`). */
    partition?: string;
    /** Max entries held by the default in-memory store (LRU eviction). */
    maxEntries?: number;
  };
  /**
   * Runtime knobs for `auth.kind: "oauth-browser"` flows. Without `openBrowser`
   * the authorization URL is printed to stderr instead.
   */
  browserAuth?: {
    openBrowser?(url: URL): void | Promise<void>;
    timeoutMs?: number;
  };
  /** Opt-in 2026-07-28 version negotiation (default `legacy`). */
  versionNegotiation?: VersionNegotiationOptions;
  /** JSON file for caching discovery verdicts across restarts (when `versionNegotiation` is `auto`). */
  discoveryCachePath?: string;
  /** Initial logging level to set on every connected server (requires server logging capability). */
  loggingLevel?: LoggingLevel;
  /** Optional handler for `notifications/message` log messages from servers. */
  onLoggingMessage?(params: { level: LoggingLevel; logger?: string; data: unknown; server: string }): void;
  /** User-supplied fetch middlewares merged into every HTTP transport (outermost last). */
  fetchMiddlewares?: Middleware[];
  /** OpenTelemetry-style tracing hook — off by default, no hard dependency. */
  tracing?: {
    enabled?: boolean;
    serviceName?: string;
    tracer?: Tracer;
  };
}

export interface Tracer {
  withSpan<T>(name: string, attributes: Record<string, unknown> | undefined, fn: () => Promise<T>): Promise<T>;
}

export class NoopTracer implements Tracer {
  async withSpan<T>(_name: string, _attrs: Record<string, unknown> | undefined, fn: () => Promise<T>): Promise<T> {
    return fn();
  }
}

export class AuthConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthConfigError';
  }
}

function resolvePrivateKeySource(auth: PrivateKeyJwtAuthConfig): string | Record<string, unknown> {
  const sources = [auth.privateKey !== undefined, auth.privateKeyFile !== undefined, auth.privateKeyEnv !== undefined, auth.jwk !== undefined].filter(Boolean);
  if (sources.length > 1) {
    throw new AuthConfigError('oauth-private-key-jwt: set only one of privateKey, privateKeyFile, privateKeyEnv, jwk');
  }
  if (auth.jwk !== undefined) return auth.jwk as Record<string, unknown>;
  if (auth.privateKeyFile !== undefined) {
    try {
      return readFileSync(auth.privateKeyFile, 'utf8');
    } catch (error) {
      throw new AuthConfigError(`oauth-private-key-jwt: cannot read privateKeyFile "${auth.privateKeyFile}": ${(error as Error).message}`);
    }
  }
  if (auth.privateKeyEnv !== undefined) {
    const value = process.env[auth.privateKeyEnv];
    if (!value) throw new AuthConfigError(`oauth-private-key-jwt: environment variable "${auth.privateKeyEnv}" is not set`);
    return value;
  }
  if (auth.privateKey !== undefined) return auth.privateKey;
  throw new AuthConfigError('oauth-private-key-jwt: one of privateKey, privateKeyFile, privateKeyEnv, jwk is required');
}

/**
 * Builds the SDK auth provider for a config entry.
 * `serverUrl` is required for `oauth-browser` (derives token-store paths).
 * Note: `oauth-browser` returns the provider only; the session drives the
 * loopback listener + finishAuth + reconnect orchestration.
 */
export async function resolveAuthConfig(
  auth: AuthConfig,
  _ctx?: { serverUrl?: string },
): Promise<AuthProvider | OAuthClientProvider> {
  switch (auth.kind) {
    case 'bearer':
      return { token: async () => auth.token };
    case 'oauth-client-credentials':
      return new ClientCredentialsProvider({
        clientId: auth.clientId,
        clientSecret: auth.clientSecret,
        ...(auth.expectedIssuer ? { expectedIssuer: auth.expectedIssuer } : {}),
      });
    case 'oauth-private-key-jwt':
      return new PrivateKeyJwtProvider({
        clientId: auth.clientId,
        privateKey: resolvePrivateKeySource(auth),
        algorithm: (auth.algorithm ?? 'RS256') as never,
      });
    case 'cross-app-access':
      return new CrossAppAccessProvider({
        assertion: auth.assertion,
        clientId: auth.clientId,
        clientSecret: auth.clientSecret,
        ...(auth.expectedIssuer ? { expectedIssuer: auth.expectedIssuer as never } : {}),
      });
    case 'oauth-browser':
      throw new AuthConfigError(
        'oauth-browser providers are constructed by the session browser-flow orchestration',
      );
  }
  throw new AuthConfigError(`Unknown auth kind "${(auth as { kind?: string }).kind ?? 'unknown'}"`);
}

export type { AuthProvider, OAuthClientProvider };
