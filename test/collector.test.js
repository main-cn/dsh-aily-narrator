import assert from 'node:assert/strict'
import test from 'node:test'
import {
  AssistantStreamCollector,
  normalizeBlock,
  recordFromCommittedMessage,
} from '../lib/collector.js'
import { hasUnclosedCodeFence } from '../lib/content.js'

const AGENT_A = { id: 'session-a' }
const AGENT_B = { id: 'session-b' }
const NOW = new Date('2026-12-18T12:00:00.000Z')

function makeCollector() {
  const records = []
  const warnings = []
  const collector = new AssistantStreamCollector({
    onRecord: (record) => records.push(record),
    warn: (message) => warnings.push(message),
    now: () => NOW,
  })
  return { collector, records, warnings }
}

function start(attemptId = 'a1') {
  return { type: 'start', attemptId, revision: 1, turn: 2, step: 3 }
}

let frameIndex
function chunk(attemptId, chunkValue, index = frameIndex++) {
  return { type: 'chunk', attemptId, revision: index + 1, index, time: 0, chunk: chunkValue }
}

function end(attemptId, index, outcome) {
  return { type: 'end', attemptId, revision: index + 1, index, outcome }
}

function blockStart(index, blockType = 'text') {
  return { type: 'block-start', index, blockType }
}

function blockEnd(index, block) {
  return { type: 'block-end', index, block }
}

function committedMessage(seq) {
  return { kind: 'committed', eventType: 'assistant/message', seq }
}

function feedMessage(recorder, agent, { attemptId = 'a1', seq = 7, text = 'Hello', interrupted = false } = {}) {
  frameIndex = 0
  const { collector } = recorder
  collector.accept(agent, start(attemptId))
  collector.accept(agent, chunk(attemptId, blockStart(0)))
  collector.accept(agent, chunk(attemptId, { type: 'text-delta', index: 0, text }))
  collector.accept(agent, chunk(attemptId, blockEnd(0, { type: 'text', text })))
  collector.accept(agent, chunk(attemptId, { type: 'finish', reason: { kind: interrupted ? 'aborted' : 'stop' } }))
  return collector.accept(agent, end(attemptId, frameIndex, committedMessage(seq)))
}

test('emits one clean record for a committed assistant message', () => {
  const recorder = makeCollector()
  const record = feedMessage(recorder, AGENT_A)

  assert.equal(recorder.records.length, 1)
  assert.deepEqual(record, {
    version: 1,
    id: 'session-a:7',
    sessionId: 'session-a',
    seq: 7,
    turn: 2,
    step: 3,
    createdAt: NOW.toISOString(),
    interrupted: false,
    finishReason: 'stop',
    warnings: [],
    blocks: [{ type: 'text', text: 'Hello' }],
  })
})

test('does not emit abandoned or failed attempts', () => {
  const a = makeCollector()
  a.collector.accept(AGENT_A, start())
  a.collector.accept(AGENT_A, chunk('a1', blockEnd(0, { type: 'text', text: 'draft' })))
  a.collector.accept(AGENT_A, end('a1', frameIndex, { kind: 'abandoned' }))
  assert.equal(a.records.length, 0)

  const b = makeCollector()
  b.collector.accept(AGENT_A, start())
  b.collector.accept(AGENT_A, chunk('a1', blockEnd(0, { type: 'text', text: 'failed' })))
  b.collector.accept(
    AGENT_A,
    end('a1', frameIndex, { kind: 'committed', eventType: 'assistant/attempt', seq: 9 }),
  )
  assert.equal(b.records.length, 0)
})

test('uses block-end snapshots and tolerates a missing delta', () => {
  const recorder = makeCollector()
  frameIndex = 0
  recorder.collector.accept(AGENT_A, start())
  recorder.collector.accept(AGENT_A, chunk('a1', blockEnd(0, { type: 'text', text: 'complete' })))
  recorder.collector.accept(AGENT_A, chunk('a1', { type: 'finish', reason: { kind: 'stop' } }))
  recorder.collector.accept(AGENT_A, end('a1', frameIndex, committedMessage(11)))

  assert.equal(recorder.records.at(-1).blocks[0].text, 'complete')
  assert.deepEqual(recorder.records.at(-1).warnings, [])
  assert.deepEqual(recorder.warnings, [])
})

test('skips a duplicate frame by its per-attempt index', () => {
  const recorder = makeCollector()
  frameIndex = 0
  const { collector } = recorder
  collector.accept(AGENT_A, start())
  const first = chunk('a1', blockStart(0))
  collector.accept(AGENT_A, first)
  collector.accept(AGENT_A, first)
  collector.accept(AGENT_A, chunk('a1', blockEnd(0, { type: 'text', text: 'one copy' })))
  collector.accept(AGENT_A, end('a1', frameIndex, committedMessage(3)))

  assert.equal(recorder.records.length, 1)
  assert.deepEqual(recorder.records[0].blocks, [{ type: 'text', text: 'one copy' }])
  assert.ok(recorder.records[0].warnings.includes('duplicate-frame'))
})

test('keeps two real text blocks with identical content', () => {
  const recorder = makeCollector()
  frameIndex = 0
  const { collector } = recorder
  collector.accept(AGENT_A, start())
  for (const index of [0, 1]) {
    collector.accept(AGENT_A, chunk('a1', blockEnd(index, { type: 'text', text: '\n' })))
  }
  collector.accept(AGENT_A, end('a1', frameIndex, committedMessage(4)))

  assert.equal(recorder.records[0].blocks.length, 2)
  assert.deepEqual(recorder.records[0].blocks, [
    { type: 'text', text: '\n' },
    { type: 'text', text: '\n' },
  ])
})

