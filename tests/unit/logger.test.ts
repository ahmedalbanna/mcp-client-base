import { describe, expect, it } from 'vitest';
import { ConsoleLogger } from '../../src/observability/logger.js';
import { isToolError, structuredOf, toolText } from '../../src/utils/result.js';
import type { CallToolResult } from '@modelcontextprotocol/client';

describe('ConsoleLogger', () => {
  it('emits structured JSON lines to the sink', () => {
    const lines: string[] = [];
    const log = new ConsoleLogger({ level: 'info', sink: (line) => lines.push(line) });
    log.info('hello', { count: 1 });
    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(parsed['level']).toBe('info');
    expect(parsed['msg']).toBe('hello');
    expect(parsed['count']).toBe(1);
  });

  it('filters below threshold', () => {
    const lines: string[] = [];
    const log = new ConsoleLogger({ level: 'warn', sink: (l) => lines.push(l) });
    log.debug('nope');
    log.info('still nope');
    log.warn('yes');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)['level']).toBe('warn');
  });

  it('child scopes compose', () => {
    const lines: string[] = [];
    const child = new ConsoleLogger({ sink: (l) => lines.push(l) }).child('a').child('b');
    child.error('deep', { x: 'y' });
    expect(JSON.parse(lines[0]!)['scope']).toBe('a:b');
  });

  it('serializes errors', () => {
    const lines: string[] = [];
    const log = new ConsoleLogger({ sink: (l) => lines.push(l) });
    log.error('failed', { error: new Error('the reason') });
    const meta = JSON.parse(lines[0]!)['error'] as Record<string, string>;
    expect(meta.message).toBe('the reason');
    expect(typeof meta.stack).toBe('string');
  });
});

describe('result helpers', () => {
  it('detects tool errors and joins text blocks', () => {
    const ok: CallToolResult = {
      content: [
        { type: 'text', text: 'one' },
        { type: 'text', text: 'two' },
      ],
    };
    expect(isToolError(ok)).toBe(false);
    expect(toolText(ok)).toBe('one\ntwo');

    const bad: CallToolResult = { isError: true, content: [{ type: 'text', text: 'boom' }] };
    expect(isToolError(bad)).toBe(true);
    expect(toolText(bad)).toBe('boom');
  });

  it('extracts structured content', () => {
    const result: CallToolResult = {
      content: [],
      structuredContent: { sum: 3 },
    };
    expect(structuredOf<{ sum: number }>(result)?.sum).toBe(3);
  });
});
