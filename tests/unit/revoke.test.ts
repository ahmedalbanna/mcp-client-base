import { describe, expect, it } from 'vitest';
import { revokeTokens } from '../../src/auth/revoke.js';

function wellKnownFetch(map: Record<string, unknown>): typeof fetch {
  const base = {
    issuer: 'https://as.example.com',
    authorization_endpoint: 'https://as.example.com/authorize',
    token_endpoint: 'https://as.example.com/token',
    response_types_supported: ['code'],
    ...map,
  };
  return (async (url: string) => {
    const u = url.toString();
    if (u.includes('.well-known') || u.includes('oauth-authorization-server') || u.endsWith('/.well-known/openid-configuration')) {
      return new Response(JSON.stringify(base), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response('', { status: 404 });
  }) as unknown as typeof fetch;
}

describe('revokeTokens', () => {
  it('posts to the discovered revocation endpoint and returns true on 200', async () => {
    const revocationFetch = async (url: string, init?: RequestInit) => {
      const u = url.toString();
      if (u.includes('.well-known') || u.includes('oauth-authorization-server')) {
        return new Response(
          JSON.stringify({
            issuer: 'https://as.example.com',
            authorization_endpoint: 'https://as.example.com/authorize',
            token_endpoint: 'https://as.example.com/token',
            response_types_supported: ['code'],
            revocation_endpoint: 'https://as.example.com/revoke',
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          },
        );
      }
      const body = new URLSearchParams(init?.body as string);
      expect(body.get('token')).toBe('the-token');
      return new Response('', { status: 200 });
    };

    const ok = await revokeTokens({
      issuerUrl: 'https://as.example.com',
      token: 'the-token',
      clientId: 'cid',
      clientSecret: 'csec',
      fetchFn: revocationFetch as unknown as typeof fetch,
    });
    expect(ok).toBe(true);
  });

  it('returns false when metadata has no revocation_endpoint', async () => {
    const ok = await revokeTokens({
      issuerUrl: 'https://as.example.com',
      token: 'tok',
      clientId: 'cid',
      fetchFn: wellKnownFetch({ issuer: 'https://as.example.com' }) as unknown as typeof fetch,
    });
    expect(ok).toBe(false);
  });

  it('returns false when token is empty', async () => {
    const ok = await revokeTokens({ issuerUrl: 'https://as.example.com', token: '', clientId: 'cid' });
    expect(ok).toBe(false);
  });

  it('returns false when discovery throws', async () => {
    const throwingFetch = async () => {
      throw new Error('network');
    };
    const ok = await revokeTokens({
      issuerUrl: 'https://as.example.com',
      token: 'tok',
      clientId: 'cid',
      fetchFn: throwingFetch as unknown as typeof fetch,
    });
    expect(ok).toBe(false);
  });
});
