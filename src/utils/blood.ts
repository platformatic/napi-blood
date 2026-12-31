import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { readFile } from 'node:fs/promises'

import { fileExists } from './misc.ts'

export interface BloodParam {
  name: string
  type: string
}

export interface BloodField {
  name: string
  type: string
  tsType: string
  optional: boolean
}

export interface BloodMethod {
  /** JavaScript method name. */
  name: string
  /** Blood function name. */
  ident: string
  /** Namespace of the source file that declares the function. */
  namespace?: string
  params: BloodParam[]
  returnType: string
  tsParams: string
  tsReturn: string
}

export type BloodExportKind = 'function' | 'class' | 'interface'

export interface BloodExport {
  /**
   * `function`: a `@derive(napi.Export)` or `@derive(napi.Async)` function.
   * `class`: a struct with `@derive(napi.Constructor)` / `@derive(napi.Method)` functions.
   * `interface`: a `@derive(napi.Object)` struct; it only exists in the type declarations.
   */
  kind: BloodExportKind
  name: string
  ident: string
  params: BloodParam[]
  returnType: string
  tsParams: string
  tsReturn: string
  /** `interface` only. */
  fields?: BloodField[]
  /** `class` only: whether a `@derive(napi.Constructor)` function was found. */
  hasConstructor?: boolean
  /** `class` only: Blood name of the constructor function. */
  constructorIdent?: string
  /** `class` only: namespace of the file that declares the constructor. */
  constructorNamespace?: string
  /** `function` only: namespace of the source file that declares it. */
  namespace?: string
  /** `function` only: a `@derive(napi.Async)` function, which returns a promise. */
  async?: boolean
  /** `class` only. */
  methods?: BloodMethod[]
}

/** The names a native binding exports at runtime: functions and classes. */
export function runtimeIdents(exports: BloodExport[]): string[] {
  return exports
    .filter((entry) => entry.kind !== 'interface')
    .map((entry) => entry.ident)
}

export interface ResolvedBloodPackage {
  manifestDir: string
  manifestPath: string
  packageName: string
  manifestText: string
}

export function parseBloodPackageName(manifestText: string): string | undefined {
  const match = /\bname\s*:\s*"([^"]+)"/.exec(manifestText)
  return match?.[1]
}

export function parseBloodSourceDir(manifestText: string): string | undefined {
  const match = /\bsrc\s*:\s*"([^"]+)"/.exec(manifestText)
  return match?.[1]
}

export function parseWorkspaceMembers(workspaceText: string): string[] {
  const match = /\bmembers\s*:\s*\[([^\]]*)\]/.exec(workspaceText)
  if (!match) return []
  const members: string[] = []
  const re = /"([^"]+)"/g
  let current: RegExpExecArray | null
  while ((current = re.exec(match[1])) !== null) {
    members.push(current[1])
  }
  return members
}

export function sanitizeBloodPackageName(npmName: string): string {
  const base = npmName.split('/').pop() ?? npmName
  const cleaned = base.replace(/[^A-Za-z0-9_]/g, '_')
  if (!cleaned || /^[0-9]/.test(cleaned)) {
    return `blood_${cleaned || 'addon'}`
  }
  return cleaned
}

