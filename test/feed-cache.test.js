import assert from 'node:assert/strict'
import test from 'node:test'
import { SpeechFeedCache } from '../lib/feed-cache.js'

test('cache keeps recent records per session, bounded and newest last', () => {
  const cache = new SpeechFeedCache({ maxSessions: 3, maxRecordsPerSession: 2 })
  cache.seed([
    { sourceId: 'a:1', sessionId: 'a', text: 'one' },
    { sourceId: 'a:2', sessionId: 'a', text: 'two' },
    { sourceId: 'a:3', sessionId: 'a', text: 'three' },
    { sourceId: 'b:1', sessionId: 'b', text: 'bee' },
    { sourceId: 'c:1', sessionId: 'c', text: 'see' },
    { sourceId: 'invalid' },
  ])

  assert.deepEqual(cache.recordsFor('a', 8).map((record) => record.sourceId), ['a:2', 'a:3'])
  assert.equal(cache.feed('b', 8).records[0].text, 'bee')
  assert.deepEqual(cache.recordsFor('missing', 8), [])
  // Adding a fourth session evicts the least recently used one.
  cache.add({ sourceId: 'd:1', sessionId: 'd' })
  assert.equal(cache.size, 3)
  assert.deepEqual(cache.recordsFor('c', 8), [])

  const tiny = new SpeechFeedCache({ maxSessions: 2 })
  tiny.add({ sourceId: 'a:1', sessionId: 'a' })
  tiny.add({ sourceId: 'b:1', sessionId: 'b' })
  tiny.add({ sourceId: 'c:1', sessionId: 'c' })
  assert.deepEqual(tiny.recordsFor('a', 8), [])
  assert.equal(tiny.size, 2)
})

test('duplicate sourceId replaces rather than repeats, and limit is clamped', () => {
  const cache = new SpeechFeedCache({ maxRecordsPerSession: 5 })
  cache.add({ sourceId: 'a:1', sessionId: 'a', text: 'old' })
  cache.add({ sourceId: 'a:2', sessionId: 'a', text: 'two' })
  cache.add({ sourceId: 'a:1', sessionId: 'a', text: 'new' })
  assert.deepEqual(
    cache.recordsFor('a', 8).map((record) => [record.sourceId, record.text]),
    [['a:2', 'two'], ['a:1', 'new']],
  )
  assert.equal(cache.recordsFor('a', 1).length, 1)
  assert.equal(cache.recordsFor('a', 999).length, 2)
  assert.throws(() => cache.recordsFor(''), TypeError)
})
