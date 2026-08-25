# Testing

## Principles

- **In-memory first**: protocol behavior is tested over `InMemoryTransport.createLinkedPair()`
  pairs against a real fixture server — actual JSON-RPC bytes, no network, fully deterministic.
- **One seam for I/O**: `ManagerOptions.transportFactory` replaces transport creation, so
  manager-level logic (retries, reconnects, events) is testable without spawning processes.
- **Real boundaries where they matter**: exactly one suite spawns a real child process
  (`stdio.test.ts`) to prove the stdio path end-to-end.

## Layout

```
tests/
├── unit/
│   ├── backoff.test.ts            growth, jitter bounds, TimerSet
│   ├── config.test.ts             parsing, env interpolation, file loading
│   ├── logger.test.ts             levels, scoping, error serialization
│   ├── result.test.ts             tool result helpers
│   ├── auth.test.ts               resolveAuthConfig factory
│   ├── oauthFileProvider.test.ts  persistence, issuer keying, invalidation
│   ├── handlers.test.ts           elicitation UI (scripted + live readline), sampling echo
│   └── transports.test.ts         header middleware chain via stubbed fetch
├── e2e/
│   ├── session.test.ts            handshake, ping, close semantics, unexpected close
│   ├── manager.test.ts            multi-server start, aggregation, routing, health, stop
│   ├── reconnect.test.ts          retry-until-success, exhaustion, auto-reconnect, restart()
│   ├── stdio.test.ts              real spawned server over stdio
│   └── handlers.test.ts           elicitation/sampling round-trips through callTool
└── fixtures/
    └── testServer.ts              fixture MCP server (tools/resource/prompt/elicitation/sampling)
```

## Fixture server

`tests/fixtures/testServer.ts` builds an `McpServer` with:

| Primitive     | Name        | Behavior                                        |
| ------------- | ----------- | ----------------------------------------------- |
| Tool          | `echo`      | text round-trip                                  |
| Tool          | `add`       | `outputSchema` → validated `structuredContent`    |
| Tool          | `fail`      | always throws → `isError: true` result           |
| Tool          | `ask-city`  | multi-round-trip elicitation (form), decline path |
| Tool          | `summarize` | multi-round-trip sampling                        |
| Resource      | `fixture://about` | static text                                |
| Prompt        | `greet`     | argument substitution                             |

Elicitation/sampling use the 2026-07-28 `inputRequired(...)` builder — the same flow
production servers should use — so client-side tests exercise the modern path.

## Writing a new test

1. Pure logic → `tests/unit/<topic>.test.ts`, no fixtures needed.
2. Protocol behavior → build a session or manager with an in-memory pair:

```ts
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
await createFixtureServer().connect(serverTransport);
await session.connect(clientTransport);
```

3. Manager-level flows → pass a `transportFactory` that returns the client side of a pair.

## Coverage gate

```sh
npm run test:coverage
```

Thresholds enforced in `vitest.config.ts`: **80% lines/statements/functions, 75% branches**.
`src/cli.ts` is excluded (covered by manual smoke: `node dist/cli.js …`).
