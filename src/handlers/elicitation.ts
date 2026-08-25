import { createInterface, type Interface } from 'node:readline/promises';
import type { Readable, Writable } from 'node:stream';
import type { ElicitationContentValue, ElicitationHandlerInput } from '../types.js';

export type ElicitationResponse = {
  action: 'accept' | 'decline' | 'cancel';
  content?: Record<string, ElicitationContentValue>;
};

export interface ElicitationUi {
  prompt(input: ElicitationHandlerInput): Promise<ElicitationResponse>;
}

function coerceValue(schemaType: string | undefined, raw: string): ElicitationContentValue {
  switch (schemaType) {
    case 'number':
    case 'integer': {
      const num = Number(raw);
      return Number.isNaN(num) ? raw : num;
    }
    case 'boolean':
      return raw === 'true' || raw === 'y' || raw === 'yes' || raw === '1';
    default:
      return raw;
  }
}

export class ConsoleElicitationUi implements ElicitationUi {
  private rl?: Interface;

  constructor(
    private readonly io: { input?: Readable; output?: Writable } = {},
  ) {}

  private readline(): Interface {
    if (!this.rl) {
      this.rl = createInterface({
        input: this.io.input ?? process.stdin,
        output: this.io.output ?? process.stdout,
      });
    }
    return this.rl;
  }

  close(): void {
    void this.rl?.close();
    this.rl = undefined;
  }

  async prompt(input: ElicitationHandlerInput): Promise<ElicitationResponse> {
    const io = this.readline();
    if (input.mode === 'url' && input.url) {
      console.error(`\n[elicitation] Open this URL to continue:\n${input.url}`);
      if (input.message) console.error(`[elicitation] ${input.message}`);
      await io.question('Press Enter once you have completed that step (or type "cancel"): ');
      return { action: 'accept' };
    }
    console.error(`\n[elicitation] ${input.message ?? 'The server needs more information.'}`);
    const schema = (input.requestedSchema ?? {}) as {
      properties?: Record<string, { type?: string; description?: string; title?: string }>;
      required?: string[];
    };
    const content: Record<string, ElicitationContentValue> = {};
    for (const [key, prop] of Object.entries(schema.properties ?? {})) {
      const required = schema.required?.includes(key) ? '' : ' (optional, blank to skip)';
      const answer = await io.question(`${prop.title ?? key}${required}: `);
      if (answer.length > 0) content[key] = coerceValue(prop.type, answer);
    }
    return { action: 'accept', content };
  }
}

export function consoleElicitationHandler(): (
  input: ElicitationHandlerInput,
) => Promise<ElicitationResponse> {
  const ui = new ConsoleElicitationUi();
  return (input) => ui.prompt(input);
}
