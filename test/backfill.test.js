import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  backfillReadingPlans,
  backfillReadingPlansSync,
  backfillSpeechFromRecordsSync,
  rebuildDerivedLogsIfOutdated,
} from '../lib/backfill.js'

test('backfill adds only missing plans and is idempotent', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'a11y-plan-'))
  try {
    const narrationPath = path.join(dir, 'narration.jsonl')
    const planPath = path.join(dir, 'reading-plan.jsonl')
    const records = [
      { id: 'a:1', blocks: [{ type: 'text', text: 'first' }], warnings: [] },
      { id: 'a:2', blocks: [{ type: 'text', text: '```js\nx\n```' }], warnings: [] },
    ]
    await writeFile(narrationPath, `${records.map((record) => JSON.stringify(record)).join('\n')}\n`)
    await writeFile(planPath, `${JSON.stringify({ version: 1, sourceId: 'a:1', items: [] })}\n`)

    const first = await backfillReadingPlans({ narrationPath, planPath })
    assert.deepEqual(first, { added: 1, totalRecords: 2, totalPlans: 2 })
    let plans = (await readFile(planPath, 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
    assert.deepEqual(plans.map((plan) => plan.sourceId), ['a:1', 'a:2'])
    assert.equal(plans[1].items[0].action, 'special')

    const second = await backfillReadingPlans({ narrationPath, planPath })
    assert.deepEqual(second, { added: 0, totalRecords: 2, totalPlans: 2 })
    plans = (await readFile(planPath, 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
    assert.equal(plans.length, 2)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('synchronous backfill uses the shared enqueue callback and skips known ids', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'a11y-plan-sync-'))
  try {
    const narrationPath = path.join(dir, 'narration.jsonl')
    const planPath = path.join(dir, 'reading-plan.jsonl')
    await writeFile(narrationPath, `${JSON.stringify({
      id: 'sync:1',
      blocks: [{ type: 'text', text: 'hello' }],
      warnings: [],
    })}\n`)
    const plans = []
    const first = backfillReadingPlansSync({
      narrationPath,
      planPath,
      enqueuePlan: (plan) => plans.push(plan),
    })
    assert.equal(first.added, 1)
    assert.equal(plans[0].items[0].kind, 'paragraph')
    await writeFile(planPath, `${JSON.stringify(plans[0])}\n`)

    const second = backfillReadingPlansSync({
      narrationPath,
      planPath,
      enqueuePlan: (plan) => plans.push(plan),
    })
    assert.equal(second.added, 0)
    assert.equal(plans.length, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('speech backfill skips silent-only records and is idempotent', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'a11y-speech-backfill-'))
  try {
    const narrationPath = path.join(dir, 'narration.jsonl')
    const speechPath = path.join(dir, 'speech.jsonl')
    const records = [
      { id: 't:1', sessionId: 't', seq: 1, blocks: [{ type: 'text', text: 'hello' }], warnings: [] },
      { id: 't:2', sessionId: 't', seq: 2, blocks: [{ type: 'tool-call', name: 'pwsh' }], warnings: [] },
    ]
    await writeFile(narrationPath, `${records.map((record) => JSON.stringify(record)).join('\n')}\n`)
    const speeches = []
    const first = backfillSpeechFromRecordsSync({
      narrationPath,
      speechPath,
      enqueueSpeech: (speech) => speeches.push(speech),
    })
    assert.deepEqual(first, { added: 1, totalRecords: 2, totalSpeeches: 1 })
    assert.equal(speeches[0].sourceId, 't:1')
    assert.equal(speeches[0].text, 'hello')
    await writeFile(speechPath, `${JSON.stringify(speeches[0])}\n`)

    const second = backfillSpeechFromRecordsSync({
      narrationPath,
      speechPath,
      enqueueSpeech: (speech) => speeches.push(speech),
    })
    assert.deepEqual(second, { added: 0, totalRecords: 2, totalSpeeches: 1 })
    assert.equal(speeches.length, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('outdated plan versions rebuild both derived logs from narration', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'a11y-rebuild-'))
  try {
    const narrationPath = path.join(dir, 'narration.jsonl')
    const planPath = path.join(dir, 'reading-plan.jsonl')
    const speechPath = path.join(dir, 'speech.jsonl')
    await writeFile(
      narrationPath,
      `${JSON.stringify({
        id: 'r:1',
        sessionId: 'r',
        seq: 1,
        blocks: [{ type: 'text', text: '- old style' }],
        warnings: [],
      })}\n`,
    )
    await writeFile(planPath, `${JSON.stringify({ version: 1, sourceId: 'r:1', items: [] })}\n`)
    await writeFile(speechPath, '')

    const first = rebuildDerivedLogsIfOutdated({ narrationPath, planPath, speechPath })
    assert.deepEqual(first, { rebuilt: true, plans: 1, speeches: 1 })
    const plan = JSON.parse((await readFile(planPath, 'utf8')).trim())
    const speech = JSON.parse((await readFile(speechPath, 'utf8')).trim())
    assert.equal(plan.version, 5)
    assert.equal(plan.items[0].kind, 'list')
    assert.equal(speech.text, 'Bullet: old style')

    const second = rebuildDerivedLogsIfOutdated({ narrationPath, planPath, speechPath })
    assert.deepEqual(second, { rebuilt: false, plans: 1, speeches: 1 })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
