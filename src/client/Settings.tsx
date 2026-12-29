import { useCallback, useEffect, useState } from 'react'
import type { JSX } from 'react'
import { rpcValue, type RpcConnection } from './bridge.ts'

export interface ServerListItem {
  serverName: string
  transport: 'streamable-http' | 'stdio'
  url: string
  headers: Record<string, string>
  command: string
  args: string[]
  enabled: boolean
  toolCallTimeoutMs: number
  connected: boolean
  toolCount: number
  uiToolCount: number
}

interface FormState {
  originalName?: string
  serverName: string
  transport: 'streamable-http' | 'stdio'
  url: string
  headersText: string
  command: string
  argsText: string
  enabled: boolean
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
  const [notice, setNotice] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      const list = await rpcValue<ServerListItem[]>(connection, 'servers/list', null, undefined)
      setServers(list)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [connection])

  useEffect(() => {
    if (view === 'page') void refresh()
  }, [view, refresh])

  if (view === 'summary') {
    const count = servers?.length ?? 0
    return <span>{count > 0 ? `已配置 ${count} 个 MCP Apps 服务器` : '管理支持交互卡片的 MCP 服务器'}</span>
  }

  const startAdd = () => {
    setError(null)
    setNotice(null)
    setEditing({
      serverName: '', transport: 'streamable-http', url: '', headersText: '', command: '', argsText: '', enabled: true,
    })
  }
  const startEdit = (s: ServerListItem) => {
    setError(null)
    setNotice(null)
    setEditing({
      originalName: s.serverName,
      serverName: s.serverName,
      transport: s.transport,
      url: s.url,
      headersText: formatHeaders(s.headers),
      command: s.command,
      argsText: s.args.join(' '),
      enabled: s.enabled,
    })
  }

  const performSave = async (payload: Record<string, unknown>) => {
    setBusy(true)
    setError(null)
    setNotice(null)
    let rpcFailed = false
    try {
      await rpcValue(connection, 'servers/save', payload, undefined)
    } catch {
      rpcFailed = true
    }
    // Saving reloads this plugin's Loader row; give the new RPC handler time to mount before re-reading.
    await new Promise(resolve => setTimeout(resolve, rpcFailed ? 1800 : 800))
    await refresh()
    setBusy(false)
    onSaved?.()
  }

  const handleSaveForm = async () => {
    if (editing === null) return
    const serverName = editing.serverName.trim()
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(serverName)) {
      setError('服务器标识必须是 1-32 位字母、数字、下划线或短横线，例如 courseware')
      return
    }
    let headers: Record<string, string>
    try {
      headers = parseHeaders(editing.headersText)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      return
    }
    if (editing.transport === 'streamable-http' && editing.url.trim() === '') {
      setError('请填写 Streamable HTTP 的 URL 地址')
      return
    }
    if (editing.transport === 'stdio' && editing.command.trim() === '') {
      setError('请填写 stdio 启动命令')
      return
    }
    setBusy(true)
    await performSave({
      ...(editing.originalName !== undefined ? { originalName: editing.originalName } : {}),
      serverName,
      transport: editing.transport,
      url: editing.url.trim(),
      headers,
      command: editing.command.trim(),
      args: editing.argsText.trim() === '' ? [] : editing.argsText.trim().split(/\s+/),
      enabled: editing.enabled,
      toolCallTimeoutMs: 60_000,
    })
    setEditing(null)
    setNotice('已保存并热重载服务器配置')
  }

  const handleToggle = async (s: ServerListItem) => {
    setNotice(null)
    await performSave({
      serverName: s.serverName,
      transport: s.transport,
      url: s.url,
      headers: s.headers,
      command: s.command,
      args: s.args,
      enabled: !s.enabled,
      toolCallTimeoutMs: s.toolCallTimeoutMs,
    })
    setNotice(`已${s.enabled ? '停用' : '启用'} ${s.serverName}`)
  }

  const handleDelete = async (s: ServerListItem) => {
    if (!window.confirm(`确定删除 MCP Apps 服务器 ${s.serverName} 吗？对应的模型工具也会注销。`)) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await rpcValue(connection, 'servers/delete', { serverName: s.serverName }, undefined)
    } catch {
      // Row hot reload may recycle the RPC handler; re-read below to verify the result.
    }
    await new Promise(resolve => setTimeout(resolve, 1500))
    await refresh()
    setBusy(false)
    onSaved?.()
    setNotice(`已删除 ${s.serverName}`)
  }

  return (
    <div style={S.wrap}>
      <div style={S.headerRow}>
        <div>
          <div style={S.title}>MCP Apps 服务器</div>
          <div style={S.hint}>
            这里添加的是支持交互卡片（MCP Apps）的 MCP 服务器，由本插件独立连接。
            连接器页的“添加 MCP 服务器”仅生成普通工具，不会渲染卡片。
          </div>
        </div>
        <button type="button" style={S.primaryBtn} disabled={busy} onClick={startAdd}>+ 新增 MCP 服务器</button>
      </div>

      {error !== null && <div style={S.error} role="alert">{error}</div>}
      {notice !== null && <div style={S.notice}>{notice}</div>}

      {editing !== null && (
        <div style={S.card}>
          <div style={S.cardTitle}>{editing.originalName === undefined ? '新增 MCP Apps 服务器' : `编辑 ${editing.originalName}`}</div>
          <div style={S.grid}>
            <label style={S.label}>
              服务器标识（用于工具前缀 mcp__标识__*）
              <input
                style={S.input}
                value={editing.serverName}
                placeholder="例如 weather 或 courseware"
                disabled={editing.originalName !== undefined}
                onChange={e => setEditing({ ...editing, serverName: e.target.value })}
              />
            </label>
            <label style={S.label}>
              连接方式
              <select
                style={S.input}
                value={editing.transport}
                onChange={e => setEditing({ ...editing, transport: e.target.value as 'streamable-http' | 'stdio' })}
              >
                <option value="streamable-http">Streamable HTTP（远程服务）</option>
                <option value="stdio">stdio（本地命令）</option>
              </select>
            </label>
          </div>
          {editing.transport === 'streamable-http' ? (
            <>
              <label style={S.label}>
                URL 地址
                <input
                  style={S.input}
                  value={editing.url}
                  placeholder="https://example.com/api/mcp"
                  onChange={e => setEditing({ ...editing, url: e.target.value })}
                />
              </label>
              <label style={S.label}>
                请求头（每行一个，格式 Key: Value）
                <textarea
                  style={{ ...S.input, minHeight: 72, fontFamily: 'ui-monospace, monospace' }}
                  value={editing.headersText}
                  placeholder={'Authorization: Bearer <token>\nX-Account-Id: <account>'}
                  onChange={e => setEditing({ ...editing, headersText: e.target.value })}
                />
              </label>
            </>
          ) : (
            <div style={S.grid}>
              <label style={S.label}>
                启动命令
                <input
                  style={S.input}
                  value={editing.command}
                  placeholder="node"
                  onChange={e => setEditing({ ...editing, command: e.target.value })}
                />
              </label>
              <label style={S.label}>
                命令参数（空格分隔）
                <input
                  style={S.input}
                  value={editing.argsText}
                  placeholder="/path/to/server.js"
                  onChange={e => setEditing({ ...editing, argsText: e.target.value })}
                />
              </label>
            </div>
          )}
          <label style={{ ...S.label, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <input
              type="checkbox"
              checked={editing.enabled}
              onChange={e => setEditing({ ...editing, enabled: e.target.checked })}
            />
            保存后立即启用并连接
          </label>
          <div style={S.actions}>
            <button type="button" style={S.primaryBtn} disabled={busy} onClick={() => void handleSaveForm()}>
              {busy ? '保存中…' : '保存并生效'}
            </button>
            <button type="button" style={S.secondaryBtn} disabled={busy} onClick={() => setEditing(null)}>取消</button>
          </div>
        </div>
      )}

      {servers === null ? (
        <div style={S.hint}>正在读取服务器列表…</div>
      ) : servers.length === 0 ? (
        <div style={S.hint}>还没有配置 MCP Apps 服务器，点击右上角“新增 MCP 服务器”添加。</div>
      ) : (
        servers.map(s => (
          <div key={s.serverName} style={S.card}>
            <div style={S.serverRow}>
              <div>
                <div style={S.serverNameRow}>
                  <strong>{s.serverName}</strong>
                  <span style={s.enabled ? (s.connected ? S.badgeOk : S.badgeWarn) : S.badgeOff}>
                    {!s.enabled ? '已停用' : s.connected ? '已连接' : '未连接'}
                  </span>
                  <span style={S.hint}>
                    {s.transport === 'stdio' ? `stdio · ${s.command} ${s.args.join(' ')}` : s.url}
                  </span>
                </div>
                <div style={S.hint}>
                  模型工具 {s.toolCount} 个 · 交互卡片 {s.uiToolCount} 个 · 工具前缀 mcp__{s.serverName}__*
                </div>
              </div>
              <div style={S.actions}>
                <button type="button" style={S.secondaryBtn} disabled={busy} onClick={() => void handleToggle(s)}>
                  {s.enabled ? '停用' : '启用'}
                </button>
                <button type="button" style={S.secondaryBtn} disabled={busy} onClick={() => startEdit(s)}>编辑</button>
                <button type="button" style={S.dangerBtn} disabled={busy} onClick={() => void handleDelete(s)}>删除</button>
              </div>
            </div>
          </div>
        ))
      )}
    </div>
  )
}

function formatHeaders(headers: Record<string, string>): string {
  return Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join('\n')
}

function parseHeaders(text: string): Record<string, string> {
  const result: Record<string, string> = {}
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (line === '') continue
    const idx = line.indexOf(':')
    if (idx <= 0) throw new Error(`请求头格式错误（应为 Key: Value）：${line}`)
    result[line.slice(0, idx).trim()] = line.slice(idx + 1).trim()
  }
  return result
}

