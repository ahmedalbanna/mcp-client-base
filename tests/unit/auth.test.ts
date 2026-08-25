import { describe, expect, it } from 'vitest';
import { resolveAuthConfig } from '../../src/types.js';
import {
  ClientCredentialsProvider,
  PrivateKeyJwtProvider,
} from '@modelcontextprotocol/client';

describe('resolveAuthConfig', () => {
  it('builds a bearer AuthProvider from a static token', async () => {
    const provider = resolveAuthConfig({ kind: 'bearer', token: 'secret-token' });
    expect(provider.token).toBeTypeOf('function');
    await expect(provider.token()).resolves.toBe('secret-token');
  });

  it('constructs a ClientCredentialsProvider for the client-credentials grant', () => {
    const provider = resolveAuthConfig({
      kind: 'oauth-client-credentials',
      clientId: 'job',
      clientSecret: 'shh',
    });
    expect(provider).toBeInstanceOf(ClientCredentialsProvider);
  });

  it('constructs a PrivateKeyJwtProvider with an algorithm', () => {
    const provider = resolveAuthConfig({
      kind: 'oauth-private-key-jwt',
      clientId: 'job',
      privateKey: 'not-a-real-pem',
      algorithm: 'RS256',
    });
    expect(provider).toBeInstanceOf(PrivateKeyJwtProvider);
  });
});
