# Contributing

Thanks for contributing to `mcp-client-base`!

## Prerequisites

- Node 20+ (CI runs 20 and 22)
- npm 10+

## Setup

```bash
npm install
npm run typecheck
npm test
npm run build
npm run lint
```

## Development

- CLI against the bundled demo: `npm run dev` (uses `examples/mcp-servers.json`)
- Inspector: `npx @modelcontextprotocol/inspector` for any server under test
- Tests run fully in-memory (`InMemoryTransport.createLinkedPair`) — no network needed

## Where things live

| Change                        | File                                  |
| ----------------------------- | ------------------------------------- |
| Transport behavior            | `src/core/transports.ts`              |
| Per-server connection logic   | `src/core/session.ts`                 |
| Lifecycle / retries / events  | `src/manager.ts`                      |
| New SDK verb exposure         | `src/registry.ts` (then `src/cli.ts`) |
| Auth flows                    | `src/types.ts`, `src/auth/`           |
| Config fields                 | `src/config.ts`, `src/types.ts`       |

Every SDK verb should be reachable through the `Registry` before it appears in the CLI.

## Code Style

- TypeScript strict, ESM (`NodeNext`)
- ESLint flat config + Prettier — `npm run format && npm run lint`
- No secrets in logs; logger writes structured JSON to **stderr** only

## Tests

- Unit: `tests/unit/` — pure logic (backoff, config parsing, auth store, result helpers)
- E2E: `tests/e2e/` — sessions, manager aggregation, server-initiated requests over in-memory pairs
- Fixture server: `tests/fixtures/testServer.ts`
- Coverage gate: `npm run test:coverage` — thresholds enforced in `vitest.config.ts`

## Commit & PR

- Conventional Commits: `feat:`, `fix:`, `docs:`, `chore:`
- PR must pass CI (`.github/workflows/ci.yml`): lint, format check, typecheck, tests + coverage, build
- Branch from `main`, rebase before merge

## Release

- `npm version patch|minor|major` → tag → `git push --tags`
- GitHub Release workflow publishes to npm (requires `NPM_TOKEN` secret)
