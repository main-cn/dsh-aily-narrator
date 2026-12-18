import { formatForSpeech, initFormatter } from 'claude-a11y'

await initFormatter()

const NOTICE_TEXT = {
  interrupted: '回答已中断。',
  'record-may-be-incomplete': '这条记录可能不完整。',
  'unclosed-code-fence': '代码块可能未闭合。',
}

const CHINESE_SPEECH_OPTIONS = {
  codeBlockStart: '[{lang} 代码块]',
  codeBlockEnd: '[{lang} 代码块结束]',
  codeBlockDefault: '代码',
  headingPrefix: '[标题]',
  subheadingPrefix: '[小标题]',
  quotePrefix: '[引用]',
  tableStart: '[表格，{cols} 列]',
  tableEnd: '[表格结束]',
  tableHeader: '[表头]',
  tableRow: '[第 {n} 行]',
  bulletPrefix: '项目：',
  separator: '[分隔线]',
  imageLabel: '[图片：{alt}]',
  imageLabelNoAlt: '[图片]',
  strikethroughStart: '[删除线开始]',
  strikethroughEnd: '[删除线结束]',
}

const PLACEHOLDER_START = '\uE000'
const PLACEHOLDER_END = '\uE001'

function restore(text, held) {
  let output = text
  for (let index = 0; index < held.length; index += 1) {
    output = output.split(`${PLACEHOLDER_START}${index}${PLACEHOLDER_END}`).join(held[index])
  }
  return output
}

/**
 * Remove Markdown decoration that should not be spoken. Inline code keeps its
 * characters but loses the backticks; link text stays and the target goes.
 */
export function inlineToSpeech(value) {
  let text = String(value ?? '')
  const held = []
  const hold = (plain) => {
    const token = `${PLACEHOLDER_START}${held.length}${PLACEHOLDER_END}`
    held.push(String(plain))
    return token
  }

  text = text.replace(/`+([^`\n]+?)`+/g, (_, code) => hold(code))
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, (_, alt) => {
    const label = alt.trim()
    return hold(label.length > 0 ? label : '图片')
  })
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, (_, label) => hold(label))
  text = text.replace(/<https?:\/\/[^>]+>/gi, '链接')
  text = text.replace(/<br\s*\/?>/gi, ' ')
  text = text.replace(/<\/?[A-Za-z][^>]*>/g, ' ')
  // Keep escaped punctuation as literal text so emphasis rules cannot consume it.
  text = text.replace(/\\([\\`*_[\]{}()#+\-.!>~|])/g, (_, char) => hold(char))
  text = text.replace(/~~([^~]+)~~/g, '$1')
  text = text.replace(/\*\*([^*]+)\*\*/g, '$1')
  text = text.replace(/__([^_]+)__/g, '$1')
  text = text.replace(/(^|[^\w])_([^_\n]+)_(?=$|[^\w])/g, '$1$2')
  text = text.replace(/\*([^*\n]+)\*/g, '$1')
  text = text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
  text = text.replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').trim()
  return restore(text, held).trim()
}

function flatten(value) {
  return value.replace(/\s*\n\s*/g, ' ').replace(/[ \t]+/g, ' ').trim()
}

