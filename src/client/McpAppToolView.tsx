import { useEffect, useMemo, useRef, useState } from 'react'
import type { JSX } from 'react'
import { buildAllowAttribute, type McpUiResourcePermissions } from '@modelcontextprotocol/ext-apps/app-bridge'
import type { CallToolResult } from '@modelcontextprotocol/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import type { UiToolRegistration } from './index.tsx'
import type { McpAppCardItem, McpAppCardsChatData } from './mcp-app-card-definition.ts'
import { connectViewBridge, rpcValue, type RpcConnection, type SettledAppCall } from './bridge.ts'

export type McpAppToolViewProps = ToolCallViewProps & {
  tool: UiToolRegistration
  connection: RpcConnection
}

interface AppResource {
  uri: string
  html: string
  csp?: Record<string, unknown>
  permissions?: Record<string, Record<string, never>>
}

export function resolveAppCall(argsRaw: string, meta: unknown, tool: UiToolRegistration): SettledAppCall | null {
  if (typeof meta !== 'object' || meta === null || Array.isArray(meta)) return null
  const app = (meta as Record<string, unknown>).mcpApp
  if (typeof app !== 'object' || app === null || Array.isArray(app)) return null
  const identity = app as Record<string, unknown>
  if (identity.rawToolName !== tool.rawName || identity.resourceUri !== tool.resourceUri) return null
  const result = parseCallToolResult(identity.result)
  if (result === null) return null
  let args: unknown
  try {
    args = JSON.parse(argsRaw)
  } catch {
    return null
  }
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return null
  return {
    serverName: tool.serverName,
    arguments: args as Record<string, unknown>,
    result,
    resourceUri: tool.resourceUri,
  }
}

/** Lightweight row kept inside the folded tool list; the iframe itself renders at turn end. */
export function McpAppToolView({ phase }: McpAppToolViewProps): JSX.Element {
  return (
    <div style={HINT_STYLE} data-mcp-app-hint="">
      {phase === 'result' ? '交互卡片已在回合末尾展示' : '交互卡片准备中，完成后将在回合末尾展示…'}
    </div>
  )
}

export function McpAppCardsNodeView({
  data, connection, sessionId, onOpenUrl,
}: {
  data: McpAppCardsChatData
  connection: RpcConnection
  sessionId: string
  onOpenUrl: (url: string) => void
}): JSX.Element {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, width: '100%' }} data-mcp-app-cards="">
      {data.cards.map(item => (
        <McpAppCardEntry key={item.callId} item={item} connection={connection} sessionId={sessionId} onOpenUrl={onOpenUrl} />
      ))}
    </div>
  )
}

function McpAppCardEntry({ item, connection, sessionId, onOpenUrl }: {
  item: McpAppCardItem
  connection: RpcConnection
  sessionId: string
  onOpenUrl: (url: string) => void
}): JSX.Element | null {
  // Keep call reference stable so chat re-renders do not reconnect and leak bridges.
  const call = useMemo(
    () => resolveAppCall(item.argsRaw, item.meta, item.tool),
    [item.argsRaw, item.meta, item.tool],
  )
  return call === null
    ? null
    : <McpAppCard tool={item.tool} call={call} connection={connection} sessionId={sessionId} onOpenUrl={onOpenUrl} />
}

