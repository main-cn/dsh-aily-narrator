import { addContentWarnings } from './content.js'

const RECORD_VERSION = 1

/**
 * DSH ContentBlock -> the deliberately small shape kept in the narration log.
 * Reasoning is skipped and tool arguments are never retained.
 */
export function normalizeBlock(block) {
  if (!block || typeof block !== 'object' || typeof block.type !== 'string') {
    return undefined
  }

  switch (block.type) {
    case 'text':
      return typeof block.text === 'string'
        ? { type: 'text', text: block.text }
        : undefined
    case 'tool-call':
      return {
        type: 'tool-call',
        id: typeof block.id === 'string' ? block.id : null,
        name: typeof block.name === 'string' ? block.name : '',
      }
    case 'reasoning':
      return null
    default:
      // Preserve that another kind of block was present, but no payload yet.
      return { type: block.type }
  }
}

function initialState(frame) {
  return {
    nextIndex: 0,
    order: [],
    blocks: new Map(),
    finishReason: null,
    warnings: new Set(),
    turn: frame.turn,
    step: frame.step,
  }
}

/**
 * Collects the transient assistant-stream frames of each live Agent and emits
 * one plain record only when an `assistant/message` attempt is committed.
 */
export class AssistantStreamCollector {
  #byAgent = new WeakMap()
  #onRecord
  #now
  #warn

  constructor({ onRecord, now = () => new Date(), warn = () => {} } = {}) {
    if (typeof onRecord !== 'function') throw new TypeError('onRecord must be a function')
    this.#onRecord = onRecord
    this.#now = now
    this.#warn = warn
  }

  /** Feed one `agent/assistant-stream` payload. Returns a record when one is emitted. */
  accept(agent, frame) {
    if (!agent || typeof agent !== 'object' || !frame || typeof frame.type !== 'string') {
      this.#warn('ignored invalid stream payload')
      return null
    }

    if (frame.type === 'start') {
      if (typeof frame.attemptId !== 'string' || frame.attemptId.length === 0) {
        this.#warn('ignored start frame without an attemptId')
        return null
      }
      let byId = this.#byAgent.get(agent)
      if (!byId) {
        byId = new Map()
        this.#byAgent.set(agent, byId)
      }
      if (byId.has(frame.attemptId)) {
        this.#warn(`ignored duplicate start for attempt ${frame.attemptId}`)
        return null
      }
      byId.set(frame.attemptId, initialState(frame))
      return null
    }

    const byId = this.#byAgent.get(agent)
    const state = byId?.get(frame.attemptId)
    if (!state) return null // In-flight stream loaded after its start: do not guess.

    if (frame.type === 'chunk') return this.#acceptChunk(agent, frame, state)
    if (frame.type === 'end') return this.#acceptEnd(agent, byId, frame, state)

    this.#warn(`ignored unknown frame type ${frame.type}`)
    return null
  }

  /** Drop unfinished state for an Agent that left the registry. */
  forget(agent) {
    this.#byAgent.delete(agent)
  }

  #acceptChunk(agent, frame, state) {
    if (!Number.isSafeInteger(frame.index) || frame.index < 0) {
      state.warnings.add('invalid-frame-index')
      this.#warn('ignored chunk frame with an invalid index')
      return null
    }
    if (frame.index < state.nextIndex) {
      state.warnings.add('duplicate-frame')
      return null
    }
    if (frame.index > state.nextIndex) {
      state.warnings.add('frame-gap')
    }
    state.nextIndex = frame.index + 1

    const chunk = frame.chunk
    if (!chunk || typeof chunk.type !== 'string') {
      state.warnings.add('invalid-chunk')
      return null
    }

    if (chunk.type === 'block-start') {
      this.#slot(state, chunk.index, chunk.blockType)
    } else if (chunk.type === 'block-end') {
      const slot = this.#slot(state, chunk.index, chunk.block?.type ?? 'unknown')
      slot.complete = true
      slot.normalized = normalizeBlock(chunk.block)
      if (slot.normalized === undefined) state.warnings.add(`invalid-block:${chunk.index}`)
    } else if (chunk.type === 'finish') {
      state.finishReason = typeof chunk.reason?.kind === 'string' ? chunk.reason.kind : null
    }

    return null
  }

  #slot(state, index, type) {
    if (!Number.isSafeInteger(index) || index < 0) {
      state.warnings.add('invalid-block-index')
      return { type: 'unknown', complete: false, normalized: undefined }
    }
    let slot = state.blocks.get(index)
    if (!slot) {
      slot = { type: typeof type === 'string' ? type : 'unknown', complete: false, normalized: undefined }
      state.blocks.set(index, slot)
      state.order.push(index)
    }
    return slot
  }

  #acceptEnd(agent, byId, frame, state) {
    byId.delete(frame.attemptId)
    if (byId.size === 0) this.#byAgent.delete(agent)

    const outcome = frame.outcome
    if (!outcome || outcome.kind !== 'committed') return null
    if (outcome.eventType !== 'assistant/message') return null
    if (outcome.seq === undefined || outcome.seq === null) {
      this.#warn('ignored committed message without a sequence')
      return null
    }

    const blocks = []
    for (const index of state.order) {
      const slot = state.blocks.get(index)
      if (!slot?.complete) {
        state.warnings.add(`missing-block:${index}`)
        continue
      }
      if (slot.normalized !== null && slot.normalized !== undefined) blocks.push(slot.normalized)
    }

    if (blocks.length === 0) {
      this.#warn(`committed message ${outcome.seq} had no recordable blocks`)
      return null
    }

    const record = {
      version: RECORD_VERSION,
      id: `${String(agent.id)}:${outcome.seq}`,
      sessionId: String(agent.id),
      seq: outcome.seq,
      turn: state.turn,
      step: state.step,
      createdAt: this.#now().toISOString(),
      interrupted: state.finishReason === 'aborted',
      finishReason: state.finishReason,
      warnings: [...state.warnings],
      blocks,
    }
    const finalRecord = addContentWarnings(record)
    this.#onRecord(finalRecord)
    return finalRecord
  }
}

/**
 * Durable fallback: build the same record shape from a committed
 * `assistant/message` Session event. This is used when an Agent stream was
 * already in flight before this plugin instance attached to it.
 */
export function recordFromCommittedMessage(session, event) {
  if (!session || typeof session.id !== 'string') return null
  if (!event || event.type !== 'assistant/message' || typeof event.seq !== 'number') return null

  const data = event.data
  const content = data?.message?.content
  if (!Array.isArray(content)) return null

  const blocks = []
  for (const block of content) {
    const normalized = normalizeBlock(block)
    if (normalized !== null && normalized !== undefined) blocks.push(normalized)
  }
  if (blocks.length === 0) return null

  const timestamp = Number.isFinite(event.time) ? event.time : Date.now()
  const interrupted = data?.interrupted === true
  return {
    version: RECORD_VERSION,
    id: `${session.id}:${event.seq}`,
    sessionId: session.id,
    seq: event.seq,
    turn: data?.turn,
    step: data?.step,
    createdAt: new Date(timestamp).toISOString(),
    interrupted,
    finishReason: interrupted ? 'aborted' : null,
    warnings: [],
    blocks,
  }
}
