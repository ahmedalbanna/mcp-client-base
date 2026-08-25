export type Format = 'json' | 'table' | 'text';

export function formatOutput(data: unknown, format: Format): string {
  if (format === 'json') return JSON.stringify(data, null, 2);
  if (format === 'table') return formatTable(data);
  return formatText(data);
}

function formatTable(data: unknown): string {
  if (!Array.isArray(data)) return JSON.stringify(data, null, 2);
  if (data.length === 0) return '(empty)';
  const sample = data[0] as Record<string, unknown>;
  const cols = Object.keys(sample).slice(0, 6);
  const header = cols.join(' | ');
  const separator = cols.map(() => '---').join(' | ');
  const rows = data.map((row) => {
    const r = row as Record<string, unknown>;
    return cols.map((c) => formatCell(r[c])).join(' | ');
  });
  return [header, separator, ...rows].join('\n');
}

function formatCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.length > 60 ? `${value.slice(0, 57)}...` : value;
  if (typeof value === 'object') {
    try {
      const s = JSON.stringify(value);
      return s.length > 60 ? `${s.slice(0, 57)}...` : s;
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function formatText(data: unknown): string {
  if (data && typeof data === 'object' && 'content' in (data as Record<string, unknown>)) {
    const content = (data as { content?: Array<{ type: string; text?: string }> }).content;
    if (Array.isArray(content)) {
      return content
        .filter((b) => b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text)
        .join('\n');
    }
  }
  if (Array.isArray(data)) {
    return data.map((item) => (typeof item === 'string' ? item : JSON.stringify(item))).join('\n');
  }
  if (typeof data === 'string') return data;
  return JSON.stringify(data, null, 2);
}

export const EXIT_CODES = {
  SUCCESS: 0,
  USAGE: 1,
  CONNECTION: 2,
  TOOL_ERROR: 3,
} as const;