export async function resolveBloodPackage(
  cwd: string,
  manifestPathOption?: string,
): Promise<ResolvedBloodPackage> {
  if (manifestPathOption) {
    let manifestPath = resolve(cwd, manifestPathOption)
    try {
      if (statSync(manifestPath).isDirectory()) {
        manifestPath = join(manifestPath, 'package.blood')
      }
    } catch {
      // fall through to existence check below
    }
    if (!(await fileExists(manifestPath))) {
      throw new Error(
        `No crate found in manifest: ${manifestPathOption} (Blood package.blood not found at ${manifestPath})`,
      )
    }
    return readResolvedPackage(manifestPath)
  }

  const direct = join(cwd, 'package.blood')
  if (await fileExists(direct)) {
    return readResolvedPackage(direct)
  }

  const workspacePath = join(cwd, 'workspace.blood')
  if (await fileExists(workspacePath)) {
    const workspaceText = await readFile(workspacePath, 'utf8')
    const members = parseWorkspaceMembers(workspaceText)
    const candidates: ResolvedBloodPackage[] = []
    for (const member of members) {
      const dir = member === '.' ? cwd : resolve(cwd, member)
      const manifestPath = join(dir, 'package.blood')
      if (await fileExists(manifestPath)) {
        candidates.push(await readResolvedPackage(manifestPath))
      }
    }
    if (candidates.length === 1) return candidates[0]
    if (candidates.length > 1) {
      // Prefer the package that declares N-API exports.
      const withExports: ResolvedBloodPackage[] = []
      for (const candidate of candidates) {
        const sources = await findBloodSourceFiles(
          candidate.manifestDir,
          candidate.manifestText,
        )
        let hasExport = false
        for (const file of sources) {
          const text = stripBloodComments(await readFile(file, 'utf8'))
          if (
            /@derive\s*\(/.test(text) &&
            /\bnapi\.(Export|Async|Constructor|Method|Object)\b/.test(text)
          ) {
            hasExport = true
            break
          }
        }
        if (hasExport) withExports.push(candidate)
      }
      if (withExports.length === 1) return withExports[0]
      throw new Error(
        `Multiple Blood packages found in workspace ${cwd}; pass --manifest-path <package.blood>.`,
      )
    }
    throw new Error(
      `No crate found in manifest: package.blood (workspace ${workspacePath} has no member package.blood)`,
    )
  }

  throw new Error(
    `No crate found in manifest: package.blood (no package.blood in ${cwd})`,
  )
}

async function readResolvedPackage(
  manifestPath: string,
): Promise<ResolvedBloodPackage> {
  const manifestText = await readFile(manifestPath, 'utf8')
  const packageName = parseBloodPackageName(manifestText)
  if (!packageName) {
    throw new Error(`Blood package manifest has no name: ${manifestPath}`)
  }
  return {
    manifestDir: dirname(manifestPath),
    manifestPath,
    packageName,
    manifestText,
  }
}

/** The registration source `napi-blood build` writes next to the addon's own. */
export const GENERATED_REGISTRATION_FILE = 'napi_generated.blood'

const SKIPPED_SOURCE_DIRS = new Set([
  'node_modules',
  '.git',
  'target',
  'artifacts',
  'npm',
  '.blood',
  'dist',
])

export async function findBloodSourceFiles(
  manifestDir: string,
  manifestText: string,
): Promise<string[]> {
  const srcDir = parseBloodSourceDir(manifestText)
  const root = srcDir ? resolve(manifestDir, srcDir) : manifestDir
  const results: string[] = []
  const visit = async (dir: string, isRoot: boolean) => {
    if (!isRoot && existsSync(join(dir, 'package.blood'))) {
      // Nested workspace package (e.g. vendored napi core).
      return
    }
    let entries: Awaited<ReturnType<typeof readdirEntries>>
    try {
      entries = await readdirEntries(dir)
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKIPPED_SOURCE_DIRS.has(entry.name) && !isRoot) continue
        if (
          SKIPPED_SOURCE_DIRS.has(entry.name) &&
          isRoot &&
          srcDir === undefined
        ) {
          continue
        }
        await visit(join(dir, entry.name), false)
      } else if (entry.isFile() && entry.name.endsWith('.blood')) {
        if (entry.name.endsWith('_tests.blood')) continue
        if (entry.name === GENERATED_REGISTRATION_FILE) continue
        results.push(join(dir, entry.name))
      }
    }
  }
  await visit(root, true)
  return results
}

async function readdirEntries(dir: string) {
  const { readdir } = await import('node:fs/promises')
  const entries = await readdir(dir, { withFileTypes: true })
  return entries.map((entry) => ({
    name: entry.name,
    isDirectory: () => entry.isDirectory(),
    isFile: () => entry.isFile(),
  }))
}

