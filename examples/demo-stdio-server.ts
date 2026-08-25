import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';

await serveStdio(() => {
  const server = new McpServer({ name: 'demo', version: '1.0.0' });

  server.registerTool(
    'roll-dice',
    {
      description: 'Roll an N-sided dice',
      inputSchema: z.object({ sides: z.number().int().min(2).default(6) }),
      outputSchema: z.object({ roll: z.number() }),
    },
    async ({ sides }) => {
      const roll = 1 + Math.floor(Math.random() * sides);
      return {
        content: [{ type: 'text', text: `Rolled ${roll} (d${sides})` }],
        structuredContent: { roll },
      };
    },
  );

  server.registerResource('about', 'demo://about', { mimeType: 'text/plain' }, async (uri) => ({
    contents: [{ uri: uri.href, text: 'Demo MCP server for mcp-client-base' }],
  }));

  return server;
});
