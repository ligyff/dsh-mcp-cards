import { z } from 'zod'
import type { ConnectionRpcHandler } from '@deepseek-ai/dsh-client-connection'
import { SERVER_NAME_PATTERN, type ServerEntry } from './config.ts'
import { readAppResource, type AppToolDescriptor, type McpClientLike } from './protocol.ts'
import type { ToolCallingClient } from './tools.ts'

export interface ServerRuntime {
  serverName: string
  client: McpClientLike & ToolCallingClient
  descriptors: AppToolDescriptor[]
  toolCallTimeoutMs: number
  latencyMs: number
  refreshTools(): Promise<void>
}

const readResourceInput = z.object({
  uri: z.string().startsWith('ui://'),
  serverName: z.string().optional(),
}).strict()
const callToolInput = z.object({
  name: z.string().min(1),
  arguments: z.record(z.string(), z.unknown()).default({}),
  serverName: z.string().optional(),
}).strict()
const listResourcesInput = z.object({ serverName: z.string().optional() }).strict()
const injectContextInput = z.object({
  sessionId: z.string().min(1),
  content: z.array(z.unknown()).optional(),
  structuredContent: z.record(z.string(), z.unknown()).optional(),
}).strict()
const sendMessageInput = z.object({
  sessionId: z.string().min(1),
  content: z.array(z.unknown()),
}).strict()

const serverSaveInput = z.object({
  originalName: z.string().optional(),
  serverName: z.string().regex(SERVER_NAME_PATTERN),
  transport: z.enum(['streamable-http', 'stdio']),
  url: z.string().default(''),
  headers: z.record(z.string(), z.string()).default({}),
  command: z.string().default(''),
  args: z.array(z.string()).default([]),
  env: z.record(z.string(), z.string()).default({}),
  enabled: z.boolean().default(true),
  toolCallTimeoutMs: z.number().min(1000).default(60_000),
}).strict()
const serverNameInput = z.object({ serverName: z.string().min(1) }).strict()

export interface AppSessionBridge {
  injectContext(input: z.infer<typeof injectContextInput>): void
  sendMessage(input: z.infer<typeof sendMessageInput>): void
}

export interface ServerManagerBridge {
  configured(): Record<string, ServerEntry & { enabled: boolean }>
  save(next: Record<string, ServerEntry>): Promise<void>
  retry(serverName: string): Promise<void>
}

export type AppRpcClient = McpClientLike & ToolCallingClient

