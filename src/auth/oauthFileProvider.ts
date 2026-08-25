import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthClientProvider,
  OAuthDiscoveryState,
  OAuthTokens,
} from '@modelcontextprotocol/client';

interface PersistedState {
  clientInformation: Record<string, OAuthClientInformationMixed>;
  tokens?: OAuthTokens;
  codeVerifier?: string;
  discoveryState?: OAuthDiscoveryState;
  authorizationServerUrl?: string;
  resourceUrl?: string;
}

export interface FileOAuthProviderOptions {
  /** Where credentials live. Prefer OS keychain in production; file store is for local CLIs. */
  filePath: string;
  redirectUrl: string | URL;
  clientMetadata: OAuthClientMetadata;
  onRedirect?(url: URL): void | Promise<void>;
}

/**
 * Durable {@linkcode OAuthClientProvider} backed by a JSON file, keyed by
 * authorization-server issuer (SEP-2352) so credentials registered with one
 * AS are never replayed against another.
 */
export class FileOAuthProvider implements OAuthClientProvider {
  private readonly filePath: string;
  private readonly onRedirectFn: (url: URL) => void | Promise<void>;
  state_: string | undefined;

  readonly redirectUrl: string | URL;
  readonly clientMetadata: OAuthClientMetadata;

  constructor(options: FileOAuthProviderOptions) {
    this.filePath = options.filePath;
    this.redirectUrl = options.redirectUrl;
    this.clientMetadata = options.clientMetadata;
    this.onRedirectFn = options.onRedirect ?? ((url) => console.error(`Authorize here: ${url}`));
  }

  private read(): PersistedState {
    try {
      return JSON.parse(readFileSync(this.filePath, 'utf8')) as PersistedState;
    } catch {
      return { clientInformation: {} };
    }
  }

  private write(state: PersistedState): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    writeFileSync(this.filePath, JSON.stringify(state, null, 2), { mode: 0o600 });
  }

  clientInformation(ctx?: { issuer: string }): OAuthClientInformationMixed | undefined {
    if (!ctx) return undefined;
    return this.read().clientInformation[ctx.issuer];
  }

  saveClientInformation(info: OAuthClientInformationMixed, ctx?: { issuer: string }): void {
    if (!ctx) return;
    const state = this.read();
    state.clientInformation[ctx.issuer] = info;
    this.write(state);
  }

  tokens(): OAuthTokens | undefined {
    return this.read().tokens;
  }

  saveTokens(tokens: OAuthTokens): void {
    const state = this.read();
    state.tokens = tokens;
    this.write(state);
  }

  state(): string {
    this.state_ = crypto.randomUUID();
    return this.state_;
  }

  redirectToAuthorization(url: URL): void | Promise<void> {
    return this.onRedirectFn(url);
  }

  saveCodeVerifier(verifier: string): void {
    const state = this.read();
    state.codeVerifier = verifier;
    this.write(state);
  }

  codeVerifier(): string {
    const verifier = this.read().codeVerifier;
    if (!verifier) throw new Error('No code verifier saved');
    return verifier;
  }

  saveDiscoveryState(discovery: OAuthDiscoveryState): void {
    const state = this.read();
    state.discoveryState = discovery;
    this.write(state);
  }

  discoveryState(): OAuthDiscoveryState | undefined {
    return this.read().discoveryState;
  }

  invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): void {
    if (scope === 'all') {
      this.write({ clientInformation: {} });
      return;
    }
    const state = this.read();
    if (scope === 'client') state.clientInformation = {};
    if (scope === 'tokens') delete state.tokens;
    if (scope === 'verifier') delete state.codeVerifier;
    if (scope === 'discovery') delete state.discoveryState;
    this.write(state);
  }
}
