import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { apply } from '../index.js'

function harness() {
  const listeners = new Map()
  let cleanup

  const ctx = {
    inject() {},
    on(name, listener) {
      listeners.set(name, listener)
      return () => listeners.delete(name)
    },
    effect(setup) {
      cleanup = setup()
      return () => {}
    },
  }

  return {
    ctx,
    emit(name, ...args) {
      const listener = listeners.get(name)
      if (!listener) throw new Error(`no listener for ${name}`)
      listener(...args)
    },
    async flush() {
      assert.equal(typeof cleanup, 'function')
      await cleanup()
    },
  }
}

test('apply wires the stream to an append-only file and can flush it', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'a11y-narrator-'))
  try {
    const app = harness()
    apply(app.ctx, { outputDir: dir })
    const agent = { id: 'session-test' }
    app.emit('agent/assistant-stream', {
      agent,
      frame: { type: 'start', attemptId: 'a1', revision: 1, turn: 1, step: 1 },
    })
    app.emit('agent/assistant-stream', {
      agent,
      frame: {
        type: 'chunk', attemptId: 'a1', revision: 2, index: 0, time: 0,
        chunk: { type: 'block-end', index: 0, block: { type: 'text', text: 'first' } },
      },
    })
    app.emit('agent/assistant-stream', {
      agent,
      frame: {
        type: 'end', attemptId: 'a1', revision: 3, index: 1,
        outcome: { kind: 'committed', eventType: 'assistant/message', seq: 10 },
      },
    })

    app.emit('agent/assistant-stream', {
      agent,
      frame: { type: 'start', attemptId: 'a2', revision: 4, turn: 2, step: 1 },
    })
    app.emit('agent/assistant-stream', {
      agent,
      frame: {
        type: 'chunk', attemptId: 'a2', revision: 5, index: 0, time: 0,
        chunk: { type: 'block-end', index: 0, block: { type: 'text', text: 'abandoned' } },
      },
    })
    app.emit('agent/assistant-stream', {
      agent,
      frame: { type: 'end', attemptId: 'a2', revision: 6, index: 1, outcome: { kind: 'abandoned' } },
    })

    await app.flush()
    const text = await readFile(path.join(dir, 'narration.jsonl'), 'utf8')
    const records = text.trim().split('\n').map((line) => JSON.parse(line))
    assert.equal(records.length, 1)
    assert.equal(records[0].id, 'session-test:10')
    assert.equal(records[0].blocks[0].text, 'first')

    const planText = await readFile(path.join(dir, 'reading-plan.jsonl'), 'utf8')
    const plans = planText.trim().split('\n').map((line) => JSON.parse(line))
    assert.equal(plans.length, 1)
    assert.equal(plans[0].sourceId, 'session-test:10')
    assert.deepEqual(plans[0].items, [
      { action: 'read', kind: 'paragraph', text: 'first' },
    ])

    const speechText = await readFile(path.join(dir, 'speech.jsonl'), 'utf8')
    const speeches = speechText.trim().split('\n').map((line) => JSON.parse(line))
    assert.equal(speeches.length, 1)
    assert.equal(speeches[0].sourceId, 'session-test:10')
    assert.equal(speeches[0].sessionId, 'session-test')
    assert.equal(speeches[0].text, 'first')
    assert.deepEqual(speeches[0].segments, [
      { type: 'speech', kind: 'paragraph', text: 'first' },
    ])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('durable assistant/message recovers a missed stream and is deduplicated by id', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'a11y-narrator-durable-'))
  try {
    const app = harness()
    apply(app.ctx, { outputDir: dir })
    const session = { id: 'session-durable' }
    app.emit('session/event', session, {
      type: 'assistant/message',
      seq: 33,
      time: Date.parse('2026-12-18T12:00:00.000Z'),
      data: {
        turn: 2,
        step: 3,
        message: { content: [{ type: 'text', text: 'durable text' }] },
      },
    })
    await Promise.resolve()

    // A late transient stream for the same committed seq must not append again.
    const agent = { id: 'session-durable' }
    app.emit('agent/assistant-stream', {
      agent,
      frame: { type: 'start', attemptId: 'late', revision: 1, turn: 2, step: 3 },
    })
    app.emit('agent/assistant-stream', {
      agent,
      frame: {
        type: 'chunk', attemptId: 'late', revision: 2, index: 0, time: 0,
        chunk: { type: 'block-end', index: 0, block: { type: 'text', text: 'late duplicate' } },
      },
    })
    app.emit('agent/assistant-stream', {
      agent,
      frame: {
        type: 'end', attemptId: 'late', revision: 3, index: 1,
        outcome: { kind: 'committed', eventType: 'assistant/message', seq: 33 },
      },
    })

    await app.flush()
    const records = (await readFile(path.join(dir, 'narration.jsonl'), 'utf8'))
      .trim().split('\n').map((line) => JSON.parse(line))
    assert.equal(records.length, 1)
    assert.equal(records[0].id, 'session-durable:33')
    assert.equal(records[0].blocks[0].text, 'durable text')
    const speeches = (await readFile(path.join(dir, 'speech.jsonl'), 'utf8'))
      .trim().split('\n').map((line) => JSON.parse(line))
    assert.equal(speeches.length, 1)
    assert.equal(speeches[0].sourceId, 'session-durable:33')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
