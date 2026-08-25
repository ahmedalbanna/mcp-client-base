# Documentation — mcp-client-base

Strong base MCP Client — multi-server manager, resilient transports, OAuth, aggregated registry.
Built on `@modelcontextprotocol/client` v2 (2026-07-28 spec). Node 20+, TypeScript ESM.

## Guides

| Doc                                            | Contents                                                        |
| ---------------------------------------------- | --------------------------------------------------------------- |
| [Architecture](architecture.md)                | Components, event flow, reconnect model, caching                 |
| [Configuration](configuration.md)              | Config file reference, auth configs, env interpolation           |
| [API Reference](api-reference.md)              | Public exports: manager, registry, session, helpers              |
| [CLI](cli.md)                                  | Commands, flags, exit codes                                      |
| [Security](security.md)                        | Token storage, OAuth flows, logging hygiene                      |
| [Testing](testing.md)                          | Test layout, fixtures, coverage gate                             |

## Quick links

- Install & quick start: [README](../README.md)
- Roadmap: [`ROADMAP.md`](../ROADMAP.md)
- Contributing: [`CONTRIBUTING.md`](../CONTRIBUTING.md)

## The 30-second mental model

```
your app ──► McpClientManager ──► McpSession(s) ──► transport ──► MCP server(s)
                     │                  │
                     ▼                  ▼
                 Registry  ◄── list/call/read/prompt verbs
        (aggregated "server/tool" view across all sessions)
```

1. Describe servers in a config file or in code (`ServerConfig[]`).
2. `manager.start()` connects them concurrently with retries.
3. Use `manager.registry` (or convenience methods) to discover and call anything.
4. `manager.stop()` tears everything down gracefully.