export function createRpcHandler(
  runtimes: Map<string, ServerRuntime>,
  errors: ReadonlyMap<string, string>,
  toolCallTimeoutMs: number,
  sessions: AppSessionBridge,
  manager: ServerManagerBridge,
): ConnectionRpcHandler {
  return async (endpoint, payload, signal, peer) => {
    if (peer.principal.kind !== 'owner') {
      return failure('mcp-apps/forbidden', 'MCP Apps requests require owner access')
    }
    try {
      signal.throwIfAborted()
      switch (endpoint) {
        case 'tools/list-ui': {
          const tools: { serverName: string; publicName: string; rawName: string; resourceUri: string }[] = []
          for (const runtime of runtimes.values()) {
            for (const tool of runtime.descriptors) {
              if (tool.resourceUri !== undefined && tool.modelVisible) {
                tools.push({
                  serverName: runtime.serverName,
                  publicName: tool.publicName,
                  rawName: tool.rawName,
                  resourceUri: tool.resourceUri,
                })
              }
            }
          }
          return success(tools)
        }
        case 'resources/read': {
          const input = readResourceInput.parse(payload)
          const runtime = resolveRuntimeForResource(runtimes, input.uri, input.serverName)
          return success(await readAppResource(runtime.client, input.uri))
        }
        case 'resources/read-raw': {
          const input = readResourceInput.parse(payload)
          const runtime = resolveRuntimeForResource(runtimes, input.uri, input.serverName)
          return success(await runtime.client.readResource({ uri: input.uri }))
        }
        case 'tools/call': {
          const input = callToolInput.parse(payload)
          const runtime = resolveRuntimeForTool(runtimes, input.name, input.serverName)
          const tool = runtime.descriptors.find(item => item.rawName === input.name)
          if (tool === undefined || !tool.appVisible) {
            return failure('mcp-apps/unknown-tool', `Tool ${JSON.stringify(input.name)} is not app-visible on server ${runtime.serverName}`)
          }
          return success(await runtime.client.callTool(
            { name: input.name, arguments: input.arguments },
            { signal, timeout: runtime.toolCallTimeoutMs },
          ))
        }
        case 'resources/list': {
          const input = listResourcesInput.parse(payload)
          const runtime = resolveRuntime(runtimes, input.serverName)
          return success(await runtime.client.listResources())
        }
        case 'servers/list': {
          const configured = manager.configured()
          const list = Object.entries(configured).map(([name, entry]) => {
            const runtime = runtimes.get(name)
            return {
              serverName: name,
              transport: entry.transport,
              url: entry.url,
              headers: entry.headers,
              command: entry.command,
              args: entry.args,
              env: entry.env,
              enabled: entry.enabled !== false,
              toolCallTimeoutMs: entry.toolCallTimeoutMs,
              connected: runtime !== undefined,
              toolCount: runtime?.descriptors.filter(d => d.modelVisible).length ?? 0,
              uiToolCount: runtime?.descriptors.filter(d => d.resourceUri !== undefined).length ?? 0,
              latencyMs: runtime?.latencyMs ?? null,
              lastError: errors.get(name) ?? null,
              tools: runtime?.descriptors.map(tool => ({
                name: tool.rawName,
                description: tool.description ?? '',
                resourceUri: tool.resourceUri ?? null,
                modelVisible: tool.modelVisible,
              })) ?? [],
            }
          })
          return success(list)
        }
        case 'servers/retry': {
          const input = serverNameInput.parse(payload)
          if (!runtimes.has(input.serverName)) await manager.retry(input.serverName)
          return success({})
        }
        case 'servers/refresh-tools': {
          const input = serverNameInput.parse(payload)
          const runtime = runtimes.get(input.serverName)
          if (runtime === undefined) throw new Error(`MCP Apps server "${input.serverName}" is not connected`)
          await runtime.refreshTools()
          return success({})
        }
        case 'servers/save': {
          const input = serverSaveInput.parse(payload)
          const entry: ServerEntry = {
            transport: input.transport,
            enabled: input.enabled,
            url: input.url,
            headers: input.headers,
            command: input.command,
            args: input.args,
            env: input.env,
            cwd: '',
            toolCallTimeoutMs: input.toolCallTimeoutMs,
          }
          const next: Record<string, ServerEntry> = {}
          for (const [name, existing] of Object.entries(manager.configured())) {
            if (input.originalName !== undefined && input.originalName !== input.serverName && name === input.originalName) continue
            next[name] = existing
          }
          next[input.serverName] = entry
          await manager.save(next)
          return success({ saved: true, serverName: input.serverName })
        }
        case 'servers/delete': {
          const input = serverNameInput.parse(payload)
          const next: Record<string, ServerEntry> = {}
          for (const [name, existing] of Object.entries(manager.configured())) {
            if (name !== input.serverName) next[name] = existing
          }
          await manager.save(next)
          return success({ deleted: true })
        }
        case 'session/inject-context': {
          sessions.injectContext(injectContextInput.parse(payload))
          return success({})
        }
        case 'session/send-message': {
          sessions.sendMessage(sendMessageInput.parse(payload))
          return success({})
        }
        case 'ping':
          return success({})
        default:
          return failure('mcp-apps/unknown-endpoint', `Unknown MCP Apps endpoint ${JSON.stringify(endpoint)}`)
      }
    } catch (error) {
      if (signal.aborted) throw error
      return failure('mcp-apps/request-failed', error instanceof Error ? error.message : String(error))
    }
  }
}

function resolveRuntime(runtimes: Map<string, ServerRuntime>, serverName: string | undefined): ServerRuntime {
  if (serverName !== undefined) {
    const runtime = runtimes.get(serverName)
    if (runtime === undefined) throw new Error(`MCP Apps server "${serverName}" is not connected`)
    return runtime
  }
  const first = runtimes.values().next().value
  if (first === undefined) throw new Error('No MCP Apps server is connected')
  return first
}

function resolveRuntimeForTool(runtimes: Map<string, ServerRuntime>, rawName: string, serverName: string | undefined): ServerRuntime {
  if (serverName !== undefined) return resolveRuntime(runtimes, serverName)
  for (const runtime of runtimes.values()) {
    if (runtime.descriptors.some(d => d.rawName === rawName && d.appVisible)) return runtime
  }
  return resolveRuntime(runtimes, undefined)
}

function resolveRuntimeForResource(runtimes: Map<string, ServerRuntime>, uri: string, serverName: string | undefined): ServerRuntime {
  if (serverName !== undefined) return resolveRuntime(runtimes, serverName)
  for (const runtime of runtimes.values()) {
    if (runtime.descriptors.some(d => d.resourceUri === uri)) return runtime
  }
  return resolveRuntime(runtimes, undefined)
}

function success(value: unknown) {
  return { ok: true as const, value }
}

function failure(code: string, message: string) {
  return { ok: false as const, error: { code, message, details: {} } }
}
