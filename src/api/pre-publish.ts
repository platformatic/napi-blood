import { spawnSync } from 'node:child_process'
import { existsSync as nodeExistsSync, statSync as nodeStatSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { lstat, mkdir, readFile, rm, stat } from 'node:fs/promises'
import { dirname, extname, isAbsolute, join, resolve } from 'node:path'

import {
  readNapiConfig,
  RootPublishers,
  type CommonPackageJsonFields,
  type RootPublisher,
} from '../utils/config.ts'
import {
  fileExists,
  pathIsWithin,
  readNpmPackFiles,
  resolveWithinRoot,
  serializeJson,
  writeFileAtomic,
} from '../utils/misc.ts'
import {
  AVAILABLE_TARGETS,
  emscriptenEnvironmentSupportsBrowser,
  emscriptenPackageLayout,
  isWasmArtifact,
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

export interface PrePublishOptions {
  cwd?: string
  configPath?: string
  packageJsonPath?: string
  npmDir?: string
  tagStyle?: 'npm' | 'lerna'
  ghRelease?: boolean
  ghReleaseName?: string
  ghReleaseId?: string
  skipOptionalPublish?: boolean
  rootPublisher?: RootPublisher
  dryRun?: boolean
}

export function applyDefaultPrePublishOptions(
  options: PrePublishOptions,
): Required<
  Pick<
    PrePublishOptions,
    | 'cwd'
    | 'packageJsonPath'
    | 'npmDir'
    | 'tagStyle'
    | 'ghRelease'
    | 'skipOptionalPublish'
    | 'dryRun'
  >
> &
  PrePublishOptions {
  return {
    cwd: process.cwd(),
    packageJsonPath: 'package.json',
    npmDir: 'npm',
    tagStyle: 'lerna',
    ghRelease: true,
    skipOptionalPublish: false,
    dryRun: false,
    ...options,
  }
}

const MANAGED_OPTIONAL_DEPENDENCY_SUFFIXES = new Set(
  AVAILABLE_TARGETS.map((target) => parseTriple(target).platformArchABI),
)

const THREADLESS_WASI_ROOT_SUBPATHS = new Set([
  './workerd',
  './wasm',
  './wasm.wasm',
])

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

export function resolveRootOptionalDependencies({
  existing,
  managedPackageNames,
  packageName,
  targets,
  version,
  wasm,
}: {
  existing: unknown
  managedPackageNames: Iterable<string>
  packageName: string
  targets: Target[]
  version: string
  wasm?: { optionalDependency?: boolean }
}): Record<string, unknown> {
  const optionalDependencies: Record<string, unknown> = {
    ...(asRecord(existing) ?? {}),
  }
  for (const managedPackageName of managedPackageNames) {
    for (const suffix of MANAGED_OPTIONAL_DEPENDENCY_SUFFIXES) {
      delete optionalDependencies[`${managedPackageName}-${suffix}`]
    }
    // Also remove any keys for non-available targets managed under this package.
    for (const key of Object.keys(optionalDependencies)) {
      if (!key.startsWith(`${managedPackageName}-`)) continue
      if (key === `${managedPackageName}-${packageName}`) continue
    }
  }
  const declareWasi = wasm?.optionalDependency ?? true
  for (const target of targets) {
    if (
      target.platform === 'emscripten' ||
      (target.platform === 'wasi' && !declareWasi)
    ) {
      continue
    }
    optionalDependencies[`${packageName}-${target.platformArchABI}`] = version
  }
  return optionalDependencies
}

const REWRITING_ROOT_PUBLISHERS = new Set<RootPublisher>(['pnpm', 'yarn'])

export function rootPublisherRewritesRootExports(
  rootPublisher: RootPublisher | undefined,
) {
  return (
    rootPublisher !== undefined &&
    REWRITING_ROOT_PUBLISHERS.has(rootPublisher)
  )
}

export function resolveRootPublisher(
  optionValue: string | undefined,
  configValue: string | undefined,
): RootPublisher | undefined {
  const [value, source] =
    optionValue === undefined
      ? ([configValue, 'napi.rootPublisher'] as const)
      : ([optionValue, '--root-publisher'] as const)
  if (value === undefined) {
    return undefined
  }
  if (!(RootPublishers as readonly string[]).includes(value)) {
    throw new Error(
      `Unknown ${source} value "${value}". Expected one of: ${RootPublishers.join(', ')}.`,
    )
  }
  return value as RootPublisher
}

const VERSION_TOKEN_TAIL = String.raw`(?:\.\d+){0,2}(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?(?=\s|$)`
const PNPM_PUBLISHER_PATTERN = new RegExp(
  String.raw`(?:^|\s)pnpm\/\d+` + VERSION_TOKEN_TAIL,
)
const YARN_PUBLISHER_PATTERN = new RegExp(
  String.raw`(?:^|\s)yarn\/(\d+)` + VERSION_TOKEN_TAIL,
)

export function sniffRewritingPublisherFromUserAgent(
  userAgent: string | undefined = process.env.npm_config_user_agent,
): 'pnpm' | 'yarn' | undefined {
  if (typeof userAgent !== 'string') {
    return undefined
  }
  if (PNPM_PUBLISHER_PATTERN.test(userAgent)) {
    return 'pnpm'
  }
  const yarnMajor = YARN_PUBLISHER_PATTERN.exec(userAgent)
  return yarnMajor !== null && Number(yarnMajor[1]) >= 2 ? 'yarn' : undefined
}

export function rootPublisherHint(
  rootPublisher: RootPublisher | undefined,
  userAgent?: string,
) {
  if (rootPublisher !== undefined) {
    return ''
  }
  const sniffed = sniffRewritingPublisherFromUserAgent(userAgent)
  if (sniffed === undefined) {
    return ''
  }
  return ` This ran under ${sniffed}, which replaces "exports" with "publishConfig.exports" when it packs: if ${sniffed} also publishes the root package, set napi.rootPublisher to "${sniffed}" (or pass --root-publisher ${sniffed}) to validate the publish-effective export map instead.`
}

export function collectRootPackagePathReferences(
  packageJson: CommonPackageJsonFields,
  rootPublisher?: RootPublisher,
) {
  const files = new Set<string>()
  addLegacyPackageFileReference(files, packageJson.main)
  if (packageJson.main === undefined && packageJson.exports === undefined) {
    addLegacyPackageFileReference(files, 'index.js')
  }
  addLegacyPackageFileReference(files, packageJson.module)
  addLegacyPackageFileReference(files, packageJson.types)
  addLegacyPackageFileReference(
    files,
    (packageJson as CommonPackageJsonFields & { typings?: unknown }).typings,
  )
  addLegacyPackageFileReference(files, packageJson.browser)
  const publishConfig = asRecord(packageJson.publishConfig)
  const hasPublishConfigExports =
    publishConfig &&
    Object.prototype.hasOwnProperty.call(publishConfig, 'exports')
  const rawExportsReplacedOnPublish =
    Boolean(hasPublishConfigExports) &&
    rootPublisherRewritesRootExports(rootPublisher)
  if (!rawExportsReplacedOnPublish) {
    collectRootExportFileReferences(files, packageJson.exports)
  }
  if (hasPublishConfigExports) {
    collectRootExportFileReferences(files, publishConfig!.exports)
  }
  return [...files]
}

function addLegacyPackageFileReference(files: Set<string>, target: unknown) {
  if (typeof target === 'string') {
    addPackageFileReference(files, normalizePackageTarget(target))
  }
}

function normalizePackageTarget(target: string) {
  return target.startsWith('./') ? target : `./${target}`
}

function collectRootExportFileReferences(
  files: Set<string>,
  exportsField: unknown,
) {
  const exportsMap = asRecord(exportsField)
  if (
    exportsMap &&
    Object.keys(exportsMap).some((key) => key.startsWith('.'))
  ) {
    for (const [subpath, target] of Object.entries(exportsMap)) {
      if (
        !subpath.includes('*') &&
        !THREADLESS_WASI_ROOT_SUBPATHS.has(subpath)
      ) {
        collectPackageTargetFileReferences(files, target)
      }
    }
    return
  }
  collectPackageTargetFileReferences(files, exportsField)
}

function collectPackageTargetFileReferences(
  files: Set<string>,
  target: unknown,
) {
  if (typeof target === 'string') {
    addPackageFileReference(files, target)
  } else if (Array.isArray(target)) {
    for (const entry of target) {
      collectPackageTargetFileReferences(files, entry)
    }
  } else if (typeof target === 'object' && target !== null) {
    for (const entry of Object.values(target)) {
      collectPackageTargetFileReferences(files, entry)
    }
  }
}

function addPackageFileReference(files: Set<string>, target: string) {
  if (
    !target.startsWith('./') ||
    target.includes('*') ||
    target.endsWith('/')
  ) {
    return
  }
  const file = target.slice(2).replaceAll('\\', '/')
  if (
    file.length === 0 ||
    file.split('/').some((segment) => segment === '..')
  ) {
    return
  }
  files.add(file)
}

interface PackagePath {
  path: string
  directory: boolean
}

function validateRootPackagePaths(
  rootDir: string,
  files: string[],
): PackagePath[] {
  const paths: PackagePath[] = []
  for (const file of new Set(files)) {
    const path = join(rootDir, file)
    if (!nodeExistsSync(path)) {
      throw new Error(`Root release package is incomplete: missing ${file}`)
    }
    paths.push({ path: file, directory: nodeStatSync(path).isDirectory() })
  }
  return paths
}

export function validateRootFacadePacklist(
  rootDir: string,
  rootPackageFiles: string[],
  rootPublisher?: RootPublisher,
) {
  const paths = validateRootPackagePaths(rootDir, rootPackageFiles)
  const packedFiles = readNpmPackFiles(rootDir, 'threadless WASI root package')
  const missingPaths = paths
    .filter(({ path, directory }) => {
      const normalizedPath = path.replaceAll('\\', '/')
      return directory
        ? ![...packedFiles].some((file) =>
            file.startsWith(`${normalizedPath}/`),
          )
        : !packedFiles.has(normalizedPath)
    })
    .map(({ path }) => path)
  if (missingPaths.length > 0) {
    throw new Error(
      `The threadless WASI root package references paths omitted by npm pack: ${missingPaths.join(', ')}. Add them to package.json "files" or remove the matching .npmignore rules.${rootPublisherHint(rootPublisher)}`,
    )
  }
}

export { parseNpmPackFiles } from '../utils/misc.ts'

function withWasiPackageCpu(
  packageJson: Record<string, unknown>,
  cpu: string[] | undefined,
): Record<string, unknown> {
  const rest = { ...packageJson }
  delete rest.cpu
  if (!cpu) {
    return rest
  }
  const result: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(rest)) {
    result[key] = value
    if (key === 'version') {
      result.cpu = cpu
    }
  }
  if (!('cpu' in result)) {
    result.cpu = cpu
  }
  return result
}

async function assertReleasePackageTree(pkgDir: string) {
  let stats
  try {
    stats = await lstat(pkgDir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`Release package directory does not exist: ${pkgDir}`, {
        cause: error,
      })
    }
    throw error
  }
  if (stats.isSymbolicLink()) {
    throw new Error(
      `Release package directory must not be a symbolic link: ${pkgDir}`,
    )
  }
  if (!stats.isDirectory()) {
    throw new Error(`Release package path is not a directory: ${pkgDir}`)
  }
}

