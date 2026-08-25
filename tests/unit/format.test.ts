import { describe, expect, it } from 'vitest';
import { formatOutput } from '../../src/utils/format.js';

describe('formatOutput', () => {
  it('formats json', () => {
    expect(formatOutput({ a: 1 }, 'json')).toBe(JSON.stringify({ a: 1 }, null, 2));
  });

  it('formats table for arrays', () => {
    const data = [
      { name: 'alpha', count: 1 },
      { name: 'beta', count: 2 },
    ];
    const out = formatOutput(data, 'table');
    expect(out).toContain('name | count');
    expect(out).toContain('alpha | 1');
  });

  it('formats empty table', () => {
    expect(formatOutput([], 'table')).toBe('(empty)');
  });

  it('formats text from CallToolResult content', () => {
    const result = { content: [{ type: 'text', text: 'hello' }, { type: 'text', text: 'world' }] };
    expect(formatOutput(result, 'text')).toBe('hello\nworld');
  });

  it('falls back to json for non-array table input', () => {
    expect(formatOutput({ x: 1 }, 'table')).toContain('"x"');
  });
});
