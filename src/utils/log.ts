import { readFileSync } from 'node:fs'
const DEBUG_ENABLED = Boolean(
  process.env.DEBUG && /(?:^|,|\s)(?:\*|napi(?:-blood)?(?::\*)?)(?:,|$)/.test(process.env.DEBUG),
)

function format(template: unknown, args: unknown[]) {
  if (typeof template !== 'string') {
    if (template instanceof Error) return template.stack ?? template.message
    try {
      return JSON.stringify(template)
    } catch {
      return String(template)
    }
  }
  let index = 0
  return template.replace(/%[sdifOo%]/g, (token) => {
    if (token === '%%') return '%'
    if (index >= args.length) return token
    const value = args[index++]
    if (token === '%O' || token === '%o') {
      try {
        return JSON.stringify(value)
      } catch {
        return String(value)
      }
    }
    return String(value)
  })
}

export interface Debugger {
  (template: string, ...args: unknown[]): void
  info: (template: string, ...args: unknown[]) => void
  warn: (template: string, ...args: unknown[]) => void
  error: (template: string, ...args: unknown[]) => void
  debug: (template: string, ...args: unknown[]) => void
}

export function debugFactory(namespace: string): Debugger {
  const prefix = `napi:${namespace}`
  const log = (template: unknown, ...args: unknown[]) => {
    if (DEBUG_ENABLED) {
      console.debug(`${prefix} ${format(template, args)}`)
    }
  }
  const fn = log as Debugger
  fn.info = (template, ...args) => log(template, ...args)
  fn.warn = (template, ...args) => {
    if (DEBUG_ENABLED) console.warn(`${prefix} ${format(template, args)}`)
  }
  fn.error = (template, ...args) =>
    console.error(`${prefix} ${format(template, args)}`)
  fn.debug = log
  return fn
}

// Resolves from both `src/utils` (development) and `dist/utils` (published).
export const CLI_VERSION: string = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
).version