export interface ReleasePackageValidationOptions {
  pkgDir: string
  rootDir: string
  packageName: string
  binaryName: string
  target: Target
  requireDirectBufferDependency: boolean
  emscriptenSupportsBrowser?: boolean
}

function validateWasiManifest(
  packageJson: Record<string, any>,
  packageFiles: string[],
  binaryName: string,
  target: Target,
  packageName: string,
) {
  const expectedName = `${packageName}-${target.platformArchABI}`
  const artifact = `${binaryName}.${target.platformArchABI}.wasm`
  const loaderSuffix = wasiLoaderSuffix(target.platformArchABI)
  const expectedMain = `${binaryName}.${loaderSuffix}.cjs`
  if (packageJson.main !== expectedMain) {
    throw new Error(
      `Release package ${packageJson.name} has stale main entry ${String(packageJson.main)}; expected ${expectedMain}`,
    )
  }
  const expectedTypes = `${binaryName}.${loaderSuffix}.d.cts`
  if (packageJson.types !== expectedTypes) {
    throw new Error(
      `Release package ${packageJson.name} has stale types entry ${String(packageJson.types)}; expected ${expectedTypes}`,
    )
  }
  const expectedBrowser = `${binaryName}.${loaderSuffix}-browser.js`
  if (packageJson.browser !== expectedBrowser) {
    throw new Error(
      `Release package ${packageJson.name} has stale browser entry ${String(packageJson.browser)}; expected ${expectedBrowser}`,
    )
  }
  if (packageJson.type !== 'module') {
    throw new Error(
      `Release package ${packageJson.name} must declare type module`,
    )
  }
  const expectedFiles = [artifact, expectedMain, expectedTypes, expectedBrowser]
  if (wasiTargetHasThreads(target)) {
    expectedFiles.push('wasi-worker.mjs', 'wasi-worker-browser.mjs')
    if (packageJson.exports !== undefined) {
      throw new Error(
        `Release package ${packageJson.name} must omit exports for its threaded WASI legacy entries`,
      )
    }
  } else {
    const deferredEntry = `${binaryName}.${loaderSuffix}-deferred.js`
    const deferredTypeDef = `${binaryName}.${loaderSuffix}-deferred.d.ts`
    const wasmTypeDef = `${artifact}.d.ts`
    expectedFiles.push(deferredEntry, deferredTypeDef, wasmTypeDef)
    const expectedExports = {
      '.': {
        types: `./${expectedTypes}`,
        browser: `./${expectedBrowser}`,
        require: `./${expectedMain}`,
        default: `./${expectedMain}`,
      },
      './workerd': {
        types: `./${deferredTypeDef}`,
        default: `./${deferredEntry}`,
      },
      './wasm': {
        types: `./${wasmTypeDef}`,
        default: `./${artifact}`,
      },
      './wasm.wasm': {
        types: `./${wasmTypeDef}`,
        default: `./${artifact}`,
      },
      './package.json': './package.json',
    }
    const exportsMap = asRecord(packageJson.exports)
    for (const [subpath, expectedExport] of Object.entries(expectedExports)) {
      if (!isDeepStrictEqual(exportsMap?.[subpath], expectedExport)) {
        throw new Error(
          `Release package ${packageJson.name} has a stale or invalid ${subpath} export`,
        )
      }
    }
  }
  if (
    packageJson.cpu !== undefined &&
    !(
      Array.isArray(packageJson.cpu) &&
      packageJson.cpu.length === 1 &&
      packageJson.cpu[0] === 'wasm32'
    )
  ) {
    throw new Error(
      `Release package ${packageJson.name} must declare cpu ["wasm32"] or omit cpu`,
    )
  }
  const dependencies = asRecord(packageJson.dependencies) ?? {}
  for (const required of [
    '@napi-rs/wasm-runtime',
    '@emnapi/core',
    '@emnapi/runtime',
  ]) {
    if (typeof dependencies[required] !== 'string') {
      throw new Error(
        `Release package ${expectedName} must declare dependency ${required}`,
      )
    }
  }
  const missingExpectedFiles = expectedFiles.filter(
    (file) => !packageFiles.includes(file),
  )
  if (missingExpectedFiles.length > 0) {
    throw new Error(
      `Release package ${packageJson.name} does not publish required files: ${missingExpectedFiles.join(', ')}`,
    )
  }
  return { expectedName, artifact }
}