function fallbackSpeechForRead(item) {
  const raw = String(item.text ?? '')
  switch (item.kind) {
    case 'heading': {
      const lines = raw.trimEnd().split(/\r?\n/)
      if (lines.length > 1 && /^ {0,3}(?:=+|-+)[ \t]*$/.test(lines[lines.length - 1])) {
        lines.pop()
      }
      const heading = lines
        .join(' ')
        .replace(/^ {0,3}#{1,6}[ \t]*/, '')
        .replace(/[ \t]+#+[ \t]*$/, '')
      return inlineToSpeech(heading)
    }
    case 'list':
      return raw
        .split(/\r?\n/)
        .map((line) => {
          const match = /^(\s*)([-+*]|\d+[.)])\s+(.*)$/.exec(line)
          if (!match) return inlineToSpeech(line)
          const prefix = /^\d/.test(match[2]) ? `${match[2].replace(/[.)]$/, '')}. ` : ''
          return prefix + inlineToSpeech(match[3])
        })
        .filter((line) => line.length > 0)
        .join('\n')
    case 'quote':
      return raw
        .split(/\r?\n/)
        .map((line) => inlineToSpeech(line.replace(/^[ \t]*(?:>[ \t]?)+/, '')))
        .filter((line) => line.length > 0)
        .join('\n')
    case 'paragraph':
    default:
      return inlineToSpeech(flatten(raw))
  }
}

function speechForRead(item) {
  const raw = String(item.text ?? '').trim()
  if (raw.length === 0) return ''

  try {
    let markdown = raw
    if (item.kind === 'heading') {
      const level = Number.isInteger(item.level) && item.level >= 1 && item.level <= 6
        ? item.level
        : 2
      markdown = `${'#'.repeat(level)} ${raw}`
    } else if (item.kind === 'quote') {
      markdown = raw
        .split(/\r?\n/)
        .map((line) => `> ${line}`)
        .join('\n')
    }

    const options = /[\u3400-\u9fff]/.test(markdown) ? CHINESE_SPEECH_OPTIONS : undefined
    const formatted = formatForSpeech(markdown, options).trim()
    return formatted.length > 0 ? formatted : fallbackSpeechForRead(item)
  } catch {
    // Keep the deterministic local rule available if the external formatter
    // cannot parse an unusual fragment.
    return fallbackSpeechForRead(item)
  }
}

function codeCue(item) {
  let lineCount
  if (typeof item.code === 'string') {
    const code = item.code.replace(/\r\n?/g, '\n')
    const withoutOneFinalNewline = code.endsWith('\n') ? code.slice(0, -1) : code
    lineCount = withoutOneFinalNewline.length === 0 ? 0 : withoutOneFinalNewline.split('\n').length
  } else {
    // Older reading plans did not store the inner code; recover it from the fence.
    const lines = String(item.text ?? '').replace(/\r\n?/g, '\n').split('\n')
    let body = lines.slice(1)
    if (item.closed === true && body.length > 0) body = body.slice(0, -1)
    lineCount = body.length
  }
  const language =
    typeof item.language === 'string'
      ? item.language.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 32)
      : ''

  if (lineCount === 0) return '空代码块，原文已保留。'
  const languagePart = language.length > 0 ? `，${language}` : ''
  return `代码块${languagePart}，共 ${lineCount} 行，原文已保留。`
}

function countTableColumns(line) {
  let text = String(line ?? '').trim()
  if (text.startsWith('|')) text = text.slice(1)
  if (text.endsWith('|')) text = text.slice(0, -1)
  return text.split(/(?<!\\)\|/).length
}

function tableCue(item) {
  if (Number.isInteger(item.rows) && Number.isInteger(item.columns)) {
    if (item.rows === 0 && item.columns === 0) return '表格，内容已保留。'
    const headers = Array.isArray(item.headers)
      ? item.headers.map((header) => inlineToSpeech(header)).filter((header) => header.length > 0)
      : []
    const headerPart = headers.length > 0 ? `表头：${headers.join('、')}。` : ''
    return `表格，共 ${item.rows} 行数据、${item.columns} 列。${headerPart}表格内容已保留。`
  }

  // Older reading plans did not store row/column counts.
  const lines = String(item.text ?? '')
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
  const columns = lines.length > 0 ? countTableColumns(lines[0]) : 0
  const rows = Math.max(0, lines.length - 2)
  if (rows === 0 && columns === 0) return '表格，内容已保留。'
  return `表格，共 ${rows} 行数据、${columns} 列，表格内容已保留。`
}

/**
 * Turn a classified reading plan into the text a speech engine or reading UI
 * consumes. The result is null when the plan has nothing to read or announce.
 */
export function renderSpeech(plan) {
  if (!plan || typeof plan !== 'object' || !Array.isArray(plan.items)) return null

  const segments = []
  let silentCount = 0

  for (const item of plan.items) {
    if (!item || typeof item !== 'object') continue

    if (item.action === 'silent') {
      silentCount += 1
      continue
    }

    if (item.action === 'notice') {
      const text = NOTICE_TEXT[item.kind]
      if (text) segments.push({ type: 'notice', kind: item.kind, text })
      continue
    }

    if (item.action === 'read') {
      const text = speechForRead(item)
      if (text) segments.push({ type: 'speech', kind: item.kind ?? 'paragraph', text })
      continue
    }

    if (item.action === 'special') {
      if (item.kind === 'code') {
        segments.push({ type: 'cue', kind: 'code', text: codeCue(item) })
      } else if (item.kind === 'table') {
        segments.push({ type: 'cue', kind: 'table', text: tableCue(item) })
      }
    }
  }

  if (segments.length === 0) return null

  return {
    version: 1,
    sourceId: plan.sourceId ?? null,
    sessionId: plan.sessionId ?? null,
    seq: plan.seq ?? null,
    createdAt: plan.createdAt ?? null,
    segments,
    text: segments.map((segment) => segment.text).join('\n\n'),
    silentCount,
  }
}