export function McpAppCard({ tool, call, connection, sessionId, onOpenUrl }: {
  tool: UiToolRegistration
  call: SettledAppCall
  connection: RpcConnection
  sessionId: string
  onOpenUrl: (url: string) => void
}): JSX.Element {
  const [resource, setResource] = useState<AppResource | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [height, setHeight] = useState(360)
  const iframeRef = useRef<HTMLIFrameElement | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    void rpcValue<AppResource>(
      connection,
      'resources/read',
      { uri: call.resourceUri, serverName: call.serverName },
      controller.signal,
    ).then((value) => {
      if (!controller.signal.aborted) setResource(parseResource(value, call.resourceUri))
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason))
    })
    return () => controller.abort()
  }, [call, connection])

  useEffect(() => {
    if (resource === null) return
    const iframe = iframeRef.current
    if (iframe === null || iframe.contentWindow === null) return
    let disposed = false
    let dispose: (() => Promise<void>) | undefined
    void connectViewBridge(iframe, connection, sessionId, call, nextHeight => {
      setHeight(Math.max(40, Math.min(800, Math.round(nextHeight))))
    }, onOpenUrl).then((nextDispose) => {
      if (disposed) void nextDispose()
      else dispose = nextDispose
    }).catch((reason: unknown) => {
      if (!disposed) setError(reason instanceof Error ? reason.message : String(reason))
    })
    return () => {
      disposed = true
      if (dispose !== undefined) void dispose()
    }
  }, [call, connection, resource, sessionId, onOpenUrl])

  if (error !== null) {
    return <div style={{ ...CARD_STYLE, padding: 12, color: '#b42318' }} role="alert">{error}</div>
  }
  if (resource === null) {
    return <div style={CARD_STYLE} data-mcp-app-tool={tool.rawName}>Loading MCP App…</div>
  }

  return <div style={CARD_STYLE} data-mcp-app-tool={tool.rawName}>
    <div style={TITLE_STYLE}>{tool.rawName}</div>
    <iframe
      ref={iframeRef}
      title={`${tool.rawName} MCP App`}
      sandbox="allow-scripts allow-forms allow-downloads"
      allow={buildAllowAttribute(resource.permissions as McpUiResourcePermissions | undefined) || undefined}
      srcDoc={withContentSecurityPolicy(resource.html, resource.csp)}
      style={{ display: 'block', width: '100%', minHeight: 40, height, border: 0, background: 'transparent' }}
    />
  </div>
}

const HINT_STYLE = {
  padding: '4px 0',
  font: '12px/1.5 system-ui, sans-serif',
  opacity: 0.65,
} as const

const CARD_STYLE = {
  overflow: 'hidden',
  width: '100%',
  border: '1px solid color-mix(in srgb, currentColor 16%, transparent)',
  borderRadius: 12,
  background: 'color-mix(in srgb, currentColor 3%, transparent)',
} as const

const TITLE_STYLE = {
  padding: '8px 12px',
  borderBottom: '1px solid color-mix(in srgb, currentColor 12%, transparent)',
  font: '600 12px/1.4 system-ui, sans-serif',
  opacity: 0.72,
} as const

function parseCallToolResult(value: unknown): SettledAppCall['result'] | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const result = value as Record<string, unknown>
  if (!Array.isArray(result.content)) return null
  return {
    content: result.content as CallToolResult['content'],
    ...typeof result.structuredContent === 'object' && result.structuredContent !== null && !Array.isArray(result.structuredContent)
      ? { structuredContent: result.structuredContent as Record<string, unknown> }
      : {},
    ...typeof result._meta === 'object' && result._meta !== null && !Array.isArray(result._meta)
      ? { _meta: result._meta as Record<string, unknown> }
      : {},
  }
}

function parseResource(value: unknown, uri: string): AppResource {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Invalid MCP App resource response')
  const resource = value as Record<string, unknown>
  if (resource.uri !== uri || typeof resource.html !== 'string') throw new Error('Invalid MCP App resource response')
  return {
    uri,
    html: resource.html,
    ...typeof resource.csp === 'object' && resource.csp !== null && !Array.isArray(resource.csp)
      ? { csp: resource.csp as Record<string, unknown> }
      : {},
    ...typeof resource.permissions === 'object' && resource.permissions !== null && !Array.isArray(resource.permissions)
      ? { permissions: resource.permissions as Record<string, Record<string, never>> }
      : {},
  }
}

function withContentSecurityPolicy(html: string, csp: Record<string, unknown> | undefined): string {
  const domains = (key: string): string[] => {
    const value = csp?.[key]
    return Array.isArray(value) ? value.filter(item => typeof item === 'string') : []
  }
  const resources = domains('resourceDomains')
  const directive = [
    "default-src 'none'",
    `script-src 'unsafe-inline' ${resources.join(' ')}`.trim(),
    `style-src 'unsafe-inline' ${resources.join(' ')}`.trim(),
    `img-src data: blob: ${resources.join(' ')}`.trim(),
    `font-src data: ${resources.join(' ')}`.trim(),
    `media-src data: blob: ${resources.join(' ')}`.trim(),
    `connect-src ${domains('connectDomains').join(' ') || "'none'"}`,
    `frame-src ${domains('frameDomains').join(' ') || "'none'"}`,
    `base-uri ${domains('baseUriDomains').join(' ') || "'none'"}`,
    "form-action 'none'",
  ].join('; ')
  const meta = `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(directive)}">`
  return /<head(?:\s[^>]*)?>/i.test(html)
    ? html.replace(/<head(?:\s[^>]*)?>/i, match => `${match}${meta}`)
    : `${meta}${html}`
}

function escapeAttribute(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
}
