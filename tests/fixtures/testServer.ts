import {
  McpServer,
  acceptedContent,
  inputRequired,
  inputResponse,
} from '@modelcontextprotocol/server';
import { z } from 'zod';

export function createFixtureServer(overrides: { failElicit?: boolean } = {}): McpServer {
  const server = new McpServer({ name: 'fixture', version: '1.0.0' });

  server.registerTool(
    'echo',
    {
      description: 'Echo a message back',
      inputSchema: z.object({ message: z.string() }),
    },
    async ({ message }) => ({
      content: [{ type: 'text', text: `echo: ${message}` }],
    }),
  );

  server.registerTool(
    'add',
    {
      description: 'Add two numbers with structured output',
      inputSchema: z.object({ a: z.number(), b: z.number() }),
      outputSchema: z.object({ sum: z.number() }),
    },
    async ({ a, b }) => {
      const sum = a + b;
      return {
        content: [{ type: 'text', text: String(sum) }],
        structuredContent: { sum },
      };
    },
  );

  server.registerTool('fail', { description: 'Always fails' }, async () => {
    throw new Error('boom');
  });

  server.registerTool(
    'ask-city',
    { description: 'Asks for a city via elicitation form' },
    async (ctx) => {
      const view = inputResponse(ctx.mcpReq.inputResponses, 'city');
      if (view.kind === 'elicit' && view.action !== 'accept') {
        return { content: [{ type: 'text' as const, text: 'cancelled' }] };
      }
      const answers = acceptedContent<{ city?: string }>(ctx.mcpReq.inputResponses, 'city');
      if (!answers?.city) {
        return inputRequired({
          inputRequests: {
            city: inputRequired.elicit({
              message: 'Which city should we ship to?',
              requestedSchema: {
                type: 'object' as const,
                properties: {
                  city: { type: 'string', description: 'Destination city' },
                },
                required: ['city'],
              },
            }),
          },
        });
      }
      return { content: [{ type: 'text' as const, text: `shipping to ${answers.city}` }] };
    },
  );

  server.registerTool(
    'summarize',
    {
      description: 'Requests sampling from the client',
      inputSchema: z.object({ text: z.string() }),
    },
    async ({ text }, ctx) => {
      const prior = ctx.mcpReq.inputResponses?.['summary'] as
        { content?: { type: string; text?: string } } | undefined;
      if (!prior) {
        return inputRequired({
          inputRequests: {
            summary: inputRequired.createMessage({
              messages: [
                {
                  role: 'user',
                  content: { type: 'text', text: `Summarize: ${text}` },
                },
              ],
              systemPrompt: 'Be terse.',
              maxTokens: 100,
            }),
          },
        });
      }
      return { content: [{ type: 'text' as const, text: prior.content?.text ?? '' }] };
    },
  );

  server.registerResource(
    'about',
    'fixture://about',
    { title: 'About', mimeType: 'text/plain' },
    async (uri) => ({
      contents: [{ uri: uri.href, text: 'fixture server for tests' }],
    }),
  );

  server.registerPrompt(
    'greet',
    {
      title: 'Greeting prompt',
      description: 'Greets someone',
      argsSchema: z.object({ name: z.string() }),
    },
    async ({ name }) => ({
      messages: [
        {
          role: 'user' as const,
          content: { type: 'text' as const, text: `Greet ${name} warmly.` },
        },
      ],
    }),
  );

  void overrides;
  return server;
}
