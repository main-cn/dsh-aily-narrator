import path from 'node:path'
import { AssistantStreamCollector, recordFromCommittedMessage } from './lib/collector.js'
import {
  backfillReadingPlansSync,
  backfillSpeechFromRecordsSync,
  readJsonlSync,
  rebuildDerivedLogsIfOutdated,
} from './lib/backfill.js'
import { classifyRecord } from './lib/classify.js'
import { SpeechFeedCache } from './lib/feed-cache.js'
import { JsonlSink } from './lib/jsonl-sink.js'
import { resolveRetentionConfig, runRetention } from './lib/retention.js'
import { loadRecoveryState, saveRecoveryState } from './lib/recovery-state.js'
import {
  backfillFromLiveSessions,
  backfillFromPersistedSessions,
} from './lib/session-backfill.js'
import { renderSpeech } from './lib/speech.js'

const PREFIX = '[a11y-narrator]'

/**
 * Host half: collect committed assistant messages, derive plans and speech
 * records, expose a session-scoped feed, and maintain compressed old logs.
 */
export function apply(ctx, config = {}) {
  const warn = (message) => console.warn(PREFIX, message)
  const sink = new JsonlSink({ outputDir: config?.outputDir, warn })
  const planSink = new JsonlSink({
    outputDir: config?.outputDir,
    fileName: 'reading-plan.jsonl',
    warn,
  })
  const speechSink = new JsonlSink({
    outputDir: config?.outputDir,
    fileName: 'speech.jsonl',
    warn,
  })
  const feedCache = new SpeechFeedCache()
  const recoveryStatePath = path.join(sink.dir, 'recovery-state.json')
  const lastSeqBySession = loadRecoveryState(recoveryStatePath, warn)
  const persistRecoveryState = () => {
    try {
      saveRecoveryState(recoveryStatePath, lastSeqBySession)
    } catch (error) {
      warn(`recovery state write failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const noteSeq = (sessionId, seq) => {
    if (
      typeof sessionId === 'string' &&
      Number.isSafeInteger(seq) &&
      seq >= 0 &&
      seq > (lastSeqBySession.get(sessionId) ?? -1)
    ) {
      lastSeqBySession.set(sessionId, seq)
      persistRecoveryState()
    }
  }
  const recentRecordIds = new Set()
  let disposed = false
  const rememberRecordId = (id) => {
    recentRecordIds.add(id)
    if (recentRecordIds.size > 5000) {
      recentRecordIds.delete(recentRecordIds.values().next().value)
    }
  }
  const processRecord = (record) => {
    if (!record || typeof record.id !== 'string' || recentRecordIds.has(record.id)) return
    rememberRecordId(record.id)
    noteSeq(record.sessionId, record.seq)

    const plan = classifyRecord(record)
    void sink.enqueue(record)
    void planSink.enqueue(plan)
    const speech = renderSpeech(plan)
    if (speech) {
      feedCache.add(speech)
      void speechSink.enqueue(speech)
    }
  }
  const collector = new AssistantStreamCollector({
    warn,
    onRecord: processRecord,
  })

  // Read each active log once at startup. Rebuild/backfill functions below
  // reuse these arrays instead of re-reading and re-parsing the same files.
  let startupRecords = null
  let startupPlans = null
  let startupSpeeches = null
  try {
    startupRecords = readJsonlSync(sink.filePath)
    startupPlans = readJsonlSync(planSink.filePath)
    startupSpeeches = readJsonlSync(speechSink.filePath)
  } catch (error) {
    warn(`startup log read failed: ${error instanceof Error ? error.message : String(error)}`)
  }

  // A classifier/schema upgrade invalidates existing derived logs. Rebuild
  // them from the immutable raw log before registering the live listener.
  try {
    const rebuild = rebuildDerivedLogsIfOutdated({
      narrationPath: sink.filePath,
      planPath: planSink.filePath,
      speechPath: speechSink.filePath,
      ...(startupRecords
        ? { records: startupRecords, plans: startupPlans, speeches: startupSpeeches }
        : {}),
    })
    if (rebuild.rebuilt) {
      startupPlans = readJsonlSync(planSink.filePath)
      startupSpeeches = readJsonlSync(speechSink.filePath)
    }
  } catch (error) {
    warn(`derived-log rebuild failed: ${error instanceof Error ? error.message : String(error)}`)
  }
  try {
    feedCache.seed(startupSpeeches ?? readJsonlSync(speechSink.filePath))
  } catch (error) {
    warn(`speech feed cache seed failed: ${error instanceof Error ? error.message : String(error)}`)
  }
  try {
    for (const record of startupRecords ?? readJsonlSync(sink.filePath)) {
      if (typeof record?.id === 'string') rememberRecordId(record.id)
      if (
        typeof record?.sessionId === 'string' &&
        Number.isSafeInteger(record.seq) &&
        record.seq > (lastSeqBySession.get(record.sessionId) ?? -1)
      ) {
        lastSeqBySession.set(record.sessionId, record.seq)
      }
    }
    persistRecoveryState()
  } catch (error) {
    warn(`recent-record seed failed: ${error instanceof Error ? error.message : String(error)}`)
  }

  // Fill in plans for records saved before this feature existed. This runs
  // before the live listener is registered, so it cannot race a new record.
  try {
    backfillReadingPlansSync({
      narrationPath: sink.filePath,
      planPath: planSink.filePath,
      ...(startupRecords ? { records: startupRecords, plans: startupPlans } : {}),
      enqueuePlan: (plan) => {
        void planSink.enqueue(plan)
      },
      warn,
    })
  } catch (error) {
    warn(`reading-plan backfill failed: ${error instanceof Error ? error.message : String(error)}`)
  }
  try {
    backfillSpeechFromRecordsSync({
      narrationPath: sink.filePath,
      speechPath: speechSink.filePath,
      ...(startupRecords ? { records: startupRecords, speeches: startupSpeeches } : {}),
      enqueueSpeech: (speech) => {
        feedCache.add(speech)
        void speechSink.enqueue(speech)
      },
      warn,
    })
  } catch (error) {
    warn(`speech backfill failed: ${error instanceof Error ? error.message : String(error)}`)
  }

  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    try {
      collector.accept(agent, frame)
    } catch (error) {
      warn(`stream handling failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  })

  // Durable fallback: a plugin reload can leave an Agent stream already in
  // flight, so the transient start/chunk frames may have been missed. The
  // committed Session event still arrives, and is deduplicated with the
  // normal stream path by the record's session:seq id.
  ctx.on('session/event', (session, event) => {
    if (!event || event.type !== 'assistant/message') return
    const record = recordFromCommittedMessage(session, event)
    if (!record) return
    queueMicrotask(() => {
      if (disposed) return
      try {
        processRecord(record)
      } catch (error) {
        warn(`durable-event handling failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    })
  })

  ctx.on('agent/disposed', ({ agent }) => {
    collector.forget(agent)
  })

  // Recover committed messages the plugin missed while it was not loaded.
  // Only live Sessions are available without touching the persistence backend.
  ctx.inject(['sessions'], (sessionCtx) => {
    void backfillFromLiveSessions({
      sessions: sessionCtx.sessions.list(),
      lastSeqBySession,
      processRecord,
      noteSeq,
      warn,
    }).catch((error) => {
      warn(`session backfill failed: ${error instanceof Error ? error.message : String(error)}`)
    })
  })

  ctx.inject(['sessionPersistence'], (persistCtx) => {
    void backfillFromPersistedSessions({
      sessionPersistence: persistCtx.sessionPersistence,
      lastSeqBySession,
      processRecord,
      noteSeq,
      warn,
    }).catch((error) => {
      warn(`persisted-session backfill failed: ${error instanceof Error ? error.message : String(error)}`)
    })
  })

  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(
      () =>
        webCtx.webServer.register({
          kind: 'exact',
          path: '/a11y-narrator/feed',
          auth: 'required',
          resource: async (request) => {
            const url = new URL(request.url)
            const sessionId = url.searchParams.get('sessionId') ?? ''
            if (sessionId.length === 0) {
              return new Response(JSON.stringify({ error: 'invalid-session' }), {
                status: 400,
                headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
              })
            }

            const limit = Number(url.searchParams.get('limit') ?? 8)
            try {
              const feed = feedCache.feed(sessionId, limit)
              return new Response(JSON.stringify(feed), {
                status: 200,
                headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
              })
            } catch (error) {
              warn(`speech feed failed: ${error instanceof Error ? error.message : String(error)}`)
              return new Response(JSON.stringify({ error: 'feed-failed' }), {
                status: 500,
                headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
              })
            }
          },
        }),
      'a11y-narrator: speech feed',
    )
  })

  const retention = resolveRetentionConfig(config)
  if (retention.enabled) {
    let stopped = false
    let running = false
    const maintain = async () => {
      if (running || stopped) return
      running = true
      try {
        await Promise.all([sink.flush(), planSink.flush(), speechSink.flush()])
        if (stopped) return
        const result = runRetention({
          outputDir: sink.dir,
          archiveAfterDays: retention.archiveAfterDays,
          deleteArchiveAfterDays: retention.deleteArchiveAfterDays,
        })
        if (result.archivedRecords > 0) {
          try {
            feedCache.seed(readJsonlSync(speechSink.filePath))
          } catch (error) {
            warn(`speech feed cache refresh failed: ${error instanceof Error ? error.message : String(error)}`)
          }
        }
        if (result.archivedRecords > 0 || result.deletedArchives > 0) {
          console.info(
            `${PREFIX} retention: archived ${result.archivedRecords} records, ` +
              `deleted ${result.deletedArchives} archives`,
          )
        }
      } catch (error) {
        warn(`retention failed: ${error instanceof Error ? error.message : String(error)}`)
      } finally {
        running = false
      }
    }

    const timer = setInterval(() => {
      void maintain()
    }, retention.intervalMs)
    timer.unref?.()
    ctx.effect(
      () => () => {
        stopped = true
        clearInterval(timer)
      },
      'a11y-narrator: retention',
    )
    void maintain()
  }

  ctx.effect(
    () => () => {
      disposed = true
      return Promise.all([sink.flush(), planSink.flush(), speechSink.flush()])
    },
    'a11y-narrator-flush',
  )
}
