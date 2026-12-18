import { readFile } from 'node:fs/promises'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { classifyRecord, PLAN_VERSION } from './classify.js'
import { JsonlSink } from './jsonl-sink.js'
import { renderSpeech } from './speech.js'

export async function readJsonl(filePath) {
  let text
  try {
    text = await readFile(filePath, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }

  const values = []
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      values.push(JSON.parse(line))
    } catch {
      // A partial trailing line is ignored here; the next backfill will retry it.
    }
  }
  return values
}

export function readJsonlSync(filePath) {
  let text
  try {
    text = readFileSync(filePath, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }

  const values = []
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      values.push(JSON.parse(line))
    } catch {
      // Ignore a partial trailing line; a later load will retry it.
    }
  }
  return values
}

/**
 * Add plans for records that do not have one yet. Running this repeatedly is
 * safe because plans are keyed by the committed record id.
 */
export async function backfillReadingPlans({
  narrationPath,
  planPath,
  warn = () => {},
} = {}) {
  if (!narrationPath || !planPath) throw new TypeError('narrationPath and planPath are required')

  const records = await readJsonl(narrationPath)
  const existingPlans = await readJsonl(planPath)
  const seen = new Set(
    existingPlans.map((plan) => plan?.sourceId).filter((sourceId) => typeof sourceId === 'string'),
  )
  const sink = new JsonlSink({
    outputDir: path.dirname(planPath),
    fileName: path.basename(planPath),
    warn,
  })

  let added = 0
  for (const record of records) {
    if (!record || typeof record.id !== 'string' || seen.has(record.id)) continue
    seen.add(record.id)
    sink.enqueue(classifyRecord(record))
    added += 1
  }
  await sink.flush()

  return { added, totalRecords: records.length, totalPlans: seen.size }
}

/**
 * Synchronous counterpart used by the Host plugin during activation. The
 * caller supplies a plan enqueue function so backfilled and live plans share
 * the same serial sink and there is no startup race with new records.
 */
export function backfillReadingPlansSync({
  narrationPath,
  planPath,
  enqueuePlan,
  records: providedRecords,
  plans: providedPlans,
  warn = () => {},
} = {}) {
  if (typeof enqueuePlan !== 'function') throw new TypeError('enqueuePlan must be a function')

  const records = providedRecords ?? readJsonlSync(narrationPath)
  const existingPlans = providedPlans ?? readJsonlSync(planPath)
  const seen = new Set(
    existingPlans.map((plan) => plan?.sourceId).filter((sourceId) => typeof sourceId === 'string'),
  )

  let added = 0
  for (const record of records) {
    if (!record || typeof record.id !== 'string' || seen.has(record.id)) continue
    seen.add(record.id)
    try {
      enqueuePlan(classifyRecord(record))
      added += 1
    } catch (error) {
      warn(`could not queue a reading plan: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  return { added, totalRecords: records.length, totalPlans: seen.size }
}

/**
 * Build speech logs for saved records that do not have one yet. This reads the
 * immutable narration log and classifies it again, so it also works when a
 * reading plan was created before plan metadata fields were added.
 */
export function backfillSpeechFromRecordsSync({
  narrationPath,
  speechPath,
  enqueueSpeech,
  records: providedRecords,
  speeches: providedSpeeches,
  warn = () => {},
} = {}) {
  if (typeof enqueueSpeech !== 'function') throw new TypeError('enqueueSpeech must be a function')

  const records = providedRecords ?? readJsonlSync(narrationPath)
  const existing = providedSpeeches ?? readJsonlSync(speechPath)
  const seen = new Set(
    existing.map((speech) => speech?.sourceId).filter((sourceId) => typeof sourceId === 'string'),
  )

  let added = 0
  for (const record of records) {
    if (!record || typeof record.id !== 'string' || seen.has(record.id)) continue
    try {
      const speech = renderSpeech(classifyRecord(record))
      if (!speech) continue
      seen.add(record.id)
      enqueueSpeech(speech)
      added += 1
    } catch (error) {
      warn(`could not queue a speech record: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  return { added, totalRecords: records.length, totalSpeeches: seen.size }
}

function writeJsonlAtomic(filePath, records) {
  mkdirSync(path.dirname(filePath), { recursive: true })
  const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(
    temporary,
    records.map((record) => `${JSON.stringify(record)}\n`).join(''),
    'utf8',
  )
  renameSync(temporary, filePath)
}

/**
 * When the classifier/schema changes, derived logs must not keep old actions.
 * Rebuild them from the immutable narration log before live listeners attach.
 */
export function rebuildDerivedLogsIfOutdated({
  narrationPath,
  planPath,
  speechPath,
  records: providedRecords,
  plans: providedPlans,
  speeches: providedSpeeches,
} = {}) {
  const records = (providedRecords ?? readJsonlSync(narrationPath)).filter(
    (record) => record && typeof record === 'object' && typeof record.id === 'string',
  )
  const plans = providedPlans ?? readJsonlSync(planPath)
  const upToDate =
    plans.length === records.length &&
    plans.every(
      (plan, index) => plan?.sourceId === records[index].id && plan?.version === PLAN_VERSION,
    )

  if (upToDate) {
    return {
      rebuilt: false,
      plans: plans.length,
      speeches: (providedSpeeches ?? readJsonlSync(speechPath)).length,
    }
  }

  const nextPlans = []
  const nextSpeeches = []
  for (const record of records) {
    const plan = classifyRecord(record)
    nextPlans.push(plan)
    const speech = renderSpeech(plan)
    if (speech) nextSpeeches.push(speech)
  }

  writeJsonlAtomic(planPath, nextPlans)
  writeJsonlAtomic(speechPath, nextSpeeches)
  return { rebuilt: true, plans: nextPlans.length, speeches: nextSpeeches.length }
}
