import { useCallback, useEffect, useState } from 'react'
import type { JSX } from 'react'
import { Button, Input, Modal, SegmentedControl } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { rpcValue, type RpcConnection } from './bridge.ts'

export interface ServerListItem {
  serverName: string
  transport: 'streamable-http' | 'stdio'
  url: string
  headers: Record<string, string>
  command: string
  args: string[]
  env?: Record<string, string>
  enabled: boolean
  toolCallTimeoutMs: number
  connected: boolean
  toolCount: number
  uiToolCount: number
  latencyMs: number | null
  lastError: string | null
  tools: ServerToolItem[]
}

export interface ServerToolItem {
  name: string
  description: string
  resourceUri: string | null
  modelVisible: boolean
}

interface HeaderRow {
  key: string
  value: string
}

interface FormState {
  originalName?: string
  serverName: string
  transport: 'streamable-http' | 'stdio'
  url: string
  command: string
  argsText: string
  auth: 'none' | 'token'
  token: string
  headerRows: HeaderRow[]
  enabled: boolean
  env: Record<string, string>
  toolCallTimeoutMs: number
}

const SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/

function authLabel(headers: Record<string, string>): string {
  const keys = Object.keys(headers)
  if (keys.some(key => key.toLowerCase() === 'authorization')) return 'Bearer 已配置'
  return keys.length > 0 ? `请求头 ${keys.length} 个` : '无鉴权'
}

function formatTimeout(ms: number): string {
  return ms % 1000 === 0 ? `${ms / 1000}s` : `${(ms / 1000).toFixed(1)}s`
}

