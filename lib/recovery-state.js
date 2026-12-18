import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/**
 * Small durable high-water mark: highest Session sequence number already
 * represented in narration.jsonl for each Session. It survives log retention
 * so a later backfill does not copy archived messages into the active log again.
 */
export function loadRecoveryState(filePath, warn = () => {}) {
  const result = new Map()
  try {
    if (!existsSync(filePath)) return result
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
    const entries = parsed?.lastSeqBySession
    if (!entries || typeof entries !== 'object') return result
    for (const [sessionId, seq] of Object.entries(entries)) {
      if (typeof sessionId === 'string' && Number.isSafeInteger(seq) && seq >= 0) {
        result.set(sessionId, seq)
      }
    }
  } catch (error) {
    warn(`could not read recovery state: ${error instanceof Error ? error.message : String(error)}`)
  }
  return result
}

export function saveRecoveryState(filePath, lastSeqBySession) {
  const entries = {}
  for (const [sessionId, seq] of lastSeqBySession) {
    if (typeof sessionId === 'string' && Number.isSafeInteger(seq) && seq >= 0) {
      entries[sessionId] = seq
    }
  }
  mkdirSync(path.dirname(filePath), { recursive: true })
  const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(
    temporary,
    JSON.stringify({ version: 1, lastSeqBySession: entries }),
    'utf8',
  )
  renameSync(temporary, filePath)
}
