import { describe, expect, it } from 'vitest';
import { KeychainOAuthProvider, type CredentialRunner } from '../../src/auth/keychainProvider.js';

function makeRunner(store = new Map<string, string>()): CredentialRunner & { store: Map<string, string> } {
  const run: CredentialRunner & { store: Map<string, string> } = async (file, args, opts) => {
    if (file === 'security' && args[0] === '-q' && args[1] === 'find-generic-password') {
      const svcIdx = args.indexOf('-s') + 1;
      const acctIdx = args.indexOf('-a') + 1;
      const k = `${args[svcIdx]}:${args[acctIdx]}`;
      if (!store.has(k)) {
        const err = new Error('The specified item could not be found in the keychain.') as NodeJS.ErrnoException;
        (err as unknown as { code: string }).code = '44';
        throw err;
      }
      return { stdout: store.get(k)! };
    }
    if (file === 'security' && args.includes('add-generic-password')) {
      const svcIdx = args.indexOf('-s') + 1;
      const acctIdx = args.indexOf('-a') + 1;
      const wIdx = args.indexOf('-w') + 1;
      const k = `${args[svcIdx]}:${args[acctIdx]}`;
      store.set(k, args[wIdx]!);
      return { stdout: '' };
    }
    if (file === 'security' && args.includes('delete-generic-password')) {
      const svcIdx = args.indexOf('-s') + 1;
      const acctIdx = args.indexOf('-a') + 1;
      store.delete(`${args[svcIdx]}:${args[acctIdx]}`);
      return { stdout: '' };
    }
    if (file === 'secret-tool' && args[0] === 'lookup') {
      const svc = args[args.indexOf('service') + 1]!;
      const acct = args[args.indexOf('username') + 1]!;
      const k = `${svc}:${acct}`;
      if (!store.has(k)) throw Object.assign(new Error('The specified item could not be found in the keychain.'), { code: 1 });
      return { stdout: store.get(k)! };
    }
    if (file === 'secret-tool' && args[0] === 'store') {
      const svc = args[args.indexOf('service') + 1]!;
      const acct = args[args.indexOf('username') + 1]!;
      store.set(`${svc}:${acct}`, opts?.input ?? '');
      return { stdout: '' };
    }
    if (file === 'secret-tool' && args[0] === 'clear') {
      const svc = args[args.indexOf('service') + 1]!;
      const acct = args[args.indexOf('username') + 1]!;
      store.delete(`${svc}:${acct}`);
      return { stdout: '' };
    }
    throw new Error(`unexpected command ${file} ${args.join(' ')}`);
  };
  (run as unknown as { store: Map<string, string> }).store = store;
  return run;
}

describe('KeychainOAuthProvider', () => {
  it('round-trips tokens via macOS security runner', async () => {
    const runner = makeRunner();
    const p = new KeychainOAuthProvider({
      service: 'svc-a',
      account: 'acct-a',
      platform: 'darwin',
      runner,
      redirectUrl: 'http://localhost:8090/cb',
      clientMetadata: { client_name: 'x', redirect_uris: ['http://localhost:8090/cb'] },
    });
    await p.saveTokens({ access_token: 'tok', token_type: 'Bearer' });
    await expect(p.tokens()).resolves.toMatchObject({ access_token: 'tok' });
    expect(runner.store.size).toBe(1);
  });

  it('round-trips via linux secret-tool runner', async () => {
    const runner = makeRunner();
    const p = new KeychainOAuthProvider({
      service: 'svc-b',
      platform: 'linux',
      runner,
      redirectUrl: 'http://localhost:8090/cb',
      clientMetadata: { client_name: 'x', redirect_uris: ['http://localhost:8090/cb'] },
    });
    await p.saveCodeVerifier('v123');
    await expect(p.codeVerifier()).resolves.toBe('v123');
  });

  it('throws on unsupported platform', () => {
    expect(
      () =>
        new KeychainOAuthProvider({
          platform: 'win32' as NodeJS.Platform,
          redirectUrl: 'http://localhost:8090/cb',
          clientMetadata: { client_name: 'x', redirect_uris: ['http://localhost:8090/cb'] },
        }),
    ).toThrow(/does not support platform/);
  });

  it('invalidates per scope and tolerates missing entries', async () => {
    const runner = makeRunner();
    const p = new KeychainOAuthProvider({
      service: 'svc-c',
      platform: 'darwin',
      runner,
      redirectUrl: 'http://localhost:8090/cb',
      clientMetadata: { client_name: 'x', redirect_uris: ['http://localhost:8090/cb'] },
    });
    await p.saveTokens({ access_token: 'at', token_type: 'Bearer' });
    await p.saveCodeVerifier('vv');
    await p.invalidateCredentials('verifier');
    await expect(p.codeVerifier()).rejects.toThrow(/No code verifier/);
    await expect(p.tokens()).resolves.toBeDefined();
    await p.invalidateCredentials('all');
    await expect(p.tokens()).resolves.toBeUndefined();
  });
});
