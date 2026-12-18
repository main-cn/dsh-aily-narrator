import { appendFile, mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

export function defaultOutputDir() {
  const dshHome = process.env.DSH_HOME || path.join(homedir(), '.dsh')
  return path.join(path.resolve(dshHome), 'storages', 'a11y-narrator')
}

export function resolveOutputDir(value) {
  if (typeof value === 'string' && value.trim().length > 0) return path.resolve(value)
  return defaultOutputDir()
}

/** A serial, append-only JSONL writer. A failed write does not poison later writes. */
export class JsonlSink {
  #chain = Promise.resolve()
  #warn
  #lastError = null

  constructor({ outputDir, fileName = 'narration.jsonl', warn = () => {} } = {}) {
    this.dir = resolveOutputDir(outputDir)
    this.filePath = path.join(this.dir, fileName)
    this.#warn = warn
  }

  enqueue(record) {
    let line
    try {
      line = `${JSON.stringify(record)}\n`
    } catch (error) {
      this.#lastError = error
      this.#warn(`could not serialize narration record: ${error.message}`)
      return this.#chain
    }

    this.#chain = this.#chain
      .then(async () => {
        await mkdir(this.dir, { recursive: true })
        await appendFile(this.filePath, line, { encoding: 'utf8' })
        this.#lastError = null
      })
      .catch((error) => {
        this.#lastError = error
        this.#warn(`could not append narration record: ${error.message}`)
      })
      .then(() => undefined)

    return this.#chain
  }

  get lastError() {
    return this.#lastError
  }

  flush() {
    return this.#chain
  }
}
