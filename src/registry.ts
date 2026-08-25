import type {
  CallToolResult,
  CompleteRequest,
  CompleteResult,
  ListResourceTemplatesResult,
  Prompt,
  Resource,
  Tool,
} from '@modelcontextprotocol/client';
import type { McpSession } from './core/session.js';
import type { Logger } from './observability/logger.js';
import type { CallProgressOptions } from './types.js';

export type ResourceTemplate = ListResourceTemplatesResult['resourceTemplates'][number];

export interface QualifiedTool {
  server: string;
  qualifiedName: string;
  name: string;
  tool: Tool;
}

export interface QualifiedResource {
  server: string;
  qualifiedName: string;
  uri: string;
  resource: Resource;
}

export interface QualifiedPrompt {
  server: string;
  qualifiedName: string;
  name: string;
  prompt: Prompt;
}

export interface RegistrySnapshot {
  servers: string[];
  tools: QualifiedTool[];
  resources: QualifiedResource[];
  resourceTemplates: Array<{ server: string; template: ResourceTemplate }>;
  prompts: QualifiedPrompt[];
}

interface ServerCache {
  tools?: Tool[];
  resources?: Resource[];
  templates?: ResourceTemplate[];
  prompts?: Prompt[];
}

const SEP = '/';

export class Registry {
  private readonly sessions = new Map<string, McpSession>();
  private readonly caches = new Map<string, ServerCache>();
  private readonly log: Logger;

  constructor(logger: Logger) {
    this.log = logger.child('registry');
  }

  register(session: McpSession): void {
    const logical = this.logicalName(session);
    this.sessions.set(logical, session);
    this.caches.set(logical, {});
  }

  unregister(name: string): void {
    this.sessions.delete(name);
    this.caches.delete(name);
  }

  get servers(): string[] {
    return [...this.sessions.keys()];
  }

  has(serverName: string): boolean {
    return this.sessions.has(serverName);
  }

  invalidate(serverName?: string): void {
    if (serverName === undefined) {
      for (const key of [...this.caches.keys()]) this.caches.set(key, {});
      return;
    }
    if (this.caches.has(serverName)) this.caches.set(serverName, {});
  }

  private async listToolsFor(session: McpSession, force: boolean): Promise<Tool[]> {
    const logical = this.logicalName(session);
    const cache = this.caches.get(logical)!;
    if (!force && cache.tools) return cache.tools;
    const caps = session.serverCapabilities;
    if (!caps?.tools) {
      cache.tools = [];
      return [];
    }
    const result = await session.clientRef.listTools();
    cache.tools = result.tools;
    this.log.debug('tools listed', { server: logical, count: result.tools.length });
    return result.tools;
  }

  async listResourcesFor(session: McpSession, force: boolean): Promise<Resource[]> {
    const logical = this.logicalName(session);
    const cache = this.caches.get(logical)!;
    if (!force && cache.resources) return cache.resources;
    const caps = session.serverCapabilities;
    if (!caps?.resources) {
      cache.resources = [];
      return [];
    }
    try {
      const result = await session.clientRef.listResources();
      cache.resources = result.resources;
      return result.resources;
    } catch (error) {
      this.log.debug('resource listing unsupported or failed', { server: logical, error });
      cache.resources = [];
      return [];
    }
  }

  async listResourceTemplatesFor(session: McpSession, force: boolean): Promise<ResourceTemplate[]> {
    const logical = this.logicalName(session);
    const cache = this.caches.get(logical)!;
    if (!force && cache.templates) return cache.templates;
    const caps = session.serverCapabilities;
    if (!caps?.resources) {
      cache.templates = [];
      return [];
    }
    try {
      const result = await session.clientRef.listResourceTemplates();
      cache.templates = result.resourceTemplates;
      return result.resourceTemplates;
    } catch {
      cache.templates = [];
      return [];
    }
  }

