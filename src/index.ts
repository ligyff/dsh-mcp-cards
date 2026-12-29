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
import { discoverTools, type McpClientLike } from './protocol.ts'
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

export type ClientFactory = (config: ResolvedServerConfig) => Promise<ConnectedMcpClient>

/** Mount all enabled MCP Apps servers declared in `config` on one shared plugin instance. */
export async function applyWithClientFactory(
  ctx: Context,
  config: PluginConfig,
  factory: ClientFactory,
): Promise<void> {
  const runtimes = new Map<string, ServerRuntime>()
  const configs = resolveServerConfigs(config)
  let connectedCount = 0
  for (const server of Object.values(configs)) {
    if (!server.enabled) continue
    validateServer(server)
    try {
      await mountServer(ctx, server, factory, runtimes)
      connectedCount++
    } catch (error) {
      ctx.logger.error(`mcp-apps(${server.serverName}): startup failed: ${String(error)}`)
      if (server.failOnStartupError) throw error
    }
  }

  const sessions = createSessionBridge(ctx)
  const manager = createServerManager(ctx, config)
  ctx.effect(
    () => ctx.connection.rpc.handle(
      '/mcp-apps',
      createRpcHandler(runtimes, config.toolCallTimeoutMs, sessions, manager),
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

async function mountServer(
  ctx: Context,
  server: ResolvedServerConfig,
  factory: ClientFactory,
  runtimes: Map<string, ServerRuntime>,
): Promise<void> {
  const connected = await factory(server)
  ctx.effect(() => () => connected.close(), `mcp-apps(${server.serverName}): connection`)
  const descriptors = await discoverTools(connected.client, server.serverName)
  const definitions = createToolDefinitions(
    connected.client,
    descriptors,
    server.serverName,
    server.toolCallTimeoutMs,
  )
  for (const definition of definitions) {
    ctx.effect(() => ctx.tools.register(definition), `mcp-apps(${server.serverName}): ${definition.name}`)
  }
  runtimes.set(server.serverName, {
    serverName: server.serverName,
    client: connected.client,
    descriptors,
    toolCallTimeoutMs: server.toolCallTimeoutMs,
  })
}

function createServerManager(ctx: Context, config: PluginConfig) {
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
