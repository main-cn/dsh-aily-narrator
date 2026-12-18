import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { gzipSync } from 'node:zlib'

const DAY_MS = 24 * 60 * 60 * 1000
const DATA_FILES = ['narration.jsonl', 'reading-plan.jsonl', 'speech.jsonl']
const ARCHIVE_NAME = /^(?:narration|reading-plan|speech)-.+\.jsonl\.gz$/

export const DEFAULT_RETENTION = Object.freeze({
  archiveAfterDays: 7,
  deleteArchiveAfterDays: 180,
  maintenanceIntervalHours: 24,
})

/**
 * Resolve optional overrides from the plugin config. Setting either
 * `retention: false` or `archiveAfterDays: 0` turns automatic maintenance off.
 */
export function resolveRetentionConfig(config = {}) {
  if (config?.retention === false || config?.archiveAfterDays === 0 || config?.archiveAfterDays === false) {
    return { enabled: false }
  }

  const archiveAfterDays = Number(config?.archiveAfterDays ?? DEFAULT_RETENTION.archiveAfterDays)
  if (!Number.isFinite(archiveAfterDays) || archiveAfterDays <= 0) return { enabled: false }

  const requestedDeleteAfterDays = Number(
    config?.deleteArchiveAfterDays ?? DEFAULT_RETENTION.deleteArchiveAfterDays,
  )
  const deleteArchiveAfterDays =
    Number.isFinite(requestedDeleteAfterDays) && requestedDeleteAfterDays > 0
      ? Math.max(requestedDeleteAfterDays, archiveAfterDays)
      : Math.max(DEFAULT_RETENTION.deleteArchiveAfterDays, archiveAfterDays)

  const requestedIntervalHours = Number(
    config?.maintenanceIntervalHours ?? DEFAULT_RETENTION.maintenanceIntervalHours,
  )
  const maintenanceIntervalHours =
    Number.isFinite(requestedIntervalHours) && requestedIntervalHours > 0
      ? requestedIntervalHours
      : DEFAULT_RETENTION.maintenanceIntervalHours

  return {
    enabled: true,
    archiveAfterDays,
    deleteArchiveAfterDays,
    intervalMs: maintenanceIntervalHours * 60 * 60 * 1000,
  }
}

function writeTextAtomic(filePath, text) {
  const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(temporary, text, 'utf8')
  renameSync(temporary, filePath)
}

/**
 * Move old records from the active JSONL files into gzip archives and delete
 * whole archives that passed the retention deadline. All file work is sync so
 * a caller that has already flushed the sinks cannot interleave a new append.
 */
export function runRetention({
  outputDir,
  archiveAfterDays = DEFAULT_RETENTION.archiveAfterDays,
  deleteArchiveAfterDays = DEFAULT_RETENTION.deleteArchiveAfterDays,
  now = new Date(),
} = {}) {
  if (!outputDir) throw new TypeError('outputDir is required')
  if (!(archiveAfterDays > 0) || !(deleteArchiveAfterDays > 0)) {
    throw new TypeError('retention day values must be positive')
  }

  const nowMs = now.getTime()
  const archiveDir = path.join(outputDir, 'archive')
  const archiveCutoff = nowMs - archiveAfterDays * DAY_MS
  const candidates = []

  for (const fileName of DATA_FILES) {
    const filePath = path.join(outputDir, fileName)
    let text
    try {
      text = readFileSync(filePath, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') continue
      throw error
    }

    const oldLines = []
    const keepLines = []
    for (const line of text.split(/\r?\n/)) {
      if (line.length === 0) continue
      let record
      try {
        record = JSON.parse(line)
      } catch {
        // Never throw away a line we cannot understand.
        keepLines.push(line)
        continue
      }
      const timestamp = Date.parse(record?.createdAt ?? '')
      if (Number.isFinite(timestamp) && timestamp < archiveCutoff) oldLines.push(line)
      else keepLines.push(line)
    }

    if (oldLines.length > 0) candidates.push({ fileName, oldLines, keepLines })
  }

  let archivedRecords = 0
  let archivesCreated = 0
  if (candidates.length > 0) {
    mkdirSync(archiveDir, { recursive: true })
    const stamp = now.toISOString().replace(/[-:.]/g, '')
    for (const candidate of candidates) {
      const base = candidate.fileName.replace(/\.jsonl$/, '')
      const archivePath = path.join(
        archiveDir,
        `${base}-${stamp}-${randomUUID().slice(0, 8)}.jsonl.gz`,
      )
      const body = `${candidate.oldLines.join('\n')}\n`
      writeFileSync(archivePath, gzipSync(Buffer.from(body, 'utf8')), { flag: 'wx' })
      archivedRecords += candidate.oldLines.length
      archivesCreated += 1
    }

    for (const candidate of candidates) {
      const activeText =
        candidate.keepLines.length > 0 ? `${candidate.keepLines.join('\n')}\n` : ''
      writeTextAtomic(path.join(outputDir, candidate.fileName), activeText)
    }
  }

  let deletedArchives = 0
  if (existsSync(archiveDir)) {
    const deleteCutoff = nowMs - deleteArchiveAfterDays * DAY_MS
    for (const name of readdirSync(archiveDir)) {
      if (!ARCHIVE_NAME.test(name)) continue
      const archivePath = path.join(archiveDir, name)
      const stats = statSync(archivePath)
      if (!stats.isFile() || stats.mtimeMs >= deleteCutoff) continue
      unlinkSync(archivePath)
      deletedArchives += 1
    }
  }

  return { archivedRecords, archivesCreated, deletedArchives }
}
