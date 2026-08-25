import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthClientProvider,
  OAuthDiscoveryState,
  OAuthTokens,
} from '@modelcontextprotocol/client';

/**
 * Shared persisted-state shape for file/keychain providers.
 * Client credentials are keyed by authorization-server issuer (SEP-2352).
 */
export interface PersistedOAuthState {
  clientInformation: Record<string, OAuthClientInformationMixed>;
  tokens?: OAuthTokens;
  codeVerifier?: string;
  discoveryState?: OAuthDiscoveryState;
}

export function emptyPersistedState(): PersistedOAuthState {
  return { clientInformation: {} };
}

/** Shared state-machine logic over a pluggable persistence backend. */
export abstract class StatefulOAuthProviderBase implements OAuthClientProvider {
  /** URL of the most recent `redirectToAuthorization` call, if any. */
  lastRedirectUrl: URL | undefined;

  readonly redirectUrl: string | URL;
  readonly clientMetadata: OAuthClientMetadata;

  private readonly redirectHook: (url: URL) => void | Promise<void>;
  private currentState?: PersistedOAuthState;

  constructor(
    options: {
      redirectUrl: string | URL;
      clientMetadata: OAuthClientMetadata;
      onRedirect?(url: URL): void | Promise<void>;
    },
  ) {
    this.redirectUrl = options.redirectUrl;
    this.clientMetadata = options.clientMetadata;
    this.redirectHook = options.onRedirect ?? ((url) => console.error(`Authorize here: ${url}`));
  }

  protected abstract loadState(): PersistedOAuthState | Promise<PersistedOAuthState>;
  protected abstract saveState(state: PersistedOAuthState): void | Promise<void>;

  private async read(): Promise<PersistedOAuthState> {
    this.currentState = await this.loadState();
    return this.currentState;
  }

  private async write(mutate: (state: PersistedOAuthState) => void): Promise<void> {
    const state = await this.loadState();
    mutate(state);
    this.currentState = state;
    await this.saveState(state);
  }

  async clientInformation(ctx?: { issuer: string }): Promise<OAuthClientInformationMixed | undefined> {
    if (!ctx) return undefined;
    return (await this.read()).clientInformation[ctx.issuer];
  }

  async saveClientInformation(info: OAuthClientInformationMixed, ctx?: { issuer: string }): Promise<void> {
    if (!ctx) return;
    await this.write((state) => {
      state.clientInformation[ctx.issuer] = info;
    });
  }

  async tokens(): Promise<OAuthTokens | undefined> {
    return (await this.read()).tokens;
  }

  async saveTokens(tokens: OAuthTokens): Promise<void> {
    await this.write((state) => {
      state.tokens = tokens;
    });
  }

  state(): string {
    this.lastStateValue = crypto.randomUUID();
    return this.lastStateValue;
  }

  private lastStateValue: string | undefined;

  /** Value returned by the most recent `state()` — compare against the callback. */
  get lastState(): string | undefined {
    return this.lastStateValue;
  }

  redirectToAuthorization(url: URL): void | Promise<void> {
    this.lastRedirectUrl = url;
    return this.redirectHook(url);
  }

  async saveCodeVerifier(codeVerifier: string): Promise<void> {
    await this.write((state) => {
      state.codeVerifier = codeVerifier;
    });
  }

  async codeVerifier(): Promise<string> {
    const verifier = (await this.read()).codeVerifier;
    if (!verifier) throw new Error('No code verifier saved');
    return verifier;
  }

  async saveDiscoveryState(discovery: OAuthDiscoveryState): Promise<void> {
    await this.write((state) => {
      state.discoveryState = discovery;
    });
  }

  async discoveryState(): Promise<OAuthDiscoveryState | undefined> {
    return (await this.read()).discoveryState;
  }

  async invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): Promise<void> {
    await this.write((state) => {
      if (scope === 'all') {
        state.clientInformation = {};
        delete state.tokens;
        delete state.codeVerifier;
        delete state.discoveryState;
        return;
      }
      if (scope === 'client') state.clientInformation = {};
      if (scope === 'tokens') delete state.tokens;
      if (scope === 'verifier') delete state.codeVerifier;
      if (scope === 'discovery') delete state.discoveryState;
    });
  }
}

export interface FileOAuthProviderOptions {
  /** Where credentials live. Prefer OS keychain in production; file store is for local CLIs. */
  filePath: string;
  redirectUrl: string | URL;
  clientMetadata: OAuthClientMetadata;
  onRedirect?(url: URL): void | Promise<void>;
}

export class FileOAuthProvider extends StatefulOAuthProviderBase {
  private readonly filePath: string;

  constructor(options: FileOAuthProviderOptions) {
    super(options);
    this.filePath = options.filePath;
  }

  protected loadState(): PersistedOAuthState {
    try {
      return JSON.parse(readFileSync(this.filePath, 'utf8')) as PersistedOAuthState;
    } catch {
      return emptyPersistedState();
    }
  }

  protected saveState(state: PersistedOAuthState): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    writeFileSync(this.filePath, JSON.stringify(state, null, 2), { mode: 0o600 });
  }
}
