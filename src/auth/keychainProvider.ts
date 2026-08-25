import { execFile } from 'node:child_process';
import {
  emptyPersistedState,
  PersistedOAuthState,
  StatefulOAuthProviderBase,
} from './providers.js';
import type { OAuthClientMetadata } from '@modelcontextprotocol/client';

/** Executes a platform credential CLI. Injected in tests; defaults to `execFile`. */
export type CredentialRunner = (
  file: string,
  args: string[],
  options?: { input?: string },
) => Promise<{ stdout: string }>;

const defaultRunner: CredentialRunner = (file, args, options) =>
  new Promise((resolve, reject) => {
    const child = execFile(file, args, { encoding: 'utf8', maxBuffer: 1024 * 1024 }, (error, stdout) => {
      if (error) reject(error);
      else resolve({ stdout: String(stdout) });
    });
    child.stdin?.end(options?.input);
  });

export interface KeychainOAuthProviderOptions {
  /** Keychain service name. Default `mcp-client-base`. */
  service?: string;
  /** Account name within the service. Default the server host when wired by session, else `default`. */
  account?: string;
  clientMetadata: OAuthClientMetadata;
  redirectUrl: string | URL;
  onRedirect?(url: URL): void | Promise<void>;
  /** Test seam: override platform + command execution. */
  platform?: NodeJS.Platform;
  runner?: CredentialRunner;
}

interface Backend {
  get(): Promise<string | undefined>;
  set(value: string): Promise<void>;
  delete(): Promise<void>;
}

const NOT_FOUND_MARKERS = ['could not be found', 'not be found', 'The specified item does not exist'];

function isNotFound(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return NOT_FOUND_MARKERS.some((m) => message.includes(m));
}

/**
 * OAuth provider persisting its state JSON in the OS keychain
 * (macOS Keychain via `security`, Linux via libsecret's `secret-tool`).
 * One generic-password item holds the whole state blob.
 */
export class KeychainOAuthProvider extends StatefulOAuthProviderBase {
  private readonly backend: Backend;

  constructor(options: KeychainOAuthProviderOptions) {
    super(options);
    const service = options.service ?? 'mcp-client-base';
    const account = options.account ?? 'default';
    const run = options.runner ?? defaultRunner;
    const platform = options.platform ?? process.platform;

    if (platform === 'darwin') {
      this.backend = {
        async get() {
          try {
            return (await run('security', ['-q', 'find-generic-password', '-s', service, '-a', account, '-w'])).stdout.trim();
          } catch (error) {
            if (isNotFound(error)) return undefined;
            throw error;
          }
        },
        async set(value) {
          await run('security', ['-q', 'add-generic-password', '-U', '-s', service, '-a', account, '-w', value]);
        },
        async delete() {
          try {
            await run('security', ['-q', 'delete-generic-password', '-s', service, '-a', account]);
          } catch (error) {
            if (!isNotFound(error)) throw error;
          }
        },
      };
      return;
    }

    if (platform === 'linux') {
      this.backend = {
        async get() {
          try {
            return (await run('secret-tool', ['lookup', 'service', service, 'username', account])).stdout.trim();
          } catch (error) {
            if (isNotFound(error) || /exit code 1/i.test(error instanceof Error ? error.message : '')) return undefined;
            throw error;
          }
        },
        async set(value) {
          await run('secret-tool', ['store', '--label=MCP client credentials', 'service', service, 'username', account], { input: value });
        },
        async delete() {
          try {
            await run('secret-tool', ['clear', 'service', service, 'username', account]);
          } catch (error) {
            if (!isNotFound(error)) throw error;
          }
        },
      };
      return;
    }

    throw new Error(
      `KeychainOAuthProvider does not support platform "${platform}". ` +
        'Supported: darwin (security), linux (secret-tool). Use FileOAuthProvider or a custom provider instead.',
    );
  }

  protected async loadState(): Promise<PersistedOAuthState> {
    const raw = await this.backend.get();
    if (!raw) return emptyPersistedState();
    try {
      const parsed = JSON.parse(raw) as Partial<PersistedOAuthState>;
      return { ...emptyPersistedState(), ...parsed };
    } catch {
      // corrupt entry — start fresh rather than bricking the flow
      return emptyPersistedState();
    }
  }

  protected async saveState(state: PersistedOAuthState): Promise<void> {
    await this.backend.set(JSON.stringify(state));
  }
}
