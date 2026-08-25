import { describe, expect, it } from 'vitest';
import { ConfigError, expandEnvVars, parseServersConfig } from '../../src/config.js';

describe('expandEnvVars', () => {
  it('resolves set variables', () => {
    process.env['__MCP_TEST_VAR'] = 'hello';
    expect(expandEnvVars('${__MCP_TEST_VAR}/mcp')).toBe('hello/mcp');
  });

  it('uses fallback when variable is unset', () => {
    delete process.env['__MCP_TEST_MISSING'];
    expect(expandEnvVars('${__MCP_TEST_MISSING:-fallback}')).toBe('fallback');
  });

  it('throws when unset without fallback', () => {
    delete process.env['__MCP_TEST_MISSING'];
    expect(() => expandEnvVars('token=${__MCP_TEST_MISSING}')).toThrow(ConfigError);
  });
});

describe('parseServersConfig', () => {
  it('parses stdio configs with implicit type', () => {
    const configs = parseServersConfig({
      mcpServers: { local: { command: 'node', args: ['server.js'], env: { KEY: 'value' } } },
    });
    expect(configs).toHaveLength(1);
    const config = configs[0]!;
    expect(config.type).toBe('stdio');
    expect(config.name).toBe('local');
    if (config.type === 'stdio') {
      expect(config.command).toBe('node');
      expect(config.args).toEqual(['server.js']);
      expect(config.env).toEqual({ KEY: 'value' });
    }
  });

  it('parses http configs with auth and headers', () => {
    process.env['__MCP_TEST_TOKEN'] = 'secret';
    const configs = parseServersConfig({
      mcpServers: {
        remote: {
          type: 'http',
          url: 'https://api.example.com/mcp',
          headers: { 'X-Source': 'test' },
          auth: { kind: 'bearer', token: '${__MCP_TEST_TOKEN}' },
        },
      },
    });
    const config = configs[0]!;
    expect(config.type).toBe('http');
    if (config.type === 'http') {
      expect(config.url).toBe('https://api.example.com/mcp');
      expect(config.headers).toEqual({ 'X-Source': 'test' });
      const auth = config.auth;
      expect(auth?.kind).toBe('bearer');
      if (auth?.kind === 'bearer') {
        expect(auth.token).toBe('secret');
      }
    }
  });

  it('rejects invalid server names', () => {
    expect(() => parseServersConfig({ mcpServers: { 'bad name!': { command: 'x' } } })).toThrow(
      ConfigError,
    );
  });

  it('rejects http config without url', () => {
    expect(() => parseServersConfig({ mcpServers: { remote: { type: 'http' } } })).toThrow(
      /requires an http\(s\) "url"/,
    );
  });

  it('rejects stdio config without command', () => {
    expect(() => parseServersConfig({ mcpServers: { local: { type: 'stdio' } } })).toThrow(
      /non-empty "command"/,
    );
  });

  it('rejects unknown shapes', () => {
    expect(() => parseServersConfig({ mcpServers: { x: {} } })).toThrow(/expected "type"/);
    expect(() => parseServersConfig({})).toThrow(ConfigError);
    expect(() => parseServersConfig(null)).toThrow(ConfigError);
  });
});
