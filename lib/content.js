import { classifyText } from './classify.js'

/** Whether the parser found a code fence that was not closed. */
export function hasUnclosedCodeFence(text) {
  return classifyText(text).some(
    (item) => item.action === 'special' && item.kind === 'code' && item.closed === false,
  )
}

/** Add deferred content checks to a record without changing its text. */
export function addContentWarnings(record) {
  let unclosed = false
  for (const block of record.blocks) {
    if (block.type === 'text' && hasUnclosedCodeFence(block.text)) {
      unclosed = true
      break
    }
  }

  if (!unclosed || record.warnings.includes('unclosed-code-fence')) return record
  return { ...record, warnings: [...record.warnings, 'unclosed-code-fence'] }
}
