import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { McpClientManager } from '../manager.js';
import type { Logger } from '../observability/logger.js';

export interface GatewayOptions {
  name?: string;
  version?: string;
  instructions?: string;
  logger?: Logger;
}

/**
 * Creates an MCP server that proxies the aggregated registry of a
 * McpClientManager. Upstream tools/resources/prompts are exposed as
 * `server/tool` qualified names. Calls are load-balanced via pools
 * when configured.
 */
export async function createGatewayServer(manager: McpClientManager, options: GatewayOptions = {}): Promise<McpServer> {
  const server = new McpServer(
    {
      name: options.name ?? 'mcp-client-gateway',
      version: options.version ?? '2.0.0',
    },
    {
      capabilities: {
        tools: { listChanged: true },
        resources: { listChanged: true, subscribe: true },
        prompts: { listChanged: true },
        logging: {},
      },
      instructions:
        options.instructions ??
        'Aggregated MCP gateway — proxies tools/resources/prompts from multiple upstream servers via mcp-client-base. Upstream servers are namespaced as `server/tool`.',
    },
  );

  const snap = await manager.snapshot().catch(() => ({ tools: [], resources: [], prompts: [], resourceTemplates: [], servers: [] as string[] }));

  for (const qt of snap.tools) {
    try {
      server.registerTool(
        qt.qualifiedName,
        {
          description: qt.tool.description ?? `Proxy for ${qt.qualifiedName}`,
          inputSchema: z.object({}).passthrough(),
        },
        async (args: unknown) => {
          const { result } = await manager.callTool(qt.qualifiedName, args as Record<string, unknown>);
          return result as never;
        },
      );
    } catch {
      // duplicate — ignore
    }
  }

  // Also register a helper tool
  try {
    server.registerTool(
      '__gateway_list_tools',
      {
        title: 'List upstream tools',
        description: 'Lists aggregated upstream tools',
        inputSchema: z.object({ verbose: z.boolean().optional().describe('Include full schemas') }),
      },
      async () => {
        const snap = await manager.snapshot();
        return {
          content: [{ type: 'text', text: JSON.stringify(snap.tools.map((t) => t.qualifiedName)) }],
        };
      },
    );
  } catch {
    // ignore duplicate registration
  }

  return server;
}
