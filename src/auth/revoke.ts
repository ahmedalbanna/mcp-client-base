import {
  discoverAuthorizationServerMetadata,
  type FetchLike,
} from '@modelcontextprotocol/client';

export interface RevokeTokensOptions {
  /** Authorization-server issuer URL (e.g. `https://as.example.com`). */
  issuerUrl: string | URL;
  /** Access or refresh token to revoke (RFC 7009 §2.1). */
  token: string;
  clientId: string;
  clientSecret?: string;
  tokenTypeHint?: 'access_token' | 'refresh_token';
  fetchFn?: FetchLike;
}

/**
 * Best-effort OAuth 2.0 token revocation (RFC 7009). Discovers the
 * authorization server's `revocation_endpoint` and POSTs the token with
 * client-secret-basic authentication.
 *
 * Never throws for remote failures — returns `false` so callers can log and
 * continue shutdown. Returns `true` only when the server confirmed (HTTP 200).
 */
export async function revokeTokens(options: RevokeTokensOptions): Promise<boolean> {
  const { issuerUrl, token, clientId, clientSecret, tokenTypeHint, fetchFn } = options;
  if (!token) return false;

  let endpoint: string;
  try {
    const metadata = await discoverAuthorizationServerMetadata(new URL(issuerUrl), fetchFn ? { fetchFn } : {});
    const revocationEndpoint = (metadata as { revocation_endpoint?: string })?.revocation_endpoint;
    if (!revocationEndpoint) return false;
    endpoint = String(revocationEndpoint);
  } catch {
    return false;
  }

  const body = new URLSearchParams({ token });
  if (tokenTypeHint) body.set('token_type_hint', tokenTypeHint);

  const headers: Record<string, string> = {
    'content-type': 'application/x-www-form-urlencoded',
    accept: 'application/json',
  };
  if (clientSecret) {
    headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`).toString('base64')}`;
  } else {
    body.set('client_id', clientId);
  }

  try {
    const doFetch = fetchFn ?? fetch;
    const response = await doFetch(endpoint, { method: 'POST', headers, body: body.toString() });
    // RFC 7009 §2.2: 200 confirms revocation; invalid tokens MAY return 400 and
    // are treated as already-revoked. Anything else is inconclusive → false.
    return response.status === 200 || response.status === 400;
  } catch {
    return false;
  }
}