export function stripBloodComments(source: string): string {
  const chars = [...source]
  let out = ''
  let i = 0
  let inString = false
  let stringQuote = ''
  while (i < chars.length) {
    const c = chars[i]
    const next = chars[i + 1]
    if (inString) {
      out += c
      if (c === '\\') {
        out += next ?? ''
        i += 2
        continue
      }
      if (c === stringQuote) {
        inString = false
      }
      i += 1
      continue
    }
    if (c === '"' || c === "'") {
      inString = true
      stringQuote = c
      out += c
      i += 1
      continue
    }
    if (c === '/' && next === '/') {
      const end = source.indexOf('\n', i)
      if (end === -1) break
      out += '\n'
      i = end + 1
      continue
    }
    if (c === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2)
      if (end === -1) break
      const chunk = source.slice(i, end + 2)
      out += chunk.replace(/[^\n]/g, ' ')
      i = end + 2
      continue
    }
    out += c
    i += 1
  }
  return out
}

function findMatchingParen(source: string, openIndex: number): number {
  let depth = 0
  let inString = false
  let quote = ''
  for (let i = openIndex; i < source.length; i++) {
    const ch = source[i]
    if (inString) {
      if (ch === '\\') {
        i += 1
      } else if (ch === quote) {
        inString = false
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      inString = true
      quote = ch
      continue
    }
    if (ch === '(') depth += 1
    else if (ch === ')') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

function skipAttributes(source: string, index: number): number {
  let i = index
  while (i < source.length) {
    while (i < source.length && /\s/.test(source[i])) i++
    if (source[i] !== '@') return i
    i += 1
    while (i < source.length && /[A-Za-z0-9_.]/.test(source[i])) i++
    while (i < source.length && /\s/.test(source[i])) i++
    if (source[i] === '(') {
      const close = findMatchingParen(source, i)
      if (close === -1) return source.length
      i = close + 1
    }
  }
  return i
}

function splitTopLevel(input: string, separator = ','): string[] {
  const parts: string[] = []
  let depth = 0
  let inString = false
  let quote = ''
  let start = 0
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (inString) {
      if (ch === '\\') i += 1
      else if (ch === quote) inString = false
      continue
    }
    if (ch === '"' || ch === "'") {
      inString = true
      quote = ch
      continue
    }
    if (ch === '(' || ch === '[' || ch === '{' || ch === '<') depth += 1
    else if (ch === ')' || ch === ']' || ch === '}' || ch === '>') depth -= 1
    else if (ch === separator && depth === 0) {
      parts.push(input.slice(start, i))
      start = i + 1
    }
  }
  parts.push(input.slice(start))
  return parts
}

function readReturnType(source: string, index: number): { type: string; end: number } {
  let i = index
  while (i < source.length && /[ \t]/.test(source[i])) i++
  if (!source.startsWith('->', i)) {
    return { type: '()', end: i }
  }
  i += 2
  const start = i
  let depth = 0
  let inString = false
  let quote = ''
  while (i < source.length) {
    const ch = source[i]
    if (inString) {
      if (ch === '\\') i += 1
      else if (ch === quote) inString = false
      i += 1
      continue
    }
    if (ch === '"' || ch === "'") {
      inString = true
      quote = ch
      i += 1
      continue
    }
    if (ch === '(' || ch === '[' || ch === '{' || ch === '<') {
      depth += 1
      i += 1
      continue
    }
    if (ch === ')' || ch === ']' || ch === '}' || ch === '>') {
      depth -= 1
      i += 1
      continue
    }
    if (depth === 0) {
      if (ch === '{' || ch === ';') break
      if (/\s/.test(ch) || ch === '\n') {
        let j = i
        while (j < source.length && /\s/.test(source[j])) j++
        if (
          source.startsWith('needs', j) ||
          source.startsWith('fails', j) ||
          source.startsWith('where', j) ||
          source[j] === '{' ||
          source[j] === ';'
        ) {
          break
        }
      }
    }
    i += 1
  }
  return { type: source.slice(start, i).trim(), end: i }
}

export interface BloodTypeContext {
  /** Names of `@derive(napi.Object)` structs and classes declared by the addon. */
  known?: ReadonlySet<string>
  /**
   * Where the type appears. A `napi.Buffer` parameter accepts any byte
   * container, so it is typed `Uint8Array`; everywhere else it is a `Buffer`.
   */
  position?: 'param' | 'return' | 'field'
}

function stripNamespace(compact: string): string {
  return compact.replace(/^(?:[a-z_][a-zA-Z0-9_]*\.)+(?=[A-Z])/, '')
}

export function bloodTypeToTs(
  rawType: string,
  isReturn = false,
  context: BloodTypeContext = {},
): string {
  const position = context.position ?? (isReturn ? 'return' : 'param')
  const nested = (inner: string, innerPosition = position) =>
    bloodTypeToTs(inner, innerPosition === 'return', {
      known: context.known,
      position: innerPosition,
    })
  const type = rawType.trim()
  if (!type || type === '()' || type === 'Unit' || type === 'unit') {
    return 'void'
  }
  const compact = type.replace(/\s+/g, '')
  if (compact === 'bool' || compact === 'Bool') return 'boolean'
  if (compact === 'str' || compact === 'Str' || compact === 'std.text.Str' || compact === 'String') {
    return 'string'
  }
  if (
    /^(i8|i16|i32|i64|isize|u8|u16|u32|u64|usize|f16|f32|f64)$/.test(compact) ||
    /^(std\.)?(i8|i16|i32|i64|u8|u16|u32|u64|f16|f32|f64)$/.test(compact)
  ) {
    return 'number'
  }
  if (compact === 'Value' || compact === 'napi.Value' || compact === 'std.ffi.CFn') {
    return 'unknown'
  }
  for (const prefix of ['Option<', 'std.Option<']) {
    if (compact.startsWith(prefix) && compact.endsWith('>')) {
      const ts = nested(compact.slice(prefix.length, -1))
      if (position === 'param') return `${ts} | null | undefined`
      return `${ts} | null`
    }
  }
  for (const prefix of ['Vec<', 'std.Vec<']) {
    if (compact.startsWith(prefix) && compact.endsWith('>')) {
      // Elements convert through `napi.Object`, which only reads real Buffers.
      const elementPosition = position === 'param' ? 'field' : position
      return `Array<${nested(compact.slice(prefix.length, -1), elementPosition)}>`
    }
  }
  if (compact === 'napi.Buffer' || compact === 'Buffer') {
    return position === 'param' ? 'Uint8Array' : 'Buffer'
  }
  if (
    compact === 'Buf' ||
    compact === 'std.buf.Buf' ||
    compact.startsWith('std.buf.Buf<')
  ) {
    return 'Buffer'
  }
  if (compact.startsWith('[') && compact.endsWith(']')) {
    let inner = compact.slice(1, -1)
    const semi = findTopLevelChar(inner, ';')
    if (semi !== -1) inner = inner.slice(0, semi)
    return `Array<${nested(inner)}>`
  }
  if (compact.startsWith('(') && compact.endsWith(')')) {
    const items = splitTopLevel(compact.slice(1, -1)).filter(
      (part) => part.trim().length > 0,
    )
    if (items.length === 0) return 'void'
    return `[${items.map((item) => nested(item)).join(', ')}]`
  }
  const bare = stripNamespace(compact)
  if (context.known?.has(bare)) return bare
  return 'unknown'
}

function findTopLevelChar(input: string, target: string): number {
  let depth = 0
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (ch === '(' || ch === '[' || ch === '{' || ch === '<') depth += 1
    else if (ch === ')' || ch === ']' || ch === '}' || ch === '>') depth -= 1
    else if (ch === target && depth === 0) return i
  }
  return -1
}

interface ParsedFunction {
  /** Full name as written, e.g. `add` or `Counter.add`. */
  name: string
  params: BloodParam[]
  /** The first parameter is declared `mut`. */
  firstIsMut: boolean
  returnType: string
}

function parseFunctionAt(source: string, index: number): ParsedFunction | undefined {
  let i = index
  while (i < source.length && /\s/.test(source[i])) i++
  if (source.startsWith('pub', i) && /\bpub\b/.test(source.slice(i, i + 4))) {
    i += 3
    while (i < source.length && /\s/.test(source[i])) i++
  }
  if (!source.startsWith('fn', i) || /[A-Za-z0-9_]/.test(source[i + 2] ?? '')) {
    return undefined
  }
  i += 2
  while (i < source.length && /\s/.test(source[i])) i++
  const nameMatch = /^([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)/.exec(
    source.slice(i),
  )
  if (!nameMatch) return undefined
  const name = nameMatch[1]
  i += name.length
  while (i < source.length && /\s/.test(source[i])) i++
  if (source[i] === '<') {
    let depth = 0
    for (; i < source.length; i++) {
      if (source[i] === '<') depth += 1
      else if (source[i] === '>') {
        depth -= 1
        if (depth === 0) {
          i += 1
          break
        }
      }
    }
    while (i < source.length && /\s/.test(source[i])) i++
  }
  if (source[i] !== '(') return undefined
  const close = findMatchingParen(source, i)
  if (close === -1) return undefined
  const paramsText = source.slice(i + 1, close)
  const params: BloodParam[] = []
  let firstIsMut = false
  if (paramsText.trim().length > 0) {
    for (const partRaw of splitTopLevel(paramsText)) {
      let part = partRaw.trim()
      if (!part) continue
      const isMut = /^mut\s+/.test(part)
      part = part.replace(/^(?:mut|move)\s+/, '')
      const colon = findTopLevelChar(part, ':')
      if (colon === -1) continue
      const paramName = part.slice(0, colon).trim()
      const paramType = part.slice(colon + 1).trim()
      if (!paramName || !paramType) continue
      if (params.length === 0) firstIsMut = isMut
      params.push({ name: paramName, type: paramType })
    }
  }
  const returnInfo = readReturnType(source, close + 1)
  return { name, params, firstIsMut, returnType: returnInfo.type || '()' }
}

function findMatchingBrace(source: string, openIndex: number): number {
  let depth = 0
  let inString = false
  let quote = ''
  for (let i = openIndex; i < source.length; i++) {
    const ch = source[i]
    if (inString) {
      if (ch === '\\') i += 1
      else if (ch === quote) inString = false
      continue
    }
    if (ch === '"' || ch === "'") {
      inString = true
      quote = ch
      continue
    }
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

interface ParsedStruct {
  name: string
  fields: BloodParam[]
}

function parseStructAt(source: string, index: number): ParsedStruct | undefined {
  const head = /^\s*(?:pub\s+|priv\s+)?(?:linear\s+)?struct\s+([A-Za-z_][A-Za-z0-9_]*)\s*/.exec(
    source.slice(index),
  )
  if (!head) return undefined
  const open = index + head[0].length
  if (source[open] !== '{') return undefined
  const close = findMatchingBrace(source, open)
  if (close === -1) return undefined
  // Fields are separated by commas or by line breaks.
  const body = source.slice(open + 1, close)
  const fields: BloodParam[] = []
  for (const line of splitTopLevel(body, '\n')) {
    for (const partRaw of splitTopLevel(line)) {
      let part = partRaw.trim()
      if (!part) continue
      part = part.slice(skipAttributes(part, 0)).trim()
      part = part.replace(/^(?:pub|priv)\s+/, '')
      const colon = findTopLevelChar(part, ':')
      if (colon === -1) continue
      const fieldName = part.slice(0, colon).trim()
      let fieldType = part.slice(colon + 1).trim()
      const defaultAt = findTopLevelChar(fieldType, '=')
      if (defaultAt !== -1) fieldType = fieldType.slice(0, defaultAt).trim()
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(fieldName) || !fieldType) continue
      fields.push({ name: fieldName, type: fieldType })
    }
  }
  return { name: head[1], fields }
}

function isOptionType(type: string): boolean {
  return /^(?:std\.)?Option<.*>$/.test(type.replace(/\s+/g, ''))
}

function snakeCase(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase()
}

/**
 * The JavaScript name of a method: `Counter.add` and `counter_add` are both
 * `add` on class `Counter`; any other function keeps its own name.
 */
export function methodJsName(fnName: string, className: string): string {
  const last = fnName.split('.').pop() ?? fnName
  if (fnName.includes('.')) return last
  const prefix = `${snakeCase(className)}_`
  if (last.startsWith(prefix) && last.length > prefix.length) {
    return last.slice(prefix.length)
  }
  return last
}

function classNameOf(type: string): string | undefined {
  const bare = stripNamespace(type.replace(/\s+/g, ''))
  return /^[A-Z][A-Za-z0-9_]*$/.test(bare) ? bare : undefined
}

function renderParams(params: BloodParam[], known: ReadonlySet<string>): string {
  return params
    .map((param) => {
      const tsType = bloodTypeToTs(param.type, false, { known, position: 'param' })
      return `${param.name}${isOptionType(param.type) ? '?' : ''}: ${tsType}`
    })
    .join(', ')
}

function renderReturn(returnType: string, known: ReadonlySet<string>): string {
  if (returnType === '()' || returnType === '') return 'void'
  return bloodTypeToTs(returnType, true, { known, position: 'return' })
}

/**
 * Fills in the TypeScript text of every entry. Types that name a
 * `@derive(napi.Object)` struct or a class of the same addon resolve to it, so
 * this runs again once the entries of all source files are known.
 */
export function resolveBloodExportTypes(exports: BloodExport[]): BloodExport[] {
  const known = new Set(
    exports.filter((entry) => entry.kind !== 'function').map((entry) => entry.ident),
  )
  for (const entry of exports) {
    if (entry.kind === 'interface') {
      for (const field of entry.fields ?? []) {
        field.tsType = bloodTypeToTs(field.type, false, { known, position: 'field' })
      }
      continue
    }
    entry.tsParams = renderParams(entry.params, known)
    entry.tsReturn =
      entry.kind === 'class' ? entry.ident : renderReturn(entry.returnType, known)
    if (entry.async) entry.tsReturn = `Promise<${entry.tsReturn}>`
    for (const method of entry.methods ?? []) {
      method.tsParams = renderParams(method.params, known)
      method.tsReturn = renderReturn(method.returnType, known)
    }
  }
  return exports
}

function classEntry(exports: BloodExport[], name: string): BloodExport {
  let entry = exports.find((item) => item.kind === 'class' && item.ident === name)
  if (!entry) {
    entry = {
      kind: 'class',
      name,
      ident: name,
      params: [],
      returnType: name,
      tsParams: '',
      tsReturn: name,
      hasConstructor: false,
      methods: [],
    }
    exports.push(entry)
  }
  return entry
}

/** Merges `incoming` into `exports`, joining the parts of a class found apart. */
function mergeBloodExports(exports: BloodExport[], incoming: BloodExport[]) {
  for (const entry of incoming) {
    if (entry.kind === 'class') {
      const target = classEntry(exports, entry.ident)
      if (entry.hasConstructor && !target.hasConstructor) {
        target.hasConstructor = true
        target.params = entry.params
        target.constructorIdent = entry.constructorIdent
        target.constructorNamespace = entry.constructorNamespace
      }
      for (const method of entry.methods ?? []) {
        if (!target.methods!.some((item) => item.name === method.name)) {
          target.methods!.push(method)
        }
      }
      continue
    }
    if (exports.some((item) => item.ident === entry.ident)) continue
    exports.push(entry)
  }
}

/** The `namespace` a source file declares, if any. Expects comments stripped. */
export function parseBloodNamespace(stripped: string): string | undefined {
  return /^\s*namespace\s+([A-Za-z_][A-Za-z0-9_.]*)/m.exec(stripped)?.[1]
}

export function parseBloodExportsFromSource(source: string): BloodExport[] {
  const stripped = stripBloodComments(source)
  const namespace = parseBloodNamespace(stripped)
  const exports: BloodExport[] = []
  const deriveRe = /@derive\s*\(/g
  let match: RegExpExecArray | null
  while ((match = deriveRe.exec(stripped)) !== null) {
    const open = stripped.indexOf('(', match.index)
    const close = findMatchingParen(stripped, open)
    if (close === -1) continue
    const args = stripped.slice(open + 1, close)
    deriveRe.lastIndex = close + 1
    const isExport =
      /\bnapi\.Export\b/.test(args) ||
      /(?:^|[,(\s])Export(?:\s*[,)]|$)/.test(args)
    const isAsync = /\bnapi\.Async\b/.test(args)
    const isConstructor = /\bnapi\.Constructor\b/.test(args)
    const isMethod = /\bnapi\.Method\b/.test(args)
    const isObject = /\bnapi\.Object\b/.test(args)
    if (!isExport && !isAsync && !isConstructor && !isMethod && !isObject) continue
    const itemStart = skipAttributes(stripped, close + 1)

    if (isObject) {
      const parsed = parseStructAt(stripped, itemStart)
      if (!parsed) continue
      mergeBloodExports(exports, [
        {
          kind: 'interface',
          name: parsed.name,
          ident: parsed.name,
          params: [],
          returnType: parsed.name,
          tsParams: '',
          tsReturn: parsed.name,
          fields: parsed.fields.map((field) => ({
            name: field.name,
            type: field.type,
            tsType: '',
            optional: isOptionType(field.type),
          })),
        },
      ])
      continue
    }

    const parsed = parseFunctionAt(stripped, itemStart)
    if (!parsed) continue
    if (isConstructor) {
      const className = classNameOf(parsed.returnType)
      if (!className) continue
      const entry = classEntry(exports, className)
      if (!entry.hasConstructor) {
        entry.hasConstructor = true
        entry.params = parsed.params
        entry.constructorIdent = parsed.name
        entry.constructorNamespace = namespace
      }
      continue
    }
    if (isMethod) {
      const className = parsed.params.length
        ? classNameOf(parsed.params[0].type)
        : undefined
      if (!className) continue
      const entry = classEntry(exports, className)
      const jsName = methodJsName(parsed.name, className)
      if (!entry.methods!.some((item) => item.name === jsName)) {
        entry.methods!.push({
          name: jsName,
          ident: parsed.name,
          namespace,
          params: parsed.params.slice(1),
          returnType: parsed.returnType,
          tsParams: '',
          tsReturn: '',
        })
      }
      continue
    }
    const ident = parsed.name.split('.').pop() ?? parsed.name
    mergeBloodExports(exports, [
      {
        kind: 'function',
        name: ident,
        ident,
        namespace,
        params: parsed.params,
        returnType: parsed.returnType,
        tsParams: '',
        tsReturn: '',
        ...(isAsync ? { async: true } : {}),
      },
    ])
  }
  return resolveBloodExportTypes(exports)
}

export async function collectBloodExports(
  manifestDir: string,
  manifestText: string,
): Promise<BloodExport[]> {
  const files = await findBloodSourceFiles(manifestDir, manifestText)
  const exports: BloodExport[] = []
  for (const file of files) {
    const source = await readFile(file, 'utf8')
    mergeBloodExports(exports, parseBloodExportsFromSource(source))
  }
  return resolveBloodExportTypes(exports)
}

export function resolveBloodBinary(): string {
  if (process.env.BLOOD_BIN) return process.env.BLOOD_BIN
  const pathDirs = (process.env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':')
  const name = process.platform === 'win32' ? 'blood.exe' : 'blood'
  for (const dir of pathDirs) {
    if (dir && existsSync(join(dir, name))) return join(dir, name)
  }
  const homeCandidate = join(homedir(), '.blood', 'bin', name)
  if (existsSync(homeCandidate)) return homeCandidate
  return name
}
