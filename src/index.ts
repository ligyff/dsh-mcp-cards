import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-config-editor'
import type { ContentBlock, MessageSource, UserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { ConfigSchema, resolveServerConfigs, SERVER_NAME_PATTERN, type Config as PluginConfig, type ResolvedServerConfig, type ServerEntry } from './config.ts'
import { createMcpClient } from './connection.ts'
import { discoverTools, type AppToolDescriptor, type McpClientLike } from './protocol.ts'
import { createToolDefinitions, type ToolCallingClient } from './tools.ts'
import { createRpcHandler, type AppSessionBridge, type ServerRuntime } from './rpc.ts'

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    /** Model context submitted by an MCP App card. */
    'mcp-app': { readonly kind: 'mcp-app'; readonly form: 'notice'; readonly summary: string }
  }
}

export type Config = PluginConfig
export type { ResolvedServerConfig, ServerEntry } from './config.ts'
export { ConfigSchema } from './config.ts'
export { publicToolName } from './protocol.ts'

export const name = 'mcp-cards'
export const inject = ['tools', 'connection', 'agents']
export const Config = ConfigSchema

export interface ConnectedMcpClient {
  client: McpClientLike & ToolCallingClient
  close(): void | Promise<void>
}

export type ClientFactory = (
  config: ResolvedServerConfig,
  onToolsChanged?: () => void,
) => Promise<ConnectedMcpClient>

/** Mount all enabled MCP Apps servers declared in `config` on one shared plugin instance. */
export async function applyWithClientFactory(
  ctx: Context,
  config: PluginConfig,
  factory: ClientFactory,
): Promise<void> {
  const runtimes = new Map<string, ServerRuntime>()
  const errors = new Map<string, string>()
  const configs = resolveServerConfigs(config)

  const mount = async (server: ResolvedServerConfig): Promise<void> => {
    let connected: ConnectedMcpClient | undefined
    let disposers: (() => void)[] = []
    let runtime: ServerRuntime | undefined
    let pendingRefresh = false
    let disposed = false
    let refreshChain: Promise<void> = Promise.resolve()

    const registerTools = (
      client: McpClientLike & ToolCallingClient,
      descriptors: readonly AppToolDescriptor[],
    ): (() => void)[] => {
      const definitions = createToolDefinitions(client, descriptors, server.serverName, server.toolCallTimeoutMs)
      const registered: (() => void)[] = []
      try {
        for (const definition of definitions) registered.push(ctx.tools.register(definition))
      } catch (error) {
        for (const disposer of registered.reverse()) disposer()
        throw error
      }
      return registered
    }

    const syncTools = async (): Promise<void> => {
      if (disposed) return
      if (runtime === undefined) {
        pendingRefresh = true
        return
      }
      const descriptors = await discoverTools(runtime.client, server.serverName, { refresh: true })
      if (disposed) return
      const previousDescriptors = runtime.descriptors
      for (const disposer of disposers) disposer()
      try {
        disposers = registerTools(runtime.client, descriptors)
      } catch (error) {
        disposers = []
        try {
          disposers = registerTools(runtime.client, previousDescriptors)
        } catch (rollbackError) {
          ctx.logger.error(
            `mcp-apps(${server.serverName}): failed to restore tools after refresh: ${String(rollbackError)}`,
          )
        }
        throw error
      }
      runtime.descriptors = descriptors
      errors.delete(server.serverName)
    }

    const refresh = (): Promise<void> => {
      refreshChain = refreshChain.then(syncTools, syncTools)
      return refreshChain
    }

    const reportRefreshError = (error: unknown): void => {
      ctx.logger.error(`mcp-apps(${server.serverName}): tool refresh failed: ${String(error)}`)
    }

    try {
      validateServer(server)
      const startedAt = Date.now()
      connected = await factory(server, () => { void refresh().catch(reportRefreshError) })
      const client = connected.client
      const close = connected.close.bind(connected)
      const descriptors = await discoverTools(client, server.serverName)
      disposers = registerTools(client, descriptors)
      runtime = {
        serverName: server.serverName,
        client,
        descriptors,
        toolCallTimeoutMs: server.toolCallTimeoutMs,
        latencyMs: Date.now() - startedAt,
        refreshTools: refresh,
      }
      ctx.effect(() => () => {
        disposed = true
        for (const disposer of disposers) disposer()
        return close()
      }, `mcp-apps(${server.serverName}): connection`)
      runtimes.set(server.serverName, runtime)
      errors.delete(server.serverName)
      if (pendingRefresh) {
        pendingRefresh = false
        void refresh().catch(reportRefreshError)
      }
    } catch (error) {
      disposed = true
      for (const disposer of disposers.reverse()) disposer()
      if (connected !== undefined) await Promise.resolve(connected.close()).catch(() => undefined)
      errors.set(server.serverName, error instanceof Error ? error.message : String(error))
      throw error
    }
  }

  let connectedCount = 0
  for (const server of Object.values(configs)) {
    if (!server.enabled) continue
    try {
      await mount(server)
      connectedCount++
    } catch (error) {
      ctx.logger.error(`mcp-apps(${server.serverName}): startup failed: ${String(error)}`)
      if (server.failOnStartupError) throw error
    }
  }

  const sessions = createSessionBridge(ctx)
  const manager = createServerManager(ctx, config, mount)
  ctx.effect(
    () => ctx.connection.rpc.handle(
      '/mcp-apps',
      createRpcHandler(runtimes, errors, config.toolCallTimeoutMs, sessions, manager),
    ),
    'mcp-apps: client RPC',
  )
  ctx.logger.info(`mcp-apps: ${connectedCount} server(s) connected`)
}