const S: Record<string, React.CSSProperties> = {
  wrap: { display: 'flex', flexDirection: 'column', gap: 12, marginTop: 8 },
  headerRow: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16 },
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
  cardTitle: { fontSize: 13, fontWeight: 600 },
  grid: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 },
  label: { display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 },
  input: {
    fontSize: 13,
    padding: '7px 10px',
    borderRadius: 6,
    border: '1px solid color-mix(in srgb, currentColor 22%, transparent)',
    background: 'transparent',
    color: 'inherit',
  },
  actions: { display: 'flex', gap: 8, flexWrap: 'wrap' },
  primaryBtn: {
    fontSize: 13, padding: '6px 12px', borderRadius: 7, border: 'none',
    background: '#2b6cb0', color: '#fff', cursor: 'pointer', whiteSpace: 'nowrap',
  },
  secondaryBtn: {
    fontSize: 12, padding: '5px 10px', borderRadius: 7,
    border: '1px solid color-mix(in srgb, currentColor 22%, transparent)',
    background: 'transparent', color: 'inherit', cursor: 'pointer', whiteSpace: 'nowrap',
  },
  dangerBtn: {
    fontSize: 12, padding: '5px 10px', borderRadius: 7, border: '1px solid rgba(220, 60, 60, 0.4)',
    background: 'transparent', color: '#e05a5a', cursor: 'pointer', whiteSpace: 'nowrap',
  },
  error: { fontSize: 12, color: '#e05a5a', padding: '6px 10px', borderRadius: 6, background: 'rgba(224,90,90,0.1)' },
  notice: { fontSize: 12, color: '#2f855a', padding: '6px 10px', borderRadius: 6, background: 'rgba(47,133,90,0.12)' },
  serverRow: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' },
  serverNameRow: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 13 },
  badgeOk: { fontSize: 11, padding: '1px 7px', borderRadius: 99, background: 'rgba(47,133,90,0.18)', color: '#38a169' },
  badgeWarn: { fontSize: 11, padding: '1px 7px', borderRadius: 99, background: 'rgba(214,158,46,0.18)', color: '#d69e2e' },
  badgeOff: { fontSize: 11, padding: '1px 7px', borderRadius: 99, background: 'rgba(128,128,128,0.18)', opacity: 0.8 },
}
