import assert from 'node:assert/strict'
import test from 'node:test'
import { hasUnclosedCodeFence } from '../lib/content.js'
import { classifyRecord, classifyText } from '../lib/classify.js'

test('classifies the ordinary top-level Markdown blocks into stable actions', () => {
  const markdown = [
    '# 标题',
    '',
    '普通段落，包含 `inline code`。',
    '',
    '- 第一项',
    '- 第二项',
    '',
    '> 引用内容',
    '',
    '```js',
    'const x = 1',
    '```',
    '',
    '| 列 A | 列 B |',
    '| --- | --- |',
    '| 1 | 2 |',
    '',
    '---',
    '',
    '<div>隐藏内容</div>',
  ].join('\n')

  const items = classifyText(markdown)
  assert.deepEqual(
    items.map(({ action, kind }) => [action, kind]),
    [
      ['read', 'heading'],
      ['read', 'paragraph'],
      ['read', 'list'],
      ['read', 'list'],
      ['read', 'quote'],
      ['special', 'code'],
      ['special', 'table'],
      ['silent', 'thematic-break'],
      ['silent', 'html'],
    ],
  )
  assert.equal(items[5].language, 'js')
  assert.equal(items[5].closed, true)
  assert.match(items[5].text, /const x = 1/)
  assert.match(items[6].text, /\| 1 \| 2 \|/)
})

test('keeps an unclosed code block as special and marks it not closed', () => {
  const items = classifyText('```ts\nconst x = 1')
  assert.equal(items.length, 1)
  assert.equal(items[0].action, 'special')
  assert.equal(items[0].kind, 'code')
  assert.equal(items[0].language, 'ts')
  assert.equal(items[0].closed, false)
  assert.equal(items[0].text, '```ts\nconst x = 1')
})

test('handles CRLF, multiple paragraphs, setext headings and a standalone rule', () => {
  const items = classifyText('第一段。\r\n\r\n第二段。\r\n\r\n标题\r\n===\r\n\r\n---')
  assert.deepEqual(
    items.map(({ action, kind }) => [action, kind]),
    [
      ['read', 'paragraph'],
      ['read', 'paragraph'],
      ['read', 'heading'],
      ['silent', 'thematic-break'],
    ],
  )
})

test('pipes without a delimiter row remain a paragraph', () => {
  const items = classifyText('a | b\n普通文字 | 仍然普通')
  assert.equal(items.length, 1)
  assert.equal(items[0].kind, 'paragraph')
})

test('tilde fences and braced info strings are recognized', () => {
  const items = classifyText('~~~{.python}\nprint(1)\n~~~')
  assert.equal(items.length, 1)
  assert.equal(items[0].kind, 'code')
  assert.equal(items[0].language, 'python')
  assert.equal(items[0].closed, true)
})

test('a text block with no block markers is one readable paragraph', () => {
  const items = classifyText('**强调**、[链接](https://example.com) 和 `code` 都留在同一段。')
  assert.deepEqual(items, [
    {
      action: 'read',
      kind: 'paragraph',
      text: '**强调**、[链接](https://example.com) 和 `code` 都留在同一段。',
    },
  ])
})

test('record classifier adds notices without changing the raw record', () => {
  const record = {
    id: 'session-a:9',
    interrupted: true,
    warnings: ['frame-gap', 'unclosed-code-fence'],
    blocks: [
      { type: 'text', text: '正文\n\n```js\nx' },
      { type: 'tool-call', id: 'call-1', name: 'read_file' },
    ],
  }
  const before = JSON.parse(JSON.stringify(record))
  const plan = classifyRecord(record)

  assert.deepEqual(record, before)
  assert.equal(plan.version, 5)
  assert.equal(plan.sourceId, 'session-a:9')
  assert.deepEqual(
    plan.items.map(({ action, kind }) => [action, kind]),
    [
      ['notice', 'interrupted'],
      ['notice', 'record-may-be-incomplete'],
      ['read', 'paragraph'],
      ['special', 'code'],
      ['silent', 'tool-call'],
      ['notice', 'unclosed-code-fence'],
    ],
  )
  assert.equal(plan.items[4].name, 'read_file')
  assert.equal(plan.items[4].toolCallId, 'call-1')
})

