export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';

const LEVELS: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 99,
};

export interface Logger {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
  child(scope: string): Logger;
}

export interface LoggerOptions {
  level?: LogLevel;
  scope?: string;
  sink?(line: string): void;
}

function serialize(value: unknown): unknown {
  if (value instanceof Error) {
    return { name: value.name, message: value.message, stack: value.stack };
  }
  return value;
}

export class ConsoleLogger implements Logger {
  private readonly threshold: number;
  private readonly scope: string | undefined;
  private readonly sink: (line: string) => void;

  constructor(options: LoggerOptions = {}) {
    const envLevel = process.env['LOG_LEVEL'] as LogLevel | undefined;
    this.threshold = LEVELS[options.level ?? envLevel ?? 'info'] ?? LEVELS.info;
    this.scope = options.scope;
    this.sink =
      options.sink ??
      ((line: string) => {
        process.stderr.write(line + '\n');
      });
  }

  private log(
    level: Exclude<LogLevel, 'silent'>,
    message: string,
    meta?: Record<string, unknown>,
  ): void {
    if (LEVELS[level] < this.threshold) return;
    const entry: Record<string, unknown> = {
      ts: new Date().toISOString(),
      level,
      msg: message,
    };
    if (this.scope) entry.scope = this.scope;
    if (meta) {
      for (const [key, value] of Object.entries(meta)) entry[key] = serialize(value);
    }
    this.sink(JSON.stringify(entry));
  }

  debug(message: string, meta?: Record<string, unknown>): void {
    this.log('debug', message, meta);
  }

  info(message: string, meta?: Record<string, unknown>): void {
    this.log('info', message, meta);
  }

  warn(message: string, meta?: Record<string, unknown>): void {
    this.log('warn', message, meta);
  }

  error(message: string, meta?: Record<string, unknown>): void {
    this.log('error', message, meta);
  }

  child(scope: string): Logger {
    return new ConsoleLogger({
      level: (Object.keys(LEVELS) as LogLevel[]).find((l) => LEVELS[l] === this.threshold),
      scope: this.scope ? `${this.scope}:${scope}` : scope,
      sink: this.sink,
    });
  }
}
