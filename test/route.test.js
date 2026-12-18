import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { apply } from '../index.js'

test('HTTP feed is session-scoped, flushes new output, and rejects a missing session', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'a11y-route-'))
  const listeners = new Map()
  const cleanups = []
  let feedRoute

  const ctx = {
    on(name, listener) {
      listeners.set(name, listener)
      return () => listeners.delete(name)
    },
    effect(setup) {
      cleanups.push(setup())
      return () => {}
    },
    inject(names, callback) {
      if (names.includes('webServer')) callback(ctx)
    },
    webServer: {
      register(route) {
        feedRoute = route
        return () => {}
      },
    },
  }

  try {
    apply(ctx, { outputDir: dir })
    assert.ok(feedRoute)
    assert.equal(feedRoute.path, '/a11y-narrator/feed')
    assert.equal(feedRoute.auth, 'required')

    const agent = { id: 'session-route' }
    listeners.get('agent/assistant-stream')({
      agent,
      frame: { type: 'start', attemptId: 'a1', revision: 1, turn: 1, step: 1 },
    })
    listeners.get('agent/assistant-stream')({
      agent,
      frame: {
        type: 'chunk', attemptId: 'a1', revision: 2, index: 0, time: 0,
        chunk: { type: 'block-end', index: 0, block: { type: 'text', text: 'route text' } },
      },
    })
    listeners.get('agent/assistant-stream')({
      agent,
      frame: {
        type: 'end', attemptId: 'a1', revision: 3, index: 1,
        outcome: { kind: 'committed', eventType: 'assistant/message', seq: 21 },
      },
    })

    const response = await feedRoute.resource(
      new Request('http://local/a11y-narrator/feed?sessionId=session-route'),
    )
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const data = await response.json()
    assert.equal(data.sessionId, 'session-route')
    assert.equal(data.records.length, 1)
    assert.equal(data.records[0].text, 'route text')

    const other = await (
      await feedRoute.resource(
        new Request('http://local/a11y-narrator/feed?sessionId=someone-else'),
      )
    ).json()
    assert.deepEqual(other.records, [])
    assert.equal(JSON.stringify(other).includes('route text'), false)

    const missing = await feedRoute.resource(
      new Request('http://local/a11y-narrator/feed'),
    )
    assert.equal(missing.status, 400)
  } finally {
    await Promise.all(cleanups.map((cleanup) => (typeof cleanup === 'function' ? cleanup() : undefined)))
    await rm(dir, { recursive: true, force: true })
  }
})
