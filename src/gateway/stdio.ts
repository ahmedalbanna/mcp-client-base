import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import type { McpClientManager } from '../manager.js';
import { createGatewayServer } from './gateway.js';

export async function startGatewayStdio(manager: McpClientManager): Promise<{ server: McpServer; transport: StdioServerTransport }> {
  const server = await createGatewayServer(manager);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  return { server, transport };
}
