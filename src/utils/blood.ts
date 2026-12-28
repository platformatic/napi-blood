import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { readFile } from 'node:fs/promises'

import { fileExists } from './misc.ts'

export interface BloodParam {
  name: string
  type: string
}

export interface BloodExport {
  name: string
  ident: string
  params: BloodParam[]
  returnType: string
  tsParams: string
  tsReturn: string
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
          if (/@derive\s*\(/.test(text) && /\bnapi\.Export\b/.test(text)) {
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

export function bloodTypeToTs(rawType: string, isReturn = false): string {
  const type = rawType.trim()
  if (!type || type === '()' || type === 'Unit' || type === 'unit') {
    return 'void'
  }
  const compact = type.replace(/\s+/g, '')
  const withoutModule = compact.replace(/^[a-zA-Z_][a-zA-Z0-9_]*\.(?=[A-Z])/, '')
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
  if (compact.startsWith('Option<') && compact.endsWith('>')) {
    const inner = compact.slice('Option<'.length, -1)
    const ts = bloodTypeToTs(inner, isReturn)
    if (isReturn) return `${ts} | null`
    return `${ts} | null | undefined`
  }
  if (compact.startsWith('Vec<') && compact.endsWith('>')) {
    const inner = compact.slice('Vec<'.length, -1)
    return `Array<${bloodTypeToTs(inner)}>`
  }
  if (compact.startsWith('std.Vec<') && compact.endsWith('>')) {
    const inner = compact.slice('std.Vec<'.length, -1)
    return `Array<${bloodTypeToTs(inner)}>`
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
    return `Array<${bloodTypeToTs(inner)}>`
  }
  if (compact.startsWith('(') && compact.endsWith(')')) {
    const items = splitTopLevel(compact.slice(1, -1)).filter(
      (part) => part.trim().length > 0,
    )
    if (items.length === 0) return 'void'
    return `[${items.map((item) => bloodTypeToTs(item)).join(', ')}]`
  }
  if (withoutModule.startsWith('napi.')) return 'unknown'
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

function parseFunctionAt(source: string, index: number): BloodExport | undefined {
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
  const nameMatch = /^([A-Za-z_][A-Za-z0-9_]*)/.exec(source.slice(i))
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
  if (paramsText.trim().length > 0) {
    for (const partRaw of splitTopLevel(paramsText)) {
      let part = partRaw.trim()
      if (!part) continue
      part = part.replace(/^mut\s+/, '')
      const colon = findTopLevelChar(part, ':')
      if (colon === -1) continue
      const paramName = part.slice(0, colon).trim().replace(/^mut\s+/, '')
      const paramType = part.slice(colon + 1).trim()
      if (!paramName || !paramType) continue
      params.push({ name: paramName, type: paramType })
    }
  }
  const returnInfo = readReturnType(source, close + 1)
  const returnType = returnInfo.type || '()'
  const tsParts = params.map((param) => {
    const tsType = bloodTypeToTs(param.type)
    const optional =
      /^Option<.*>$/.test(param.type.replace(/\s+/g, '')) ? '?' : ''
    return `${param.name}${optional}: ${tsType}`
  })
  const tsReturn = returnType === '()' || returnType === '' ? 'void' : bloodTypeToTs(returnType, true)
  return {
    name,
    ident: name,
    params,
    returnType,
    tsParams: tsParts.join(', '),
    tsReturn,
  }
}

export function parseBloodExportsFromSource(source: string): BloodExport[] {
  const stripped = stripBloodComments(source)
  const exports: BloodExport[] = []
  const deriveRe = /@derive\s*\(/g
  let match: RegExpExecArray | null
  while ((match = deriveRe.exec(stripped)) !== null) {
    const open = stripped.indexOf('(', match.index)
    const close = findMatchingParen(stripped, open)
    if (close === -1) continue
    const args = stripped.slice(open + 1, close)
    const isExport =
      /\bnapi\.Export\b/.test(args) ||
      /(?:^|[,(\s])Export(?:\s*[,)]|$)/.test(args)
    deriveRe.lastIndex = close + 1
    if (!isExport) continue
    const fnStart = skipAttributes(stripped, close + 1)
    const parsed = parseFunctionAt(stripped, fnStart)
    if (parsed) exports.push(parsed)
  }
  return exports
}

export async function collectBloodExports(
  manifestDir: string,
  manifestText: string,
): Promise<BloodExport[]> {
  const files = await findBloodSourceFiles(manifestDir, manifestText)
  const exports: BloodExport[] = []
  const seen = new Set<string>()
  for (const file of files) {
    const source = await readFile(file, 'utf8')
    for (const entry of parseBloodExportsFromSource(source)) {
      if (seen.has(entry.ident)) continue
      seen.add(entry.ident)
      exports.push(entry)
    }
  }
  return exports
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