function validateEmscriptenManifest(
  packageJson: Record<string, any>,
  packageFiles: string[],
  binaryName: string,
  target: Target,
  supportsBrowser: boolean,
) {
  const layout = emscriptenPackageLayout(
    binaryName,
    target.platformArchABI,
    supportsBrowser,
  )
  const expectedMain = layout.loader
  const expectedTypes = layout.loaderTypeDef
  const expectedBrowser = layout.browser
  if (packageJson.main !== expectedMain) {
    throw new Error(
      `Release package ${packageJson.name} has stale main entry ${String(packageJson.main)}; expected ${expectedMain}`,
    )
  }
  if (packageJson.types !== expectedTypes) {
    throw new Error(
      `Release package ${packageJson.name} has stale types entry ${String(packageJson.types)}; expected ${expectedTypes}`,
    )
  }
  if (packageJson.browser !== expectedBrowser) {
    throw new Error(
      `Release package ${packageJson.name} has stale browser entry ${String(packageJson.browser)}; expected ${String(expectedBrowser)}`,
    )
  }
  if (packageJson.type !== 'module') {
    throw new Error(
      `Release package ${packageJson.name} must declare type module for its Emscripten JavaScript loaders`,
    )
  }
  if (packageJson.cpu !== undefined) {
    throw new Error(
      `Release package ${packageJson.name} must omit cpu: it is installed directly, and npm refuses a direct dependency for another cpu`,
    )
  }
  if (packageJson.os !== undefined) {
    throw new Error(
      `Release package ${packageJson.name} must omit os so Emscripten can run on any host operating system`,
    )
  }
  const exportsMap = asRecord(packageJson.exports)
  for (const [subpath, expectedExport] of Object.entries(layout.exports)) {
    if (!isDeepStrictEqual(exportsMap?.[subpath], expectedExport)) {
      throw new Error(
        `Release package ${packageJson.name} has a stale or invalid ${subpath} export`,
      )
    }
  }
  const dependencies = asRecord(packageJson.dependencies) ?? {}
  if ('@napi-rs/wasm-runtime' in dependencies) {
    throw new Error(
      `Release package ${packageJson.name} must omit @napi-rs/wasm-runtime`,
    )
  }
  if (typeof dependencies['@emnapi/runtime'] !== 'string') {
    throw new Error(
      `Release package ${packageJson.name} must declare dependency @emnapi/runtime`,
    )
  }
  const missingExpectedFiles = layout.packageFiles.filter(
    (file) => !packageFiles.includes(file),
  )
  if (missingExpectedFiles.length > 0) {
    throw new Error(
      `Release package ${packageJson.name} does not publish required files: ${missingExpectedFiles.join(', ')}`,
    )
  }
}

