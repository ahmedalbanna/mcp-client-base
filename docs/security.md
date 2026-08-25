# Security

## Threat model summary

A client holds credentials to many servers and runs arbitrary tool flows on behalf of
users. The main risks: credential leakage (logs, files, memory), authorization-server
mix-up, over-broad capability declaration, and untrusted content flowing back from
servers.

## Credential storage

- **Bearer tokens in config** are interpolated from environment variables — never commit
  literal tokens. Use `${API_TOKEN}` so a missing variable fails fast at load.
- **`FileOAuthProvider`** persists OAuth state (tokens, DCR client registrations, PKCE
  verifiers, discovery state) to a JSON file:
  - written with mode `0600`, parent directories created as needed
  - **keyed by authorization-server issuer** (SEP-2352): a `client_id` registered with
    one AS is never replayed against another
  - intended for local CLIs; for long-lived services use `KeychainOAuthProvider`
- **`KeychainOAuthProvider`** stores the same blob in the OS keychain
  (macOS `security` / Linux `secret-tool`), service `mcp-client-base`;
  platform outside darwin/linux throws with guidance and accepts a custom runner.
- Stored callback `state` is a fresh `crypto.randomUUID()` per authorization redirect.
- Private keys for `private_key_jwt` should come from `privateKeyFile` / `privateKeyEnv`
  / `jwk` object rather than inline `privateKey` — `resolveAuthConfig` rejects
  conflicting sources and env-missing cases with `AuthConfigError`.
- Set `ManagerOptions.revokeOnStop: true` to RFC 7009-revoke `oauth-browser` access
  tokens on `stop()` (best-effort; missing `revocation_endpoint` is tolerated).

## Authorization-server mix-up defenses

The SDK enforces issuer binding and this base preserves it:

- RFC 9207 `iss` validation on authorization responses → `IssuerMismatchError`
- discovery-leg metadata `issuer` echo check (RFC 8414 §3.3)
- `expectedIssuer` pinning for machine flows (`oauth-client-credentials`) →
  secrets are refused before being sent to a different AS
- On any mix-up indication, **never render** callback `error_description` or received
  issuer values to users — they are attacker-controllable.

## Capability least-privilege

The client declares exactly what it can honor — nothing more:

| Handler provided?            | Capability declared            |
| ---------------------------- | ------------------------------ |
| none (default)               | none                           |
| `samplingHandler` only       | `sampling`                     |
| `elicitationHandler` only    | `elicitation: { form, url }`   |

Servers cannot push requests your client did not declare; the SDK enforces both sides.

## Untrusted content boundaries

- Elicited content returned by *your* handler is delivered verbatim to the server —
  treat it as user input on the server side; servers should validate with schemas.
- Tool results (`content`, `structuredContent`) come from servers untrusted. The SDK
  validates structured output against declared `outputSchema`; text blocks should be
  treated like any external data before rendering or execution.
- `acceptedContent` on the server side of multi-round-trip flows re-validates.

## Logging hygiene

- All logging goes to **stderr** as single-line JSON; stdout stays reserved for data.
- The HTTP middleware logs URL, status, duration — **not headers or bodies**, so
  `Authorization` headers never reach logs.
- stdio child stderr is forwarded at `debug` level; keep `LOG_LEVEL=info` in production
  to suppress noisy child output.
- Bearer-token `AuthProvider` returns tokens only through `token()`; they are never
  stringified into events or errors by this codebase.

## Network

- Streamable HTTP is tried first; SSE fallback exists for legacy servers only — prefer
  explicit `http` for production endpoints.
- Request timeouts default via `timeoutMs` and cap hung servers.
- No telemetry, no phone-home: the only network traffic is to configured servers
  (plus their discovered authorization servers during OAuth).
