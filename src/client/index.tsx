import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { RpcConnection } from './bridge.ts'
import { McpAppCardsNodeView, McpAppToolView } from './McpAppToolView.tsx'
import { createMcpAppCardDefinition, MCP_APP_CARD_KIND, type McpAppCardsChatData } from './mcp-app-card-definition.ts'
import { Settings } from './Settings.tsx'

export const inject = ['connection', 'slots', 'uiConversation']

interface SidebarRightLike {
  openTab(kind: string, options?: { params?: { url?: string } }): void
}

interface SidebarRightTabsLike {
  get(kind: string): unknown
}

interface UiToolRegistration {
  serverName: string
  publicName: string
  rawName: string
  resourceUri: string
}

export async function apply(ctx: ClientContext): Promise<void> {
  const connection = ctx.get('connection') as unknown as RpcConnection
  const openUrlInSidebar = (url: string): void => {
    let protocol = ''
    try {
      protocol = new URL(url).protocol
    } catch {
      return
    }
    if (protocol !== 'http:' && protocol !== 'https:') return
    const sidebarRight = ctx.get('sidebarRight') as SidebarRightLike | undefined
    const hasBrowser = (ctx.get('sidebarRightTabs') as SidebarRightTabsLike | undefined)?.get('browser') !== undefined
    if (sidebarRight !== undefined && hasBrowser) {
      sidebarRight.openTab('browser', { params: { url } })
    } else {
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  }
  const registered = new Set<string>()
  const toolsByPublicName = new Map<string, UiToolRegistration>()

  const refreshUiTools = async (): Promise<void> => {
    try {
      const result = await connection.rpc.call('/mcp-apps', 'tools/list-ui', null)
      if (!result.ok || !Array.isArray(result.value)) return
      for (const candidate of result.value) {
        const tool = parseUiTool(candidate)
        if (tool === null) continue
        toolsByPublicName.set(tool.publicName, tool)
        if (registered.has(tool.publicName)) continue
        registered.add(tool.publicName)
        ctx.effect(() => ctx.slots.inject('tool.call.toolview', () => ctx.slots.register(
          { name: 'tool.call.toolview', key: tool.publicName },
          props => <McpAppToolView {...props} tool={tool} connection={connection} />,
        )), `mcp-apps: ${tool.publicName} view`)
      }
    } catch {
      // The MCP Apps server may still be reconnecting; the periodic refresh retries.
    }
  }

  await refreshUiTools()

  ctx.effect(
    () => ctx.uiConversation.events.register(createMcpAppCardDefinition(toolsByPublicName) as never),
    'mcp-apps: turn-end card conversation node',
  )
  ctx.slots.inject('conversation.chat.node' as never, () => ctx.slots.register(
    { name: 'conversation.chat.node', key: MCP_APP_CARD_KIND } as never,
    ((props: { node: { data: McpAppCardsChatData }; sessionId: string }) => (
      <McpAppCardsNodeView
        data={props.node.data}
        connection={connection}
        sessionId={props.sessionId}
        onOpenUrl={openUrlInSidebar}
      />
    )) as never,
  ))

  const timer = setInterval(() => { void refreshUiTools() }, 5000)
  ctx.effect(() => () => {
    clearInterval(timer)
  }, 'mcp-apps: ui tools poll')

  ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register(
    { name: 'plugins.bundle.config', key: 'dsh-mcp-cards' },
    props => (
      <Settings
        view={props.view}
        connection={connection}
        onSaved={() => { void refreshUiTools() }}
      />
    ),
  ))
}

function parseUiTool(value: unknown): UiToolRegistration | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const item = value as Record<string, unknown>
  if (
    typeof item.serverName !== 'string'
    || typeof item.publicName !== 'string'
    || typeof item.rawName !== 'string'
    || typeof item.resourceUri !== 'string'
    || !item.resourceUri.startsWith('ui://')
  ) {
    return null
  }
  return {
    serverName: item.serverName,
    publicName: item.publicName,
    rawName: item.rawName,
    resourceUri: item.resourceUri,
  }
}

export type { UiToolRegistration }