export function Settings({ view, connection, onSaved }: {
  view: 'summary' | 'page'
  connection: RpcConnection
  onSaved?: () => void
}): JSX.Element | null {
  const [servers, setServers] = useState<ServerListItem[] | null>(null)
  const [editing, setEditing] = useState<FormState | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const refresh = useCallback(async (): Promise<ServerListItem[]> => {
    const list = await rpcValue<ServerListItem[]>(connection, 'servers/list', null, undefined)
    setServers(list)
    return list
  }, [connection])

  // Saving reloads this plugin's Loader row, which briefly recycles the RPC handler. Poll until it responds again.
  const refreshAfterReload = useCallback(async (): Promise<void> => {
    let lastError: unknown
    for (let attempt = 0; attempt < 12; attempt++) {
      await new Promise(resolve => setTimeout(resolve, attempt === 0 ? 600 : 400))
      try {
        await refresh()
        return
      } catch (e) {
        lastError = e
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError))
  }, [refresh])

  useEffect(() => {
    if (view !== 'page') return
    refresh().catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
  }, [view, refresh])

  if (view === 'summary') {
    const count = servers?.length ?? 0
    return <span>{count > 0 ? `已配置 ${count} 个 MCP Apps 服务器` : '管理支持交互卡片的 MCP 服务器'}</span>
  }

  const startAdd = () => {
    setError(null)
    setNotice(null)
    setFormError(null)
    setEditing({
      serverName: '', transport: 'streamable-http', url: '', command: '', argsText: '',
      auth: 'none', token: '', headerRows: [], enabled: true, env: {}, toolCallTimeoutMs: 60_000,
    })
  }

  const startEdit = (s: ServerListItem) => {
    setError(null)
    setNotice(null)
    setFormError(null)
    const authKey = Object.keys(s.headers).find(key => key.toLowerCase() === 'authorization')
    const authValue = authKey === undefined ? '' : s.headers[authKey]!
    const bearer = /^Bearer\s+(.+)$/i.exec(authValue)
    const headerRows = Object.entries(s.headers)
      .filter(([key]) => key !== authKey || bearer === null)
      .map(([key, value]) => ({ key, value }))
    setEditing({
      originalName: s.serverName,
      serverName: s.serverName,
      transport: s.transport,
      url: s.url,
      command: s.command,
      argsText: s.args.join(' '),
      auth: bearer !== null ? 'token' : 'none',
      token: bearer !== null ? bearer[1]!.trim() : '',
      headerRows,
      enabled: s.enabled,
      env: s.env ?? {},
      toolCallTimeoutMs: s.toolCallTimeoutMs,
    })
  }

  const closeEditor = () => {
    if (busy) return
    setEditing(null)
    setFormError(null)
  }

  const handleSaveForm = async () => {
    if (editing === null || busy) return
    const serverName = editing.serverName.trim()
    if (!SERVER_NAME_PATTERN.test(serverName)) {
      setFormError('名称须为 1-32 位字母、数字、下划线或短横线，例如 scoreAnalysis')
      return
    }
    if (editing.transport === 'streamable-http') {
      const url = editing.url.trim()
      if (url === '' || !URL.canParse(url) || !['http:', 'https:'].includes(new URL(url).protocol)) {
        setFormError('请填写有效的 URL 地址（http:// 或 https:// 开头）')
        return
      }
    } else if (editing.command.trim() === '') {
      setFormError('请填写本地命令')
      return
    }
    const headers: Record<string, string> = {}
    for (const row of editing.headerRows) {
      const key = row.key.trim()
      if (key === '' && row.value.trim() === '') continue
      if (key === '') {
        setFormError('请求头名称不能为空')
        return
      }
      headers[key] = row.value.trim()
    }
    if (editing.auth === 'token') {
      const token = editing.token.trim()
      if (token === '') {
        setFormError('请填写 Bearer 令牌，或把认证方式切换为“无”')
        return
      }
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === 'authorization') delete headers[key]
      }
      headers.Authorization = `Bearer ${token}`
    }

    setBusy(true)
    setFormError(null)
    setNotice(null)
    try {
      await rpcValue(connection, 'servers/save', {
        ...(editing.originalName !== undefined ? { originalName: editing.originalName } : {}),
        serverName,
        transport: editing.transport,
        url: editing.url.trim(),
        headers,
        command: editing.command.trim(),
        args: editing.argsText.trim() === '' ? [] : editing.argsText.trim().split(/\s+/),
        env: editing.env,
        enabled: editing.enabled,
        toolCallTimeoutMs: editing.toolCallTimeoutMs,
      }, undefined)
      await refreshAfterReload()
      setEditing(null)
      setNotice(`已保存 ${serverName} 并热重载服务器配置`)
      onSaved?.()
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const handleToggle = async (s: ServerListItem) => {
    setNotice(null)
    setError(null)
    setBusy(true)
    try {
      await rpcValue(connection, 'servers/save', {
        serverName: s.serverName,
        transport: s.transport,
        url: s.url,
        headers: s.headers,
        command: s.command,
        args: s.args,
        env: s.env ?? {},
        enabled: !s.enabled,
        toolCallTimeoutMs: s.toolCallTimeoutMs,
      }, undefined)
      await refreshAfterReload()
      setNotice(`已${s.enabled ? '停用' : '启用'} ${s.serverName}`)
      onSaved?.()
    } catch (e) {
      setError(`操作失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBusy(false)
    }
  }

  const handleDelete = async (s: ServerListItem) => {
    if (!window.confirm(`确定删除 MCP Apps 服务器 ${s.serverName} 吗？对应的模型工具也会注销。`)) return
    setNotice(null)
    setError(null)
    setBusy(true)
    try {
      await rpcValue(connection, 'servers/delete', { serverName: s.serverName }, undefined)
      await refreshAfterReload()
      setNotice(`已删除 ${s.serverName}`)
      onSaved?.()
    } catch (e) {
      setError(`删除失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBusy(false)
    }
  }

  const handleRetry = async (s: ServerListItem) => {
    setNotice(null)
    setError(null)
    setBusy(true)
    try {
      await rpcValue(connection, 'servers/retry', { serverName: s.serverName }, undefined)
      await refresh()
      setNotice(`已重新连接 ${s.serverName}`)
      onSaved?.()
    } catch (e) {
      await refresh().catch(() => undefined)
      setError(`重试失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBusy(false)
    }
  }

  const handleRefreshTools = async (s: ServerListItem) => {
    setNotice(null)
    setError(null)
    setBusy(true)
    try {
      await rpcValue(connection, 'servers/refresh-tools', { serverName: s.serverName }, undefined)
      const list = await refresh()
      const updated = list.find(item => item.serverName === s.serverName)
      setNotice(`已刷新 ${s.serverName} 的工具列表（${updated?.toolCount ?? s.toolCount} 个模型工具）`)
      onSaved?.()
    } catch (e) {
      await refresh().catch(() => undefined)
      setError(`刷新工具失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBusy(false)
    }
  }

  const updateRow = (index: number, change: Partial<HeaderRow>) => {
    if (editing === null) return
    setEditing({
      ...editing,
      headerRows: editing.headerRows.map((row, i) => i === index ? { ...row, ...change } : row),
    })
  }

  return (
    <>
      <style>{DIALOG_CSS}</style>
      <div style={S.wrap}>
        <div style={S.headerRow}>
          <div style={{ minWidth: 0 }}>
            <div style={S.title}>MCP Apps 服务器</div>
            <div style={S.hint}>
              这里添加的是支持交互卡片（MCP Apps）的 MCP 服务器，由本插件独立连接并保存到本插件配置。
              若服务器要求鉴权，请选择 Bearer 令牌或在请求头中填写对应凭证。
            </div>
          </div>
          <Button variant="primary" disabled={busy} style={{ whiteSpace: 'nowrap', flexShrink: 0 }} onClick={startAdd}>+ 新增 MCP 服务器</Button>
        </div>

        {error !== null && <div style={S.error} role="alert">{error}</div>}
        {notice !== null && <div style={S.notice}>{notice}</div>}

        {servers === null ? (
          <div style={S.hint}>正在读取服务器列表…</div>
        ) : servers.length === 0 ? (
          <div style={S.hint}>还没有配置 MCP Apps 服务器，点击右上角“新增 MCP 服务器”添加。</div>
        ) : (
          servers.map(s => (
            <div key={s.serverName} style={S.card}>
              <div style={S.serverRow}>
                <div style={S.cardMain}>
                  <div style={S.serverNameRow}>
                    <strong>{s.serverName}</strong>
                    <span style={s.enabled ? (s.connected ? S.badgeOk : S.badgeWarn) : S.badgeOff}>
                      {!s.enabled ? '已停用' : s.connected ? '已连接' : '未连接'}
                    </span>
                    <span style={S.badgeSoft}>{s.transport === 'stdio' ? '本地命令' : 'Streamable HTTP'}</span>
                    <span style={S.badgeSoft}>{authLabel(s.headers)}</span>
                  </div>
                  <div style={S.endpoint} title={s.transport === 'stdio' ? `${s.command} ${s.args.join(' ')}`.trim() : s.url}>
                    {s.transport === 'stdio' ? `${s.command} ${s.args.join(' ')}`.trim() : s.url}
                  </div>
                </div>
                <div style={S.actions}>
                  {s.enabled && !s.connected && (
                    <Button variant="primary" size="sm" disabled={busy} onClick={() => void handleRetry(s)}>
                      重试连接
                    </Button>
                  )}
                  {s.enabled && s.connected && (
                    <Button variant="outline" size="sm" disabled={busy} onClick={() => void handleRefreshTools(s)}>
                      刷新工具
                    </Button>
                  )}
                  <Button variant="outline" size="sm" disabled={busy} onClick={() => void handleToggle(s)}>
                    {s.enabled ? '停用' : '启用'}
                  </Button>
                  <Button variant="outline" size="sm" disabled={busy} onClick={() => startEdit(s)}>编辑</Button>
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => void handleDelete(s)}>删除</Button>
                </div>
              </div>
              {s.enabled && !s.connected && s.lastError !== null && (
                <div style={S.connError}>连接失败：{s.lastError}</div>
              )}
              {s.enabled ? (
                <div style={S.statsRow}>
                  <span style={S.stat}><b>{s.toolCount}</b> 模型工具</span>
                  <span style={S.stat}><b>{s.uiToolCount}</b> 交互卡片</span>
                  <span style={S.stat}>超时 <b>{formatTimeout(s.toolCallTimeoutMs)}</b></span>
                  {s.connected && s.latencyMs !== null && <span style={S.stat}>延迟 <b>{s.latencyMs}ms</b></span>}
                </div>
              ) : (
                <div style={S.hint}>停用后不会连接服务器，也不会向模型注册任何工具。</div>
              )}
              {s.tools.length > 0 && (
                <details style={S.details} className="mcp-apps-details">
                  <summary style={S.summary}>
                    <span style={S.chev} className="mcp-apps-chev">▶</span>查看 {s.tools.length} 个工具
                  </summary>
                  <div style={S.toolList}>
                    {s.tools.map(tool => (
                      <div key={tool.name} style={S.tool}>
                        <div style={S.toolHead}>
                          <span style={S.toolName}>{tool.name}</span>
                          {tool.modelVisible && <span style={S.badgeBlue}>模型可见</span>}
                          {tool.resourceUri !== null && <span style={S.badgePurple}>交互卡片</span>}
                        </div>
                        {tool.description !== '' && <div style={S.toolDesc}>{tool.description}</div>}
                        {tool.resourceUri !== null && <div style={S.toolUri}>{tool.resourceUri}</div>}
                      </div>
                    ))}
                  </div>
                </details>
              )}
            </div>
          ))
        )}
      </div>

      <Modal
        open={editing !== null}
        title={editing?.originalName === undefined ? '添加 MCP 服务器' : `编辑 ${editing.originalName}`}
        closeLabel="关闭"
        onClose={closeEditor}
        className="mcp-apps-server-dialog"
        contentClassName="mcp-apps-server-dialog-content"
        footer={editing !== null ? (
          <Button variant="primary" disabled={busy} onClick={() => void handleSaveForm()}>
            {busy ? '保存中…' : '保存'}
          </Button>
        ) : undefined}
      >
        {editing !== null && (
          <div className="mcp-apps-form">
            {formError !== null && <div className="mcp-apps-form-error" role="alert">{formError}</div>}

            <div className="mcp-apps-field">
              <span className="mcp-apps-label">名称（用于工具前缀 mcp__名称__*）</span>
              <Input
                data-modal-autofocus
                placeholder="例如 scoreAnalysis"
                value={editing.serverName}
                disabled={editing.originalName !== undefined}
                onChange={e => setEditing({ ...editing, serverName: e.target.value })}
              />
            </div>

            <div className="mcp-apps-field">
              <span className="mcp-apps-label">连接方式</span>
              <SegmentedControl<'stdio' | 'streamable-http'>
                id="mcp-apps-transport"
                label="连接方式"
                className="mcp-apps-segments"
                value={editing.transport}
                options={[
                  { value: 'stdio', label: '本地命令' },
                  { value: 'streamable-http', label: 'URL' },
                ]}
                onChange={transport => setEditing({ ...editing, transport })}
              />
            </div>

            {editing.transport === 'streamable-http' ? (
              <>
                <div className="mcp-apps-field">
                  <span className="mcp-apps-label">URL</span>
                  <Input
                    placeholder="https://"
                    value={editing.url}
                    onChange={e => setEditing({ ...editing, url: e.target.value })}
                  />
                </div>
                <div className="mcp-apps-field">
                  <span className="mcp-apps-label">认证</span>
                  <SegmentedControl<'none' | 'token'>
                    id="mcp-apps-auth"
                    label="认证"
                    className="mcp-apps-segments"
                    value={editing.auth}
                    options={[
                      { value: 'none', label: '无' },
                      { value: 'token', label: 'Bearer 令牌' },
                    ]}
                    onChange={auth => setEditing({ ...editing, auth })}
                  />
                </div>
                {editing.auth === 'token' && (
                  <div className="mcp-apps-field">
                    <span className="mcp-apps-label">令牌</span>
                    <Input
                      type="password"
                      placeholder="Bearer 令牌"
                      value={editing.token}
                      onChange={e => setEditing({ ...editing, token: e.target.value })}
                    />
                  </div>
                )}
              </>
            ) : (
              <div className="mcp-apps-two-col">
                <div className="mcp-apps-field">
                  <span className="mcp-apps-label">启动命令</span>
                  <Input
                    placeholder="node 或 npx"
                    value={editing.command}
                    onChange={e => setEditing({ ...editing, command: e.target.value })}
                  />
                </div>
                <div className="mcp-apps-field">
                  <span className="mcp-apps-label">命令参数（空格分隔）</span>
                  <Input
                    placeholder="/path/to/server.js"
                    value={editing.argsText}
                    onChange={e => setEditing({ ...editing, argsText: e.target.value })}
                  />
                </div>
              </div>
            )}

            <div className="mcp-apps-field">
              <span className="mcp-apps-label">请求头</span>
              {editing.headerRows.map((row, index) => (
                <div key={index} className="mcp-apps-row">
                  <Input
                    aria-label="请求头名称"
                    placeholder="自定义请求头名称"
                    value={row.key}
                    onChange={e => updateRow(index, { key: e.target.value })}
                  />
                  <Input
                    aria-label="请求头值"
                    placeholder="值"
                    value={row.value}
                    onChange={e => updateRow(index, { value: e.target.value })}
                  />
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label="删除请求头"
                    onClick={() => setEditing({ ...editing, headerRows: editing.headerRows.filter((_, i) => i !== index) })}
                  >×</Button>
                </div>
              ))}
              <Button
                variant="ghost"
                className="mcp-apps-add"
                onClick={() => setEditing({ ...editing, headerRows: [...editing.headerRows, { key: '', value: '' }] })}
              >+ 添加请求头</Button>
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
              <input
                type="checkbox"
                checked={editing.enabled}
                onChange={e => setEditing({ ...editing, enabled: e.target.checked })}
              />
              保存后立即启用并连接
            </label>
          </div>
        )}
      </Modal>
    </>
  )
}

const DIALOG_CSS = `
.mcp-apps-server-dialog { width: min(688px, 100%); max-height: min(860px, calc(100vh - 48px)); }
.mcp-apps-server-dialog-content { min-height: 0; overflow-y: auto; }
.mcp-apps-form { display: flex; flex-direction: column; gap: 14px; }
.mcp-apps-field { display: flex; flex-direction: column; gap: 6px; }
.mcp-apps-field > span { width: 100%; box-sizing: border-box; }
.mcp-apps-two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.mcp-apps-label { font-size: 13px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.mcp-apps-segments { align-self: flex-start; }
.mcp-apps-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr) auto; align-items: center; gap: 8px; }
.mcp-apps-row > span { width: 100%; box-sizing: border-box; }
.mcp-apps-add { height: 32px; font-size: 13px; border: 1px dashed var(--dsw-alias-border-l3); border-radius: 8px; justify-content: center; }
.mcp-apps-form-error { font-size: 12px; line-height: 18px; color: #e05a5a; padding: 8px 10px; border-radius: 6px; background: rgba(224,90,90,0.1); }
.mcp-apps-details > summary { list-style: none; }
.mcp-apps-details > summary::-webkit-details-marker { display: none; }
.mcp-apps-details[open] .mcp-apps-chev { transform: rotate(90deg); }
`

const S: Record<string, React.CSSProperties> = {
  wrap: { display: 'flex', flexDirection: 'column', gap: 12, marginTop: 8 },
  headerRow: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 16 },
  title: { fontSize: 15, fontWeight: 600 },
  hint: { fontSize: 12, opacity: 0.68, lineHeight: 1.5, marginTop: 4 },
  card: {
    border: '1px solid color-mix(in srgb, currentColor 16%, transparent)',
    borderRadius: 10,
    padding: 14,
    display: 'flex',
    flexDirection: 'column',
    gap: 10,
  },
  actions: { display: 'flex', gap: 8, flexWrap: 'wrap' },
  error: { fontSize: 12, color: '#e05a5a', padding: '6px 10px', borderRadius: 6, background: 'rgba(224,90,90,0.1)' },
  notice: { fontSize: 12, color: '#2f855a', padding: '6px 10px', borderRadius: 6, background: 'rgba(47,133,90,0.12)' },
  serverRow: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' },
  cardMain: { minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 },
  serverNameRow: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 13 },
  endpoint: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 11.5, opacity: 0.68, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%' },
  statsRow: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  stat: { fontSize: 11.5, opacity: 0.78, background: 'rgba(128,128,128,0.14)', borderRadius: 6, padding: '2px 7px', whiteSpace: 'nowrap' },
  connError: { fontSize: 12, color: '#e05a5a', padding: '6px 10px', borderRadius: 6, background: 'rgba(224,90,90,0.1)', wordBreak: 'break-word' },
  details: { borderTop: '1px solid color-mix(in srgb, currentColor 10%, transparent)', paddingTop: 8 },
  summary: { cursor: 'pointer', fontSize: 12, opacity: 0.75, width: 'fit-content', userSelect: 'none' },
  chev: { display: 'inline-block', fontSize: 10, marginRight: 6, transition: 'transform 0.15s ease' },
  toolList: { display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 },
  tool: { display: 'flex', flexDirection: 'column', gap: 2, padding: '8px 10px', borderRadius: 8, background: 'rgba(128,128,128,0.08)', border: '1px solid color-mix(in srgb, currentColor 8%, transparent)' },
  toolHead: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  toolName: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 11.5, wordBreak: 'break-all' },
  toolDesc: { fontSize: 12, opacity: 0.68 },
  toolUri: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 11, opacity: 0.48, wordBreak: 'break-all' },
  badgeOk: { fontSize: 11, padding: '1px 7px', borderRadius: 99, background: 'rgba(47,133,90,0.18)', color: '#38a169' },
  badgeWarn: { fontSize: 11, padding: '1px 7px', borderRadius: 99, background: 'rgba(214,158,46,0.18)', color: '#d69e2e' },
  badgeOff: { fontSize: 11, padding: '1px 7px', borderRadius: 99, background: 'rgba(128,128,128,0.18)', opacity: 0.8 },
  badgeSoft: { fontSize: 11, padding: '1px 7px', borderRadius: 99, background: 'rgba(128,128,128,0.18)', opacity: 0.85 },
  badgeBlue: { fontSize: 11, padding: '1px 7px', borderRadius: 99, background: 'rgba(96,165,250,0.14)', color: '#60a5fa' },
  badgePurple: { fontSize: 11, padding: '1px 7px', borderRadius: 99, background: 'rgba(167,139,250,0.14)', color: '#a78bfa' },
}
