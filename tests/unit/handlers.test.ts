import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import type { Interface } from 'node:readline/promises';
import {
  ConsoleElicitationUi,
  consoleElicitationHandler,
} from '../../src/handlers/elicitation.js';
import { echoSamplingHandler } from '../../src/handlers/sampling.js';

class ScriptedUi extends ConsoleElicitationUi {
  private script: string[] = [];

  setScript(lines: string[]): void {
    this.script = [...lines];
  }

  readline(): Interface {
    return {
      question: async () => this.script.shift() ?? '',
      close: () => undefined,
    } as unknown as Interface;
  }
}

describe('ConsoleElicitationUi (scripted)', () => {
  it('collects form answers and coerces types by schema', async () => {
    const ui = new ScriptedUi();
    ui.setScript(['Lisbon', '42', 'true']);
    const result = await ui.prompt({
      mode: 'form',
      message: 'Ship where?',
      requestedSchema: {
        type: 'object',
        properties: {
          city: { type: 'string' },
          weight: { type: 'number' },
          gift: { type: 'boolean' },
        },
        required: ['city', 'weight', 'gift'],
      },
    });
    expect(result).toEqual({
      action: 'accept',
      content: { city: 'Lisbon', weight: 42, gift: true },
    });
    ui.close();
  });

  it('skips blank optional fields and keeps non-numeric junk as strings', async () => {
    const ui = new ScriptedUi();
    ui.setScript(['note text', '', 'not-a-number']);
    const result = await ui.prompt({
      mode: 'form',
      requestedSchema: {
        type: 'object',
        properties: {
          note: { type: 'string' },
          skipme: { type: 'string' },
          count: { type: 'integer' },
        },
        required: ['note'],
      },
    });
    expect(result.action).toBe('accept');
    expect(result.content).toEqual({ note: 'note text', count: 'not-a-number' });
    ui.close();
  });

  it('accepts URL-mode elicitations after the user confirms', async () => {
    const ui = new ScriptedUi();
    ui.setScript(['']);
    const result = await ui.prompt({ mode: 'url', url: 'https://as.example.com/authorize' });
    expect(result).toEqual({ action: 'accept' });
    ui.close();
  });

  it('treats missing mode as form mode', async () => {
    const ui = new ScriptedUi();
    ui.setScript(['Paris']);
    const result = await ui.prompt({
      requestedSchema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
    });
    expect(result.content).toEqual({ city: 'Paris' });
    ui.close();
  });
});

describe('ConsoleElicitationUi (real readline)', () => {
  it('answers questions from an interactive-style stream fed live', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const ui = new ConsoleElicitationUi({ input, output });
    const pending = ui.prompt({
      mode: 'form',
      requestedSchema: {
        type: 'object',
        properties: { city: { type: 'string' }, weight: { type: 'number' } },
        required: ['city', 'weight'],
      },
    });
    // feed answers AFTER each question is pending — mirrors a human typing
    setTimeout(() => input.write('Oslo\n'), 15);
    setTimeout(() => input.write('7\n'), 40);
    const result = await pending;
    expect(result.content).toEqual({ city: 'Oslo', weight: 7 });
    ui.close();
  }, 10_000);
});

describe('consoleElicitationHandler', () => {
  it('wraps a UI instance in a handler function', () => {
    const handler = consoleElicitationHandler();
    expect(typeof handler).toBe('function');
  });
});

describe('echoSamplingHandler', () => {
  it('echoes the last text message back as an assistant completion', async () => {
    const respond = echoSamplingHandler();
    const result = await respond({
      messages: [
        { role: 'user', content: { type: 'text', text: 'Summarize this order' } },
      ],
    });
    expect(result.model).toBe('echo');
    expect(result.role).toBe('assistant');
    expect(result.content).toEqual({
      type: 'text',
      text: '[sampling echo] Summarize this order',
    });
  });

  it('falls back to JSON when the last block has no text', async () => {
    const respond = echoSamplingHandler();
    const result = await respond({ messages: [{ role: 'user', content: { blob: true } }] });
    expect(result.content.text).toContain('[sampling echo]');
    expect(result.content.text).toContain('blob');
  });
});
