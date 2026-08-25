# CLI

```
mcp-client-base [flags] <command> [arguments]
```

Install globally or run via npx after building (`npm run build`), or with tsx during development:
`npm run dev -- tools`.

## Flags

| Flag                     | Description                                                     |
| ------------------------ | --------------------------------------------------------------- |
| `-c, --config <path>`    | Config file (default: `$MCP_CLIENT_CONFIG` or `./mcp-servers.json`) |
| `-l, --log-level <lvl>`  | `debug` \| `info` \| `warn` \| `error` \| `silent` (default honors `$LOG_LEVEL`, else `info`) |
| `-a, --args <json>`      | Arguments payload for `call` / `call-text` / `prompt`           |

Logs go to **stderr** as structured JSON; command output goes to **stdout** as pretty-printed JSON
(except `call-text`, which writes plain text).

## Commands

### info

Connection summary per configured server.

```sh
mcp-client-base -c servers.json info
```

```json
{ "configPath": "./servers.json", "connected": ["demo"], "failed": [] }
```

### ping

Health-checks every connected server (5 s timeout each).

```sh
mcp-client-base ping
```

```json
[ { "server": "demo", "healthy": true } ]
```

### tools / resources / prompts `[server]`

Aggregated listings across all connected servers. Tools are namespaced as `server/tool`;
resources carry their URI; prompts their name. Optional positional filter limits to one server.

```sh
mcp-client-base tools
mcp-client-base tools demo
```

### call `<server/tool>`

Invokes a tool. Qualified names are unambiguous; bare names work when unique across servers.

```sh
mcp-client-base call demo/roll-dice --args '{"sides":20}'
mcp-client-base call roll-dice --args '{"sides":20}'
```

Output includes `server`, `toolName`, `isError`, and the full `content` array
(`structuredContent` is validated by the SDK when the tool declares an `outputSchema`).
Exit code `1` when the tool result is an error.

### call-text `<server/tool>`

Same as `call`, but prints only the joined text blocks — handy in shell pipelines.

```sh
mcp-client-base call-text demo/roll-dice --args '{}' | tee last-roll.txt
```

### read `<uri>`

Reads a resource by exact URI.

```sh
mcp-client-base read demo://about
```

### prompt `<name>`

Fetches a rendered prompt.

```sh
mcp-client-base prompt greet --args '{"name":"Ada"}'
```

## Exit codes

| Code | Meaning                                            |
| ---- | -------------------------------------------------- |
| 0    | Success (including successful tool results)        |
| 1    | Usage error, config error, connection failure, tool error result |

## Elicitation

If a server's multi-round-trip flow requests user input, the CLI renders a terminal form
via `ConsoleElicitationUi` (URL-mode elicitations print the URL and wait for Enter).
