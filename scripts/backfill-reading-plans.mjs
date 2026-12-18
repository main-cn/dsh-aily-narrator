import path from 'node:path'
import { backfillReadingPlans } from '../lib/backfill.js'
import { defaultOutputDir } from '../lib/jsonl-sink.js'

const outputDir = process.argv[2] ? path.resolve(process.argv[2]) : defaultOutputDir()
const narrationPath = path.join(outputDir, 'narration.jsonl')
const planPath = path.join(outputDir, 'reading-plan.jsonl')

const result = await backfillReadingPlans({
  narrationPath,
  planPath,
  warn: (message) => console.warn('[a11y-narrator]', message),
})

console.log(
  `[a11y-narrator] added ${result.added} reading plans; ` +
    `${result.totalPlans} plans for ${result.totalRecords} records -> ${planPath}`,
)
