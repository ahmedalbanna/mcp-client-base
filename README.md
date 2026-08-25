# mcp-client-base

**Strong base MCP Client v1.1** — multi-server manager, resilient transports, OAuth 2.1, aggregated registry.
Built on [`@modelcontextprotocol/client` v2](https://ts.sdk.modelcontextprotocol.io/v2/) implementing the [2026-07-28 MCP specification](https://modelcontextprotocol.io/specification/2026-07-28). Node.js 20+, TypeScript, ESM.

The client counterpart to [`mcp-server-base`](https://github.com/ahmedalbanna/mcp-server-base).

## Features

| Area | What you get |
| --- | --- |
| **Transports** | `stdio`, Streamable HTTP, legacy SSE — with automatic HTTP→SSE fallback (`type: "auto"`) |
| **Multi-server manager** | Connect N servers concurrently, per-server reconnect with exponential backoff + jitter, unexpected-close detection, graceful `stop()` |
| **Aggregated registry** | One flat view of every server's tools/resources/prompts, namespaced as `server/tool`; TTL-free cache invalidated on `list_changed` notifications |
| **Auth** | Bearer tokens, OAuth 2.1 client-credentials, private-key-JWT (`RFC 7523`), durable file-backed `OAuthClientProvider` keyed by issuer |
| **Server→client requests** | Elicitation (form + URL modes) with pluggable UI, sampling with pluggable model function — driven automatically inside `callTool` via the multi-round-trip flow |
| **Observability** | Structured JSON logger (stderr-safe), HTTP request middleware with timing, per-request timeouts |
| **DX** | CLI for inspecting/calling any configured server; Claude Desktop-compatible config; env-var interpolation `${VAR:-fallback}` |

## Install

```sh
npm install mcp-client-base
```

## Quick start (library)

```ts
import { McpClientManager } from 'mcp-client-base';
import { toolText } from 'mcp-client-base';

const manager = new McpClientManager({
  clientName: 'my-app',
  clientVersion: '1.0.0',
  servers: [
    { name: 'local', type: 'stdio', command: 'npx', args: ['-y', 'some-mcp-server'] },
    {
      name: 'remote',
      type: 'http',
      url: 'https://api.example.com/mcp',
      auth: { kind: 'bearer', token: process.env['API_TOKEN']! },
      reconnect: { enabled: true, maxRetries: 5 },
    },
  ],
});

await manager.start();

// Everything across all servers, namespaced:
const tools = await manager.registry.listTools();          // [{ server, qualifiedName, name, tool }]
const { result } = await manager.callTool('local/search', { q: 'hello' });
console.log(toolText(result));

// Bare names work when unambiguous:
await manager.callTool('search', { q: 'hello' });

const health = await manager.health();
await manager.stop();
```

### Elicitation & sampling

```ts
const manager = new McpClientManager({
  clientName: 'my-host',
  clientVersion: '1.0.0',
  servers,
  // Called when a server needs user input (2026-07-28 multi-round-trip flow):
  elicitationHandler: async ({ mode, message, requestedSchema, url }) => {
    if (mode === 'url') {
      openBrowser(url!);
      return { action: 'accept' };
    }
    return { action: 'accept', content: { city: 'Lisbon' } };
  },
  // Called when a server asks your app to run a model:
  samplingHandler: async ({ messages }) => ({
    model: 'my-model',
    role: 'assistant',
    content: { type: 'text', text: await myLlm(messages) },
  }),
});
```

A ready-made terminal UI ships as `ConsoleElicitationUi`.

### OAuth in the browser

```ts
import { FileOAuthProvider } from 'mcp-client-base';

const provider = new FileOAuthProvider({
  filePath: '.tokens/example.com.json',
  redirectUrl: 'http://localhost:8090/callback',
  clientMetadata: {
    client_name: 'My MCP Client',
    redirect_uris: ['http://localhost:8090/callback'],
    application_type: 'native',
  },
});
// pass as authProvider by wiring it through a custom transportFactory
```

Tokens, client registrations, PKCE verifiers and discovery state persist to disk, keyed
by authorization-server issuer. For machine flows, config-only auth covers
`bearer`, `oauth-client-credentials` and `oauth-private-key-jwt`.

## CLI

```sh
npx mcp-client-base -c servers.json info
npx mcp-client-base tools                 # aggregated list
npx mcp-client-base call demo/roll-dice --args '{"sides":20}'
npx mcp-client-base read demo://about
npx mcp-client-base prompt greet --args '{"name":"Ada"}'
npx mcp-client-base ping                  # health-check all servers
```

## Configuration

```jsonc
{
  "mcpServers": {
    "demo":   { "type": "stdio", "command": "npx", "args": ["tsx", "server.ts"], "env": { "KEY": "${SECRET}" } },
    "remote": { "type": "auto",  "url": "https://api.example.com/mcp",
                "headers": { "X-Source": "my-app" },
                "auth":   { "kind": "bearer", "token": "${API_TOKEN:-dev}" },
                "reconnect": { "enabled": true, "maxRetries": 5, "initialDelayMs": 500, "maxDelayMs": 15000 } }
  }
}
```

- `"type": "auto"` tries Streamable HTTP first, falls back to SSE.
- `${VAR}` / `${VAR:-fallback}` interpolate from the environment at load time.

## Development

```sh
npm install
npm run dev            # CLI against examples/mcp-servers.json
npm test               # vitest (71 tests)
npm run test:coverage  # coverage gate: 80% lines/functions, 75% branches
npm run typecheck      # tsc --noEmit
npm run lint           # eslint
npm run build          # dist/
```

Full guides live in [`docs/`](docs/README.md) — architecture, configuration, API reference,
CLI, security, and testing. See [`ROADMAP.md`](ROADMAP.md) for the shipped baseline and
planned phases (v1.2 Auth Depth → v2.0 Gateway).

## Architecture

```
src/
├── cli.ts                 # CLI entrypoint (bin: mcp-client-base)
├── config.ts              # config parsing + ${VAR} interpolation
├── manager.ts             # McpClientManager — lifecycle, retries, events
├── registry.ts            # Registry — aggregation, namespacing, caching
├── core/
│   ├── session.ts         # McpSession — one server connection (+ fallback)
│   └── transports.ts      # transport factory + fetch middleware chain
├── auth/oauthFileProvider.ts  # durable OAuthClientProvider (issuer-keyed)
├── handlers/              # elicitation UI + sampling bridge
└── observability/logger.ts    # structured JSON logging
```

Events flow upward: `Transport` → `McpSession` (`connected`/`closed`/`error`)
→ `McpClientManager` (`sessionConnected`/`sessionClosed`/`sessionReconnecting`/`sessionFailed`)
→ your `onEvent` handlers.

## License

MIT
