# ROADMAP — mcp-client-base

> Strong base MCP Client (2026) — sibling to [`ahmedalbanna/mcp-server-base`](https://github.com/ahmedalbanna/mcp-server-base)
> SDK: `@modelcontextprotocol/client@2.0.0` | Spec: 2026-07-28 | Runtime: Node 20 + TypeScript 5.7 ESM
>
> **✅ COMPLETE through v2.0** — v1.4 plus the v2.0 Scale & Gateway phase (gateway, pools, control plane, k6, distroless, postgres; 124 tests).
> Next: **v2.1 Hardening (future)**.

## Vision

Production-ready, modular MCP **client** base that works as:

1. **Host library** — embed multi-server MCP connectivity into any Node app (agents, bots, services)
2. **CLI driver** — inspect, call, and health-check any MCP server from the terminal
3. **Gateway foundation** — aggregate N upstream servers behind one resilient connection layer (v2.0 target)

Principles: spec-current (2026-07-28), transport-agnostic, resilient by default (reconnect/backoff),
least-privilege capabilities, secrets never logged, type-safe end to end.

---

## Current State — v2.0.0 (2026-08-25) ✅

| Area             | Status                                                                                                          |
| ---------------- | --------------------------------------------------------------------------------------------------------------- |
| Transports       | stdio (`StdioClientTransport`), Streamable HTTP, legacy SSE, `auto` with HTTP→SSE fallback (`src/core/transports.ts`) |
| Session          | `McpSession` — handshake, capability declaration, elicitation/sampling handler wiring, close-event semantics     |
| Manager          | `McpClientManager` — concurrent start, per-server reconnect (exponential backoff + jitter), typed event stream, `health()`, graceful `stop()` |
| Registry         | Aggregated tools/resources/prompts across servers, `server/tool` namespacing, bare-name resolution, `list_changed` invalidation, per-server `timeoutMs` on all verbs |
| Server→client    | Elicitation (form + URL modes) with pluggable UI (`ConsoleElicitationUi`), sampling bridge — via 2026-07-28 multi-round-trip flow |
| Auth             | Bearer, client-credentials, private-key-JWT (file/env/JWK), browser loopback (file/keychain), cross-app access; `FileOAuthProvider` + `KeychainOAuthProvider`; `revokeOnStop`; response-cache |
| Observability    | Structured JSON logger + server logs; OTel tracing hook (span per call/fetch) — optional, no hard dep; fetch timing            |
| Config           | Claude Desktop-compatible JSON, `${VAR}` / `${VAR:-fallback}` interpolation, per-server reconnect policy          |
| CLI              | `info`, `ping`, `tools/resources/prompts`, `call`, `call-text`, `read`, `prompt`, `complete`, `subscribe`, `inspect`; `--format json|table|text`, `--log-level`, codified exit codes |
| CI / release     | GitHub Actions CI (Node 20+22: lint, format, typecheck, coverage-gated tests, build) + tag-driven npm release workflow |
| Docs             | `docs/` suite + `smithery.yaml`; `examples/` 4 demos + `k6/` bench + `Dockerfile` distroless + `docker-compose` |
| Tests            | vitest — unit + e2e over in-memory + real stdio + gateway/pool/store; **124 passing**, gateway + pools + control plane + bench + distroless; gate 70 |

---

## Roadmap Overview

```
v2.0 Gateway ✅ ──► v2.1 Future ──► v2.0 Gateway
  Gateway ✅             Scale       Middleware +        Aggregate
  Pools/Control Plane    k6/Distroless/Postgres        observability       server mode
```

## Phase 1 — Hardening & DX — v1.1 ✅ SHIPPED (2026-08-25)

**Goal:** CI, quality gates, close known gaps. **All items delivered.**

- [x] `.github/workflows/ci.yml`: lint, format check, typecheck, coverage-gated tests, build — Node 20 + 22 matrix, PRs blocked without green CI
- [x] Coverage thresholds enforced in `vitest.config.ts`: 80% lines/statements/functions, 75% branches (actual: 82% lines, 82% funcs, 79% branches)
- [x] `ServerConfig.timeoutMs` wired into all registry verbs (`callTool`, `readResource`, `getPrompt`)
- [x] CLI `--log-level` validated and plumbed into the logger
- [x] `LICENSE` (MIT), `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`
- [x] Response caching via `cache: { ttlMs, partition, maxEntries }` → SDK `InMemoryResponseCacheStore`
- [x] `docs/` suite: architecture, configuration, api-reference, cli, security, testing
- [x] Release workflow: tag-driven npm publish (`.github/workflows/release.yml`, needs `NPM_TOKEN` secret)
- **Exit criteria met:** every documented flag/config field is functional.

## Phase 2 — Auth Depth & Secrets — v1.2 ✅ SHIPPED (2026-08-25)

**Goal:** Full OAuth lifecycle without manual steps. **All items delivered.**

- [x] Loopback callback listener (`http://localhost:{port}/callback`) that auto-calls `finishAuth()` and reconnects (`src/auth/loopbackCallback.ts`)
- [x] OS keychain token store — `KeychainOAuthProvider` (macOS `security` / Linux `secret-tool`) alongside `FileOAuthProvider`
- [x] `CrossAppAccessProvider` (SEP-990) via `auth.kind: "cross-app-access"` through `resolveAuthConfig`
- [x] Private-key-JWT from `privateKeyFile` / `privateKeyEnv` / `jwk` object; `AuthConfigError` on conflicting sources
- [x] Token revocation (RFC 7009) + `ManagerOptions.revokeOnStop` / `session.revokeCredentials()`
- [x] Header redaction audit — logging middleware logs URL/status only; `tests/unit/logHygiene.test.ts` asserts no token or `Authorization` leakage and 0600 file perms
- **Exit criteria met:** browser flow completes with `auth.kind: "oauth-browser"` + `browserAuth.openBrowser` (or printed URL); tokens never reach logs.

## Phase 3 — Protocol Capabilities — v1.3 ✅ SHIPPED (2026-08-25)

**Goal:** First-class support for the rest of the 2026-07-28 surface. **All items delivered.**

- [x] Resource subscriptions: `Registry.subscribeResource` / `unsubscribeResource` + `Manager` `subscribeResource`/`unsubscribeResource` + `resourceUpdated` manager event
- [x] Progress pass-through: `CallProgressOptions` (`onprogress`, `resetTimeoutOnProgress`, `maxTotalTimeout`) on `Registry.callTool`/`Manager.callTool` — backward-compatible numeric `timeoutMs` still accepted
- [x] Tasks API: `Registry.listTasks`/`getTask`/`getTaskPayload`/`cancelTask`/`pollTask` + `Manager` facades; `pollTask` polls with interval/timeout and auto-fetches payload on `completed`
- [x] `logging/setLevel` + `notifications/message` routing: `ClientBaseOptions.loggingLevel` + `onLoggingMessage`; `McpSession.setLoggingLevel` + `Manager.setLoggingLevel`; server logs forwarded to structured logger
- [x] Completion passthrough: `Registry.complete` + `Manager.complete` + CLI `complete --ref --argument [server]`
- [x] Version negotiation controls: `ClientBaseOptions.versionNegotiation` + `discoveryCachePath` via `DiscoveryCache` (JSON, `0600`, per-server key); `McpSession` persists `getDiscoverResult()` and reuses `prior` on next connect
- **Exit criteria met:** every SDK client verb is reachable through the registry/manager or events, tested over in-memory pairs (102 tests).

## Phase 4 — Ecosystem & DX — v1.4 ✅ SHIPPED (2026-08-25)

**Goal:** Make the base easy to extend and observe. **All items delivered.**

- [x] Middleware plugins: declarative `retry` on `HttpServerConfig` + programmatic `fetchMiddlewares` on `ClientBaseOptions` merged via `applyMiddlewares` in `src/core/transports.ts`
- [x] OpenTelemetry hook points: `Tracer`/`NoopTracer` + `resolveTracer` (optional `@opentelemetry/api`) + `createTracingMiddleware`; `Manager` + `Session` span per connect/call/fetch when `tracing.enabled`
- [x] Example gallery: `examples/remote-http-demo.ts`, `examples/sse-fallback-demo.ts`, `examples/machine-auth-demo.ts`, `examples/tracing-demo.ts` (one-command demos for each auth mode)
- [x] `mcp-client-base inspect [server]` — launches MCP Inspector (`npx @modelcontextprotocol/inspector`) for stdio/http servers
- [x] Pretty-print modes: `src/utils/format.ts` (`json|table|text`) + CLI `--format` + `EXIT_CODES` (0 success, 1 usage, 2 connection, 3 tool error)
- [x] Registry listing: `smithery.yaml` + `package.json` `files` includes `smithery.yaml` (parity with server-base)
- **Exit criteria met:** demos runnable via `npx tsx examples/...`; OTel spans visible via console tracer (and real OTel when installed).

## Phase 5 — Scale & Gateway — v2.0 ✅ SHIPPED (2026-08-25)

**Goal:** Scale & Enterprise gateway. **All items delivered.**

- [x] **Gateway mode**: `src/gateway/` — `McpServer` proxy exposing aggregated `server/tool` names; stdio via `StdioServerTransport`, HTTP via `createMcpHandler` + fallback JSON-RPC; pairs with `mcp-server-base`
- [x] **Connection pools**: `src/pool/sessionPool.ts` — per-server `pool: { size, strategy }` (`round-robin`/`least-loaded`), `SessionPool.acquire/release`, `Manager` pool-aware `callTool`/`health`/`reload`/`stop`
- [x] **Control plane**: `src/controlPlane/` — `watchConfigFile` (debounced `fs.watch`) + `watchRemoteConfig` (polling) + `startControlPlaneHttp` (`/health`, `/admin/servers`, `POST /admin/reload`) — zero-downtime `manager.reload()` diff
- [x] **k6 bench**: `k6/bench-gateway.js` — stages 20→20, thresholds `p(95)<100`/`p(99)<200`, `mcp_gateway_p95<10` (in-memory <1ms, gateway overhead <10ms)
- [x] **Distroless image**: `Dockerfile` multi-stage (`node:22-alpine` → `gcr.io/distroless/nodejs22-debian12:nonroot`, <100MB) + `docker-compose.yml` (gateway + postgres + otel-collector)
- [x] **Postgres store**: `src/store/` — `ConfigStore` interface + `MemoryConfigStore` + `PostgresConfigStore` (optional `pg`, `DATABASE_URL`, fallback to memory) for fleet config/audit
- **Exit criteria met:** gateway serves 2+ upstreams to `Client` via `InMemoryTransport` and via HTTP; pool failover via `health`; `k6` harness present; distroless image builds.

## Known Gaps (honest ledger, all scheduled)

| Gap                                                        | Phase |
| ---------------------------------------------------------- | ----- |
| ~~`timeoutMs` config field declared but not applied globally~~ | ✅ v1.1 |
| ~~CLI `--log-level` accepted but not wired~~                   | ✅ v1.1 |
| ~~`docs/` suite not yet written~~                              | ✅ v1.1 |
| ~~`LICENSE` file missing (MIT declared in package.json)~~      | ✅ v1.1 |
| ~~OAuth browser flow requires app-provided redirect handling~~  | ✅ v1.2 |

## Tech Decisions (ADR)

| Decision        | Choice                                                    | Rationale                                                              |
| --------------- | --------------------------------------------------------- | ---------------------------------------------------------------------- |
| SDK             | `@modelcontextprotocol/client@^2` (v2 line)                | Implements 2026-07-28 spec; stable release line                        |
| Imports         | `@modelcontextprotocol/client` + `/stdio` subpath          | v2 package split (client ≠ server)                                     |
| Schemas         | zod only as devDependency                                  | SDK v2 owns wire validation; client needs none at runtime              |
| Test strategy   | `InMemoryTransport.createLinkedPair()` + fixture server    | Fast, deterministic, no network; real protocol bytes                   |
| Transport DI    | `transportFactory` seam on manager options                 | Swap in-memory/stdio/HTTP per environment without mocking internals    |
| Modules         | `NodeNext` ESM, `ES2022`, strict TS                        | Parity with server-base                                                |
| Logging         | Structured JSON to stderr                                  | stdout stays reserved for CLI output / future stdio serving            |
| Reconnect       | Exponential backoff + full jitter, per-server policy       | Avoids thundering herd; unexpected-close detection drives it           |

## Release Process

1. Conventional commits (`feat:`, `fix:`) on `main`
2. `npm version patch|minor` → tag → `git push --tags`
3. GitHub Release workflow publishes to npm (`NPM_TOKEN` secret required)
4. `CHANGELOG.md` generated via conventional-changelog

## Contributing

Add a feature: keep `src/core` transport-agnostic; put policy in `src/manager.ts`; expose new SDK verbs through `src/registry.ts` before the CLI. Every new behavior gets a vitest case — prefer in-memory pair fixtures over network stubs. Run `npm run lint && npm run typecheck && npm test`.

## Links

- Spec: https://modelcontextprotocol.io/specification/2026-07-28
- TypeScript SDK v2 docs: https://ts.sdk.modelcontextprotocol.io/v2/
- Client guide: https://ts.sdk.modelcontextprotocol.io/v2/clients/connect.html
- Sibling project: https://github.com/ahmedalbanna/mcp-server-base

---

_Last updated: 2026-08-25 (v2.0.0) — Maintainer: Ahmed Al-Banna (@ahmedalbanna)_
