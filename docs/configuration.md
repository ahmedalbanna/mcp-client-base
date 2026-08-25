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
| `oauth-private-key-jwt`     | `clientId`, `privateKey`, `algorithm?` (default RS256), `scope?`  | client_credentials with private_key_jwt assertion |

For end-user (browser) flows use `FileOAuthProvider` from code and pass it as an
`authProvider` — see [Security](security.md).

## Environment interpolation

Any string value supports `${VAR}` and `${VAR:-fallback}`:

```json
{ "kind": "bearer", "token": "${API_TOKEN:-dev-token}" }
```

Unset variable without fallback → `ConfigError` at load time.

## Programmatic equivalents

Everything above maps onto typed exports:

```ts
import type { StdioServerConfig, HttpServerConfig } from 'mcp-client-base';
// or parse raw objects:
import { parseServersConfig, loadServersConfig } from 'mcp-client-base';
```

See [API Reference](api-reference.md#configuration).
