import { readJsonl } from './backfill.js'
import { boundedFeedLimit } from './feed-cache.js'

/**
 * Find the latest readable speech records for one Session. Only this Session's
 * already-generated speech logs are returned; no raw source records are sent.
 */
export async function readSpeechFeed({ speechPath, sessionId, limit = 8 } = {}) {
  if (typeof sessionId !== 'string' || sessionId.length === 0) {
    throw new TypeError('sessionId is required')
  }
  const boundedLimit = boundedFeedLimit(limit)
  const all = await readJsonl(speechPath)
  const records = all
    .filter((record) => record?.sessionId === sessionId && typeof record.sourceId === 'string')
    .slice(-boundedLimit)

  return { version: 1, sessionId, records }
}
