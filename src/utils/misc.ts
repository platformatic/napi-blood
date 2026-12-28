import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

export function serializeJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

export const readFileAsync = readFile
export { readdir as readdirAsync }

export async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

export function pathExistsSync(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false
    }
    throw error
  }
}

export async function readJsonFile<T = any>(path: string): Promise<T> {
  const content = await readFile(path, 'utf8')
  return JSON.parse(content) as T
}

export async function writeFileAtomic(path: string, content: string | Buffer) {
  const dir = dirname(path)
  await mkdir(dir, { recursive: true })
  const tmp = join(
    dir,
    `.${basename(path)}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`,
  )
  await writeFile(tmp, content)
  await rename(tmp, path)
}

export async function writeJsonAtomic(path: string, value: unknown) {
  await writeFileAtomic(path, serializeJson(value))
}

export async function mkdirAsync(path: string) {
  await mkdir(path, { recursive: true })
}

export async function removePath(path: string) {
  await rm(path, { recursive: true, force: true })
}

export function pathIsWithin(root: string, path: string, allowRoot = false) {
  const rel = relative(resolve(root), resolve(path))
  return (
    (allowRoot && rel === '') ||
    (rel !== '' && rel !== '..' && rel !== '..' + sep && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
  )
}

export function assertSafeManagedPathSegment(value: string, label: string) {
  if (
    value.length === 0 ||
    value === '.' ||
    value === '..' ||
    value.includes('\0') ||
    value.includes('/') ||
    value.includes('\\') ||
    isAbsolute(value) ||
    basename(value) !== value
  ) {
    throw new Error(`${label} must be a single filesystem path segment: ${value}`)
  }
}

export function resolvePackageJsonPath(cwd: string, packageJsonPath = 'package.json') {
  return isAbsolute(packageJsonPath) ? packageJsonPath : resolve(cwd, packageJsonPath)
}

export function resolveWithinRoot(root: string, relativePath: string, label: string) {
  const normalized = relativePath.replaceAll('\\', '/')
  if (
    normalized.length === 0 ||
    isAbsolute(relativePath) ||
    normalized.split('/').some((segment) => segment === '..')
  ) {
    throw new Error(`${label} escapes its package directory: ${relativePath}`)
  }
  const absolute = resolve(root, normalized)
  if (!pathIsWithin(root, absolute)) {
    throw new Error(`${label} escapes its package directory: ${relativePath}`)
  }
  return absolute
}

export function readNpmPackFiles(packageDir: string, packageDescription: string) {
  let output: string
  try {
    output = execFileSync(
      'npm',
      ['pack', '--dry-run', '--json', '--ignore-scripts'],
      {
        cwd: packageDir,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
  } catch (error) {
    throw new Error(
      `Failed to validate the ${packageDescription} with npm pack --dry-run. Ensure npm is available and the package can be packed.`,
      { cause: error },
    )
  }
  return parseNpmPackFiles(output)
}

export function parseNpmPackFiles(output: string): Set<string> {
  const parsedResult: unknown = JSON.parse(output)
  const asRecord = (value: unknown) =>
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined
  const packResults = Array.isArray(parsedResult)
    ? parsedResult
    : Object.values(asRecord(parsedResult) ?? {})
  const files = asRecord(packResults[0])?.files
  if (!Array.isArray(files)) {
    throw new Error('npm pack returned an unexpected JSON result')
  }
  return new Set(
    files
      .map((file) => asRecord(file)?.path)
      .filter((path): path is string => typeof path === 'string')
      .map((path) => path.replaceAll('\\', '/').replace(/^\.\//, '')),
  )
}

export function readTextSyncIfExists(path: string): string | undefined {
  try {
    const stats = lstatSync(path)
    return stats.isFile() ? readFileSync(path, 'utf8') : undefined
  } catch {
    return undefined
  }
}

export { CLI_VERSION } from './log.ts'


export async function updatePackageJson(
  path: string,
  update: Record<string, unknown>,
) {
  const content = await readFile(path, 'utf8')
  const parsed = JSON.parse(content) as Record<string, unknown>
  const mergeObjects = (current: unknown, patch: unknown): unknown => {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      return patch
    }
    const base =
      current && typeof current === 'object' && !Array.isArray(current)
        ? { ...(current as Record<string, unknown>) }
        : {}
    for (const [key, value] of Object.entries(
      patch as Record<string, unknown>,
    )) {
      base[key] = mergeObjects(base[key], value)
    }
    return base
  }
  const merged = mergeObjects(parsed, update) as Record<string, unknown>
  await writeFile(path, serializeJson(merged))
}

export interface FileIdentity {
  dev: string
  ino: string
}

export function statIdentitiesMatch(
  owned: { dev: bigint | number | string; ino: bigint | number | string },
  other:
    | { dev: bigint | number | string; ino: bigint | number | string }
    | undefined,
): boolean {
  if (!owned || !other) return false
  return (
    String(owned.dev) === String(other.dev) &&
    String(owned.ino) === String(other.ino)
  )
}

export function snapshotLeftoverIsTransactionOwned(
  stats:
    | {
        isFile?: () => boolean
        dev: bigint | number | string
        ino: bigint | number | string
      }
    | undefined,
  identity: FileIdentity,
): boolean {
  if (!stats || (typeof stats.isFile === 'function' && !stats.isFile())) {
    return false
  }
  return String(stats.dev) === identity.dev && String(stats.ino) === identity.ino
}

export async function retireFailedSnapshotLeftover(
  destination: string,
  identity: FileIdentity,
  onBeforeRetire?: () => Promise<void> | void,
): Promise<{ outcome: 'removed' | 'missing' | 'kept' }> {
  const { lstat } = await import('node:fs/promises')
  const readIdentity = async () => {
    try {
      return await lstat(destination, { bigint: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
  }
  const before = await readIdentity()
  if (!before) return { outcome: 'missing' }
  if (!snapshotLeftoverIsTransactionOwned(before, identity)) {
    return { outcome: 'kept' }
  }
  if (onBeforeRetire) await onBeforeRetire()
  const current = await readIdentity()
  if (!current) return { outcome: 'removed' }
  if (!snapshotLeftoverIsTransactionOwned(current, identity)) {
    return { outcome: 'kept' }
  }
  const tombstone = `${destination}.retire-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`
  try {
    await rename(destination, tombstone)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { outcome: 'missing' }
    }
    throw error
  }
  const moved = await lstat(tombstone, { bigint: true }).catch(() => undefined)
  if (!snapshotLeftoverIsTransactionOwned(moved, identity)) {
    if (moved) {
      await rename(tombstone, destination).catch(() => undefined)
    }
    return { outcome: 'kept' }
  }
  await rm(tombstone, { force: true })
  return { outcome: 'removed' }
}

export interface FilesystemSnapshotState {
  hash: string
  mode: number
  size: number
  dev: bigint
  ino: bigint
  mtimeNs: bigint
  ctimeNs: bigint
}

export async function snapshotFileSystemTransactionInput(
  source: string,
  destination: string,
  _optionA?: unknown,
  _optionB?: unknown,
  mode = 0o600,
  _verify = true,
  _optionC?: unknown,
  _optionD?: unknown,
  onAfterCopy?: (attempt: number) => Promise<void> | void,
): Promise<FilesystemSnapshotState> {
  const { createHash } = await import('node:crypto')
  const { copyFile, lstat, rm } = await import('node:fs/promises')
  const temporaryPath = `${destination}.snapshot-${process.pid}-${Math.random().toString(36).slice(2)}`
  const maxAttempts = 3
  let previousAttemptHash: string | undefined
  let previousStable = false
  let previousHardDrift = false
  let lastDriftFields: string[] = []
  let lastHardMessage = ''

  const fail = async (message: string): Promise<never> => {
    await rm(temporaryPath, { force: true }).catch(() => undefined)
    throw new Error(
      `Filesystem transaction source changed while it was snapshotted: ${source} (${message})`,
    )
  }

  try {
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const before = await lstat(source, { bigint: true })
      const bytes = await readFile(source)
      const hash = createHash('sha256').update(bytes).digest('hex')
      if (onAfterCopy) await onAfterCopy(attempt)
      const after = await lstat(source, { bigint: true })

      if (before.dev !== after.dev || before.ino !== after.ino) {
        return await fail(
          `path identity ${before.dev}/${before.ino} -> ${after.dev}/${after.ino}`,
        )
      }

      const hardFields: string[] = []
      if (before.size !== after.size) {
        hardFields.push(`size ${before.size} -> ${after.size}`)
      }
      if (BigInt(bytes.length) !== after.size) {
        hardFields.push(
          `bytesRead ${bytes.length} != size ${after.size}`,
        )
      }
      if (hardFields.length > 0) {
        lastHardMessage = hardFields.join(', ')
        return await fail(lastHardMessage)
      }

      const driftFields: string[] = []
      if (before.mtimeNs !== after.mtimeNs) {
        driftFields.push(`mtimeNs ${before.mtimeNs} -> ${after.mtimeNs}`)
      }
      if (before.ctimeNs !== after.ctimeNs) {
        driftFields.push(`ctimeNs ${before.ctimeNs} -> ${after.ctimeNs}`)
      }
      if (before.mode !== after.mode) {
        driftFields.push(`mode ${before.mode} -> ${after.mode}`)
      }
      if (
        previousAttemptHash !== undefined &&
        previousAttemptHash !== hash &&
        (previousHardDrift || driftFields.length > 0 || !previousStable)
      ) {
        driftFields.push(`contentHash ${previousAttemptHash} -> ${hash}`)
      }

      const metadataStable = driftFields.length === 0
      const hashAgrees =
        previousAttemptHash === undefined || previousAttemptHash === hash
      if (metadataStable && hashAgrees) {
        await copyFile(source, temporaryPath)
        const { chmod } = await import('node:fs/promises')
        await chmod(temporaryPath, mode)
        await rename(temporaryPath, destination)
        return {
          hash,
          mode: Number(after.mode & 0o7777n),
          size: Number(after.size),
          dev: after.dev,
          ino: after.ino,
          mtimeNs: after.mtimeNs,
          ctimeNs: after.ctimeNs,
        }
      }

      lastDriftFields = driftFields
      previousHardDrift = driftFields.length > 0
      previousStable = metadataStable
      previousAttemptHash = hash
    }

    const suffix = `still drifting after ${maxAttempts} snapshot attempts`
    if (lastDriftFields.length > 0) {
      return await fail(`${lastDriftFields.join(', ')}, ${suffix}`)
    }
    return await fail(suffix)
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => undefined)
    throw error
  }
}
