export function boundedFeedLimit(limit) {
  return Math.max(1, Math.min(20, Number.isFinite(limit) ? Math.trunc(limit) : 8))
}

/**
 * Small in-memory index of recent speech records per Session. The route reads
 * this instead of parsing the whole JSONL file on every four-second poll.
 */
export class SpeechFeedCache {
  #sessions = new Map()
  #maxSessions
  #maxRecordsPerSession

  constructor({ maxSessions = 100, maxRecordsPerSession = 50 } = {}) {
    this.#maxSessions = Math.max(1, maxSessions)
    this.#maxRecordsPerSession = Math.max(1, maxRecordsPerSession)
  }

  get size() {
    return this.#sessions.size
  }

  seed(records) {
    this.#sessions.clear()
    if (!Array.isArray(records)) return
    for (const record of records) this.add(record)
  }

  add(record) {
    if (
      !record ||
      typeof record !== 'object' ||
      typeof record.sourceId !== 'string' ||
      typeof record.sessionId !== 'string' ||
      record.sessionId.length === 0
    ) {
      return
    }

    const sessionId = record.sessionId
    let records = this.#sessions.get(sessionId)
    this.#sessions.delete(sessionId)
    if (!records) records = []

    const duplicate = records.findIndex((item) => item?.sourceId === record.sourceId)
    if (duplicate >= 0) records.splice(duplicate, 1)
    records.push(record)
    if (records.length > this.#maxRecordsPerSession) {
      records.splice(0, records.length - this.#maxRecordsPerSession)
    }
    this.#sessions.set(sessionId, records)

    while (this.#sessions.size > this.#maxSessions) {
      const oldest = this.#sessions.keys().next().value
      this.#sessions.delete(oldest)
    }
  }

  recordsFor(sessionId, limit = 8) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      throw new TypeError('sessionId is required')
    }
    const records = this.#sessions.get(sessionId)
    if (!records) return []

    // Refresh recency for this Session.
    this.#sessions.delete(sessionId)
    this.#sessions.set(sessionId, records)
    return records.slice(-boundedFeedLimit(limit))
  }

  feed(sessionId, limit = 8) {
    return { version: 1, sessionId, records: this.recordsFor(sessionId, limit) }
  }
}
