import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AuthConfigError, resolveAuthConfig } from '../../src/types.js';
import {
  ClientCredentialsProvider,
  CrossAppAccessProvider,
  PrivateKeyJwtProvider,
} from '@modelcontextprotocol/client';

describe('resolveAuthConfig', () => {
  it('builds a bearer AuthProvider from a static token', async () => {
    const provider = await resolveAuthConfig({ kind: 'bearer', token: 'secret-token' });
    expect(provider.token).toBeTypeOf('function');
    await expect(provider.token()).resolves.toBe('secret-token');
  });

  it('constructs a ClientCredentialsProvider for the client-credentials grant', async () => {
    const provider = await resolveAuthConfig({
      kind: 'oauth-client-credentials',
      clientId: 'job',
      clientSecret: 'shh',
    });
    expect(provider).toBeInstanceOf(ClientCredentialsProvider);
  });

  it('constructs a PrivateKeyJwtProvider with an algorithm', async () => {
    const provider = await resolveAuthConfig({
      kind: 'oauth-private-key-jwt',
      clientId: 'job',
      privateKey: 'not-a-real-pem',
      algorithm: 'RS256',
    });
    expect(provider).toBeInstanceOf(PrivateKeyJwtProvider);
  });

  it('loads a private key from a file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mcp-pk-'));
    const file = join(dir, 'key.pem');
    writeFileSync(file, 'file-pem-content');
    const provider = await resolveAuthConfig({
      kind: 'oauth-private-key-jwt',
      clientId: 'job',
      privateKeyFile: file,
    });
    expect(provider).toBeInstanceOf(PrivateKeyJwtProvider);
  });

  it('loads a private key from an env var', async () => {
    process.env['__MCP_TEST_PK'] = 'env-pem-content';
    const provider = await resolveAuthConfig({
      kind: 'oauth-private-key-jwt',
      clientId: 'job',
      privateKeyEnv: '__MCP_TEST_PK',
    });
    expect(provider).toBeInstanceOf(PrivateKeyJwtProvider);
    delete process.env['__MCP_TEST_PK'];
  });

  it('accepts an inline JWK', async () => {
    const provider = await resolveAuthConfig({
      kind: 'oauth-private-key-jwt',
      clientId: 'job',
      jwk: { kty: 'OKP', crv: 'Ed25519', x: 'abc' } as Record<string, unknown>,
    });
    expect(provider).toBeInstanceOf(PrivateKeyJwtProvider);
  });

  it('throws when multiple private key sources are set', async () => {
    await expect(
      resolveAuthConfig({
        kind: 'oauth-private-key-jwt',
        clientId: 'job',
        privateKey: 'a',
        privateKeyFile: '/tmp/x',
      }),
    ).rejects.toThrow(AuthConfigError);
  });

  it('throws for oauth-browser (handled by session flow)', async () => {
    await expect(resolveAuthConfig({ kind: 'oauth-browser' } as never)).rejects.toThrow(/browser-flow/);
  });

  it('constructs a CrossAppAccessProvider programmatically', async () => {
    const provider = await resolveAuthConfig({
      kind: 'cross-app-access',
      clientId: 'cid',
      clientSecret: 'csec',
      assertion: (async () => 'grant') as unknown as never,
    });
    expect(provider).toBeInstanceOf(CrossAppAccessProvider);
  });
});
