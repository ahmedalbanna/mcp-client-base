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
import { EXIT_CODES, formatOutput, type Format } from './utils/format.js';

const LOG_LEVELS: LogLevel[] = ['debug', 'info', 'warn', 'error', 'silent'];
const FORMATS: Format[] = ['json', 'table', 'text'];

interface CliArgs {
  config?: string;
  logLevel?: string;
  argsJson?: string;
  refJson?: string;
  argumentJson?: string;
  format?: string;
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
      format: { type: 'string', short: 'f' },
    },
  });
  return {
    config: values['config'],
    logLevel: values['log-level'],
    argsJson: values['args'],
    refJson: values['ref'],
    argumentJson: values['argument'],
    format: values['format'],
    positional: positionals,
  };
}

async function main(): Promise<number> {
  const cli = parseCli(process.argv.slice(2));
  const [command, ...rest] = cli.positional;
  if (!command || command === 'help') {
    printUsage();
    return command === undefined ? EXIT_CODES.USAGE : EXIT_CODES.SUCCESS;
  }

  const configPath = cli.config ?? defaultConfigPath();
  const servers = loadServersConfig(configPath);
  if (servers.length === 0) {
    console.error(`No servers configured in ${configPath}`);
    return EXIT_CODES.USAGE;
  }

  const ui = new ConsoleElicitationUi();
  if (cli.logLevel !== undefined && !LOG_LEVELS.includes(cli.logLevel as LogLevel)) {
    console.error(`Invalid --log-level "${cli.logLevel}". Expected one of: ${LOG_LEVELS.join(', ')}`);
    return EXIT_CODES.USAGE;
  }
  if (cli.format !== undefined && !FORMATS.includes(cli.format as Format)) {
    console.error(`Invalid --format "${cli.format}". Expected one of: ${FORMATS.join(', ')}`);
    return EXIT_CODES.USAGE;
  }
  const format = (cli.format as Format) ?? 'json';
  const logger = new ConsoleLogger({
    ...(cli.logLevel !== undefined ? { level: cli.logLevel as LogLevel } : {}),
  });
  const options: ClientBaseOptions = {
    clientName: 'mcp-client-base',
    clientVersion: '1.4.0',
    logger,
    elicitationHandler: (input) => ui.prompt(input),
  };
  const manager = new McpClientManager({ ...options, servers });

  try {
    const summary = await manager.start();
    const target = rest[0];
    if (summary.failed.length > 0 && (!target || !summary.connected.includes(target))) {
      for (const f of summary.failed) console.error(`[failed] ${f.name}: ${f.error.message}`);
      if (summary.connected.length === 0) return EXIT_CODES.CONNECTION;
    }

    switch (command) {
      case 'info': {
        console.log(
          formatOutput(
            {
              configPath,
              connected: summary.connected,
              failed: summary.failed.map((f) => ({ name: f.name, error: f.error.message })),
            },
            format,
          ),
        );
        break;
      }
      case 'ping': {
        const health = await manager.health();
        console.log(formatOutput(health, format));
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
        console.log(formatOutput(list, format));
        break;
      }
      case 'call': {
        const reference = rest[0];
        if (!reference) throw new Error('Usage: call <server/tool> [--args \'{"k":"v"}\']');
        const parsedArgs = cli.argsJson
          ? (JSON.parse(cli.argsJson) as Record<string, unknown>)
          : undefined;
        const { result, server, toolName } = await manager.callTool(reference, parsedArgs);
        if (format === 'text') {
          process.stdout.write(toolText(result));
        } else {
          console.log(formatOutput({ server, toolName, isError: result.isError === true, content: result.content, structuredContent: (result as { structuredContent?: unknown }).structuredContent }, format));
        }
        if (result.isError) return EXIT_CODES.TOOL_ERROR;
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
        if (result.isError) return EXIT_CODES.TOOL_ERROR;
        break;
      }
      case 'read': {
        const uri = rest[0];
        if (!uri) throw new Error('Usage: read <uri>');
        const { contents, server } = await manager.readResource(uri);
        console.log(formatOutput({ server, contents }, format));
        break;
      }
      case 'prompt': {
        const name = rest[0];
        if (!name) throw new Error('Usage: prompt <name> [--args JSON]');
        const promptArgs = cli.argsJson
          ? (JSON.parse(cli.argsJson) as Record<string, string>)
          : undefined;
        const { messages, server } = await manager.getPrompt(name, promptArgs);
        console.log(formatOutput({ server, messages }, format));
        break;
      }
      case 'complete': {
        if (!cli.refJson || !cli.argumentJson) throw new Error('Usage: complete --ref \'{...}\' --argument \'{...}\' [server]');
        const ref = JSON.parse(cli.refJson) as never;
        const argument = JSON.parse(cli.argumentJson) as never;
        const result = await manager.complete({ ref, argument } as never, rest[0]);
        console.log(formatOutput(result, format));
        break;
      }
      case 'subscribe': {
        const uri = rest[0];
        if (!uri) throw new Error('Usage: subscribe <uri> [server]');
        const { server } = await manager.subscribeResource(uri, rest[1]);
        console.log(formatOutput({ subscribed: uri, server }, format));
        manager.onEvent((event) => {
          if (event.type === 'resourceUpdated' && event.uri === uri) {
            console.log(formatOutput({ update: event }, format));
          }
        });
        console.log('Listening for updates — press Ctrl+C to exit');
        await new Promise(() => {});
        break;
      }
      case 'inspect': {
        const targetName = rest[0];
        const server = targetName ? servers.find((s) => s.name === targetName) : servers[0];
        if (!server) {
          console.error(`No server found${targetName ? ` for "${targetName}"` : ''}`);
          return EXIT_CODES.USAGE;
        }
        const { spawn } = await import('node:child_process');
        const inspectorArgs: string[] =
          server.type === 'stdio'
            ? ['--yes', '@modelcontextprotocol/inspector', server.command, ...(server.args ?? [])]
            : ['--yes', '@modelcontextprotocol/inspector', '--transport', 'http', '--url', server.url];
        console.error(`Launching inspector for "${server.name}"...`);
        const child = spawn('npx', inspectorArgs, { stdio: 'inherit', env: process.env });
        const code: number = await new Promise((resolve) => child.on('close', (c) => resolve(c ?? 0)));
        return code;
      }
      default:
        printUsage();
        return EXIT_CODES.USAGE;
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
  inspect [server]         Launch MCP Inspector for a server

Flags:
  -c, --config <path>      Config file (default: $MCP_CLIENT_CONFIG or ./mcp-servers.json)
  -l, --log-level <level>  debug | info | warn | error | silent
  -f, --format <format>    Output format: json (default) | table | text
      --ref <json>         Complete ref object (for complete)
      --argument <json>    Complete argument object (for complete)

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
