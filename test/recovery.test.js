import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { loadRecoveryState, saveRecoveryState } from '../lib/recovery-state.js'
import {
  backfillFromLiveSessions,
  backfillFromPersistedSessions,
} from '../lib/session-backfill.js'

const message = (seq, text) => ({
  type: 'assistant/message',
  seq,
  time: 1766059200000 + seq,
  data: {
    turn: 1,
    step: seq,
    message: { content: [{ type: 'text', text }] },
  },
})

test('recovery state round-trips high-water marks and ignores malformed JSON', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'a11y-recovery-state-'))
  try {
    const file = path.join(dir, 'recovery-state.json')
    saveRecoveryState(file, new Map([['a', 4], ['b', 7]]))
    assert.deepEqual(Object.fromEntries(loadRecoveryState(file)), { a: 4, b: 7 })
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(parsed.version, 1)

    await writeFile(file, '{broken')
    const warnings = []
    assert.equal(loadRecoveryState(file, (warning) => warnings.push(warning)).size, 0)
    assert.equal(warnings.length, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('backfill reads only the range after the high-water mark and recovers assistant messages', async () => {
  const events = [
    { type: 'turn/start', seq: 0, data: {} },
    message(1, 'one'),
    { type: 'tool/call', seq: 2, data: {} },
    message(3, 'three'),
  ]
  const reads = []
  const session = {
    id: 'session-recover',
    seq: 4,
    async readEvents(from, to) {
      reads.push([from, to])
      return events.filter((event) => event.seq >= from && event.seq < to)
    },
  }

  const lastSeq = new Map([['session-recover', 1]])
  const processed = []
  const result = await backfillFromLiveSessions({
    sessions: [session],
    lastSeqBySession: lastSeq,
    processRecord: (record) => {
      processed.push(record)
      lastSeq.set(record.sessionId, record.seq)
    },
    batchSize: 2,
  })

  assert.deepEqual(result, { scanned: 2, recovered: 1 })
  assert.deepEqual(reads, [[2, 4]])
  assert.equal(processed.length, 1)
  assert.equal(processed[0].id, 'session-recover:3')
  assert.equal(processed[0].blocks[0].text, 'three')

  const second = await backfillFromLiveSessions({
    sessions: [session],
    lastSeqBySession: lastSeq,
    processRecord: () => {},
  })
  assert.deepEqual(second, { scanned: 0, recovered: 0 })
})

test('backfill reads large sessions in bounded batches and reports a read error', async () => {
  const events = Array.from({ length: 5 }, (_, seq) => message(seq, `line ${seq}`))
  const ranges = []
  const session = {
    id: 'batch',
    seq: 5,
    async readEvents(from, to) {
      ranges.push([from, to])
      return events.filter((event) => event.seq >= from && event.seq < to)
    },
  }
  const records = []
  const result = await backfillFromLiveSessions({
    sessions: [session],
    lastSeqBySession: new Map(),
    processRecord: (record) => records.push(record),
    batchSize: 2,
  })
  assert.deepEqual(result, { scanned: 5, recovered: 5 })
  assert.deepEqual(ranges, [[0, 2], [2, 4], [4, 5]])
  assert.equal(records.length, 5)

  const warnings = []
  const broken = {
    id: 'broken',
    seq: 3,
    async readEvents() {
      throw new Error('storage offline')
    },
  }
  const failed = await backfillFromLiveSessions({
    sessions: [broken],
    lastSeqBySession: new Map(),
    processRecord: () => {},
    warn: (warning) => warnings.push(warning),
  })
  assert.deepEqual(failed, { scanned: 0, recovered: 0 })
  assert.match(warnings[0], /storage offline/)
})

test('persisted-session backfill only opens known sessions and skips unchanged snapshots', async () => {
  const events = [
    { type: 'turn/start', seq: 0, data: {} },
    message(1, 'one'),
    { type: 'tool/call', seq: 2, data: {} },
    message(3, 'three'),
  ]
  const opened = []
  const closed = []
  let reads = 0
  const persistence = {
    async list() {
      return [
        { header: { id: 'known' }, eventCount: 4 },
        { header: { id: 'already-caught-up' }, eventCount: 2 },
        { header: { id: 'never-seen-before' }, eventCount: 10 },
      ]
    },
    async open(id, access) {
      assert.equal(access, 'read')
      opened.push(id)
      return {
        id,
        async read(offset, length) {
          reads += 1
          return { events: events.filter((event) => event.seq >= offset && event.seq < offset + length) }
        },
        async close() {
          closed.push(id)
        },
      }
    },
  }

  const lastSeq = new Map([
    ['known', 1],
    ['already-caught-up', 1],
  ])
  const processed = []
  const advanced = []
  const result = await backfillFromPersistedSessions({
    sessionPersistence: persistence,
    lastSeqBySession: lastSeq,
    processRecord: (record) => processed.push(record),
    noteSeq: (id, seq) => advanced.push([id, seq]),
    batchSize: 2,
  })

  assert.deepEqual(opened, ['known'])
  assert.deepEqual(closed, ['known'])
  assert.deepEqual(result, { scanned: 2, recovered: 1, sessionsOpened: 1 })
  assert.equal(reads, 2)
  assert.equal(processed[0].id, 'known:3')
  assert.deepEqual(advanced, [['known', 3]])
})

test('persisted-session backfill reports a list failure without throwing', async () => {
  const warnings = []
  const result = await backfillFromPersistedSessions({
    sessionPersistence: {
      async list() {
        throw new Error('index missing')
      },
    },
    lastSeqBySession: new Map([['known', 1]]),
    processRecord: () => {},
    warn: (warning) => warnings.push(warning),
  })
  assert.deepEqual(result, { scanned: 0, recovered: 0, sessionsOpened: 0 })
  assert.match(warnings[0], /index missing/)
})