  async listPromptsFor(session: McpSession, force: boolean): Promise<Prompt[]> {
    const logical = this.logicalName(session);
    const cache = this.caches.get(logical)!;
    if (!force && cache.prompts) return cache.prompts;
    const caps = session.serverCapabilities;
    if (!caps?.prompts) {
      cache.prompts = [];
      return [];
    }
    try {
      const result = await session.clientRef.listPrompts();
      cache.prompts = result.prompts;
      return result.prompts;
    } catch {
      cache.prompts = [];
      return [];
    }
  }

  private logicalName(session: McpSession): string {
    const fromConfig = (session.config as { name?: string }).name;
    if (fromConfig) return fromConfig;
    const idx = session.name.indexOf('__pool-');
    return idx > 0 ? session.name.slice(0, idx) : session.name;
  }

  async listTools(): Promise<QualifiedTool[]> {
    const out: QualifiedTool[] = [];
    const seen = new Set<string>();
    for (const session of this.sessions.values()) {
      if (session.state !== 'connected') continue;
      const tools = await this.listToolsFor(session, false);
      const logical = this.logicalName(session);
      for (const tool of tools) {
        const qualifiedName = `${logical}${SEP}${tool.name}`;
        if (seen.has(qualifiedName)) continue;
        seen.add(qualifiedName);
        out.push({
          server: logical,
          name: tool.name,
          qualifiedName,
          tool,
        });
      }
    }
    return out;
  }

  async listResources(): Promise<QualifiedResource[]> {
    const out: QualifiedResource[] = [];
    for (const session of this.sessions.values()) {
      if (session.state !== 'connected') continue;
      const resources = await this.listResourcesFor(session, false);
      const logical = this.logicalName(session);
      for (const resource of resources) {
        out.push({
          server: logical,
          uri: resource.uri,
          qualifiedName: `${logical}${SEP}${resource.uri}`,
          resource,
        });
      }
    }
    return out;
  }

  async listPrompts(): Promise<QualifiedPrompt[]> {
    const out: QualifiedPrompt[] = [];
    for (const session of this.sessions.values()) {
      if (session.state !== 'connected') continue;
      const prompts = await this.listPromptsFor(session, false);
      const logical = this.logicalName(session);
      for (const prompt of prompts) {
        out.push({
          server: logical,
          name: prompt.name,
          qualifiedName: `${logical}${SEP}${prompt.name}`,
          prompt,
        });
      }
    }
    return out;
  }

  async snapshot(): Promise<RegistrySnapshot> {
    const templates: Array<{ server: string; template: ResourceTemplate }> = [];
    for (const session of this.sessions.values()) {
      if (session.state !== 'connected') continue;
      for (const template of await this.listResourceTemplatesFor(session, false)) {
        templates.push({ server: this.logicalName(session), template });
      }
    }
    return {
      servers: this.servers,
      tools: await this.listTools(),
      resources: await this.listResources(),
      resourceTemplates: templates,
      prompts: await this.listPrompts(),
    };
  }

  async resolveTool(
    reference: string,
  ): Promise<{ session: McpSession; toolName: string } | undefined> {
    const sepIndex = reference.indexOf(SEP);
    if (sepIndex > 0 && !reference.includes('://')) {
      const serverName = reference.slice(0, sepIndex);
      const toolName = reference.slice(sepIndex + 1);
      const session = this.sessions.get(serverName);
      if (session && session.state === 'connected') return { session, toolName };
    }
    // bare-name lookup across connected sessions
    for (const session of this.sessions.values()) {
      if (session.state !== 'connected') continue;
      const tools = await this.listToolsFor(session, false);
      if (tools.some((t) => t.name === reference)) return { session, toolName: reference };
    }
    return undefined;
  }

