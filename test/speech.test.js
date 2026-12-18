import assert from 'node:assert/strict'
import test from 'node:test'
import { classifyRecord } from '../lib/classify.js'
import { inlineToSpeech, renderSpeech } from '../lib/speech.js'

test('inline Markdown decoration is removed without destroying code text', () => {
  assert.equal(
    inlineToSpeech('**粗体** 和 [链接](https://example.com) 和 `a_b` 与 *斜体*，file_name。'),
    '粗体 和 链接 和 a_b 与 斜体，file_name。',
  )
  assert.equal(inlineToSpeech('![示意图](x) 与 <span>文字</span>'), '示意图 与 文字')
  assert.equal(inlineToSpeech('A &amp; B，\\*字面星号\\*'), 'A & B，*字面星号*')
})

test('builds readable speech and compact cues from a classified record', () => {
  const record = {
    id: 'session-a:30',
    sessionId: 'session-a',
    seq: 30,
    createdAt: '2026-12-18T12:00:00.000Z',
    warnings: [],
    interrupted: false,
    blocks: [{
      type: 'text',
      text: [
        '## 标题',
        '',
        '这是 **说明**。',
        '',
        '- 第一项',
        '- 第二项',
        '',
        '```js',
        'const x = 1',
        'console.log(x)',
        '```',
        '',
        '| 名称 | 值 |',
        '| --- | --- |',
        '| A | 1 |',
        '| B | 2 |',
      ].join('\n'),
    }],
  }

  const speech = renderSpeech(classifyRecord(record))
  assert.ok(speech)
  assert.equal(speech.sourceId, 'session-a:30')
  assert.equal(speech.sessionId, 'session-a')
  assert.equal(speech.seq, 30)
  assert.deepEqual(
    speech.segments.map(({ type, kind, text }) => [type, kind, text]),
    [
      ['speech', 'heading', '[标题] 标题'],
      ['speech', 'paragraph', '这是 说明。'],
      ['speech', 'list', '项目： 第一项'],
      ['speech', 'list', '项目： 第二项'],
      ['cue', 'code', '代码块，js，共 2 行，原文已保留。'],
      ['cue', 'table', '表格，共 2 行数据、2 列。表头：名称、值。表格内容已保留。'],
    ],
  )
  assert.equal(
    speech.text,
    '[标题] 标题\n\n这是 说明。\n\n项目： 第一项\n\n项目： 第二项\n\n代码块，js，共 2 行，原文已保留。\n\n表格，共 2 行数据、2 列。表头：名称、值。表格内容已保留。',
  )
  assert.equal(speech.silentCount, 0)
})

test('adds notices, skips silent items, and counts them', () => {
  const plan = classifyRecord({
    id: 'session-a:31',
    sessionId: 'session-a',
    seq: 31,
    interrupted: true,
    warnings: ['unclosed-code-fence'],
    blocks: [
      { type: 'text', text: '正文\n\n```js\nx' },
      { type: 'tool-call', id: 'call-1', name: 'read_file' },
    ],
  })
  const speech = renderSpeech(plan)
  assert.ok(speech)
  assert.deepEqual(
    speech.segments.map(({ type, kind }) => [type, kind]),
    [
      ['notice', 'interrupted'],
      ['speech', 'paragraph'],
      ['cue', 'code'],
      ['notice', 'unclosed-code-fence'],
    ],
  )
  assert.equal(speech.text.includes('read_file'), false)
  assert.equal(speech.silentCount, 1)
})

test('a tool-call-only plan has no speech record', () => {
  const plan = classifyRecord({
    id: 'session-a:32',
    sessionId: 'session-a',
    seq: 32,
    warnings: [],
    blocks: [{ type: 'tool-call', id: 'call-2', name: 'pwsh' }],
  })
  assert.equal(renderSpeech(plan), null)
})

test('empty and unfenced code still get useful cues', () => {
  const empty = classifyRecord({
    id: 's:1', warnings: [],
    blocks: [{ type: 'text', text: '```\n```' }],
  })
  assert.equal(renderSpeech(empty).segments[0].text, '空代码块，原文已保留。')

  const unclosed = classifyRecord({
    id: 's:2', warnings: ['unclosed-code-fence'],
    blocks: [{ type: 'text', text: '```ts\nconst x = 1' }],
  })
  const speech = renderSpeech(unclosed)
  assert.equal(speech.segments[0].text, '代码块，ts，共 1 行，原文已保留。')
  assert.equal(speech.segments.at(-1).kind, 'unclosed-code-fence')
})

test('claude-a11y supplies structural announcements and strips control sequences', () => {
  const plan = classifyRecord({
    id: 'claude:1',
    sessionId: 'claude',
    seq: 1,
    warnings: [],
    blocks: [{
      type: 'text',
      text: '\u001b[32m### 小标题\u001b[0m\n\n- 项目\n\n[链接](https://example.com)',
    }],
  })
  const speech = renderSpeech(plan)
  assert.ok(speech)
  assert.match(speech.text, /\[小标题\] 小标题/)
  assert.match(speech.text, /项目： 项目/)
  assert.match(speech.text, /link: https:\/\/example\.com/)
  assert.equal(speech.text.includes('\u001b'), false)
})
