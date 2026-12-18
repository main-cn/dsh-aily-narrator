import MarkdownIt from 'markdown-it'
import { sanitize } from 'claude-a11y'

const markdown = new MarkdownIt({ html: true })
export const PLAN_VERSION = 5

function tokenSource(lines, token) {
  if (!Array.isArray(token.map)) return ''
  return lines.slice(token.map[0], token.map[1]).join('\n')
}

function findClosing(tokens, openIndex, closeType) {
  const level = tokens[openIndex].level
  for (let index = openIndex + 1; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token.level === level && token.nesting === -1 && token.type === closeType) return index
  }
  throw new Error(`unclosed token ${tokens[openIndex].type}`)
}

function normalizeLanguage(info) {
  const first = String(info ?? '').trim().split(/\s+/)[0] || ''
  if (first.length === 0) return null
  const braced = /^\{\.?([^}]+)\}$/.exec(first)
  return braced ? braced[1] || null : first
}

function fenceIsClosed(token, lines) {
  if (token.type !== 'fence') return true
  if (!Array.isArray(token.map)) return true
  const last = lines[token.map[1] - 1] ?? ''
  const candidate = last.replace(/^[ \t>]*/, '').trim()
  const closing = /^(`{3,}|~{3,})$/.exec(candidate)
  const opening = String(token.markup ?? '')
  return Boolean(
    closing &&
      opening.length > 0 &&
      closing[1][0] === opening[0] &&
      closing[1].length >= opening.length,
  )
}

function tableStats(tokens, start, end) {
  let inHead = false
  let inBody = false
  let rows = 0
  let columns = 0
  const headers = []

  for (let index = start; index < end; index += 1) {
    const type = tokens[index].type
    if (type === 'thead_open') inHead = true
    else if (type === 'thead_close') inHead = false
    else if (type === 'tbody_open') inBody = true
    else if (type === 'tbody_close') inBody = false
    else if (type === 'tr_open' && inBody) rows += 1
    else if (type === 'th_open' && inHead) {
      columns += 1
      const inline = tokens[index + 1]
      if (inline?.type === 'inline') headers.push(String(inline.content ?? '').trim())
    }
  }

  return { rows, columns, headers }
}

function baseReadKind(context) {
  const innermost = context[context.length - 1]
  if (innermost === 'list') return 'list'
  if (innermost === 'quote') return 'quote'
  return 'paragraph'
}

function stripBlockquoteMarkers(text) {
  return text
    .split('\n')
    .map((line) => line.replace(/^[ \t]*(?:>[ \t]?)+/, ''))
    .join('\n')
}

/**
 * Parse one text block as CommonMark/GFM and map each block node to a reading
 * action. Containers such as blockquotes and lists are walked recursively so a
 * code block or table inside them still gets its own special item.
 */
export function classifyText(value) {
  const source = sanitize(String(value ?? '')).replace(/\r\n?/g, '\n')
  const lines = source.split('\n')
  const tokens = markdown.parse(source, {})
  const items = []

  const walk = (start, end, context) => {
    let index = start
    while (index < end) {
      const token = tokens[index]

      if (token.type === 'blockquote_open') {
        const close = findClosing(tokens, index, 'blockquote_close')
        walk(index + 1, close, [...context, 'quote'])
        index = close + 1
        continue
      }

      if (token.type === 'bullet_list_open' || token.type === 'ordered_list_open') {
        const closeType = token.type === 'bullet_list_open' ? 'bullet_list_close' : 'ordered_list_close'
        const close = findClosing(tokens, index, closeType)
        walk(index + 1, close, [...context, 'list'])
        index = close + 1
        continue
      }

      if (token.type === 'list_item_open') {
        const close = findClosing(tokens, index, 'list_item_close')
        walk(index + 1, close, context)
        index = close + 1
        continue
      }

      if (token.type === 'paragraph_open') {
        const close = findClosing(tokens, index, 'paragraph_close')
        let raw = tokenSource(lines, token)
        if (context.includes('quote')) raw = stripBlockquoteMarkers(raw)
        const text = raw.trim()
        if (text.length > 0) {
          items.push({ action: 'read', kind: baseReadKind(context), text })
        }
        index = close + 1
        continue
      }

      if (token.type === 'heading_open') {
        const close = findClosing(tokens, index, 'heading_close')
        let inline = null
        for (let cursor = index + 1; cursor < close; cursor += 1) {
          if (tokens[cursor].type === 'inline') {
            inline = tokens[cursor]
            break
          }
        }
        const text = String(inline?.content ?? tokenSource(lines, token)).trim()
        const level = /^h[1-6]$/.test(token.tag) ? Number(token.tag.slice(1)) : 2
        if (text.length > 0) items.push({ action: 'read', kind: 'heading', level, text })
        index = close + 1
        continue
      }

      if (token.type === 'fence') {
        items.push({
          action: 'special',
          kind: 'code',
          language: normalizeLanguage(token.info),
          closed: fenceIsClosed(token, lines),
          text: tokenSource(lines, token),
          code: token.content,
        })
        index += 1
        continue
      }

      if (token.type === 'code_block') {
        items.push({
          action: 'special',
          kind: 'code',
          language: null,
          closed: true,
          text: tokenSource(lines, token),
          code: token.content,
        })
        index += 1
        continue
      }

      if (token.type === 'table_open') {
        const close = findClosing(tokens, index, 'table_close')
        const { rows, columns, headers } = tableStats(tokens, index + 1, close)
        items.push({
          action: 'special',
          kind: 'table',
          rows,
          columns,
          headers,
          text: tokenSource(lines, token),
        })
        index = close + 1
        continue
      }

      if (token.type === 'html_block') {
        items.push({
          action: 'silent',
          kind: 'html',
          text: String(token.content ?? '').trimEnd(),
        })
        index += 1
        continue
      }

      if (token.type === 'hr') {
        items.push({ action: 'silent', kind: 'thematic-break' })
        index += 1
        continue
      }

      index += 1
    }
  }

  walk(0, tokens.length, [])
  return items
}

function isUncertain(record) {
  if (!Array.isArray(record.warnings)) return false
  return record.warnings.some(
    (warning) =>
      warning === 'frame-gap' ||
      warning.startsWith('missing-block:') ||
      warning.startsWith('invalid-'),
  )
}

/**
 * Turn one saved narration record into a stable reading plan. The raw record
 * stays untouched; each item says whether its content should be read, handled
 * specially, kept silent, or surfaced as a notice.
 */
export function classifyRecord(record) {
  const items = []

  if (record?.interrupted === true) {
    items.push({ action: 'notice', kind: 'interrupted' })
  }
  if (isUncertain(record)) {
    items.push({ action: 'notice', kind: 'record-may-be-incomplete' })
  }

  const blocks = Array.isArray(record?.blocks) ? record.blocks : []
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue

    if (block.type === 'text' && typeof block.text === 'string') {
      items.push(...classifyText(block.text))
    } else if (block.type === 'tool-call') {
      const item = {
        action: 'silent',
        kind: 'tool-call',
        name: typeof block.name === 'string' ? block.name : '',
      }
      if (typeof block.id === 'string' && block.id.length > 0) item.toolCallId = block.id
      items.push(item)
    } else if (typeof block.type === 'string') {
      items.push({ action: 'silent', kind: block.type })
    }
  }

  if (
    Array.isArray(record?.warnings) &&
    record.warnings.includes('unclosed-code-fence')
  ) {
    items.push({ action: 'notice', kind: 'unclosed-code-fence' })
  }

  return {
    version: PLAN_VERSION,
    sourceId: record?.id ?? null,
    sessionId: record?.sessionId ?? null,
    seq: record?.seq ?? null,
    createdAt: record?.createdAt ?? null,
    items,
  }
}
