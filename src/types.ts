import {
  ClientCredentialsProvider,
  PrivateKeyJwtProvider,
  type AuthProvider,
  type OAuthClientProvider,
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
  privateKey: string;
  algorithm?: string;
  scope?: string;
};

export type AuthConfig = StaticAuthConfig | ClientCredentialsAuthConfig | PrivateKeyJwtAuthConfig;

export interface HttpServerConfig extends ServerConfigBase {
  type: 'http' | 'sse' | 'auto';
  url: string;
  headers?: Record<string, string>;
  auth?: AuthConfig;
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
}

export function resolveAuthConfig(auth: AuthConfig): AuthProvider | OAuthClientProvider {
  if (auth.kind === 'bearer') {
    return { token: async () => auth.token };
  }
  if (auth.kind === 'oauth-client-credentials') {
    return new ClientCredentialsProvider({
      clientId: auth.clientId,
      clientSecret: auth.clientSecret,
      ...(auth.expectedIssuer ? { expectedIssuer: auth.expectedIssuer } : {}),
    });
  }
  return new PrivateKeyJwtProvider({
    clientId: auth.clientId,
    privateKey: auth.privateKey,
    algorithm: (auth.algorithm ?? 'RS256') as never,
  });
}

export type { AuthProvider, OAuthClientProvider };
