# Configuration

## File location

Resolved in order: `--config <path>` flag → `$MCP_CLIENT_CONFIG` → `./mcp-servers.json`.

## Shape

```jsonc
{
  "mcpServers": {
    "<name>": { /* ServerConfig, name implied by key */ }
  }
}
```

Server names must match `[A-Za-z0-9_-]+` (they become registry namespaces).

## ServerConfig

### Common fields

| Field         | Type      | Default | Notes                                              |
| ------------- | --------- | ------- | -------------------------------------------------- |
| `type`        | `string`  | inferred | `stdio` if `command` present; `http` if `url` present |
| `timeoutMs`   | `number`  | —       | Default request timeout for this server's verbs    |
| `reconnect`   | `object`  | see below | `{ enabled?, maxRetries?, initialDelayMs?, maxDelayMs? }` |

Reconnect defaults: enabled, `initialDelayMs: 500`, `maxDelayMs: 30000`, full jitter.
Initial `start()` does not retry unless `maxRetries > 0`; auto-reconnect after
unexpected close retries until stopped.

### stdio

```json
{ "type": "stdio", "command": "npx", "args": ["-y", "some-server"], "env": { "KEY": "${SECRET}" }, "cwd": "/srv" }
```

Child stderr is piped into the logger at `debug` level (keeps stdout clean for JSON output).

### http / sse / auto

```json
{
  "type": "auto",
  "url": "https://api.example.com/mcp",
  "headers": { "X-Client-Source": "my-app" },
  "auth": { ... },
  "reconnect": { "enabled": true, "maxRetries": 5 }
}
```

| Field     | Notes                                                             |
| --------- | ----------------------------------------------------------------- |
| `type`    | `http` = Streamable HTTP only · `sse` = legacy HTTP+SSE · `auto` = try Streamable HTTP, fall back to SSE |
| `url`     | Must be `http(s)://…`                                             |
| `headers` | Merged into every request by the header middleware                |

## Auth configs (`auth`)

| `kind`                      | Fields                                                            | Flow |
| --------------------------- | ----------------------------------------------------------------- | ---- |
| `bearer`                    | `token`                                                           | Static bearer token on every request |
| `oauth-client-credentials`  | `clientId`, `clientSecret`, `expectedIssuer?`, `scope?`           | OAuth 2.1 client_credentials via SDK discovery |
| `oauth-private-key-jwt`     | `clientId`, `privateKey?` / `privateKeyFile?` / `privateKeyEnv?` / `jwk?`, `algorithm?` (default RS256), `scope?`  | client_credentials with private_key_jwt; prefers file/env/JWK over inline secrets |
| `oauth-browser`             | `clientName?`, `redirectPort?` (8090), `redirectPath?` (`/callback`), `tokenStore?` (`file`/`keychain`), `tokenStorePath?`, `scope?` | Authorization-code + loopback redirect; session auto-completes `finishAuth` |
| `cross-app-access`          | `clientId`, `clientSecret`, `assertion` (programmatic only), `expectedIssuer?` | SEP-990 enterprise managed authorization |

Browser flows store state via `FileOAuthProvider` (default `.tokens/<host>.json`, `0600`) or
`KeychainOAuthProvider` (`tokenStore: "keychain"`). Provide `browserAuth.openBrowser` in code
to auto-open the authorize URL; otherwise the URL is printed to stderr. See [Security](security.md).

`ManagerOptions.revokeOnStop` revokes stored access tokens (RFC 7009) on `stop()` for
browser-flow sessions.

## Environment interpolation

Any string value supports `${VAR}` and `${VAR:-fallback}`:

```json
{ "kind": "bearer", "token": "${API_TOKEN:-dev-token}" }
```

Unset variable without fallback → `ConfigError` at load time.

## Client options (programmatic)

When constructing `McpClientManager` / `McpSession` directly:

| Option                 | Type                               | Notes |
| ---------------------- | ---------------------------------- | ----- |
| `versionNegotiation`   | `VersionNegotiationOptions`          | `mode: 'legacy' \| 'auto' \| { pin }`; `auto` probes `server/discover` |
| `discoveryCachePath`   | `string`                             | JSON file caching discovery verdicts per-server (used with `auto`) |
| `loggingLevel`         | `LoggingLevel`                       | `setLoggingLevel` on every connected server |
| `onLoggingMessage`     | `(params) => void`                   | Receives `notifications/message` from servers |
| `cache.ttlMs`          | `number`                             | Default TTL for list/read response cache |
| `callTool` progress    | `CallProgressOptions`                | `onprogress`, `resetTimeoutOnProgress`, `maxTotalTimeout` on `manager.callTool` |

Example:

```ts
new McpClientManager({
  clientName: 'my-app', clientVersion: '1.0.0',
  versionNegotiation: { mode: 'auto' },
  discoveryCachePath: '.cache/discovery.json',
  loggingLevel: 'info',
  servers,
});
```

## Programmatic equivalents

Everything above maps onto typed exports:

```ts
import type { StdioServerConfig, HttpServerConfig } from 'mcp-client-base';
// or parse raw objects:
import { parseServersConfig, loadServersConfig } from 'mcp-client-base';
```

See [API Reference](api-reference.md#configuration).
