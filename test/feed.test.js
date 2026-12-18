import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { readSpeechFeed } from '../lib/feed.js'

test('feed returns only the current session, newest records last, bounded by limit', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'a11y-feed-'))
  try {
    const speechPath = path.join(dir, 'speech.jsonl')
    const lines = [
      { sourceId: 'a:1', sessionId: 'a', seq: 1, text: 'one', segments: [] },
      { sourceId: 'b:2', sessionId: 'b', seq: 2, text: 'other', segments: [] },
      { sourceId: 'a:3', sessionId: 'a', seq: 3, text: 'three', segments: [] },
      { sourceId: 'a:4', sessionId: 'a', seq: 4, text: 'four', segments: [] },
    ]
    await writeFile(speechPath, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`)

    const feed = await readSpeechFeed({ speechPath, sessionId: 'a', limit: 2 })
    assert.equal(feed.sessionId, 'a')
    assert.deepEqual(feed.records.map((record) => record.sourceId), ['a:3', 'a:4'])
    assert.equal(JSON.stringify(feed).includes('other'), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