export async function apply(ctx: Context, config: PluginConfig): Promise<void> {
  await applyWithClientFactory(ctx, config, createMcpClient)
}

function validateServer(server: ResolvedServerConfig): void {
  if (!SERVER_NAME_PATTERN.test(server.serverName)) {
    throw new Error(`mcp-apps: serverName "${server.serverName}" must match [A-Za-z0-9_-]{1,32}`)
  }
  if (server.transport === 'stdio' && server.command === '') {
    throw new Error(`mcp-apps(${server.serverName}): stdio transport requires a command`)
  }
  if (server.transport === 'streamable-http' && server.url === '') {
    throw new Error(`mcp-apps(${server.serverName}): streamable-http transport requires a url`)
  }
}

function createServerManager(
  ctx: Context,
  config: PluginConfig,
  mount: (server: ResolvedServerConfig) => Promise<void>,
) {
  return {
    configured(): Record<string, ServerEntry> {
      const resolved = resolveServerConfigs(config)
      return Object.fromEntries(Object.entries(resolved).map(([name, entry]) => {
        const { serverName: _name, failOnStartupError: _f, ...rest } = entry
        return [name, rest]
      }))
    },
    async save(next: Record<string, ServerEntry>): Promise<void> {
      const editor = ctx.get('configEditor')
      if (editor === undefined) throw new Error('configEditor service is unavailable in this profile')
      const rowId = ctx.fiber.entry?.options.id ?? 'mcp-cards'
      const entry = editor.entries().find(item => item.options.id === rowId)
      if (entry === undefined) throw new Error(`Loader entry "${rowId}" was not found`)
      await editor.editRow(entry, (current) => {
        const nextConfig: Record<string, unknown> = { ...current, servers: next }
        // Once managed through the `servers` map, drop legacy top-level single-server fields so they cannot reappear.
        for (const key of ['serverName', 'transport', 'url', 'headers', 'command', 'args', 'env', 'cwd']) {
          delete nextConfig[key]
        }
        return nextConfig
      })
    },
    async retry(serverName: string): Promise<void> {
      const server = resolveServerConfigs(config)[serverName]
      if (server === undefined) throw new Error(`MCP Apps server "${serverName}" is not configured`)
      if (!server.enabled) throw new Error(`MCP Apps server "${serverName}" is disabled`)
      await mount(server)
    },
  }
}

function createSessionBridge(ctx: Context): AppSessionBridge {
  return {
    injectContext(input) {
      const agent = ctx.agents.get(input.sessionId as SessionId)
      if (agent === undefined) throw new Error(`No live session "${input.sessionId}"`)
      const content = [
        ...textBlocks(input.content),
        ...input.structuredContent === undefined
          ? []
          : [{ type: 'text' as const, text: JSON.stringify(input.structuredContent) }],
      ]
      if (content.length === 0) return
      const first = content[0]
      const summary = (first?.type === 'text' ? first.text : 'MCP App context').slice(0, 120)
      agent.inject(userMessage(content, { kind: 'mcp-app', form: 'notice', summary }))
    },
    sendMessage(input) {
      const agent = ctx.agents.get(input.sessionId as SessionId)
      if (agent === undefined) throw new Error(`No live session "${input.sessionId}"`)
      const content = textBlocks(input.content)
      if (content.length === 0) throw new Error('Message has no text content')
      agent.followup(userMessage(content, { kind: 'user' }))
    },
  }
}

function textBlocks(items: readonly unknown[] | undefined): ContentBlock[] {
  const blocks: ContentBlock[] = []
  for (const item of items ?? []) {
    if (typeof item === 'object' && item !== null && !Array.isArray(item)) {
      const block = item as Record<string, unknown>
      if (block.type === 'text' && typeof block.text === 'string') {
        blocks.push({ type: 'text', text: block.text })
        continue
      }
    }
    blocks.push({ type: 'text', text: JSON.stringify(item) })
  }
  return blocks
}

function userMessage(content: ContentBlock[], source: MessageSource): UserMessage {
  return { id: randomUUID() as UserMessage['id'], role: 'user', content, source }
}
