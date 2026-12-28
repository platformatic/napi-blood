import { createRequire } from 'node:module'
import semver from 'semver'
import { lstat, readFile, readdir, rm, rmdir, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

import {
  readNapiConfig,
  type CommonPackageJsonFields,
  type NapiConfig,
} from '../utils/config.ts'
import {
  assertSafeManagedPathSegment,
  fileExists,
  mkdirAsync,
  serializeJson,
  writeFileAtomic,
} from '../utils/misc.ts'
import {
  emscriptenEnvironmentSupportsBrowser,
  emscriptenPackageLayout,
  onlyWasmTargets,
  parseTriple,
  wasiLoaderSuffix,
  wasiPackageCpu,
  wasiTargetHasThreads,
  type Target,
} from '../utils/target.ts'
import {
  MINIMUM_WASI_NODE_VERSION,
  restrictWasiNodeEngine,
} from '../utils/version.ts'
import { createWasmModuleTypeDef } from '../utils/typegen.ts'

export interface CreateNpmDirsOptions {
  cwd?: string
  configPath?: string
  packageJsonPath?: string
  npmDir?: string
  dryRun?: boolean
}

export function applyDefaultCreateNpmDirsOptions(
  options: CreateNpmDirsOptions,
) {
  return {
    cwd: process.cwd(),
    packageJsonPath: 'package.json',
    npmDir: 'npm',
    dryRun: false,
    ...options,
  }
}

const MANAGED_WASI_PACKAGE_TARGETS = new Map([
  ['wasm32-wasi', 'wasm32-wasip1-threads'],
  ['wasm32-wasip1', 'wasm32-wasip1'],
])
const MANAGED_WASI_PACKAGE_DIRS = [...MANAGED_WASI_PACKAGE_TARGETS.keys()]
const WASM_RUNTIME_PACKAGE_NAME = '@napi-rs/wasm-runtime'
const ASYNC_RUNTIME_PACKAGE_NAME = '@napi-rs/async-runtime'
const DEFAULT_EMNAPI_VERSION = '1.4.3'
const DEFAULT_WASM_RUNTIME_VERSION = '0.3.0'
const DEFAULT_ASYNC_RUNTIME_VERSION = '0.1.0'

interface ResolvedRuntimePackage {
  version: string
  fromLocal: boolean
}

function hasPrerelease(version: string): boolean {
  const withoutBuild = version.split('+')[0]
  return withoutBuild.includes('-')
}

export function formatWasmRuntimeDependencyVersion(
  resolved: ResolvedRuntimePackage,
  emnapiVersion: string,
): string {
  if (
    resolved.fromLocal &&
    (hasPrerelease(emnapiVersion) || hasPrerelease(resolved.version))
  ) {
    return resolved.version
  }
  return `~${resolved.version}`
}

async function readLocalPackageManifest(
  manifestPath: string,
  expectedPackageName: string,
): Promise<{ version: string } | undefined> {
  try {
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    if (
      manifest &&
      manifest.name === expectedPackageName &&
      typeof manifest.version === 'string' &&
      manifest.version.trim().length > 0
    ) {
      return { version: manifest.version.trim() }
    }
  } catch {
    return undefined
  }
  return undefined
}

function localManifestCompatible(
  manifest: Record<string, unknown>,
  packageName: string,
  peerConstraints?: { emnapiVersion: string },
) {
  if (packageName !== WASM_RUNTIME_PACKAGE_NAME) {
    return true
  }
  if (!peerConstraints) return false
  const peerDependencies =
    manifest.peerDependencies &&
    typeof manifest.peerDependencies === 'object' &&
    !Array.isArray(manifest.peerDependencies)
      ? (manifest.peerDependencies as Record<string, unknown>)
      : undefined
  if (!peerDependencies) return false
  for (const dep of ['@emnapi/core', '@emnapi/runtime']) {
    const range = peerDependencies[dep]
    if (typeof range !== 'string') return false
    try {
      if (
        !semver.satisfies(peerConstraints.emnapiVersion, range, {
          includePrerelease: true,
        })
      ) {
        return false
      }
    } catch {
      return false
    }
  }
  return true
}

async function readLocalPackageInfo(
  manifestPath: string,
  expectedPackageName: string,
): Promise<Record<string, unknown> | undefined> {
  try {
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    if (
      manifest &&
      typeof manifest === 'object' &&
      manifest.name === expectedPackageName &&
      typeof manifest.version === 'string' &&
      manifest.version.trim().length > 0
    ) {
      return manifest as Record<string, unknown>
    }
  } catch {
    // ignore
  }
  return undefined
}

async function resolveLocalPackageVersion(
  packageName: string,
  anchorPaths: string[],
  peerConstraints?: { emnapiVersion: string },
): Promise<string | undefined> {
  for (const anchorPath of anchorPaths) {
    let projectRequire: NodeRequire
    try {
      projectRequire = createRequire(anchorPath)
    } catch {
      continue
    }
    const candidates: Array<Record<string, unknown> | undefined> = []
    try {
      const manifestPath = projectRequire.resolve(`${packageName}/package.json`)
      candidates.push(await readLocalPackageInfo(manifestPath, packageName))
    } catch {
      // fall through to entry resolution
    }
    try {
      const entryPath = projectRequire.resolve(packageName)
      let dir = dirname(entryPath)
      while (true) {
        const manifest = await readLocalPackageInfo(
          join(dir, 'package.json'),
          packageName,
        )
        if (manifest) {
          candidates.push(manifest)
          break
        }
        const parent = dirname(dir)
        if (parent === dir) break
        dir = parent
      }
    } catch {
      // try next anchor
    }
    for (const manifest of candidates) {
      if (!manifest) continue
      if (localManifestCompatible(manifest, packageName, peerConstraints)) {
        return String(manifest.version).trim()
      }
    }
  }
  return undefined
}

async function fetchLatestPackageVersion(packageName: string): Promise<string> {
  const registryBase =
    process.env.npm_config_registry?.replace(/\/?$/, '/') ??
    'https://registry.npmjs.org/'
  const url = `${registryBase}${packageName}`
  let response: Response
  try {
    response = await fetch(url, {
      signal: AbortSignal.timeout(3000),
    })
  } catch (error) {
    throw new Error(
      `Failed to fetch ${url} while resolving ${packageName}. Check your network connection and npm registry availability.`,
      { cause: error },
    )
  }
  if (!response.ok) {
    throw new Error(
      `Failed to fetch ${url} while resolving ${packageName}: npm registry responded with ${response.status} ${response.statusText || 'Unknown Status'}`,
    )
  }
  const metadata = (await response.json()) as {
    'dist-tags'?: { latest?: unknown }
  }
  const latestVersion = metadata?.['dist-tags']?.latest
  if (typeof latestVersion !== 'string' || latestVersion.trim().length === 0) {
    throw new Error(
      `npm registry metadata for ${packageName} from ${url} did not include a latest dist-tag`,
    )
  }
  return latestVersion.trim()
}

async function resolveRuntimePackageVersion(
  packageName: string,
  anchorPaths: string[],
  fallbackVersion: string,
  peerConstraints?: { emnapiVersion: string },
): Promise<ResolvedRuntimePackage> {
  const localVersion = await resolveLocalPackageVersion(
    packageName,
    anchorPaths,
    peerConstraints,
  )
  if (localVersion) {
    return { version: localVersion, fromLocal: true }
  }
  if (process.env.npm_config_registry) {
    try {
      const latestVersion = await fetchLatestPackageVersion(packageName)
      return { version: latestVersion, fromLocal: false }
    } catch (error) {
      if (!/127\.0\.0\.1|localhost/.test(process.env.npm_config_registry)) {
        return { version: fallbackVersion, fromLocal: false }
      }
      throw error
    }
  }
  return { version: fallbackVersion, fromLocal: false }
}

function pick<T extends Record<string, unknown>, K extends keyof T>(
  source: T,
  ...keys: K[]
): Pick<T, K> {
  const result: Partial<Pick<T, K>> = {}
  for (const key of keys) {
    if (source[key] !== undefined) result[key] = source[key]
  }
  return result as Pick<T, K>
}

async function inspectOwnedWasiPackage(
  directory: string,
  dirName: string,
): Promise<{ binaryName: string; packageName: string } | undefined> {
  const triple = MANAGED_WASI_PACKAGE_TARGETS.get(dirName)
  if (!triple) return undefined
  const manifestPath = join(directory, 'package.json')
  try {
    const stats = await lstat(manifestPath)
    if (!stats.isFile()) return undefined
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    const packageNameSuffix = `-${dirName}`
    if (
      !manifest ||
      typeof manifest.name !== 'string' ||
      !manifest.name.endsWith(packageNameSuffix) ||
      manifest.name.length === packageNameSuffix.length ||
      typeof manifest.version !== 'string' ||
      typeof manifest.main !== 'string' ||
      !Array.isArray(manifest.files) ||
      manifest.type !== 'module'
    ) {
      return undefined
    }
    const suffix = wasiLoaderSuffix(dirName)
    const mainSuffix = `.${suffix}.cjs`
    if (!manifest.main.endsWith(mainSuffix)) return undefined
    const binaryName = manifest.main.slice(0, -mainSuffix.length)
    assertSafeManagedPathSegment(binaryName, 'Managed WASI binary name')
    const target = parseTriple(triple)
    const required = [
      `${binaryName}.${dirName}.wasm`,
      `${binaryName}.${suffix}.cjs`,
      `${binaryName}.${suffix}.d.cts`,
      `${binaryName}.${suffix}-browser.js`,
      ...(wasiTargetHasThreads(target)
        ? ['wasi-worker.mjs', 'wasi-worker-browser.mjs']
        : [
            `${binaryName}.${suffix}-deferred.js`,
            `${binaryName}.${suffix}-deferred.d.ts`,
            `${binaryName}.${dirName}.wasm.d.ts`,
          ]),
    ]
    const files = new Set(manifest.files)
    if (
      manifest.types !== `${binaryName}.${suffix}.d.cts` ||
      manifest.browser !== `${binaryName}.${suffix}-browser.js` ||
      !required.every((file) => files.has(file))
    ) {
      return undefined
    }
    return {
      binaryName,
      packageName: manifest.name.slice(0, -packageNameSuffix.length),
    }
  } catch {
    return undefined
  }
}

function managedWasiGeneratedFiles(
  binaryName: string,
  dirName: string,
): Set<string> {
  const triple = MANAGED_WASI_PACKAGE_TARGETS.get(dirName)
  if (!triple) return new Set()
  const suffix = wasiLoaderSuffix(dirName)
  const target = parseTriple(triple)
  const files = new Set([
    `${binaryName}.${dirName}.wasm`,
    `${binaryName}.${dirName}.debug.wasm`,
    `${binaryName}.${suffix}.cjs`,
    `${binaryName}.${suffix}.d.cts`,
    `${binaryName}.${suffix}-browser.js`,
  ])
  if (wasiTargetHasThreads(target)) {
    files.add('wasi-worker.mjs')
    files.add('wasi-worker-browser.mjs')
  } else {
    for (const file of [
      `${binaryName}.${dirName}.wasm.d.ts`,
      `${binaryName}.${dirName}.wasm.d.mts`,
      `${binaryName}.${dirName}.workerd.mjs`,
      `${binaryName}.${dirName}.workerd.d.mts`,
      `${binaryName}.${suffix}-deferred.js`,
      `${binaryName}.${suffix}-deferred.d.ts`,
    ]) {
      files.add(file)
    }
  }
  return files
}

function readme(packageName: string, target: Target) {
  return `# \`${packageName}-${target.platformArchABI}\`

This is the **${target.triple}** binary for \`${packageName}\`
`
}

function createTargetPackageJson(
  packageJson: CommonPackageJsonFields,
  packageName: string,
  binaryName: string,
  target: Target,
  targets: Target[],
  config: NapiConfig,
  emnapiVersion: string,
  wasmRuntimeResolution: ResolvedRuntimePackage,
  asyncRuntimeResolution: ResolvedRuntimePackage | undefined,
) {
  const binaryFileName =
    target.arch === 'wasm32'
      ? `${binaryName}.${target.platformArchABI}.wasm`
      : `${binaryName}.${target.platformArchABI}.node`
  let wasmModuleTypeDef: string | undefined
  const scopedPackageJson: Record<string, any> = {
    name: `${packageName}-${target.platformArchABI}`,
    version: packageJson.version,
    cpu:
      target.platform === 'emscripten'
        ? undefined
        : target.arch === 'wasm32'
          ? wasiPackageCpu(targets, config.wasm)
          : target.arch !== 'universal'
            ? [target.arch]
            : undefined,
    main: binaryFileName,
    files: [binaryFileName],
    ...pick(
      packageJson as any,
      'description',
      'keywords',
      'author',
      'authors',
      'homepage',
      'license',
      'engines',
      'repository',
      'bugs',
    ),
  }
  if (scopedPackageJson.cpu === undefined) delete scopedPackageJson.cpu
  if (packageJson.publishConfig) {
    const publishConfig = pick(
      packageJson.publishConfig as any,
      'registry',
      'access',
    )
    scopedPackageJson.publishConfig = publishConfig
  }
  if (target.arch !== 'wasm32') {
    scopedPackageJson.os = [target.platform]
  } else if (target.platform === 'emscripten') {
    const layout = emscriptenPackageLayout(
      binaryName,
      target.platformArchABI,
      emscriptenEnvironmentSupportsBrowser(
        config.wasm?.emscripten?.environment,
      ),
    )
    wasmModuleTypeDef = layout.wasmTypeDef
    scopedPackageJson.main = layout.loader
    scopedPackageJson.types = layout.loaderTypeDef
    if (layout.browser) scopedPackageJson.browser = layout.browser
    scopedPackageJson.type = 'module'
    scopedPackageJson.files = layout.packageFiles
    scopedPackageJson.exports = layout.exports
    scopedPackageJson.engines = {
      ...(scopedPackageJson.engines ?? {}),
      node: scopedPackageJson.engines?.node
        ? restrictWasiNodeEngine(scopedPackageJson.engines.node)
        : MINIMUM_WASI_NODE_VERSION,
    }
    scopedPackageJson.dependencies = {
      '@emnapi/runtime': emnapiVersion,
      ...(asyncRuntimeResolution
        ? {
            '@napi-rs/async-runtime': `^${asyncRuntimeResolution.version}`,
          }
        : {}),
    }
  } else {
    const loaderSuffix = wasiLoaderSuffix(target.platformArchABI)
    const entry = `${binaryName}.${loaderSuffix}.cjs`
    const loaderTypeDef = `${binaryName}.${loaderSuffix}.d.cts`
    const browser = `${binaryName}.${loaderSuffix}-browser.js`
    scopedPackageJson.main = entry
    scopedPackageJson.types = loaderTypeDef
    scopedPackageJson.browser = browser
    scopedPackageJson.type = 'module'
    scopedPackageJson.files.push(entry, loaderTypeDef, browser)
    if (wasiTargetHasThreads(target)) {
      scopedPackageJson.files.push('wasi-worker.mjs', 'wasi-worker-browser.mjs')
    } else {
      const deferredEntry = `${binaryName}.${loaderSuffix}-deferred.js`
      const deferredTypeDef = `${binaryName}.${loaderSuffix}-deferred.d.ts`
      wasmModuleTypeDef = `${binaryFileName}.d.ts`
      scopedPackageJson.files.push(
        deferredEntry,
        deferredTypeDef,
        wasmModuleTypeDef,
      )
      scopedPackageJson.exports = {
        '.': {
          types: `./${loaderTypeDef}`,
          browser: `./${browser}`,
          require: `./${entry}`,
          default: `./${entry}`,
        },
        './workerd': {
          types: `./${deferredTypeDef}`,
          default: `./${deferredEntry}`,
        },
        './wasm': {
          types: `./${wasmModuleTypeDef}`,
          default: `./${binaryFileName}`,
        },
        './wasm.wasm': {
          types: `./${wasmModuleTypeDef}`,
          default: `./${binaryFileName}`,
        },
        './package.json': './package.json',
      }
    }
    scopedPackageJson.engines = {
      ...(scopedPackageJson.engines ?? {}),
      node: scopedPackageJson.engines?.node
        ? restrictWasiNodeEngine(scopedPackageJson.engines.node)
        : MINIMUM_WASI_NODE_VERSION,
    }
    const dependencies: Record<string, string> = {
      '@napi-rs/wasm-runtime': formatWasmRuntimeDependencyVersion(
        wasmRuntimeResolution,
        emnapiVersion,
      ),
      '@emnapi/core': emnapiVersion,
      '@emnapi/runtime': emnapiVersion,
      ...(asyncRuntimeResolution
        ? {
            '@napi-rs/async-runtime': `^${asyncRuntimeResolution.version}`,
          }
        : {}),
      ...(config.wasm?.browser?.buffer === true &&
      (config.wasm.browser.fs !== true || !wasiTargetHasThreads(target))
        ? { buffer: '^6.0.3' }
        : {}),
    }
    scopedPackageJson.dependencies = dependencies
  }
  if (target.abi === 'gnu') scopedPackageJson.libc = ['glibc']
  else if (target.abi === 'musl') scopedPackageJson.libc = ['musl']
  return { scopedPackageJson, wasmModuleTypeDef, binaryFileName }
}

function projectAnchorPath(packageJsonPath: string, cwd: string) {
  return [packageJsonPath, join(cwd, 'package.json')]
}

async function resolveEmnapiVersion(anchorPaths: string[]): Promise<string> {
  for (const anchorPath of anchorPaths) {
    try {
      const req = createRequire(anchorPath)
      const manifestPath = req.resolve('emnapi/package.json')
      const manifest = await readLocalPackageManifest(
        manifestPath,
        'emnapi',
      )
      if (manifest?.version) return manifest.version
    } catch {
      // try next anchor
    }
  }
  try {
    const req = createRequire(import.meta.url)
    const manifestPath = req.resolve('emnapi/package.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    if (typeof manifest.version === 'string' && manifest.version.trim()) {
      return manifest.version.trim()
    }
  } catch {
    // fallback below
  }
  return DEFAULT_EMNAPI_VERSION
}

export async function createNpmDirs(userOptions: CreateNpmDirsOptions = {}) {
  const options = applyDefaultCreateNpmDirsOptions(userOptions)
  const cwd = resolve(options.cwd)
  const packageJsonPath = resolve(cwd, options.packageJsonPath ?? 'package.json')
  const config = await readNapiConfig(
    packageJsonPath,
    options.configPath ? resolve(cwd, options.configPath) : undefined,
  )
  assertSafeManagedPathSegment(config.binaryName, 'Configured binary name')
  const npmDir = resolve(cwd, options.npmDir ?? 'npm')
  for (const target of config.targets) {
    assertSafeManagedPathSegment(
      target.platformArchABI,
      'Target output identity',
    )
  }

  const hasWasmTarget = config.targets.some((target) => target.arch === 'wasm32')
  const hasWasiTarget = config.targets.some((target) => target.platform === 'wasi')
  const emnapiVersion = hasWasmTarget
    ? await resolveEmnapiVersion(projectAnchorPath(packageJsonPath, cwd))
    : DEFAULT_EMNAPI_VERSION
  const projectAnchorPaths = [
    packageJsonPath,
    join(cwd, 'package.json'),
  ]
  const wasmRuntimeResolution: ResolvedRuntimePackage = hasWasiTarget
    ? await resolveRuntimePackageVersion(
        WASM_RUNTIME_PACKAGE_NAME,
        projectAnchorPaths,
        DEFAULT_WASM_RUNTIME_VERSION,
        { emnapiVersion },
      )
    : { version: DEFAULT_WASM_RUNTIME_VERSION, fromLocal: false }
  const asyncRuntimeResolution = hasWasmTarget && config.wasm?.asyncRuntime
    ? await resolveRuntimePackageVersion(
        ASYNC_RUNTIME_PACKAGE_NAME,
        projectAnchorPaths,
        DEFAULT_ASYNC_RUNTIME_VERSION,
      )
    : undefined

  const pendingWrites: Array<{ destination: string; content: string }> = []
  for (const target of config.targets) {
    const targetDir = join(npmDir, target.platformArchABI)
    const { scopedPackageJson, wasmModuleTypeDef } = createTargetPackageJson(
      config.packageJson,
      config.packageName,
      config.binaryName,
      target,
      config.targets,
      config,
      emnapiVersion,
      wasmRuntimeResolution,
      asyncRuntimeResolution,
    )
    pendingWrites.push({
      destination: join(targetDir, 'package.json'),
      content: serializeJson(scopedPackageJson),
    })
    if (wasmModuleTypeDef) {
      pendingWrites.push({
        destination: join(targetDir, wasmModuleTypeDef),
        content: createWasmModuleTypeDef(),
      })
    }
    pendingWrites.push({
      destination: join(targetDir, 'README.md'),
      content: readme(config.packageName, target),
    })
  }

  if (options.dryRun) {
    return
  }

  for (const { destination, content } of pendingWrites) {
    await writeFileAtomic(destination, content)
  }

  // Remove stale managed WASI package files/directories that are no longer
  // configured.
  const configured = new Set(config.targets.map((t) => t.platformArchABI))
  for (const dirName of MANAGED_WASI_PACKAGE_DIRS) {
    if (configured.has(dirName)) continue
    const dir = join(npmDir, dirName)
    const owner = await inspectOwnedWasiPackage(dir, dirName)
    if (!owner) continue
    const files = managedWasiGeneratedFiles(config.binaryName, dirName)
    for (const file of managedWasiGeneratedFiles(owner.binaryName, dirName)) {
      files.add(file)
    }
    for (const file of files) {
      const path = join(dir, file)
      if (await fileExists(path)) await rm(path, { force: true })
    }
    const manifest = join(dir, 'package.json')
    if (await fileExists(manifest)) await rm(manifest, { force: true })
    const readmePath = join(dir, 'README.md')
    if (await fileExists(readmePath)) {
      const content = await readFile(readmePath, 'utf8')
      if (content === readme(owner.packageName, parseTriple(MANAGED_WASI_PACKAGE_TARGETS.get(dirName)!))) {
        await rm(readmePath, { force: true })
      }
    }
    try {
      await rmdir(dir)
    } catch {
      // ignore non-empty / missing
    }
  }
}

export { MANAGED_WASI_PACKAGE_TARGETS }
