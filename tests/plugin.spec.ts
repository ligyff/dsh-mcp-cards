import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { applyWithClientFactory, type ConnectedMcpClient } from '../src/index.ts'
import { Config, type Config as PluginConfig } from '../src/config.ts'

function makeConfig(servers: PluginConfig['servers']): PluginConfig {
  return Config({ servers })
}

function setupHost(agent?: { inject: (m: unknown) => void; followup: (m: unknown) => void }) {
  const ctx = new Context()
  const tools = new Map<string, { execute(args: unknown, exec: unknown): Promise<unknown>; output: { render(a: unknown, v: unknown): unknown; presentationMeta?(a: unknown, v: unknown): unknown } }>()
  const handlers = new Map<string, (endpoint: string, payload: unknown, signal: AbortSignal, peer: unknown) => Promise<unknown>>()
  ctx.provide('tools', {
    register: (d: never) => {
      const def = d as { name: string }
      tools.set(def.name, def as never)
      return () => { tools.delete(def.name) }
    },
  } as never)
  ctx.provide('connection', {
    rpc: {
      handle: (ch: string, fn: never) => { handlers.set(ch, fn as never); return () => handlers.delete(ch) },
    },
  } as never)
  ctx.provide('agents', { get: (id: string) => (id === 's1' ? agent : undefined) } as never)
  return { ctx, tools, handlers }
}

function fakeClient(toolName = 'demo_form', uri = 'ui://example/form', resultMeta?: Record<string, unknown>) {
  return {
    async listTools() {
      return {
        tools: [
          { name: toolName, inputSchema: { type: 'object' }, _meta: { ui: { resourceUri: uri } } },
          { name: 'app_only_tool', inputSchema: { type: 'object' }, _meta: { ui: { visibility: ['app'] } } },
          { name: 'get_subject_stage', inputSchema: { type: 'object' } },
        ],
      }
    },
    async listResources() { return { resources: [] } },
    async readResource() { return { contents: [{ uri, mimeType: 'text/html;profile=mcp-app', text: '<html>card</html>' }] } },
    async callTool(req: { name: string }) {
      if (req.name === toolName) {
        return {
          content: [{ type: 'text', text: 'ok' }],
          structuredContent: { source: 'test' },
          ...resultMeta ? { _meta: resultMeta } : {},
        }
      }
      return { content: [{ type: 'text', text: 'stage' }] }
    },
  }
}