test('a tool-call-only record produces silent items and no read item', () => {
  const plan = classifyRecord({
    id: 'session-a:10',
    warnings: [],
    blocks: [{ type: 'tool-call', id: 'call-2', name: 'cordis_inspect' }],
  })
  assert.deepEqual(plan.items, [
    { action: 'silent', kind: 'tool-call', name: 'cordis_inspect', toolCallId: 'call-2' },
  ])
  assert.equal(plan.items.some((item) => item.action === 'read'), false)
})

test('unknown blocks are silent and missing warnings do not break classification', () => {
  const plan = classifyRecord({
    id: 'session-a:11',
    blocks: [{ type: 'image' }, { type: 'mystery' }],
  })
  assert.deepEqual(plan.items, [
    { action: 'silent', kind: 'image' },
    { action: 'silent', kind: 'mystery' },
  ])
})

test('recursively separates list items and a code block nested inside a list', () => {
  const markdown = [
    '1. 外层',
    '   - 内层',
    '',
    '     ```python',
    '     print("in list")',
    '     ```',
  ].join('\n')
  const items = classifyText(markdown)

  assert.deepEqual(
    items.map(({ action, kind, text }) => [action, kind, text]),
    [
      ['read', 'list', '1. 外层'],
      ['read', 'list', '- 内层'],
      ['special', 'code', '     ```python\n     print("in list")\n     ```'],
    ],
  )
  assert.equal(items[2].language, 'python')
  assert.equal(items[2].closed, true)
  assert.equal(items[2].code, 'print("in list")\n')
})

test('a code block inside a blockquote is special, not spoken quote text', () => {
  const items = classifyText('> 引用开头\n>\n> ```js\n> const q = 1\n> ```')
  assert.deepEqual(
    items.map(({ action, kind, text }) => [action, kind, text]),
    [
      ['read', 'quote', '引用开头'],
      ['special', 'code', '> ```js\n> const q = 1\n> ```'],
    ],
  )
  assert.equal(items[1].language, 'js')
  assert.equal(items[1].closed, true)
  assert.equal(items[1].code, 'const q = 1\n')
})

test('GFM tables without outer pipes and tables inside quotes are recognized', () => {
  const plain = classifyText('名称 | 值\n--- | ---\nA | 1\nB | 2')
  assert.equal(plain.length, 1)
  assert.equal(plain[0].kind, 'table')
  assert.equal(plain[0].rows, 2)
  assert.equal(plain[0].columns, 2)
  assert.deepEqual(plain[0].headers, ['名称', '值'])

  const quoted = classifyText('> | A | B |\n> | --- | --- |\n> | 1 | 2 |')
  assert.equal(quoted.length, 1)
  assert.equal(quoted[0].kind, 'table')
  assert.equal(quoted[0].rows, 1)
  assert.equal(quoted[0].columns, 2)
})

test('indented code, nested blockquotes, and nested unclosed fences are understood', () => {
  const indented = classifyText('    const x = 1\n    const y = 2')
  assert.equal(indented.length, 1)
  assert.equal(indented[0].kind, 'code')
  assert.equal(indented[0].language, null)
  assert.equal(indented[0].closed, true)
  assert.match(indented[0].code, /const x = 1/)

  const nestedQuote = classifyText('> line1\n>> nested\n> after')
  assert.deepEqual(
    nestedQuote.map(({ action, kind, text }) => [action, kind, text]),
    [
      ['read', 'quote', 'line1'],
      ['read', 'quote', 'nested\nafter'],
    ],
  )
  assert.equal(hasUnclosedCodeFence('> ```js\n> const x = 1'), true)
  assert.equal(hasUnclosedCodeFence('> ```js\n> const x = 1\n> ```'), false)
})

test('sanitizes ANSI before parsing and records heading depth', () => {
  const clean = classifyText('\u001b[32m绿色文字\u001b[0m')
  assert.equal(clean.length, 1)
  assert.equal(clean[0].action, 'read')
  assert.equal(clean[0].text, '绿色文字')

  const heading = classifyText('### 小标题')[0]
  assert.equal(heading.kind, 'heading')
  assert.equal(heading.level, 3)
  assert.equal(heading.text, '小标题')
})