test('keeps concurrent attempts and agents isolated', () => {
  const recorder = makeCollector()
  frameIndex = 0
  const { collector } = recorder
  collector.accept(AGENT_A, start('a1'))
  collector.accept(AGENT_B, start('a1'))
  collector.accept(AGENT_A, chunk('a1', blockEnd(0, { type: 'text', text: 'from A' })))
  collector.accept(AGENT_B, chunk('a1', blockEnd(0, { type: 'text', text: 'from B' })))
  collector.accept(AGENT_A, end('a1', frameIndex, committedMessage(1)))
  collector.accept(AGENT_B, end('a1', frameIndex + 1, committedMessage(2)))

  assert.deepEqual(recorder.records.map((record) => record.blocks[0].text), ['from A', 'from B'])
  assert.deepEqual(recorder.records.map((record) => record.id), ['session-a:1', 'session-b:2'])
})

test('marks an interrupted committed message and drops reasoning', () => {
  const recorder = makeCollector()
  frameIndex = 0
  const { collector } = recorder
  collector.accept(AGENT_A, start())
  collector.accept(AGENT_A, chunk('a1', blockEnd(0, { type: 'reasoning', text: 'private' })))
  collector.accept(AGENT_A, chunk('a1', blockEnd(1, { type: 'text', text: 'partial' })))
  collector.accept(AGENT_A, chunk('a1', { type: 'finish', reason: { kind: 'aborted' } }))
  collector.accept(AGENT_A, end('a1', frameIndex, committedMessage(5)))

  const record = recorder.records[0]
  assert.equal(record.interrupted, true)
  assert.equal(record.finishReason, 'aborted')
  assert.deepEqual(record.blocks, [{ type: 'text', text: 'partial' }])
})

test('does not retain tool arguments', () => {
  const recorder = makeCollector()
  frameIndex = 0
  const { collector } = recorder
  collector.accept(AGENT_A, start())
  collector.accept(
    AGENT_A,
    chunk('a1', blockEnd(0, {
      type: 'tool-call',
      id: 'call-1',
      name: 'read_file',
      arguments: '{"path":"secret.txt"}',
    })),
  )
  collector.accept(AGENT_A, end('a1', frameIndex, committedMessage(6)))

  assert.deepEqual(recorder.records[0].blocks, [
    { type: 'tool-call', id: 'call-1', name: 'read_file' },
  ])
  assert.ok(!JSON.stringify(recorder.records[0]).includes('secret.txt'))
  assert.equal(normalizeBlock({ type: 'reasoning', text: 'x' }), null)
})

test('warning-only states: frame gaps, missing blocks, and unclosed fences', () => {
  const recorder = makeCollector()
  frameIndex = 0
  const { collector } = recorder
  collector.accept(AGENT_A, start())
  // Frame 0 (block-start) is dropped on purpose: the next frame is a gap.
  frameIndex = 1
  collector.accept(AGENT_A, chunk('a1', blockEnd(0, { type: 'text', text: '```js\nx=1\n' })))
  // Block 1 starts here, but its block-end never arrives.
  collector.accept(AGENT_A, chunk('a1', blockStart(1)))
  collector.accept(AGENT_A, chunk('a1', { type: 'finish', reason: { kind: 'stop' } }))
  collector.accept(AGENT_A, end('a1', frameIndex, committedMessage(8)))

  const record = recorder.records.at(-1)
  assert.ok(record.warnings.includes('frame-gap'))
  assert.ok(record.warnings.includes('missing-block:1'))
  assert.ok(record.warnings.includes('unclosed-code-fence'))
  assert.equal(record.blocks[0].text, '```js\nx=1\n')
})

test('ignores streams whose start was missed and can forget an agent', () => {
  const recorder = makeCollector()
  frameIndex = 0
  const orphanEnd = end('missing', 1, committedMessage(99))
  assert.equal(recorder.collector.accept(AGENT_A, orphanEnd), null)

  const record = feedMessage(recorder, AGENT_A)
  assert.ok(record)
  recorder.collector.forget(AGENT_A)
  assert.equal(recorder.records.length, 1)
})

test('fence scanner handles closed, tildes, and backticks in info strings', () => {
  assert.equal(hasUnclosedCodeFence('```js\n```'), false)
  assert.equal(hasUnclosedCodeFence('~~~~\nx\n~~~~'), false)
  assert.equal(hasUnclosedCodeFence('```js\nx'), true)
  assert.equal(hasUnclosedCodeFence('```inline```'), false)
  assert.equal(hasUnclosedCodeFence('text only'), false)
})

test('builds a record from a durable assistant/message event', () => {
  const record = recordFromCommittedMessage(
    { id: 'session-durable' },
    {
      type: 'assistant/message',
      seq: 44,
      time: Date.parse('2026-12-18T12:00:00.000Z'),
      data: {
        turn: 2,
        step: 3,
        interrupted: true,
        message: {
          content: [
            { type: 'reasoning', text: 'private' },
            { type: 'text', text: 'saved text' },
            { type: 'tool-call', id: 'c1', name: 'pwsh', arguments: 'secret' },
          ],
        },
      },
    },
  )
  assert.equal(record.id, 'session-durable:44')
  assert.equal(record.createdAt, '2026-12-18T12:00:00.000Z')
  assert.equal(record.interrupted, true)
  assert.equal(record.finishReason, 'aborted')
  assert.deepEqual(record.blocks, [
    { type: 'text', text: 'saved text' },
    { type: 'tool-call', id: 'c1', name: 'pwsh' },
  ])
  assert.equal(JSON.stringify(record).includes('secret'), false)
  assert.equal(recordFromCommittedMessage({ id: 's' }, { type: 'user/message', seq: 1 }), null)
})
