# API Reference

All exports below are available from the package root (`mcp-client-base`) unless noted.
SDK types are re-exported where they appear in signatures; import SDK classes
(`Client`, `StreamableHTTPClientTransport`, …) from `@modelcontextprotocol/client` directly.

## McpClientManager

The orchestrator. One per application.

```ts
new McpClientManager(options: ManagerOptions)
```

`ManagerOptions extends ClientBaseOptions` and adds:

| Field               | Type                              | Notes                                        |
| ------------------- | --------------------------------- | -------------------------------------------- |
| `servers`           | `ServerConfig[]`                  | One entry per upstream server                |
| `transportFactory?` | `(config: ServerConfig) => Transport \| Promise<Transport>` | Test/DI seam — overrides transport creation |

Methods:

| Method                                   | Returns / behavior                                                        |
| ---------------------------------------- | ------------------------------------------------------------------------- |
| `start(): Promise<StartSummary>`          | Connects all servers concurrently with retries → `{ connected, failed }`  |
| `restart(server: string): Promise<void>`  | Reconnect one server (retries until policy exhausted)                     |
| `callTool(ref, args?, timeoutMs?)`        | Registry-routed tool call                                                 |
| `readResource(uri)`                       | `{ contents, server }`                                                    |
| `getPrompt(name, args?)`                  | `{ messages, server }`                                                    |
| `health(): Promise<Health[]>`             | Per-server ping → `{ server, healthy, detail? }`                          |
| `snapshot(): Promise<RegistrySnapshot>`   | Full aggregated listing                                                   |
| `onEvent(handler): () => void`            | Subscribe to `ManagerEvent`s; returns unsubscribe                         |
| `state(name): SessionState \| undefined`  | `idle \| connecting \| connected \| closed`                               |
| `getSession(name): McpSession \| undefined`, `sessionNames: string[]` | Direct session access |
| `stop(): Promise<void>`                   | Cancel retries + close all sessions                                       |

`StartSummary = { connected: string[]; failed: Array<{ name: string; error: Error }> }`

```ts
type ManagerEvent =
  | { type: 'sessionConnected'; server: string }
  | { type: 'sessionClosed'; server: string; expected: boolean }
  | { type: 'sessionFailed'; server: string; error: Error }
  | { type: 'sessionReconnecting'; server: string; attempt: number; delayMs: number };
```

## Registry

Aggregated view across sessions. Access via `manager.registry`.

| Member                                     | Notes                                                            |
| ------------------------------------------ | ---------------------------------------------------------------- |
| `listTools(): Promise<QualifiedTool[]>`     | `{ server, qualifiedName, name, tool }` — qualified = `"srv/name"` |
| `listResources(): Promise<QualifiedResource[]>` | includes exact `uri`                                         |
| `listPrompts(): Promise<QualifiedPrompt[]>` |                                                                  |
| `snapshot(): Promise<RegistrySnapshot>`     | Everything at once (incl. resource templates)                    |
| `callTool(ref, args?, { timeoutMs }?)`      | Throws for unknown refs; tool errors come back as `isError: true` results |
| `readResource(uri)` / `getPrompt(name,args?)`|                                                                 |
| `resolveTool/resolveUri/resolvePrompt`      | Async resolvers used internally                                  |
| `invalidate(server?)`                       | Drop cache for one or all servers                                |
| `servers: string[]`, `has(name)`, `register/unregister(session)` | Lifecycle plumbing                           |

Caches refresh automatically on list-changed notifications (wired through each session).

## McpSession

One server connection. Usually managed by `McpClientManager`; usable standalone.

```ts
new McpSession(name: string, config: ServerConfig, options: McpSessionOptions)
```

- `connect(transportOverride?): Promise<void>`
- `close(): Promise<void>` — terminates HTTP sessions, closes transport, emits `closed{expected:true}`
- `ping(timeoutMs = 10_000): Promise<void>`
- `clientRef: Client` — throws when not connected
- `serverCapabilities` / `serverVersion` / `instructions` / `negotiatedProtocolVersion`
- `state: SessionState`, `onEvent(handler): () => void`

`McpSessionOptions extends ClientBaseOptions` and adds
`onListChanged?(kind, serverName)` for cache invalidation callbacks.

## ClientBaseOptions

| Field                   | Type                                            | Notes                                              |
| ----------------------- | ----------------------------------------------- | -------------------------------------------------- |
| `clientName/version`    | `string`                                        | Sent in initialize                                 |
| `logger?`               | `Logger`                                        | Defaults to stderr JSON logger                     |
| `elicitationHandler?`   | `(input) => Promise<{action, content?}>`         | Declares elicitation capability                    |
| `samplingHandler?`      | `(input) => Promise<{model, role, content}>`    | Declares sampling capability                       |
| `inputRequiredMaxRounds?` | `number`                                      | Caps multi-round-trip fulfilment (default 10)      |
| `listMaxPages?`         | `number`                                        | Aggregated pagination cap (default 64)             |
| `cache?`                | `{ ttlMs?, partition?, maxEntries? }`           | Opt-in in-memory response cache for list/read verbs |

Handlers only need to handle their mode:

```ts
elicitationHandler: async ({ mode, message, requestedSchema, url }) => {
  if (mode === 'url') { openBrowser(url!); return { action: 'accept' }; }
  return { action: 'accept', content: { city: 'Lisbon' } }; // values: string | number | boolean | string[]
}
```

## Configuration

| Export                                    | Purpose                                          |
| ----------------------------------------- | ------------------------------------------------ |
| `loadServersConfig(path)`                  | Read + parse + interpolate a config file         |
| `parseServersConfig(raw)`                  | Validate an already-parsed object → `ServerConfig[]` |
| `expandEnvVars(str)`                       | `${VAR}` / `${VAR:-fallback}` interpolation       |
| `defaultConfigPath()`                      | `$MCP_CLIENT_CONFIG` or `./mcp-servers.json`     |
| `ConfigError`                              | Thrown class for all config failures             |

Types: `ServerConfig`, `StdioServerConfig`, `HttpServerConfig`, `AuthConfig`,
`ServersFile`, `TransportKind`.

## Auth & handlers

| Export                                             | Notes                                                     |
| -------------------------------------------------- | --------------------------------------------------------- |
| `resolveAuthConfig(auth)`                           | `AuthConfig` → SDK `AuthProvider \| OAuthClientProvider`   |
| `FileOAuthProvider`                                 | Durable issuer-keyed OAuth provider (see [Security](security.md)) |
| `ConsoleElicitationUi` / `consoleElicitationHandler()` | Terminal form UI; injectable `io` for tests             |
| `echoSamplingHandler()`                             | Reference sampling bridge                                  |

## Utilities

| Export                            | Notes                                                       |
| --------------------------------- | ----------------------------------------------------------- |
| `toolText(result)` / `isToolError(result)` / `structuredOf<T>(result)` | `CallToolResult` helpers |
| `ExponentialBackoff`, `TimerSet`  | Backoff with full jitter; unref'd timer bookkeeping          |
| `ConsoleLogger`, `LogLevel`, `Logger` | Structured JSON to stderr; `.child(scope)` composition   |
| Transport factories               | `createStdioTransport`, `createHttpTransport`, `createHttpFetch` |
