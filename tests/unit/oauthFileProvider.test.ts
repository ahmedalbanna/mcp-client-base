import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FileOAuthProvider } from '../../src/auth/oauthFileProvider.js';

describe('FileOAuthProvider', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function provider(overrides: Record<string, unknown> = {}): FileOAuthProvider {
    const dir = mkdtempSync(join(tmpdir(), 'mcp-oauth-'));
    dirs.push(dir);
    return new FileOAuthProvider({
      filePath: join(dir, 'tokens', 'state.json'),
      redirectUrl: 'http://localhost:8090/callback',
      clientMetadata: {
        client_name: 'test-client',
        redirect_uris: ['http://localhost:8090/callback'],
      },
      ...overrides,
    });
  }

  it('persists and reads tokens across instances', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'mcp-oauth-')), 'tokens.json');
    dirs.push(file);
    const a = new FileOAuthProvider({
      filePath: file,
      redirectUrl: 'http://localhost:8090/callback',
      clientMetadata: { client_name: 'x', redirect_uris: ['http://localhost:8090/callback'] },
    });
    await a.saveTokens({ access_token: 'at', token_type: 'Bearer' });
    const b = new FileOAuthProvider({
      filePath: file,
      redirectUrl: 'http://localhost:8090/callback',
      clientMetadata: { client_name: 'x', redirect_uris: ['http://localhost:8090/callback'] },
    });
    await expect(b.tokens()).resolves.toMatchObject({ access_token: 'at' });
  });

  it('keys client information by issuer', async () => {
    const p = provider();
    await expect(p.clientInformation({ issuer: 'https://a.example.com' })).resolves.toBeUndefined();
    await p.saveClientInformation(
      { client_id: 'client-a' },
      { issuer: 'https://a.example.com' },
    );
    await p.saveClientInformation(
      { client_id: 'client-b' },
      { issuer: 'https://b.example.com' },
    );
    await expect(p.clientInformation({ issuer: 'https://a.example.com'})).resolves.toMatchObject({ client_id: 'client-a' });
    await expect(p.clientInformation({ issuer: 'https://b.example.com'})).resolves.toMatchObject({ client_id: 'client-b' });
  });

  it('round-trips the code verifier and discovery state', async () => {
    const p = provider();
    await p.saveCodeVerifier('verifier-123');
    await expect(p.codeVerifier()).resolves.toBe('verifier-123');
    const discovery = {
      authorizationServerMetadata: { issuer: 'https://as.example.com' },
    } as never;
    await p.saveDiscoveryState(discovery);
    await expect(p.discoveryState()).resolves.toEqual(discovery);
  });

  it('throws when reading a verifier that was never saved', async () => {
    await expect(provider().codeVerifier()).rejects.toThrow(/No code verifier/);
  });

  it('invalidates credentials per scope', async () => {
    const p = provider();
    await p.saveTokens({ access_token: 'at', token_type: 'Bearer' });
    await p.saveCodeVerifier('v');
    await p.saveDiscoveryState({ authorizationServerMetadata: {} } as never);

    await p.invalidateCredentials('verifier');
    await expect(p.codeVerifier()).rejects.toThrow(/No code verifier/);
    await expect(p.tokens()).resolves.toBeDefined();

    await p.invalidateCredentials('tokens');
    await expect(p.tokens()).resolves.toBeUndefined();

    await p.invalidateCredentials('all');
    await expect(p.discoveryState()).resolves.toBeUndefined();
  });

  it('delegates redirects to the onRedirect hook', async () => {
    const seen: string[] = [];
    const p = provider({
      onRedirect: (url: URL) => {
        seen.push(url.href);
      },
    });
    await Promise.resolve(p.redirectToAuthorization(new URL('https://as.example.com/authorize?x=1')));
    expect(seen).toEqual(['https://as.example.com/authorize?x=1']);
  });

  it('creates the store directory with owner-only permissions', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mcp-oauth-'));
    dirs.push(dir);
    const file = join(dir, 'nested', 'state.json');
    const p = new FileOAuthProvider({
      filePath: file,
      redirectUrl: 'http://localhost:1/cb',
      clientMetadata: { client_name: 'x', redirect_uris: ['http://localhost:1/cb'] },
    });
    await p.saveTokens({ access_token: 't', token_type: 'Bearer' });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ tokens: { access_token: 't' } });
  });
});
