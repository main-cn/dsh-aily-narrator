import { recordFromCommittedMessage } from './collector.js'

/**
 * Recover assistant messages that committed while this plugin was not running.
 * Only currently live Sessions are scanned; reads are batched and begin at the
 * recorded high-water mark so old messages are not copied again.
 */
export async function backfillFromLiveSessions({
  sessions,
  lastSeqBySession,
  processRecord,
  noteSeq = () => {},
  warn = () => {},
  batchSize = 500,
} = {}) {
  let recovered = 0
  let scanned = 0

  for (const session of sessions ?? []) {
    if (!session || typeof session.id !== 'string' || typeof session.readEvents !== 'function') {
      continue
    }
    const start = Math.max(0, (lastSeqBySession.get(session.id) ?? -1) + 1)
    const target = Number.isSafeInteger(session.seq) ? session.seq : start
    if (target <= start) continue

    try {
      for (let cursor = start; cursor < target; cursor += batchSize) {
        const end = Math.min(target, cursor + batchSize)
        const events = await session.readEvents(cursor, end)
        scanned += events.length
        for (const event of events) {
          if (!event || event.type !== 'assistant/message') continue
          const record = recordFromCommittedMessage(session, event)
          if (!record) continue
          processRecord(record)
          recovered += 1
        }
        const last = events[events.length - 1]
        if (last && typeof last.seq === 'number') noteSeq(session.id, last.seq)
      }
    } catch (error) {
      warn(
        `session backfill failed for ${session.id}: ` +
          `${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  return { scanned, recovered }
}

/**
 * Backfill known Sessions that are not currently loaded in memory by reading
 * the persistence backend directly. Unknown Sessions are intentionally skipped
 * so installing the plugin does not import the entire historical archive.
 */
export async function backfillFromPersistedSessions({
  sessionPersistence,
  lastSeqBySession,
  processRecord,
  noteSeq = () => {},
  warn = () => {},
  batchSize = 500,
} = {}) {
  let recovered = 0
  let scanned = 0
  let sessionsOpened = 0

  let snapshots
  try {
    snapshots = await sessionPersistence.list()
  } catch (error) {
    warn(`persisted-session listing failed: ${error instanceof Error ? error.message : String(error)}`)
    return { scanned, recovered, sessionsOpened }
  }

  for (const snapshot of snapshots ?? []) {
    const sessionId = snapshot?.header?.id ?? snapshot?.id
    if (typeof sessionId !== 'string' || !lastSeqBySession.has(sessionId)) continue
    const knownSeq = lastSeqBySession.get(sessionId) ?? -1
    if (Number.isSafeInteger(snapshot?.eventCount) && snapshot.eventCount <= knownSeq + 1) {
      continue
    }

    let handle
    try {
      handle = await sessionPersistence.open(sessionId, 'read')
      sessionsOpened += 1
      let cursor = knownSeq + 1

      while (true) {
        const result = await handle.read(cursor, batchSize)
        const events = Array.isArray(result?.events) ? result.events : []
        if (events.length === 0) break
        scanned += events.length

        for (const event of events) {
          if (!event || event.type !== 'assistant/message') continue
          const record = recordFromCommittedMessage({ id: sessionId }, event)
          if (!record) continue
          processRecord(record)
          recovered += 1
        }

        const last = events[events.length - 1]
        cursor = typeof last?.seq === 'number' ? last.seq + 1 : cursor + events.length
        if (typeof last?.seq === 'number') noteSeq(sessionId, last.seq)
        if (events.length < batchSize) break
      }
    } catch (error) {
      warn(
        `persisted-session backfill failed for ${sessionId}: ` +
          `${error instanceof Error ? error.message : String(error)}`,
      )
    } finally {
      if (handle) {
        try {
          await handle.close()
        } catch (error) {
          warn(
            `persisted-session close failed for ${sessionId}: ` +
              `${error instanceof Error ? error.message : String(error)}`,
          )
        }
      }
    }
  }

  return { scanned, recovered, sessionsOpened }
}
