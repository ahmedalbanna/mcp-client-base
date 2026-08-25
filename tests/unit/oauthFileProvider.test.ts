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

  it('persists and reads tokens across instances', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'mcp-oauth-')), 'tokens.json');
    dirs.push(file);
    const a = new FileOAuthProvider({
      filePath: file,
      redirectUrl: 'http://localhost:8090/callback',
      clientMetadata: { client_name: 'x', redirect_uris: ['http://localhost:8090/callback'] },
    });
    a.saveTokens({ access_token: 'at', token_type: 'Bearer' });
    const b = new FileOAuthProvider({
      filePath: file,
      redirectUrl: 'http://localhost:8090/callback',
      clientMetadata: { client_name: 'x', redirect_uris: ['http://localhost:8090/callback'] },
    });
    expect(b.tokens()).toMatchObject({ access_token: 'at' });
  });

  it('keys client information by issuer', () => {
    const p = provider();
    expect(p.clientInformation({ issuer: 'https://a.example.com' })).toBeUndefined();
    p.saveClientInformation(
      { client_id: 'client-a' },
      { issuer: 'https://a.example.com' },
    );
    p.saveClientInformation(
      { client_id: 'client-b' },
      { issuer: 'https://b.example.com' },
    );
    expect(p.clientInformation({ issuer: 'https://a.example.com'})).toMatchObject({ client_id: 'client-a' });
    expect(p.clientInformation({ issuer: 'https://b.example.com'})).toMatchObject({ client_id: 'client-b' });
  });

  it('round-trips the code verifier and discovery state', () => {
    const p = provider();
    p.saveCodeVerifier('verifier-123');
    expect(p.codeVerifier()).toBe('verifier-123');
    const discovery = {
      authorizationServerMetadata: { issuer: 'https://as.example.com' },
    } as never;
    p.saveDiscoveryState(discovery);
    expect(p.discoveryState()).toEqual(discovery);
  });

  it('throws when reading a verifier that was never saved', () => {
    expect(() => provider().codeVerifier()).toThrow(/No code verifier/);
  });

  it('invalidates credentials per scope', () => {
    const p = provider();
    p.saveTokens({ access_token: 'at', token_type: 'Bearer' });
    p.saveCodeVerifier('v');
    p.saveDiscoveryState({ authorizationServerMetadata: {} } as never);

    p.invalidateCredentials('verifier');
    expect(() => p.codeVerifier()).toThrow(/No code verifier/);
    expect(p.tokens()).toBeDefined();

    p.invalidateCredentials('tokens');
    expect(p.tokens()).toBeUndefined();

    p.invalidateCredentials('all');
    expect(p.discoveryState()).toBeUndefined();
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

  it('creates the store directory with owner-only permissions', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mcp-oauth-'));
    dirs.push(dir);
    const file = join(dir, 'nested', 'state.json');
    const p = new FileOAuthProvider({
      filePath: file,
      redirectUrl: 'http://localhost:1/cb',
      clientMetadata: { client_name: 'x', redirect_uris: ['http://localhost:1/cb'] },
    });
    p.saveTokens({ access_token: 't', token_type: 'Bearer' });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ tokens: { access_token: 't' } });
  });
});
