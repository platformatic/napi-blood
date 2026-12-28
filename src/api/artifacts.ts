import { lstat, mkdir, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'

import { readNapiConfig } from '../utils/config.ts'
import {
  AVAILABLE_TARGETS,
  emscriptenEnvironmentSupportsBrowser,
  emscriptenPackageLayout,
  isWasmArtifact,
  isWasmTarget,
  parseTriple,
  wasiLoaderSuffix,
  wasiTargetHasThreads,
  type Target,
} from '../utils/target.ts'
import { fileExists, pathIsWithin, resolveWithinRoot, writeFileAtomic } from '../utils/misc.ts'
import {
  parseWasiArtifactMetadata,
  readWasiArtifactMetadata,
} from '../utils/wasi-metadata.ts'
import { createWasiBrowserEntry } from './build.ts'

export interface ArtifactsOptions {
  cwd?: string
  packageJsonPath?: string
  configPath?: string
  npmDir?: string
  outputDir?: string
  buildOutputDir?: string
}

interface WasiArtifactSource {
  dir: string
  files: Map<string, string>
}

interface PendingWrite {
  content: Buffer
  source: string
}

const supportedArtifactTargets = AVAILABLE_TARGETS.map(parseTriple)

function applyDefaultArtifactsOptions(options: ArtifactsOptions) {
  return {
    cwd: process.cwd(),
    packageJsonPath: 'package.json',
    npmDir: 'npm',
    outputDir: 'artifacts',
    ...options,
  }
}

function artifactName(binaryName: string, target: Target) {
  const extension = isWasmArtifact(target) ? 'wasm' : 'node'
  return `${binaryName}.${target.platformArchABI}.${extension}`
}

function artifactPlatformArchABI(identity: string) {
  return parse(identity).name.split('.').pop()!
}

export function requiredWasiFiles(binaryName: string, target: Target) {
  const loaderSuffix = wasiLoaderSuffix(target.platformArchABI)
  const files = [
    `${binaryName}.${loaderSuffix}.cjs`,
    `${binaryName}.${loaderSuffix}.d.cts`,
    `${binaryName}.${loaderSuffix}-browser.js`,
  ]
  if (wasiTargetHasThreads(target)) {
    files.push('wasi-worker.mjs', 'wasi-worker-browser.mjs')
  } else {
    files.push(
      `${binaryName}.${loaderSuffix}-deferred.js`,
      `${binaryName}.${loaderSuffix}-deferred.d.ts`,
    )
  }
  return files
}

export function requiredEmscriptenFiles(
  binaryName: string,
  target: Pick<Target, 'platformArchABI'>,
  supportsBrowser: boolean,
) {
  return emscriptenPackageLayout(
    binaryName,
    target.platformArchABI,
    supportsBrowser,
  ).loaderFiles
}

export function allManagedWasiFiles(binaryName: string, target: Target) {
  return allManagedWasiFilesForSuffix(
    binaryName,
    wasiLoaderSuffix(target.platformArchABI),
  )
}

export function allManagedWasiFilesForSuffix(
  binaryName: string,
  loaderSuffix: string,
) {
  return [
    `${binaryName}.${loaderSuffix}.cjs`,
    `${binaryName}.${loaderSuffix}.d.cts`,
    `${binaryName}.${loaderSuffix}-browser.js`,
    `${binaryName}.${loaderSuffix}-deferred.js`,
    `${binaryName}.${loaderSuffix}-deferred.d.ts`,
    'wasi-worker.mjs',
    'wasi-worker-browser.mjs',
  ]
}

export function allManagedEmscriptenFiles(
  binaryName: string,
  target: Pick<Target, 'platformArchABI'>,
) {
  return requiredEmscriptenFiles(binaryName, target, true)
}

async function findArtifactSource(
  candidateDirs: string[],
  target: Target,
  requiredFiles: string[],
  optionalFiles: string[] = [],
): Promise<WasiArtifactSource> {
  const failures: string[] = []
  for (const dir of candidateDirs) {
    const files = new Map<string, string>()
    const missing: string[] = []
    for (const fileName of requiredFiles) {
      const path = join(dir, fileName)
      if (await fileExists(path)) {
        files.set(fileName, path)
      } else {
        missing.push(fileName)
      }
    }
    for (const fileName of optionalFiles) {
      const path = join(dir, fileName)
      if (await fileExists(path)) {
        files.set(fileName, path)
      }
    }
    if (missing.length === 0) {
      return { dir, files }
    }
    const failure = `${dir} (missing ${missing.join(', ')})`
    if (files.size > 0) {
      throw new Error(
        `Incomplete artifact source found for ${target.triple}: ${failure}`,
      )
    }
    failures.push(failure)
  }
  throw new Error(
    `No complete artifact source found for ${target.triple}: ${failures.join('; ')}`,
  )
}

function addPendingWrite(
  writes: Map<string, PendingWrite>,
  destination: string,
  source: string,
  content: Buffer,
) {
  const existing = writes.get(destination)
  if (existing) {
    if (!existing.content.equals(content)) {
      throw new Error(
        `Conflicting artifacts target ${destination}: ${existing.source} and ${source}`,
      )
    }
    return
  }
  writes.set(destination, { content, source })
}

async function regularFileExists(path: string) {
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

async function canonicalizeManagedPackagePath(path: string) {
  const suffix: string[] = []
  let current = resolve(path)
  for (;;) {
    try {
      const canonical = await realpath(current)
      return resolve(canonical, ...suffix.reverse())
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error
      const parent = dirname(current)
      if (parent === current) return resolve(path)
      suffix.push(relative(parent, current))
      current = parent
    }
  }
}

function resolveArtifactRelativePath(
  root: string,
  entry: string,
  description: string,
) {
  if (!entry || isAbsolute(entry)) {
    throw new Error(
      `${description} must be a non-empty relative path: ${entry}`,
    )
  }
  const absolute = resolve(root, entry)
  const relativePath = relative(root, absolute)
  if (
    relativePath === '' ||
    relativePath === '..' ||
    relativePath.startsWith(`..${sep}`) ||
    isAbsolute(relativePath)
  ) {
    throw new Error(`${description} escapes its output directory: ${entry}`)
  }
  return { absolute, relative: relativePath }
}

async function resolvePackageRootEntry(
  packageRoot: string,
  entry: string,
  description: string,
) {
  const resolved = resolveArtifactRelativePath(packageRoot, entry, description)
  const canonicalRoot = await canonicalizeManagedPackagePath(packageRoot)
  const canonical = await canonicalizeManagedPackagePath(resolved.absolute)
  if (!pathIsWithin(canonicalRoot, canonical, true)) {
    throw new Error(
      `${description} resolves outside the package root through a symlinked path: ${entry}`,
    )
  }
  return resolved
}

function packageRootEntryCandidates(packageMain: string | undefined) {
  return [
    ...(packageMain && /\.[cm]?js$/i.test(packageMain) ? [packageMain] : []),
    'index.js',
  ]
}

function packageExportTargets(exportsField: unknown): {
  runtime: string[]
  auxiliary: string[]
} {
  const runtime = new Set<string>()
  const auxiliary = new Set<string>()
  const collect = (value: unknown, isAuxiliary: boolean) => {
    if (typeof value === 'string') {
      ;(isAuxiliary ? auxiliary : runtime).add(value)
      return
    }
    if (Array.isArray(value)) {
      for (const item of value) collect(item, isAuxiliary)
      return
    }
    if (value && typeof value === 'object') {
      for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
        collect(item, isAuxiliary || key === 'types')
      }
    }
  }
  if (
    exportsField &&
    typeof exportsField === 'object' &&
    !Array.isArray(exportsField) &&
    Object.keys(exportsField as Record<string, unknown>).some((key) =>
      key.startsWith('.'),
    )
  ) {
    collect((exportsField as Record<string, unknown>)['.'], false)
  } else {
    collect(exportsField, false)
  }
  return { runtime: [...runtime], auxiliary: [...auxiliary] }
}

async function packageMainResolutionPaths(
  packageRoot: string,
  packageMain: string | undefined,
  additionalDirs: string[] = [],
  excludedPaths: ReadonlySet<string> = new Set(),
) {
  const paths = new Set<string>()
  const normalizeCandidate = (entry: string) => {
    try {
      return resolveArtifactRelativePath(packageRoot, entry, 'package main')
        .relative
    } catch {
      return null
    }
  }
  const enqueue = (entry: string) => {
    const normalized = normalizeCandidate(entry)
    if (normalized !== null) paths.add(normalized)
  }
  const candidateExists = async (entry: string) => {
    const normalized = normalizeCandidate(entry)
    if (normalized === null || excludedPaths.has(normalized)) return false
    for (const dir of [packageRoot, ...additionalDirs]) {
      if (await regularFileExists(join(dir, entry))) return true
    }
    return false
  }
  if (packageMain === undefined) {
    enqueue('index.js')
    return paths
  }
  const visit = async (specifier: string, recurseDirectory = true): Promise<boolean> => {
    enqueue(specifier)
    if (await candidateExists(specifier)) return true
    for (const extension of ['.js', '.json', '.node']) {
      const candidate = `${specifier}${extension}`
      if (await candidateExists(candidate)) {
        enqueue(candidate)
        return true
      }
    }
    if (!recurseDirectory) return false
    const manifest = join(specifier, 'package.json')
    if (await regularFileExists(join(packageRoot, manifest))) {
      let nestedMain: unknown
      try {
        nestedMain = JSON.parse(
          await readFile(join(packageRoot, manifest), 'utf8'),
        ).main
      } catch {
        nestedMain = undefined
      }
      if (typeof nestedMain === 'string' && nestedMain !== specifier) {
        const nested = specifier === '.' ? nestedMain : join(specifier, nestedMain)
        if (await visit(nested, false)) return true
      }
    }
    for (const extension of ['js', 'json', 'node']) {
      const index = join(specifier, `index.${extension}`)
      if (await candidateExists(index)) {
        enqueue(index)
        return true
      }
    }
    return false
  }
  const resolved = await visit(packageMain)
  if (!resolved) {
    await visit('', false).catch(() => false)
    for (const extension of ['js', 'json', 'node']) {
      const candidate = `index.${extension}`
      if (await candidateExists(candidate)) {
        enqueue(candidate)
        break
      }
    }
  }
  return paths
}

async function findLegacyRootEntry(sourceDir: string, packageMain: string | undefined) {
  const candidates = packageRootEntryCandidates(packageMain)
  for (const candidate of new Set(candidates)) {
    const path = resolveArtifactRelativePath(sourceDir, candidate, 'legacy WASI root entry')
    if (await fileExists(path.absolute)) return path.relative
  }
  throw new Error(
    `WASI artifact source ${sourceDir} is incomplete: missing required root entry ${candidates.join(
      ' or ',
    )}`,
  )
}

async function addWasiBrowserEntry(
  pendingWrites: Map<string, PendingWrite>,
  packageRoot: string,
  packageName: string,
  binaryName: string,
  target: Target,
  source: WasiArtifactSource,
) {
  const bindingSource = source.files.get(
    `${binaryName}.${wasiLoaderSuffix(target.platformArchABI)}.cjs`,
  )!
  const metadata = await readWasiArtifactMetadata(bindingSource)
  if (metadata?.exports !== undefined) {
    const destination = await resolvePackageRootEntry(
      packageRoot,
      'browser.js',
      'WASI browser root entry destination',
    )
    addPendingWrite(
      pendingWrites,
      destination.absolute,
      bindingSource,
      Buffer.from(
        createWasiBrowserEntry(
          packageName,
          target.platformArchABI,
          metadata.exports,
        ),
      ),
    )
    return
  }
  const browserSource = source.files.get('browser.js')
  if (!browserSource) {
    throw new Error(
      `WASI artifact source ${source.dir} is incomplete: missing required root entry browser.js`,
    )
  }
  const destination = await resolvePackageRootEntry(
    packageRoot,
    'browser.js',
    'WASI browser root entry destination',
  )
  addPendingWrite(
    pendingWrites,
    destination.absolute,
    browserSource,
    await readFile(browserSource),
  )
}

async function collectManagedRootEntries(
  packageRoot: string,
  binaryName: string,
  wasiSources: Map<string, WasiArtifactSource>,
) {
  const entries = new Set<string>()
  const loaderPaths = new Set<string>()
  for (const loaderSuffix of ['wasi', 'wasip1']) {
    loaderPaths.add(join(packageRoot, `${binaryName}.${loaderSuffix}.cjs`))
  }
  for (const source of wasiSources.values()) {
    for (const [fileName, path] of source.files) {
      if (fileName.endsWith('.cjs')) loaderPaths.add(path)
    }
  }
  for (const path of loaderPaths) {
    if (!(await fileExists(path))) continue
    const metadata = await readWasiArtifactMetadata(path)
    for (const entry of metadata?.managedRootEntries ?? []) {
      if (typeof entry === 'string') entries.add(entry)
    }
  }
  return [...entries]
}

async function addArtifactRootEntry({
  pendingWrites,
  packageRoot,
  packageMain,
  packageExports,
  publishConfig,
  previouslyManagedRootEntries,
  binaryName,
  targets,
  artifactsByIdentity,
  wasiTargets,
  wasiSources,
  requireArtifactSourceRootEntry,
}: {
  pendingWrites: Map<string, PendingWrite>
  packageRoot: string
  packageMain: string | undefined
  packageExports: unknown
  publishConfig: { main?: string; exports?: unknown } | undefined
  previouslyManagedRootEntries: string[]
  binaryName: string
  targets: Target[]
  artifactsByIdentity: Map<string, string[]>
  wasiTargets: Target[]
  wasiSources: Map<string, WasiArtifactSource>
  requireArtifactSourceRootEntry: boolean
}) {
  const nativeTargets = targets.filter((target) => !isWasmTarget(target))
  const wasiDeclaredRootEntries = new Map<string, string | null>()
  for (const target of wasiTargets) {
    const source = wasiSources.get(target.platformArchABI)
    if (!source) continue
    const bindingPath = source.files.get(
      `${binaryName}.${wasiLoaderSuffix(target.platformArchABI)}.cjs`,
    )
    if (!bindingPath) continue
    const metadata = await readWasiArtifactMetadata(bindingPath)
    if (metadata === undefined) continue
    wasiDeclaredRootEntries.set(
      target.platformArchABI,
      metadata.rootEntry === null
        ? null
        : resolveArtifactRelativePath(
            packageRoot,
            metadata.rootEntry,
            'WASI root entry',
          ).relative,
    )
  }
  const declaredRootEntryContracts = new Set(wasiDeclaredRootEntries.values())
  if (declaredRootEntryContracts.size > 1) {
    throw new Error(
      `WASI loader metadata declares conflicting root entries: ${[
        ...wasiDeclaredRootEntries,
      ]
        .map(([abi, entry]) => `${abi}: ${entry ?? 'none'}`)
        .join(', ')}`,
    )
  }
  const wasiRootEntries = new Set(
    [...wasiDeclaredRootEntries.values()].filter(
      (entry): entry is string => entry !== null,
    ),
  )
  const nativeArtifactDirs = [
    ...new Set(
      nativeTargets
        .map(
          (target) =>
            artifactsByIdentity.get(artifactName(binaryName, target))?.[0],
        )
        .filter((path): path is string => path !== undefined)
        .map(dirname),
    ),
  ]
  const normalizeRootEntry = (entry: string) => {
    try {
      return resolveArtifactRelativePath(packageRoot, entry, 'root entry').relative
    } catch {
      return null
    }
  }
  const dyingManagedPaths = new Set(
    previouslyManagedRootEntries
      .map(normalizeRootEntry)
      .filter(
        (entry): entry is string =>
          entry !== null && !wasiRootEntries.has(entry),
      ),
  )
  const sharedRootEntryPaths = new Set<string>()
  for (const main of [packageMain, publishConfig?.main]) {
    if (typeof main !== 'string') continue
    for (const path of await packageMainResolutionPaths(
      packageRoot,
      main,
      nativeArtifactDirs,
      dyingManagedPaths,
    )) {
      sharedRootEntryPaths.add(path)
    }
  }
  if (packageMain === undefined) {
    sharedRootEntryPaths.add('index.js')
  }
  const auxiliaryEntryPaths = new Set<string>()
  for (const field of [packageExports, publishConfig?.exports]) {
    const { runtime, auxiliary } = packageExportTargets(field)
    for (const target of [...runtime, ...auxiliary]) {
      const normalized = normalizeRootEntry(target)
      if (normalized !== null) sharedRootEntryPaths.add(normalized)
    }
    for (const target of auxiliary) {
      const normalized = normalizeRootEntry(target)
      if (normalized !== null) auxiliaryEntryPaths.add(normalized)
    }
  }
  const rootCandidates = [
    ...new Set([
      ...[...wasiRootEntries].filter((entry) =>
        sharedRootEntryPaths.has(entry),
      ),
      ...[...sharedRootEntryPaths].filter(
        (path) => !auxiliaryEntryPaths.has(path),
      ),
      ...packageRootEntryCandidates(packageMain),
      ...(typeof publishConfig?.main === 'string'
        ? packageRootEntryCandidates(publishConfig.main)
        : []),
    ]),
  ]

  const rootWasiTarget =
    wasiTargets.find((target) => wasiTargetHasThreads(target)) ?? wasiTargets[0]
  const orderedWasiTargets = [
    ...(rootWasiTarget ? [rootWasiTarget] : []),
    ...wasiTargets.filter((target) => target !== rootWasiTarget),
  ].filter(
    (target, index, list) =>
      list.findIndex(
        (other) => other.platformArchABI === target.platformArchABI,
      ) === index,
  )

  const distinctWasiRootEntries = [...wasiRootEntries].filter(
    (entry) => !sharedRootEntryPaths.has(entry),
  )
  const wasiSourceResolvedEntries = new Set<string>()
  if (nativeTargets.length > 0) {
    for (const entry of distinctWasiRootEntries) {
      const destination = await resolvePackageRootEntry(
        packageRoot,
        entry,
        'WASI root entry destination',
      )
      let resolved = false
      for (const target of orderedWasiTargets) {
        if (wasiDeclaredRootEntries.get(target.platformArchABI) !== entry) {
          continue
        }
        const source = wasiSources.get(target.platformArchABI)
        if (!source) continue
        const sourcePath = resolveArtifactRelativePath(
          source.dir,
          entry,
          'WASI root entry',
        )
        if (!(await fileExists(sourcePath.absolute))) continue
        addPendingWrite(
          pendingWrites,
          destination.absolute,
          sourcePath.absolute,
          await readFile(sourcePath.absolute),
        )
        wasiSourceResolvedEntries.add(entry)
        resolved = true
        break
      }
      if (resolved) continue
      if (requireArtifactSourceRootEntry) {
        throw new Error(
          `WASI loader metadata declares root entry ${entry}, but the configured build output directory does not contain it`,
        )
      }
      for (const target of nativeTargets) {
        const artifactPath = artifactsByIdentity.get(
          artifactName(binaryName, target),
        )?.[0]
        if (!artifactPath) continue
        const sourcePath = resolveArtifactRelativePath(
          dirname(artifactPath),
          entry,
          'native-adjacent WASI root entry',
        )
        if (!(await fileExists(sourcePath.absolute))) continue
        addPendingWrite(
          pendingWrites,
          destination.absolute,
          sourcePath.absolute,
          await readFile(sourcePath.absolute),
        )
        resolved = true
        break
      }
      if (!resolved) {
        const existing = join(packageRoot, destination.relative)
        if (await regularFileExists(existing)) {
          addPendingWrite(
            pendingWrites,
            destination.absolute,
            existing,
            await readFile(existing),
          )
        }
      }
    }
  }

  let copiedNativeRoot = false
  for (const target of nativeTargets) {
    if (copiedNativeRoot) break
    const artifactPath = artifactsByIdentity.get(
      artifactName(binaryName, target),
    )?.[0]
    if (!artifactPath) continue
    const sourceDir = dirname(artifactPath)
    for (const candidate of rootCandidates) {
      const source = resolveArtifactRelativePath(
        sourceDir,
        candidate,
        'native root entry',
      )
      if (!(await regularFileExists(source.absolute))) continue
      const destination = await resolvePackageRootEntry(
        packageRoot,
        candidate,
        'native root entry destination',
      )
      if (pendingWrites.has(destination.absolute)) continue
      addPendingWrite(
        pendingWrites,
        destination.absolute,
        source.absolute,
        await readFile(source.absolute),
      )
      copiedNativeRoot = true
      break
    }
  }

  if (nativeTargets.length > 0) {
    let keptExisting = false
    for (const candidate of [...rootCandidates, ...wasiRootEntries]) {
      const existing = await resolvePackageRootEntry(
        packageRoot,
        candidate,
        'existing native root entry',
      )
      if (
        pendingWrites.has(existing.absolute) ||
        !(await regularFileExists(existing.absolute))
      ) {
        continue
      }
      addPendingWrite(
        pendingWrites,
        existing.absolute,
        existing.absolute,
        await readFile(existing.absolute),
      )
      keptExisting = true
    }
    for (const entry of wasiRootEntries) {
      const destination = await resolvePackageRootEntry(
        packageRoot,
        entry,
        'WASI root entry destination',
      )
      if (
        requireArtifactSourceRootEntry &&
        distinctWasiRootEntries.includes(entry) &&
        !wasiSourceResolvedEntries.has(entry)
      ) {
        throw new Error(
          `WASI loader metadata declares root entry ${entry}, but the configured build output directory does not contain it`,
        )
      }
      if (
        distinctWasiRootEntries.includes(entry) &&
        !pendingWrites.has(destination.absolute)
      ) {
        throw new Error(
          `WASI loader metadata declares root entry ${entry}, but it was found in neither the artifact sources nor the package root`,
        )
      }
    }
    if (copiedNativeRoot || keptExisting) return
  }

  if (rootWasiTarget) {
    const source = wasiSources.get(rootWasiTarget.platformArchABI)!
    const bindingSource = source.files.get(
      `${binaryName}.${wasiLoaderSuffix(rootWasiTarget.platformArchABI)}.cjs`,
    )!
    const metadata = await readWasiArtifactMetadata(bindingSource)
    const rootEntry =
      metadata === undefined
        ? await findLegacyRootEntry(source.dir, packageMain)
        : metadata.rootEntry
    if (rootEntry === null) return
    const sourcePath = resolveArtifactRelativePath(source.dir, rootEntry, 'WASI root entry')
    if (!(await fileExists(sourcePath.absolute))) {
      throw new Error(
        `WASI artifact source ${source.dir} is incomplete: missing required root entry ${rootEntry}`,
      )
    }
    const destination = await resolvePackageRootEntry(
      packageRoot,
      sourcePath.relative,
      'WASI root entry destination',
    )
    addPendingWrite(
      pendingWrites,
      destination.absolute,
      sourcePath.absolute,
      await readFile(sourcePath.absolute),
    )
  }
}

function targetDestinationPaths(
  packageRoot: string,
  npmDir: string,
  binaryName: string,
  target: Target,
) {
  const identity = artifactName(binaryName, target)
  const paths = [
    join(packageRoot, identity),
    join(npmDir, target.platformArchABI, identity),
  ]
  if (target.platform === 'wasi') {
    const wasiDir = join(npmDir, target.platformArchABI)
    for (const fileName of allManagedWasiFiles(binaryName, target)) {
      paths.push(join(wasiDir, fileName))
    }
    for (const fileName of requiredWasiFiles(binaryName, target)) {
      paths.push(join(packageRoot, fileName))
    }
    paths.push(join(packageRoot, `${binaryName}.wasm`))
  } else if (target.platform === 'emscripten') {
    const emscriptenDir = join(npmDir, target.platformArchABI)
    for (const fileName of allManagedEmscriptenFiles(binaryName, target)) {
      paths.push(join(emscriptenDir, fileName))
    }
  }
  return paths
}

async function removeTargetDestinations(
  packageRoot: string,
  npmDir: string,
  binaryName: string,
  targets: Target[],
  protectedSourcePaths: Set<string>,
) {
  const paths = targets.flatMap((target) =>
    targetDestinationPaths(packageRoot, npmDir, binaryName, target),
  )
  for (const target of targets) {
    if (target.platform !== 'emscripten') continue
    const { glue } = emscriptenPackageLayout(
      binaryName,
      target.platformArchABI,
      true,
    )
    for (const fileName of allManagedEmscriptenFiles(binaryName, target)) {
      const path = join(packageRoot, fileName)
      if (!(await fileExists(path))) continue
      const content = await readFile(path, 'utf8')
      const owned =
        fileName === glue
          ? await fileExists(join(packageRoot, `${binaryName}.${target.platformArchABI}.wasm`)) ||
            await fileExists(join(npmDir, target.platformArchABI))
          : content.slice(0, 512).includes('auto-generated by NAPI-RS') ||
            content.slice(0, 512).includes('auto-generated by napi-blood') ||
            content.includes("__napiBindingTarget = 'wasm32-emscripten'") ||
            content.includes("__napiBindingTarget: 'wasm32-emscripten'")
      if (owned) paths.push(path)
    }
  }
  for (const path of new Set(paths)) {
    if (!protectedSourcePaths.has(resolve(path))) {
      await rm(path, { force: true, recursive: true })
    }
  }
}

async function collectStaleManagedDestinations(
  packageRoot: string,
  npmDir: string,
  binaryName: string,
  targets: Target[],
  pendingWrites: Map<string, PendingWrite>,
  managedRootEntries: string[],
  protectedSourcePaths: Set<string>,
) {
  const stalePaths: string[] = []
  const managedBinaryFiles = new Set(
    [...supportedArtifactTargets, ...targets].map((target) =>
      artifactName(binaryName, target),
    ),
  )
  const managedWasiFiles = new Set<string>()
  for (const loaderSuffix of new Set([
    'wasi',
    'wasip1',
    ...targets
      .filter((target) => target.platform === 'wasi')
      .map((target) => wasiLoaderSuffix(target.platformArchABI)),
  ])) {
    for (const fileName of allManagedWasiFilesForSuffix(binaryName, loaderSuffix)) {
      managedWasiFiles.add(fileName)
    }
  }
  const managedEmscriptenFiles = new Set(
    allManagedEmscriptenFiles(
      binaryName,
      parseTriple('wasm32-unknown-emscripten'),
    ),
  )
  for (const target of targets) {
    const targetDir = join(npmDir, target.platformArchABI)
    if (!(await fileExists(targetDir))) continue
    for (const entry of await readdir(targetDir, { withFileTypes: true })) {
      const path = join(targetDir, entry.name)
      if (
        entry.isFile() &&
        (managedBinaryFiles.has(entry.name) ||
          (target.platform === 'wasi' && managedWasiFiles.has(entry.name)) ||
          (target.platform === 'emscripten' &&
            managedEmscriptenFiles.has(entry.name))) &&
        !pendingWrites.has(path)
      ) {
        stalePaths.push(path)
      }
    }
  }
  if (await fileExists(packageRoot)) {
    const { glue: emscriptenGlueName, wasm: emscriptenWasmName } =
      emscriptenPackageLayout(binaryName, 'wasm32-emscripten', true)
    const hasManagedEmscriptenPresence =
      targets.some((target) => target.platform === 'emscripten') ||
      (await fileExists(join(packageRoot, emscriptenWasmName))) ||
      (await fileExists(join(npmDir, 'wasm32-emscripten')))
    for (const entry of await readdir(packageRoot, { withFileTypes: true })) {
      const path = join(packageRoot, entry.name)
      if (!entry.isFile() || pendingWrites.has(path)) continue
      if (managedBinaryFiles.has(entry.name)) {
        stalePaths.push(path)
      } else if (
        managedEmscriptenFiles.has(entry.name) &&
        (entry.name === emscriptenGlueName
          ? hasManagedEmscriptenPresence
          : (await (async () => {
              const content = await readFile(path, 'utf8')
              return (
                content.slice(0, 512).includes('auto-generated by NAPI-RS') ||
                content.slice(0, 512).includes('auto-generated by napi-blood') ||
                content.includes("__napiBindingTarget = 'wasm32-emscripten'") ||
                content.includes("__napiBindingTarget: 'wasm32-emscripten'")
              )
            })()))
      ) {
        stalePaths.push(path)
      }
    }
  }
  for (const entry of managedRootEntries) {
    try {
      const path = await resolvePackageRootEntry(
        packageRoot,
        entry,
        'managed WASI root entry',
      )
      if (!pendingWrites.has(path.absolute)) stalePaths.push(path.absolute)
    } catch {
      continue
    }
  }
  return [
    ...new Set(
      stalePaths.filter((path) => !protectedSourcePaths.has(resolve(path))),
    ),
  ]
}

function collectArtifactIdentities(filePaths: string[], binaryName: string) {
  const artifactsByIdentity = new Map<string, string[]>()
  for (const filePath of filePaths) {
    if (filePath.endsWith('.debug.wasm')) continue
    const parsedName = parse(filePath)
    const terms = parsedName.name.split('.')
    terms.pop()
    if (terms.join('.') !== binaryName) continue
    const matchingArtifacts = artifactsByIdentity.get(parsedName.base)
    if (matchingArtifacts) matchingArtifacts.push(filePath)
    else artifactsByIdentity.set(parsedName.base, [filePath])
  }
  return artifactsByIdentity
}

function rejectDuplicateArtifactIdentities(
  artifactsByIdentity: Map<string, string[]>,
) {
  const duplicates = [...artifactsByIdentity]
    .filter(([, filePaths]) => filePaths.length > 1)
    .map(
      ([identity, filePaths]) =>
        `${identity}: ${[...filePaths].sort().join(', ')}`,
    )
    .sort()
  if (duplicates.length > 0) {
    throw new Error(
      `Multiple artifacts found for binary artifact identities: ${duplicates.join('; ')}. Ensure merged CI artifacts contain exactly one build for each configured target or narrow --output-dir.`,
    )
  }
}

function pathAtOrBelow(path: string, root: string) {
  const rel = relative(resolve(root), resolve(path))
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

async function collectNodeBinaries(root: string, excludedRoots: string[] = []) {
  const resolvedRoot = resolve(root)
  if (excludedRoots.some((excludedRoot) => pathAtOrBelow(resolvedRoot, excludedRoot))) {
    return []
  }
  const files = await readdir(resolvedRoot, { withFileTypes: true })
  const nodeBinaries = files
    .filter(
      (file) =>
        file.isFile() &&
        (file.name.endsWith('.node') || file.name.endsWith('.wasm')),
    )
    .map((file) => join(resolvedRoot, file.name))
  for (const dir of files) {
    if (dir.isDirectory() && dir.name !== 'node_modules') {
      nodeBinaries.push(
        ...(await collectNodeBinaries(join(resolvedRoot, dir.name), excludedRoots)),
      )
    }
  }
  return nodeBinaries.sort()
}

async function collectRegularFiles(root: string, excludedRoots: string[] = []) {
  const resolvedRoot = resolve(root)
  if (excludedRoots.some((excludedRoot) => pathAtOrBelow(resolvedRoot, excludedRoot))) {
    return []
  }
  const files = await readdir(resolvedRoot, { withFileTypes: true })
  const regularFiles = files
    .filter((entry) => entry.isFile())
    .map((entry) => join(resolvedRoot, entry.name))
  for (const entry of files) {
    if (entry.isDirectory() && entry.name !== 'node_modules') {
      regularFiles.push(
        ...(await collectRegularFiles(
          join(resolvedRoot, entry.name),
          excludedRoots,
        )),
      )
    }
  }
  return regularFiles
}

export async function collectArtifacts(userOptions: ArtifactsOptions = {}) {
  const options = applyDefaultArtifactsOptions(userOptions)
  const cwd = resolve(options.cwd)
  const packageJsonPath = resolve(cwd, options.packageJsonPath)
  const packageRoot = dirname(packageJsonPath)
  const { targets, binaryName, packageName, packageJson, wasm } =
    await readNapiConfig(
      packageJsonPath,
      options.configPath ? resolve(cwd, options.configPath) : undefined,
    )
  const emscriptenSupportsBrowser = emscriptenEnvironmentSupportsBrowser(
    wasm?.emscripten?.environment,
  )
  const npmDir = resolve(cwd, options.npmDir)
  const outputDir = await (async () => {
    const resolved = resolve(cwd, options.outputDir)
    try {
      return await realpath(resolved)
    } catch {
      return resolved
    }
  })()
  const buildOutputDir = options.buildOutputDir
    ? resolve(cwd, options.buildOutputDir)
    : cwd
  const managedTargetDirs = [
    ...new Set(
      [...supportedArtifactTargets, ...targets].map(
        (target) => target.platformArchABI,
      ),
    ),
  ].map((target) => join(npmDir, target))
  const excludedSourceRoots = pathAtOrBelow(npmDir, outputDir)
    ? [npmDir]
    : resolve(outputDir) === resolve(npmDir)
      ? managedTargetDirs
      : []
  const protectedSourcePaths = new Set(
    (await collectRegularFiles(outputDir, excludedSourceRoots)).map((path) =>
      resolve(path),
    ),
  )
  const artifacts = await collectNodeBinaries(outputDir, excludedSourceRoots)
  const artifactsByIdentity = collectArtifactIdentities(artifacts, binaryName)
  rejectDuplicateArtifactIdentities(artifactsByIdentity)
  const expectedArtifacts = new Map<string, Target>()
  for (const target of targets) {
    expectedArtifacts.set(artifactName(binaryName, target), target)
  }
  const unexpectedArtifacts = [...artifactsByIdentity].filter(
    ([identity]) => !expectedArtifacts.has(identity),
  )
  if (unexpectedArtifacts.length > 0) {
    throw new Error(
      `Artifacts were found for unconfigured targets: ${unexpectedArtifacts
        .map(([identity, paths]) => `${identity}: ${paths.join(', ')}`)
        .sort()
        .join('; ')}`,
    )
  }
  const missingTargets = targets.filter(
    (target) => !artifactsByIdentity.has(artifactName(binaryName, target)),
  )
  if (missingTargets.length > 0) {
    await removeTargetDestinations(
      packageRoot,
      npmDir,
      binaryName,
      missingTargets,
      protectedSourcePaths,
    )
    throw new Error(
      `Missing artifacts for configured targets: ${missingTargets
        .map(
          (target) => `${target.triple} (${artifactName(binaryName, target)})`,
        )
        .join(', ')}`,
    )
  }

  const wasiTargets = targets.filter((target) => target.platform === 'wasi')
  const emscriptenTargets = targets.filter(
    (target) => target.platform === 'emscripten',
  )
  const wasiSources = new Map<string, WasiArtifactSource>()
  const emscriptenSources = new Map<string, WasiArtifactSource>()
  for (const target of [...wasiTargets, ...emscriptenTargets]) {
    const artifactPath = artifactsByIdentity.get(
      artifactName(binaryName, target),
    )![0]
    const candidates =
      target.platform === 'emscripten'
        ? [dirname(artifactPath)]
        : options.buildOutputDir
          ? [buildOutputDir]
          : [...new Set([dirname(artifactPath), cwd])]
    try {
      if (target.platform === 'wasi') {
        wasiSources.set(
          target.platformArchABI,
          await findArtifactSource(
            candidates,
            target,
            requiredWasiFiles(binaryName, target),
            ['browser.js'],
          ),
        )
      } else {
        emscriptenSources.set(
          target.platformArchABI,
          await findArtifactSource(
            candidates,
            target,
            requiredEmscriptenFiles(
              binaryName,
              target,
              emscriptenSupportsBrowser,
            ),
          ),
        )
      }
    } catch (error) {
      await removeTargetDestinations(
        packageRoot,
        npmDir,
        binaryName,
        [target],
        protectedSourcePaths,
      )
      throw error
    }
  }

  const pendingWrites = new Map<string, PendingWrite>()
  for (const target of targets) {
    const identity = artifactName(binaryName, target)
    const source = artifactsByIdentity.get(identity)![0]
    const content = await readFile(source)
    addPendingWrite(
      pendingWrites,
      join(npmDir, target.platformArchABI, identity),
      source,
      content,
    )
    addPendingWrite(pendingWrites, join(packageRoot, identity), source, content)
    if (target.platform === 'emscripten') {
      const emscriptenSource = emscriptenSources.get(target.platformArchABI)!
      for (const fileName of requiredEmscriptenFiles(
        binaryName,
        target,
        emscriptenSupportsBrowser,
      )) {
        const filePath = emscriptenSource.files.get(fileName)!
        const fileContent = await readFile(filePath)
        addPendingWrite(
          pendingWrites,
          join(npmDir, target.platformArchABI, fileName),
          filePath,
          fileContent,
        )
        addPendingWrite(
          pendingWrites,
          join(packageRoot, fileName),
          filePath,
          fileContent,
        )
      }
    }
  }

  const browserTarget =
    wasiTargets.find((target) => !wasiTargetHasThreads(target)) ??
    wasiTargets[0]
  if (browserTarget) {
    try {
      await addWasiBrowserEntry(
        pendingWrites,
        packageRoot,
        packageName,
        binaryName,
        browserTarget,
        wasiSources.get(browserTarget.platformArchABI)!,
      )
    } catch (error) {
      await removeTargetDestinations(
        packageRoot,
        npmDir,
        binaryName,
        [browserTarget],
        protectedSourcePaths,
      )
      throw error
    }
  }
  const previouslyManagedRootEntries = await collectManagedRootEntries(
    packageRoot,
    binaryName,
    wasiSources,
  )
  await addArtifactRootEntry({
    pendingWrites,
    packageRoot,
    packageMain: packageJson.main,
    packageExports: packageJson.exports,
    publishConfig: packageJson.publishConfig as
      | { main?: string; exports?: unknown }
      | undefined,
    previouslyManagedRootEntries,
    binaryName,
    targets,
    artifactsByIdentity,
    wasiTargets,
    wasiSources,
    requireArtifactSourceRootEntry: options.buildOutputDir !== undefined,
  })
  for (const target of wasiTargets) {
    const source = wasiSources.get(target.platformArchABI)!
    const loaderSuffix = wasiLoaderSuffix(target.platformArchABI)
    const wasiDir = join(npmDir, target.platformArchABI)
    for (const fileName of requiredWasiFiles(binaryName, target)) {
      const sourcePath = source.files.get(fileName)!
      let content = await readFile(sourcePath)
      if (fileName === `${binaryName}.${loaderSuffix}-browser.js`) {
        content = Buffer.from(
          content
            .toString('utf8')
            .replace(
              `new URL('./wasi-worker-browser.mjs', import.meta.url)`,
              `new URL('${packageName}-${target.platformArchABI}/wasi-worker-browser.mjs', import.meta.url)`,
            ),
        )
      }
      addPendingWrite(
        pendingWrites,
        join(wasiDir, fileName),
        sourcePath,
        content,
      )
    }
  }
  const staleManagedDestinations = await collectStaleManagedDestinations(
    packageRoot,
    npmDir,
    binaryName,
    targets,
    pendingWrites,
    previouslyManagedRootEntries,
    protectedSourcePaths,
  )
  for (const [destination, write] of pendingWrites) {
    if (destination !== write.source) {
      await mkdir(dirname(destination), { recursive: true })
      await writeFile(destination, write.content)
    }
  }
  for (const stale of staleManagedDestinations) {
    await rm(stale, { force: true, recursive: true })
  }
}
