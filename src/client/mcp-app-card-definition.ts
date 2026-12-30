import type {
  ConversationNodeContext, ConversationNodeDefinition, ConversationNodeDefinitionInput,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { UiToolRegistration } from './index.tsx'

export const MCP_APP_CARD_KIND = 'mcp-app-card'

/** Sits just after turn-max-tokens (0.05) and before turn-tail (0.1). */
const TURN_CARD_SEQ_OFFSET = 0.06

export interface McpAppCardItem {
  readonly callId: string
  readonly tool: UiToolRegistration
  readonly argsRaw: string
  readonly meta: unknown
}

export interface McpAppCardsChatData {
  readonly cards: readonly McpAppCardItem[]
}

interface AppCardCallRecord {
  readonly callId: string
  readonly tool: UiToolRegistration
  readonly argsRaw: string
  readonly meta?: unknown
}

interface TurnAppCardsState {
  readonly turn: number
  readonly endSeq?: number
  readonly calls: readonly AppCardCallRecord[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function hasMcpAppMeta(meta: unknown): boolean {
  if (!isRecord(meta) || !isRecord(meta.mcpApp)) return false
  const uri = meta.mcpApp.resourceUri
  return typeof uri === 'string' && uri.startsWith('ui://')
}

/**
 * One Context per Turn collects every UI App call and materializes the cards only
 * after `turn/end`, outside the tool disclosure and whole-Turn folding.
 */
export function createMcpAppCardDefinition(
  toolsByPublicName: ReadonlyMap<string, UiToolRegistration>,
): ConversationNodeDefinitionInput<TurnAppCardsState> {
  // PTC dispatch events carry rootCallId instead of turn; map root tool/call ids to their Turn.
  const turnByRootCallId = new Map<string, number>()
  const definition: ConversationNodeDefinition<TurnAppCardsState> = {
    kind: MCP_APP_CARD_KIND,
    target: 'chat',
    match: (event) => {
      if (event.type === 'turn/start') return { id: String(event.data.turn), role: 'start' }
      if (event.type === 'turn/end') return { id: String(event.data.turn), role: 'update' }
      if (event.type === 'tool/call') {
        turnByRootCallId.set(String(event.data.callId), event.data.turn)
        return toolsByPublicName.has(event.data.name) ? { id: String(event.data.turn), role: 'update' } : null
      }
      if (event.type === 'tool/result' && hasMcpAppMeta(event.data.meta)) {
        return { id: String(event.data.turn), role: 'update' }
      }
      if ((event as { readonly type: string }).type === 'tool/ptc-dispatch') {
        const data = (event as unknown as { readonly data?: Record<string, unknown> }).data
        const turn = data !== undefined && typeof data.rootCallId === 'string'
          ? turnByRootCallId.get(data.rootCallId)
          : undefined
        if (turn !== undefined && data !== undefined && typeof data.name === 'string' && toolsByPublicName.has(data.name)) {
          return { id: String(turn), role: 'update' }
        }
      }
      return null
    },
    start: (_context, match) => {
      if (match.event.type !== 'turn/start') throw new Error('mcp-app-card start requires turn/start')
      return { turn: match.event.data.turn, calls: [] }
    },
    update: (context, match) => {
      const state = context.state
      if (match.event.type === 'turn/end') return { ...state, endSeq: match.event.seq }
      if (match.event.type === 'tool/call') {
        const tool = toolsByPublicName.get(match.event.data.name)
        if (tool === undefined) return state
        const callId = String(match.event.data.callId)
        if (state.calls.some(item => item.callId === callId)) return state
        return {
          ...state,
          calls: [...state.calls, { callId, tool, argsRaw: match.event.data.arguments }],
        }
      }
      if (match.event.type === 'tool/result') {
        const callId = String(match.event.data.message.source.callId)
        if (!state.calls.some(item => item.callId === callId)) return state
        return {
          ...state,
          calls: state.calls.map(item => item.callId === callId ? { ...item, meta: match.event.data.meta } : item),
        }
      }
      if ((match.event as { readonly type: string }).type === 'tool/ptc-dispatch') {
        const data = (match.event as unknown as { readonly data: Record<string, unknown> }).data
        if (typeof data.name !== 'string' || typeof data.subCallId !== 'string') return state
        const tool = toolsByPublicName.get(data.name)
        if (tool === undefined) return state
        const callId = data.subCallId
        const record: AppCardCallRecord = {
          callId,
          tool,
          argsRaw: JSON.stringify(data.arguments ?? {}) ?? '{}',
          meta: data.meta,
        }
        if (!state.calls.some(item => item.callId === callId)) return { ...state, calls: [...state.calls, record] }
        return { ...state, calls: state.calls.map(item => item.callId === callId ? record : item) }
      }
      return state
    },
    buildViewNode: (context: ConversationNodeContext<TurnAppCardsState>) => {
      const state = context.state
      if (state === undefined || state.endSeq === undefined) return null
      const cards: McpAppCardItem[] = state.calls
        .filter(item => hasMcpAppMeta(item.meta))
        .map(item => ({ callId: item.callId, tool: item.tool, argsRaw: item.argsRaw, meta: item.meta }))
      if (cards.length === 0) return null
      const location = context.start?.location ?? context.matches[0]?.location ?? { kind: 'unresolved' as const }
      return {
        key: context.key,
        kind: MCP_APP_CARD_KIND,
        id: context.id,
        target: 'chat',
        anchorSeq: state.endSeq + TURN_CARD_SEQ_OFFSET,
        location,
        visibility: 'visible',
        groupTree: 'turn',
        data: { cards } satisfies McpAppCardsChatData,
      } as never
    },
  }
  return definition
}
