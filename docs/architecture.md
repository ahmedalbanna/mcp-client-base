# Architecture

## Layers

```
┌────────────────────────────────────────────────────────────┐
│ src/cli.ts                    CLI (parseArgs → commands)   │
├────────────────────────────────────────────────────────────┤
│ src/manager.ts                McpClientManager             │
│   lifecycle · retries · events · health · registry facade  │
├──────────────────────────────┬─────────────────────────────┤
│ src/core/session.ts          │ src/registry.ts             │
│ McpSession                   │ Registry                     │
│ one server connection        │ aggregation + namespacing    │
│ capability declaration       │ per-server cache             │
│ elicitation/sampling wiring  │ qualified-name routing       │
├──────────────────────────────┴─────────────────────────────┤
│ src/core/transports.ts        factory + fetch middleware   │
├────────────────────────────────────────────────────────────┤
│ src/auth/ · src/handlers/ · src/config.ts · src/utils/     │
└────────────────────────────────────────────────────────────┘
```

## Session lifecycle

`McpSession` states: `idle → connecting → connected → closed`.

1. `connect()` builds a `Client` from `ClientBaseOptions`, declaring only the
   capabilities it can honor:
   - `sampling: {}` when a sampling handler is provided
   - `elicitation: { form: {}, url: {} }` when an elicitation handler is provided
2. A transport is created per `ServerConfig.type`:
   - `stdio` → `StdioClientTransport` (child stderr piped into the logger at debug level)
   - `http` / `sse` → Streamable HTTP / legacy SSE transports with the middleware chain
   - `auto` → try Streamable HTTP; on any failure except `UnauthorizedError`,
     abandon that client and retry once over SSE with a fresh `Client`
3. `client.connect(transport)` runs the initialize handshake.
4. On unexpected close (`onclose` while not closing intentionally) the session emits
   `{ type: 'closed', expected: false }`; the manager schedules reconnection.

## Event flow

```
transport onclose/onerror
      ▼
McpSession events   connected | closed{expected} | error
      ▼
McpClientManager    sessionConnected | sessionClosed | sessionReconnecting{attempt,delayMs} | sessionFailed
      ▼
your onEvent handlers (listener errors are isolated)
```

## Reconnect model

- Per-server policy: `reconnect: { enabled, maxRetries, initialDelayMs, maxDelayMs }`
- Exponential backoff with full jitter (`ExponentialBackoff`); delay = uniform in
  `[base/2, base)` where `base = min(maxDelayMs, initialDelayMs * factor^attempt)`
- Backoff resets after a successful connect
- Initial start uses `maxRetries` as given; auto-reconnect after unexpected close
  retries indefinitely (until `stop()`), emitting `sessionReconnecting` per attempt
- Timers are unref'd so pending retries never hold the process open

## Registry and caching

- Each session's tools/resources/resource-templates/prompts are cached lazily
  (`listToolsFor(session, force)` pattern). Capability-gated: servers that don't
  advertise a capability yield empty lists instead of errors.
- `ClientOptions.listChanged` handlers invalidate a server's cache when the server
  sends `notifications/{tools|resources|prompts}/list_changed`.
- Resolution rules:
  - `server/tool` routes directly to that session
  - bare `tool` scans connected sessions' cached lists (first match wins)
  - resources resolve by exact URI match; prompts by name
- Response caching (SDK-level TTL cache for list/read verbs) is opt-in via
  `cache: { ttlMs, partition, maxEntries }` → backed by `InMemoryResponseCacheStore`.

## Timeouts

`ServerConfig.timeoutMs` is applied as the default request timeout for every verb
routed through the registry for that server; explicit overrides win
(`manager.callTool(ref, args, timeoutMs)`).

## Shutdown

`manager.stop()` clears pending retry timers and closes every session
(HTTP sessions terminate their MCP session first via `DELETE`). Sessions remain
registered but report state `closed`; use `restart(name)` to reconnect one.