  private buildRequestOptions(
    session: McpSession,
    opts?: CallProgressOptions,
  ): Record<string, unknown> | undefined {
    const configTimeout = 'timeoutMs' in session.config ? (session.config as { timeoutMs?: number }).timeoutMs : undefined;
    const out: Record<string, unknown> = {};
    const timeout = opts?.timeoutMs ?? configTimeout;
    if (timeout !== undefined) out.timeout = timeout;
    if (opts?.onprogress) out.onprogress = opts.onprogress;
    if (opts?.resetTimeoutOnProgress !== undefined) out.resetTimeoutOnProgress = opts.resetTimeoutOnProgress;
    if (opts?.maxTotalTimeout !== undefined) out.maxTotalTimeout = opts.maxTotalTimeout;
    return Object.keys(out).length > 0 ? out : undefined;
  }

  private requestTimeout(
    session: McpSession,
    overrideMs?: number,
  ): { timeout: number } | undefined {
    const configTimeout = 'timeoutMs' in session.config ? (session.config as { timeoutMs?: number }).timeoutMs : undefined;
    const timeout = overrideMs ?? configTimeout;
    return timeout !== undefined ? { timeout } : undefined;
  }

  async callTool(
    reference: string,
    args?: Record<string, unknown>,
    options?: CallProgressOptions,
  ): Promise<{ result: CallToolResult; server: string; toolName: string }> {
    const resolved = await this.resolveTool(reference);
    if (!resolved) throw new Error(`Unknown tool "${reference}"`);
    const result = (await resolved.session.clientRef.callTool(
      {
        name: resolved.toolName,
        ...(args !== undefined ? { arguments: args } : {}),
      },
      this.buildRequestOptions(resolved.session, options) as never,
    )) as CallToolResult;
    return { result, server: this.logicalName(resolved.session), toolName: resolved.toolName };
  }

  async resolveUri(uri: string): Promise<McpSession | undefined> {
    for (const session of this.sessions.values()) {
      if (session.state !== 'connected') continue;
      const resources = await this.listResourcesFor(session, false);
      if (resources.some((r) => r.uri === uri)) return session;
    }
    // fall back: first connected session that can read resources
    return [...this.sessions.values()].find(
      (s) => s.state === 'connected' && s.serverCapabilities?.resources,
    );
  }

  async readResource(uri: string): Promise<{ contents: unknown[]; server: string }> {
    const session = await this.resolveUri(uri);
    if (!session) throw new Error(`No connected server can serve resource "${uri}"`);
    const result = await session.clientRef.readResource({ uri }, this.requestTimeout(session) as never);
    return { contents: result.contents, server: this.logicalName(session) };
  }

  async resolvePrompt(
    name: string,
  ): Promise<{ session: McpSession; promptName: string } | undefined> {
    for (const session of this.sessions.values()) {
      if (session.state !== 'connected') continue;
      const prompts = await this.listPromptsFor(session, false);
      if (prompts.some((p) => p.name === name)) return { session, promptName: name };
    }
    return undefined;
  }

  async getPrompt(
    name: string,
    args?: Record<string, string>,
  ): Promise<{ messages: unknown[]; server: string }> {
    const resolved = await this.resolvePrompt(name);
    if (!resolved) throw new Error(`Unknown prompt "${name}"`);
    const result = await resolved.session.clientRef.getPrompt(
      {
        name: resolved.promptName,
        ...(args !== undefined ? { arguments: args } : {}),
      },
      this.requestTimeout(resolved.session) as never,
    );
    return { messages: result.messages, server: this.logicalName(resolved.session) };
  }

  async subscribeResource(uri: string, serverHint?: string): Promise<{ server: string }> {
    const session = serverHint ? this.sessions.get(serverHint) : await this.resolveUri(uri);
    if (!session || session.state !== 'connected') throw new Error(`No connected session for resource "${uri}"`);
    await (session.clientRef as unknown as { subscribeResource: (p: unknown, o?: unknown) => Promise<unknown> }).subscribeResource(
      { uri },
      this.requestTimeout(session) as never,
    );
    return { server: this.logicalName(session) };
  }

