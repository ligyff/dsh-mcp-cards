import { AppBridge, PostMessageTransport } from '@modelcontextprotocol/ext-apps/app-bridge'
import type { CallToolResult, ListResourcesResult, ReadResourceResult } from '@modelcontextprotocol/client'

export interface RpcConnection {
  readonly rpc: {
    call(
      channel: string,
      endpoint: string,
      payload: unknown,
      signal?: AbortSignal,
    ): Promise<{ readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: { readonly message: string } }>
  }
}

export interface SettledAppCall {
  serverName: string
  arguments: Record<string, unknown>
  result: CallToolResult
  resourceUri: string
}

export async function connectViewBridge(
  iframe: HTMLIFrameElement,
  connection: RpcConnection,
  sessionId: string,
  call: SettledAppCall,
  onHeight: (height: number) => void,
  onOpenUrl: (url: string) => void,
): Promise<() => Promise<void>> {
  const contentWindow = iframe.contentWindow
  if (contentWindow === null) throw new Error('MCP App iframe is unavailable')
  const bridge = new AppBridge(
    null,
    { name: 'DeepSeek Harness', version: '0.4.0' },
    {
      serverTools: {},
      serverResources: {},
      openLinks: {},
      updateModelContext: { text: {}, structuredContent: {} },
      message: { text: {} },
      logging: {},
    },
  )
  bridge.oncalltool = async (params, extra) => rpcValue<CallToolResult>(connection, 'tools/call', {
    name: params.name,
    arguments: params.arguments ?? {},
    serverName: call.serverName,
  }, extra.mcpReq.signal)
  bridge.onlistresources = async (_params, extra) =>
    rpcValue<ListResourcesResult>(connection, 'resources/list', { serverName: call.serverName }, extra.mcpReq.signal)
  bridge.onreadresource = async (params, extra) =>
    rpcValue<ReadResourceResult>(connection, 'resources/read-raw', { uri: params.uri, serverName: call.serverName }, extra.mcpReq.signal)
  bridge.onopenlink = async ({ url }) => {
    onOpenUrl(url)
    return {}
  }
  bridge.onmessage = async ({ content }) => {
    await rpcValue(connection, 'session/send-message', { sessionId, content }, undefined)
    return {}
  }
  bridge.onupdatemodelcontext = async ({ content, structuredContent }) => {
    await rpcValue(connection, 'session/inject-context', { sessionId, content, structuredContent }, undefined)
    return {}
  }
  bridge.onsizechange = params => {
    if (typeof params.height === 'number' && Number.isFinite(params.height)) onHeight(params.height)
  }
  bridge.oninitialized = () => {
    void bridge.sendToolInput({ arguments: call.arguments })
      .then(() => bridge.sendToolResult(call.result))
  }
  const transport = new PostMessageTransport(contentWindow, contentWindow)
  const originalStart = transport.start.bind(transport)
  // Some cards send the legacy `clientInfo` field in `ui/initialize`; ext-apps 2.x requires `appInfo`.
  transport.start = async () => {
    const handle = transport.onmessage
    transport.onmessage = (message) => {
      if ('method' in message && message.method === 'ui/initialize' && typeof message.params === 'object' && message.params !== null) {
        const params = message.params as Record<string, unknown>
        if (params.appInfo === undefined && typeof params.clientInfo === 'object' && params.clientInfo !== null) {
          const { clientInfo: _legacy, ...rest } = params
          handle?.({ ...message, params: { ...rest, appInfo: params.clientInfo } } as typeof message)
          return
        }
      }
      handle?.(message)
    }
    return originalStart()
  }
  await bridge.connect(transport)
  return async () => {
    // teardownResource only notifies the view; close() removes the window message listener.
    void bridge.teardownResource({}, { timeout: 1000 }).catch(() => undefined)
    await bridge.close()
  }
}

export async function rpcValue<T>(
  connection: RpcConnection,
  endpoint: string,
  payload: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const result = await connection.rpc.call('/mcp-apps', endpoint, payload, signal)
  if (!result.ok) throw new Error(result.error.message)
  return result.value as T
}