function staticModuleSpecifiers(source: string): Set<string> {
  const specifiers = new Set<string>()
  const patterns = [
    /\bfrom\s*['"]([^'"]+)['"]/g,
    /\bimport\s*['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire(?:\.resolve)?\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ]
  for (const pattern of patterns) {
    let match: RegExpExecArray | null
    while ((match = pattern.exec(source)) !== null) {
      specifiers.add(match[1])
    }
  }
  return specifiers
}

function isValidDependencyRange(range: unknown): boolean {
  if (typeof range !== 'string') return false
  const trimmed = range.trim()
  if (!trimmed) return false
  return /^(?:[~^]|>=|<=|>|<|=)?\s*v?\d+(?:\.(?:\d+|x|\*)){0,2}(?:-[0-9A-Za-z.-]+)?(?:\s+(?:<|<=|>|>=)\s*v?\d+(?:\.\d+){0,2})?$/.test(
    trimmed,
  )
}

export async function validateReleasePackageContents(
  options: ReleasePackageValidationOptions,
) {
  const {
    pkgDir,
    packageName,
    binaryName,
    target,
    requireDirectBufferDependency,
    emscriptenSupportsBrowser: supportsBrowser = false,
  } = options
  await assertReleasePackageTree(pkgDir)
  const packageJsonPath = join(pkgDir, 'package.json')
  if (!(await fileExists(packageJsonPath))) {
    throw new Error(
      `Release package manifest does not exist: ${packageJsonPath}`,
    )
  }
  let packageJson: Record<string, any>
  try {
    packageJson = JSON.parse(await readFile(packageJsonPath, 'utf8'))
  } catch (error) {
    throw new Error(`Failed to read release package ${packageJsonPath}`, {
      cause: error,
    })
  }
  const expectedPackageName = `${packageName}-${target.platformArchABI}`
  if (packageJson.name !== expectedPackageName) {
    throw new Error(
      `Release package ${pkgDir} has stale package name ${String(packageJson.name)}; expected ${expectedPackageName}`,
    )
  }
  if (
    !Array.isArray(packageJson.files) ||
    !packageJson.files.every(
      (file: unknown): file is string => typeof file === 'string',
    )
  ) {
    throw new Error(
      `Release package ${expectedPackageName} must declare a string files array`,
    )
  }
  const packageFiles = [...new Set(packageJson.files)]
  for (const file of packageFiles) {
    resolveWithinRoot(pkgDir, file, `Release package ${expectedPackageName} path`)
  }

  if (target.platform === 'emscripten') {
    validateEmscriptenManifest(
      packageJson,
      packageFiles,
      binaryName,
      target,
      supportsBrowser,
    )
  } else if (target.arch === 'wasm32') {
    validateWasiManifest(
      packageJson,
      packageFiles,
      binaryName,
      target,
      packageName,
    )
  } else {
    const artifact = `${binaryName}.${target.platformArchABI}.node`
    if (packageJson.main !== artifact) {
      throw new Error(
        `Release package ${packageJson.name} has stale main entry ${String(packageJson.main)}; expected ${artifact}`,
      )
    }
    if (!packageFiles.includes(artifact)) {
      throw new Error(
        `Release package ${packageJson.name} does not publish required files: ${artifact}`,
      )
    }
  }

  for (const file of packageFiles) {
    const path = resolveWithinRoot(
      pkgDir,
      file,
      `Release package ${expectedPackageName} path`,
    )
    if (!(await fileExists(path)) || !(await stat(path)).isFile()) {
      throw new Error(
        `Release package ${expectedPackageName} is incomplete: missing ${file}`,
      )
    }
  }

  // Runtime dependency consistency checks for WASI/Emscripten loaders.
  if (target.arch === 'wasm32') {
    const runtimeImports = new Set<string>()
    for (const file of packageFiles) {
      if (!/\.(?:cjs|mjs|js)$/.test(file)) continue
      const source = await readFile(join(pkgDir, file), 'utf8')
      for (const specifier of staticModuleSpecifiers(source)) {
        runtimeImports.add(specifier)
      }
    }
    const importsAsyncRuntime = [...runtimeImports].some(
      (specifier) =>
        specifier === '@napi-rs/async-runtime' ||
        specifier.startsWith('@napi-rs/async-runtime/'),
    )
    const dependencies = asRecord(packageJson.dependencies) ?? {}
    if (importsAsyncRuntime) {
      if (typeof dependencies['@napi-rs/async-runtime'] !== 'string') {
        throw new Error(
          `Release package ${expectedPackageName} must declare dependency @napi-rs/async-runtime`,
        )
      }
      if (!isValidDependencyRange(dependencies['@napi-rs/async-runtime'])) {
        throw new Error(
          `Release package ${expectedPackageName} has invalid @napi-rs/async-runtime dependency ${String(dependencies['@napi-rs/async-runtime'])}`,
        )
      }
    } else if ('@napi-rs/async-runtime' in dependencies) {
      throw new Error(
        `Release package ${expectedPackageName} must omit @napi-rs/async-runtime when its loaders do not import it`,
      )
    }
    if (requireDirectBufferDependency && !('buffer' in dependencies)) {
      throw new Error(
        `Release package ${expectedPackageName} must declare dependency buffer`,
      )
    }
    if (!requireDirectBufferDependency && 'buffer' in dependencies) {
      throw new Error(
        `Release package ${expectedPackageName} must omit buffer when its loaders do not import it`,
      )
    }
  }

  // Validate the published file set with npm pack.
  const publicFiles = new Set(packageFiles)
  for (const field of ['main', 'types', 'browser', 'module'] as const) {
    if (typeof packageJson[field] === 'string') {
      addLegacyPackageFileReference(publicFiles, packageJson[field])
    }
  }
  collectRootExportFileReferences(publicFiles, packageJson.exports)
  publicFiles.add('package.json')
  const packedFiles = readNpmPackFiles(
    pkgDir,
    `release package ${expectedPackageName}`,
  )
  const omittedFiles = [...publicFiles].filter(
    (file) => !packedFiles.has(file.replaceAll('\\', '/')),
  )
  if (omittedFiles.length > 0) {
    throw new Error(
      `Release package ${expectedPackageName} references files omitted by npm pack: ${omittedFiles.join(', ')}`,
    )
  }
  return {
    packageFiles,
    declarationDependencies: [] as string[],
    updateManifest: false,
  }
}

export async function prePublish(userOptions: PrePublishOptions = {}) {
  const options = applyDefaultPrePublishOptions(userOptions)
  const cwd = resolve(options.cwd)
  const packageJsonPath = resolve(cwd, options.packageJsonPath ?? 'package.json')
  const config = await readNapiConfig(
    packageJsonPath,
    options.configPath ? resolve(cwd, options.configPath) : undefined,
  )
  const rootPublisher = resolveRootPublisher(
    options.rootPublisher,
    config.rootPublisher,
  )
  const npmDir = resolve(cwd, options.npmDir ?? 'npm')
  const { targets, binaryName, packageName, packageJson, wasm } = config

  const releasePackages: Array<{
    pkgDir: string
    artifactPath: string
    filename: string
    target: Target
  }> = []
  for (const target of targets) {
    const pkgDir = join(npmDir, target.platformArchABI)
    await validateReleasePackageContents({
      pkgDir,
      rootDir: cwd,
      packageName,
      binaryName,
      target,
      requireDirectBufferDependency:
        wasm?.browser?.buffer === true &&
        (wasm.browser.fs !== true || !wasiTargetHasThreads(target)),
      emscriptenSupportsBrowser: emscriptenEnvironmentSupportsBrowser(
        wasm?.emscripten?.environment,
      ),
    })
    const ext = isWasmArtifact(target) ? 'wasm' : 'node'
    const filename = `${binaryName}.${target.platformArchABI}.${ext}`
    releasePackages.push({
      pkgDir,
      artifactPath: join(pkgDir, filename),
      filename,
      target,
    })
  }

  const reconciledPackageJson = { ...packageJson } as Record<string, any>
  const optionalDependencies = resolveRootOptionalDependencies({
    existing: packageJson.optionalDependencies,
    managedPackageNames: new Set([packageName]),
    packageName,
    targets,
    version: packageJson.version,
    wasm,
  })
  const nodeEngine = onlyWasmTargets(targets)
    ? restrictWasiNodeEngine(
        packageJson.engines?.node ?? MINIMUM_WASI_NODE_VERSION,
      )
    : undefined
  void rootPublisher
  void collectRootPackagePathReferences(reconciledPackageJson, rootPublisher)

  if (options.dryRun) {
    return
  }

  // Update the per-platform manifests: version and WASI cpu metadata.
  const wasiCpu = wasiPackageCpu(targets, wasm)
  for (const releasePackage of releasePackages) {
    const manifestPath = join(releasePackage.pkgDir, 'package.json')
    let manifest = JSON.parse(
      await readFile(manifestPath, 'utf8'),
    ) as Record<string, unknown>
    manifest.version = packageJson.version
    if (releasePackage.target.arch === 'wasm32') {
      manifest =
        releasePackage.target.platform === 'emscripten'
          ? withWasiPackageCpu(manifest, undefined)
          : withWasiPackageCpu(manifest, wasiCpu)
    }
    await writeFileAtomic(manifestPath, serializeJson(manifest))
  }

  // Update the root manifest with optional dependencies and engines.
  const updatedRoot: Record<string, any> = {
    ...packageJson,
    optionalDependencies,
  }
  if (nodeEngine !== undefined) {
    updatedRoot.engines = {
      ...(packageJson.engines ?? {}),
      node: nodeEngine,
    }
  }
  await writeFileAtomic(packageJsonPath, serializeJson(updatedRoot))

  if (!options.skipOptionalPublish) {
    const npmClient = config.npmClient || 'npm'
    for (const releasePackage of releasePackages) {
      if (!(await fileExists(releasePackage.artifactPath))) {
        throw new Error(
          `Release artifact does not exist: ${releasePackage.artifactPath}`,
        )
      }
      const result = spawnSync(npmClient, ['publish'], {
        cwd: releasePackage.pkgDir,
        encoding: 'utf8',
        env: process.env,
        maxBuffer: 64 * 1024 * 1024,
      })
      if (result.error) {
        throw result.error
      }
      if (result.status !== 0) {
        const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`
        if (
          output.includes(
            'You cannot publish over the previously published versions',
          )
        ) {
          console.info(
            `Package ${packageName}-${releasePackage.target.platformArchABI} has been published, skipping`,
          )
        } else {
          throw new Error(
            `Failed to publish ${packageName}-${releasePackage.target.platformArchABI}:\n${output.trim()}`,
          )
        }
      } else if (result.stdout) {
        process.stdout.write(result.stdout)
      }
    }
  }
}
