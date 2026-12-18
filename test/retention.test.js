import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { gunzipSync } from 'node:zlib'
import {
  DEFAULT_RETENTION,
  resolveRetentionConfig,
  runRetention,
} from '../lib/retention.js'

const NOW = new Date('2026-12-18T12:00:00.000Z')
const OLD = '2026-12-01T00:00:00.000Z'
const RECENT = '2026-12-17T00:00:00.000Z'

test('moves old records to gzip archives and keeps recent or unreadable lines active', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'a11y-retention-'))
  try {
    const narration = [
      { id: 'n:old-1', createdAt: OLD },
      { id: 'n:old-2', createdAt: OLD },
      { id: 'n:recent', createdAt: RECENT },
      { id: 'n:no-date' },
    ]
    const plans = [
      { sourceId: 'n:old-1', createdAt: OLD },
      { sourceId: 'n:recent', createdAt: RECENT },
    ]
    const speeches = [{ sourceId: 'n:old-2', createdAt: OLD }]
    await writeFile(
      path.join(dir, 'narration.jsonl'),
      `${narration.map((record) => JSON.stringify(record)).join('\n')}\nnot-json\n`,
    )
    await writeFile(
      path.join(dir, 'reading-plan.jsonl'),
      `${plans.map((record) => JSON.stringify(record)).join('\n')}\n`,
    )
    await writeFile(
      path.join(dir, 'speech.jsonl'),
      `${speeches.map((record) => JSON.stringify(record)).join('\n')}\n`,
    )

    const result = runRetention({
      outputDir: dir,
      archiveAfterDays: 7,
      deleteArchiveAfterDays: 180,
      now: NOW,
    })
    assert.deepEqual(result, { archivedRecords: 4, archivesCreated: 3, deletedArchives: 0 })

    const activeNarration = (await readFile(path.join(dir, 'narration.jsonl'), 'utf8')).trim().split('\n')
    assert.equal(activeNarration.length, 3)
    assert.equal(activeNarration.includes('not-json'), true)
    assert.equal(activeNarration.some((line) => line.includes('n:old-')), false)
    assert.equal((await readFile(path.join(dir, 'reading-plan.jsonl'), 'utf8')).includes('n:old-1'), false)
    assert.equal(await readFile(path.join(dir, 'speech.jsonl'), 'utf8'), '')

    const archiveNames = await readdir(path.join(dir, 'archive'))
    assert.equal(archiveNames.length, 3)
    assert.ok(archiveNames.some((name) => name.startsWith('narration-')))
    assert.ok(archiveNames.some((name) => name.startsWith('reading-plan-')))
    assert.ok(archiveNames.some((name) => name.startsWith('speech-')))

    const narrationArchive = archiveNames.find((name) => name.startsWith('narration-'))
    const archivedText = gunzipSync(
      await readFile(path.join(dir, 'archive', narrationArchive)),
    ).toString('utf8')
    assert.match(archivedText, /n:old-1/)
    assert.match(archivedText, /n:old-2/)
    assert.doesNotMatch(archivedText, /n:recent/)

    const again = runRetention({
      outputDir: dir,
      archiveAfterDays: 7,
      deleteArchiveAfterDays: 180,
      now: NOW,
    })
    assert.deepEqual(again, { archivedRecords: 0, archivesCreated: 0, deletedArchives: 0 })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('deletes only expired archives owned by the narrator', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'a11y-retention-delete-'))
  try {
    const archiveDir = path.join(dir, 'archive')
    await mkdir(archiveDir, { recursive: true })
    const expired = path.join(archiveDir, 'narration-20200101T000000000Z-deadbeef.jsonl.gz')
    const unrelated = path.join(archiveDir, 'notes.jsonl.gz')
    await writeFile(expired, Buffer.from('placeholder'))
    await writeFile(unrelated, Buffer.from('keep'))
    const oldDate = new Date(NOW.getTime() - 200 * 24 * 60 * 60 * 1000)
    await utimes(expired, oldDate, oldDate)
    await utimes(unrelated, oldDate, oldDate)

    const result = runRetention({
      outputDir: dir,
      archiveAfterDays: 7,
      deleteArchiveAfterDays: 30,
      now: NOW,
    })
    assert.equal(result.deletedArchives, 1)
    await assert.rejects(stat(expired))
    assert.ok((await stat(unrelated)).isFile())
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('resolves retention defaults, disable switches, and deletion ordering', () => {
  assert.deepEqual(resolveRetentionConfig({}), {
    enabled: true,
    archiveAfterDays: DEFAULT_RETENTION.archiveAfterDays,
    deleteArchiveAfterDays: DEFAULT_RETENTION.deleteArchiveAfterDays,
    intervalMs: DEFAULT_RETENTION.maintenanceIntervalHours * 60 * 60 * 1000,
  })
  assert.equal(resolveRetentionConfig({ retention: false }).enabled, false)
  assert.equal(resolveRetentionConfig({ archiveAfterDays: 0 }).enabled, false)
  assert.equal(
    resolveRetentionConfig({ archiveAfterDays: 10, deleteArchiveAfterDays: 2 }).deleteArchiveAfterDays,
    10,
  )
})
