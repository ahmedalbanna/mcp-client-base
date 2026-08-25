#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { McpClientManager } from './manager.js';
import { ConsoleLogger, type LogLevel } from './observability/logger.js';
import {
  ConsoleElicitationUi,
  defaultConfigPath,
  loadServersConfig,
  type ClientBaseOptions,
} from './index.js';
import { toolText } from './utils/result.js';

const LOG_LEVELS: LogLevel[] = ['debug', 'info', 'warn', 'error', 'silent'];

interface CliArgs {
  config?: string;
  logLevel?: string;
  argsJson?: string;
  refJson?: string;
  argumentJson?: string;
  positional: string[];
}

function parseCli(argv: string[]): CliArgs {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      config: { type: 'string', short: 'c' },
      'log-level': { type: 'string', short: 'l' },
      args: { type: 'string', short: 'a' },
      ref: { type: 'string' },
      argument: { type: 'string' },
    },
  });
  return {
    config: values['config'],
    logLevel: values['log-level'],
    argsJson: values['args'],
    refJson: values['ref'],
    argumentJson: values['argument'],
    positional: positionals,
  };
}

async function main(): Promise<number> {
  const cli = parseCli(process.argv.slice(2));
  const [command, ...rest] = cli.positional;
  if (!command || command === 'help') {
    printUsage();
    return command === undefined ? 1 : 0;
  }

  const configPath = cli.config ?? defaultConfigPath();
  const servers = loadServersConfig(configPath);
  if (servers.length === 0) {
    console.error(`No servers configured in ${configPath}`);
    return 1;
  }

  const ui = new ConsoleElicitationUi();
  if (cli.logLevel !== undefined && !LOG_LEVELS.includes(cli.logLevel as LogLevel)) {
    console.error(`Invalid --log-level "${cli.logLevel}". Expected one of: ${LOG_LEVELS.join(', ')}`);
    return 1;
  }
  const logger = new ConsoleLogger({
    ...(cli.logLevel !== undefined ? { level: cli.logLevel as LogLevel } : {}),
  });
  const options: ClientBaseOptions = {
    clientName: 'mcp-client-base',
    clientVersion: '1.3.0',
    logger,
    elicitationHandler: (input) => ui.prompt(input),
  };
  const manager = new McpClientManager({ ...options, servers });

  try {
    const summary = await manager.start();
    const target = rest[0];
    if (summary.failed.length > 0 && (!target || !summary.connected.includes(target))) {
      for (const f of summary.failed) console.error(`[failed] ${f.name}: ${f.error.message}`);
      if (summary.connected.length === 0) return 1;
    }

    switch (command) {
      case 'info': {
        console.log(
          JSON.stringify(
            {
              configPath,
              connected: summary.connected,
              failed: summary.failed,
            },
            null,
            2,
          ),
        );
        break;
      }
      case 'ping': {
        const health = await manager.health();
        console.log(JSON.stringify(health, null, 2));
        break;
      }
      case 'tools':
      case 'resources':
      case 'prompts': {
        const snapshot = await manager.snapshot();
        if (target) manager.registry.invalidate();
        const list =
          command === 'tools'
            ? snapshot.tools.filter((t) => !target || t.server === target)
            : command === 'resources'
              ? snapshot.resources.filter((r) => !target || r.server === target)
              : snapshot.prompts.filter((p) => !target || p.server === target);
        console.log(JSON.stringify(list, null, 2));
        break;
      }
      case 'call': {
        const reference = rest[0];
        if (!reference) throw new Error('Usage: call <server/tool> [--args \'{"k":"v"}\']');
        const parsedArgs = cli.argsJson
          ? (JSON.parse(cli.argsJson) as Record<string, unknown>)
          : undefined;
        const { result, server, toolName } = await manager.callTool(reference, parsedArgs);
        console.log(
          JSON.stringify(
            { server, toolName, isError: result.isError === true, content: result.content },
            null,
            2,
          ),
        );
        if (result.isError) return 1;
        break;
      }
      case 'call-text': {
        const reference = rest[0];
        if (!reference) throw new Error('Usage: call-text <server/tool> [--args JSON]');
        const parsedArgs = cli.argsJson
          ? (JSON.parse(cli.argsJson) as Record<string, unknown>)
          : undefined;
        const { result } = await manager.callTool(reference, parsedArgs);
        process.stdout.write(toolText(result));
        if (result.isError) return 1;
        break;
      }
      case 'read': {
        const uri = rest[0];
        if (!uri) throw new Error('Usage: read <uri>');
        const { contents, server } = await manager.readResource(uri);
        console.log(JSON.stringify({ server, contents }, null, 2));
        break;
      }
      case 'prompt': {
        const name = rest[0];
        if (!name) throw new Error('Usage: prompt <name> [--args JSON]');
        const promptArgs = cli.argsJson
          ? (JSON.parse(cli.argsJson) as Record<string, string>)
          : undefined;
        const { messages, server } = await manager.getPrompt(name, promptArgs);
        console.log(JSON.stringify({ server, messages }, null, 2));
        break;
      }
      case 'complete': {
        if (!cli.refJson || !cli.argumentJson) throw new Error('Usage: complete --ref \'{...}\' --argument \'{...}\' [server]');
        const ref = JSON.parse(cli.refJson) as never;
        const argument = JSON.parse(cli.argumentJson) as never;
        const result = await manager.complete({ ref, argument } as never, rest[0]);
        console.log(JSON.stringify(result, null, 2));
        break;
      }
      case 'subscribe': {
        const uri = rest[0];
        if (!uri) throw new Error('Usage: subscribe <uri> [server]');
        const { server } = await manager.subscribeResource(uri, rest[1]);
        console.log(JSON.stringify({ subscribed: uri, server }, null, 2));
        manager.onEvent((event) => {
          if (event.type === 'resourceUpdated' && event.uri === uri) {
            console.log(JSON.stringify({ update: event }, null, 2));
          }
        });
        console.log('Listening for updates — press Ctrl+C to exit');
        await new Promise(() => {});
        break;
      }
      default:
        printUsage();
        return 1;
    }
    return 0;
  } finally {
    ui.close();
    await manager.stop().catch(() => undefined);
  }
}

function printUsage(): void {
  console.error(`mcp-client-base — connect to and drive MCP servers

Usage:
  mcp-client-base [flags] <command> [arguments]

Commands:
  info                     Show configured servers and connection status
  ping                     Health-check every connected server
  tools [server]           List aggregated tools (namespaced "server/tool")
  resources [server]       List aggregated resources
  prompts [server]         List aggregated prompts
  call <server/tool>       Call a tool; --args '{"key":"value"}'
  call-text <server/tool>  Call a tool, print plain text result
  read <uri>               Read a resource by URI
  prompt <name>            Get a prompt; --args '{"key":"value"}'
  complete                 Complete a prompt/resource argument; --ref --argument [server]
  subscribe <uri>          Subscribe to resource updates and stream them

Flags:
  -c, --config <path>      Config file (default: $MCP_CLIENT_CONFIG or ./mcp-servers.json)
  -l, --log-level <level>  debug | info | warn | error | silent

Config format (Claude Desktop compatible):
  { "mcpServers": {
      "local":   { "type": "stdio", "command": "npx", "args": ["-y","some-mcp-server"] },
      "remote":  { "type": "http",  "url": "https://example.com/mcp",
                   "auth": { "kind": "bearer", "token": "\${MY_TOKEN}" } } } }`);
}

main()
  .then((code) => process.exit(code))
  .catch((error: Error) => {
    console.error(`${error.name}: ${error.message}`);
    process.exit(1);
  });
