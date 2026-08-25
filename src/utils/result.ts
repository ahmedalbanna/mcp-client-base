import type { CallToolResult } from '@modelcontextprotocol/client';

export function isToolError(result: CallToolResult): boolean {
  return result.isError === true;
}

export function toolText(result: CallToolResult): string {
  return result.content
    .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
    .map((block) => block.text)
    .join('\n');
}

export function structuredOf<T>(result: CallToolResult): T | undefined {
  return result.structuredContent as T | undefined;
}