  async unsubscribeResource(uri: string, serverHint?: string): Promise<{ server: string }> {
    const session = serverHint ? this.sessions.get(serverHint) : await this.resolveUri(uri);
    if (!session || session.state !== 'connected') throw new Error(`No connected session for resource "${uri}"`);
    await (session.clientRef as unknown as { unsubscribeResource: (p: unknown, o?: unknown) => Promise<unknown> }).unsubscribeResource(
      { uri },
      this.requestTimeout(session) as never,
    );
    return { server: this.logicalName(session) };
  }

  async complete(
    params: CompleteRequest['params'],
    serverHint?: string,
  ): Promise<CompleteResult> {
    let session: McpSession | undefined;
    if (serverHint) session = this.sessions.get(serverHint);
    else session = [...this.sessions.values()].find((s) => s.state === 'connected');
    if (!session) throw new Error('No connected server for complete');
    return (session.clientRef as unknown as { complete: (p: unknown) => Promise<CompleteResult> }).complete(params);
  }

  async listTasks(server: string, options?: CallProgressOptions): Promise<unknown> {
    const session = this.sessions.get(server);
    if (!session || session.state !== 'connected') throw new Error(`No connected session "${server}"`);
    return (session.clientRef as unknown as { request: (r: unknown, s?: unknown, o?: unknown) => Promise<unknown> }).request(
      { method: 'tasks/list', params: {} },
      undefined,
      this.buildRequestOptions(session, options) as never,
    );
  }

  async getTask(server: string, taskId: string, options?: CallProgressOptions): Promise<unknown> {
    const session = this.sessions.get(server);
    if (!session || session.state !== 'connected') throw new Error(`No connected session "${server}"`);
    return (session.clientRef as unknown as { request: (r: unknown, s?: unknown, o?: unknown) => Promise<unknown> }).request(
      { method: 'tasks/get', params: { taskId } },
      undefined,
      this.buildRequestOptions(session, options) as never,
    );
  }

  async getTaskPayload(server: string, taskId: string, options?: CallProgressOptions): Promise<unknown> {
    const session = this.sessions.get(server);
    if (!session || session.state !== 'connected') throw new Error(`No connected session "${server}"`);
    return (session.clientRef as unknown as { request: (r: unknown, s?: unknown, o?: unknown) => Promise<unknown> }).request(
      { method: 'tasks/getPayload', params: { taskId } },
      undefined,
      this.buildRequestOptions(session, options) as never,
    );
  }

  async cancelTask(server: string, taskId: string, options?: CallProgressOptions): Promise<unknown> {
    const session = this.sessions.get(server);
    if (!session || session.state !== 'connected') throw new Error(`No connected session "${server}"`);
    return (session.clientRef as unknown as { request: (r: unknown, s?: unknown, o?: unknown) => Promise<unknown> }).request(
      { method: 'tasks/cancel', params: { taskId } },
      undefined,
      this.buildRequestOptions(session, options) as never,
    );
  }

  async pollTask(
    server: string,
    taskId: string,
    options?: { intervalMs?: number; timeoutMs?: number; onprogress?: (task: unknown) => void },
  ): Promise<unknown> {
    const intervalMs = options?.intervalMs ?? 500;
    const timeoutMs = options?.timeoutMs ?? 30_000;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const task = (await this.getTask(server, taskId)) as Record<string, unknown>;
      const status = String(task['status'] ?? task['state'] ?? '');
      if (status === 'completed') {
        try {
          return await this.getTaskPayload(server, taskId);
        } catch {
          return task;
        }
      }
      if (status === 'failed' || status === 'cancelled' || status === 'canceled') return task;
      options?.onprogress?.(task);
      await new Promise<void>((resolve) => setTimeout(resolve, intervalMs));
    }
    throw new Error(`pollTask timed out after ${timeoutMs}ms for task ${taskId}`);
  }
}
