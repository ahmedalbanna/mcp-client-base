import type { SamplingHandlerInput } from '../types.js';

export type SamplingResponse = {
  model: string;
  role: 'assistant';
  content: { type: 'text'; text: string };
};

/**
 * Pluggable bridge from MCP sampling requests to any LLM SDK.
 * Implementations receive the server's message list and must return a
 * completion. Keep the surface provider-neutral.
 */
export type SamplingModelFn = (input: SamplingHandlerInput) => Promise<SamplingResponse>;

export function echoSamplingHandler(): SamplingModelFn {
  return async (input) => {
    const last = input.messages.at(-1) as { role: string; content: unknown } | undefined;
    const text =
      last && typeof last.content === 'object' && last.content !== null && 'text' in last.content
        ? String((last.content as { text: unknown }).text)
        : JSON.stringify(last?.content ?? '');
    return {
      model: 'echo',
      role: 'assistant',
      content: { type: 'text', text: `[sampling echo] ${text}` },
    };
  };
}