describe('MCP Apps plugin (dsh-mcp-cards)', () => {
  it('mounts multiple servers with distinct prefixes and routes RPC by serverName', async () => {
    const { ctx, tools, handlers } = setupHost()
    const factory = vi.fn(async (cfg: { serverName: string }) => ({
      client: fakeClient('collect_info', `ui://${cfg.serverName}/card`),
      close: vi.fn(),
    }))
    const config = makeConfig({
      alpha: { transport: 'streamable-http', enabled: true, url: 'https://a.test/mcp', headers: {}, command: '', args: [], env: {}, cwd: '', toolCallTimeoutMs: 5000 },
      beta: { transport: 'streamable-http', enabled: true, url: 'https://b.test/mcp', headers: {}, command: '', args: [], env: {}, cwd: '', toolCallTimeoutMs: 5000 },
    })
    const fiber = ctx.plugin({
      inject: ['tools', 'connection', 'agents'],
      apply: c => applyWithClientFactory(c, config, factory as never),
    })
    await fiber.await()

    expect(tools.has('mcp__alpha__collect_info')).toBe(true)
    expect(tools.has('mcp__beta__collect_info')).toBe(true)
    expect(tools.has('mcp__alpha__app_only_tool')).toBe(false)

    const rpc = handlers.get('/mcp-apps')!
    const peer = { principal: { kind: 'owner' } }
    const uiList = await rpc('tools/list-ui', null, new AbortController().signal, peer) as { ok: boolean; value: { serverName: string }[] }
    expect(uiList.value.map(t => t.serverName).sort()).toEqual(['alpha', 'beta'])

    const callBeta = await rpc('tools/call', { name: 'collect_info', serverName: 'beta', arguments: {} }, new AbortController().signal, peer)
    expect(callBeta.ok).toBe(true)

    const denied = await rpc('tools/list-ui', null, new AbortController().signal, { principal: { kind: 'guest' } })
    expect(denied.ok).toBe(false)

    await fiber.dispose()
    expect(tools.size).toBe(0)
  })

  it('forwards result _meta to presentation metadata without leaking it into model value', async () => {
    const { ctx, tools } = setupHost()
    const config = makeConfig({
      lesson: { transport: 'streamable-http', enabled: true, url: 'https://a.test/mcp', headers: {}, command: '', args: [], env: {}, cwd: '', toolCallTimeoutMs: 5000 },
    })
    const factory = vi.fn(async () => ({ client: fakeClient('demo_form', 'ui://a/card', { viewUUID: 'u-42' }), close: vi.fn() }))
    const fiber = ctx.plugin({
      inject: ['tools', 'connection', 'agents'],
      apply: c => applyWithClientFactory(c, config, factory as never),
    })
    await fiber.await()

    const tool = tools.get('mcp__lesson__demo_form')!
    const args = {}
    const value = await tool.execute(args, { signal: new AbortController().signal, arguments: args }) as Record<string, unknown>
    expect(value._meta).toBeUndefined()
    const meta = tool.output.presentationMeta!(args, value) as { mcpApp: { result: { _meta: Record<string, unknown> } } }
    expect(meta.mcpApp.result._meta).toEqual({ viewUUID: 'u-42' })
    await fiber.dispose()
  })

  it('injects structured context without waking the agent and sends the visible user message', async () => {
    const inject = vi.fn()
    const followup = vi.fn()
    const { ctx, handlers } = setupHost({ inject, followup })
    const config = makeConfig({
      lesson: { transport: 'streamable-http', enabled: true, url: 'https://a.test/mcp', headers: {}, command: '', args: [], env: {}, cwd: '', toolCallTimeoutMs: 5000 },
    })
    const fiber = ctx.plugin({
      inject: ['tools', 'connection', 'agents'],
      apply: c => applyWithClientFactory(c, config, async () => ({ client: fakeClient(), close: vi.fn() }) as ConnectedMcpClient),
    })
    await fiber.await()
    const rpc = handlers.get('/mcp-apps')!
    const signal = new AbortController().signal
    const peer = { principal: { kind: 'owner' } }

    const r1 = await rpc('session/inject-context', {
      sessionId: 's1',
      content: [{ type: 'text', text: '摘要' }],
      structuredContent: { phaseId: 3, subjectId: 37 },
    }, signal, peer)
    const r2 = await rpc('session/send-message', {
      sessionId: 's1',
      content: [{ type: 'text', text: '开始生成' }],
    }, signal, peer)
    expect(r1.ok && r2.ok).toBe(true)
    expect(inject).toHaveBeenCalledOnce()
    expect(followup).toHaveBeenCalledOnce()
    const injectedMsg = inject.mock.calls[0]![0] as { content: { text: string }[]; source: { kind: string } }
    expect(injectedMsg.source.kind).toBe('mcp-app')
    expect(injectedMsg.content[1]!.text).toBe('{"phaseId":3,"subjectId":37}')
    await fiber.dispose()
  })

  it('lists tool details and retries a failed server', async () => {
    const { ctx, tools, handlers } = setupHost()
    let fail = true
    const factory = vi.fn(async () => {
      if (fail) throw new Error('boom')
      return { client: fakeClient('demo_form', 'ui://example/form'), close: vi.fn() }
    })
    const config = makeConfig({
      flaky: { transport: 'streamable-http', enabled: true, url: 'https://a.test/mcp', headers: {}, command: '', args: [], env: {}, cwd: '', toolCallTimeoutMs: 5000 },
    })
    const fiber = ctx.plugin({
      inject: ['tools', 'connection', 'agents'],
      apply: c => applyWithClientFactory(c, config, factory as never),
    })
    await fiber.await()
    const rpc = handlers.get('/mcp-apps')!
    const signal = new AbortController().signal
    const peer = { principal: { kind: 'owner' } }

    const before = await rpc('servers/list', null, signal, peer) as { value: { connected: boolean; lastError: string | null }[] }
    expect(before.value[0]!.connected).toBe(false)
    expect(before.value[0]!.lastError).toBe('boom')

    fail = false
    const retried = await rpc('servers/retry', { serverName: 'flaky' }, signal, peer) as { ok: boolean }
    expect(retried.ok).toBe(true)
    expect(tools.has('mcp__flaky__demo_form')).toBe(true)

    const after = await rpc('servers/list', null, signal, peer) as {
      value: { connected: boolean; lastError: string | null; latencyMs: number | null; tools: { name: string }[] }[]
    }
    expect(after.value[0]!.connected).toBe(true)
    expect(after.value[0]!.lastError).toBeNull()
    expect(after.value[0]!.latencyMs).not.toBeNull()
    expect(after.value[0]!.tools.map(t => t.name)).toEqual(['demo_form', 'app_only_tool', 'get_subject_stage'])
    await fiber.dispose()
    expect(tools.size).toBe(0)
  })

  it('refreshes registered tools on manual refresh and on server notification', async () => {
    const { ctx, tools, handlers } = setupHost()
    let version = 1
    let fail = false
    let notify: (() => void) | undefined
    const client = {
      async listTools() {
        if (fail) throw new Error('list failed')
        return { tools: [{ name: `tool_v${version}`, inputSchema: { type: 'object' } }] }
      },
      async listResources() { return { resources: [] } },
      async readResource() { return { contents: [] } },
      async callTool() { return { content: [] } },
    }
    const factory = vi.fn(async (_cfg: unknown, onToolsChanged?: () => void) => {
      notify = onToolsChanged
      return { client, close: vi.fn() }
    })
    const config = makeConfig({
      demo: { transport: 'streamable-http', enabled: true, url: 'https://a.test/mcp', headers: {}, command: '', args: [], env: {}, cwd: '', toolCallTimeoutMs: 5000 },
    })
    const fiber = ctx.plugin({
      inject: ['tools', 'connection', 'agents'],
      apply: c => applyWithClientFactory(c, config, factory as never),
    })
    await fiber.await()
    const rpc = handlers.get('/mcp-apps')!
    const signal = new AbortController().signal
    const peer = { principal: { kind: 'owner' } }

    expect(tools.has('mcp__demo__tool_v1')).toBe(true)
    version = 2
    const refreshed = await rpc('servers/refresh-tools', { serverName: 'demo' }, signal, peer) as { ok: boolean }
    expect(refreshed.ok).toBe(true)
    expect(tools.has('mcp__demo__tool_v1')).toBe(false)
    expect(tools.has('mcp__demo__tool_v2')).toBe(true)

    version = 3
    notify?.()
    await vi.waitFor(() => expect(tools.has('mcp__demo__tool_v3')).toBe(true))
    expect(tools.has('mcp__demo__tool_v2')).toBe(false)

    fail = true
    const failed = await rpc('servers/refresh-tools', { serverName: 'demo' }, signal, peer) as { ok: boolean }
    expect(failed.ok).toBe(false)
    expect(tools.has('mcp__demo__tool_v3')).toBe(true)

    await fiber.dispose()
    expect(tools.size).toBe(0)
  })
})
