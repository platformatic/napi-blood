import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import {
  DEFAULT_TARGETS,
  cargoTargetTriple,
  parseTriple,
  type Target,
} from './target.ts'

export type ValueOfConstArray<T> = T[Exclude<keyof T, keyof Array<any>>]

export const SupportedPackageManagers = ['yarn', 'pnpm'] as const
export const SupportedTestFrameworks = ['ava'] as const

export type SupportedPackageManager = ValueOfConstArray<
  typeof SupportedPackageManagers
>
export type SupportedTestFramework = ValueOfConstArray<
  typeof SupportedTestFrameworks
>

export const RootPublishers = ['npm', 'pnpm', 'yarn', 'yarn-classic'] as const
export type RootPublisher = ValueOfConstArray<typeof RootPublishers>

export interface FallbackBindingConfig {
  specifier: string
  processVersion?: string
}

export function normalizeFallbackBinding(
  fallbackBinding: string | FallbackBindingConfig | undefined,
): FallbackBindingConfig | undefined {
  if (fallbackBinding === undefined) {
    return undefined
  }
  if (typeof fallbackBinding === 'string') {
    if (fallbackBinding.trim().length === 0) {
      throw new Error(
        'napi.fallbackBinding must be a non-empty module specifier string',
      )
    }
    return { specifier: fallbackBinding }
  }
  if (
    typeof fallbackBinding !== 'object' ||
    fallbackBinding === null ||
    Array.isArray(fallbackBinding)
  ) {
    throw new Error(
      'napi.fallbackBinding must be a non-empty string or an object with a non-empty specifier',
    )
  }
  if (
    typeof fallbackBinding.specifier !== 'string' ||
    fallbackBinding.specifier.trim().length === 0
  ) {
    throw new Error('napi.fallbackBinding.specifier must be a non-empty string')
  }
  if (fallbackBinding.processVersion !== undefined) {
    if (
      typeof fallbackBinding.processVersion !== 'string' ||
      fallbackBinding.processVersion.trim().length === 0
    ) {
      throw new Error(
        'napi.fallbackBinding.processVersion must be a non-empty string when provided',
      )
    }
    return {
      specifier: fallbackBinding.specifier,
      processVersion: fallbackBinding.processVersion,
    }
  }
  return { specifier: fallbackBinding.specifier }
}

export interface UserNapiConfig {
  binaryName?: string
  packageName?: string
  targets?: string[]
  npmClient?: string
  rootPublisher?: RootPublisher
  constEnum?: boolean
  runtimeStringEnum?: boolean
  dtsHeader?: string
  dtsHeaderFile?: string
  wasm?: {
    initialMemory?: number
    threadlessInitialMemory?: number
    maximumMemory?: number
    stackSizeBytes?: number
    optionalDependency?: boolean
    cpu?: boolean
    asyncRuntime?: boolean
    emscripten?: {
      environment?: string
      stackSizeBytes?: number
      nodeRawFs?: boolean
      nodeRawSockets?: boolean
      nodeHostEnv?: boolean
      jspi?: boolean
      exnref?: boolean
      tokioHostedEventLoop?: boolean
    }
    browser?: {
      fs?: boolean
      asyncInit?: boolean
      buffer?: boolean
      errorEvent?: boolean
    }
  }
  fallbackBinding?: string | FallbackBindingConfig
  /** @deprecated use binaryName instead */
  name?: string
  /** @deprecated use packageName instead */
  package?: {
    name?: string
  }
  /** @deprecated use targets instead */
  triples?: {
    defaults: boolean
    additional?: string[]
  }
}

export interface CommonPackageJsonFields {
  name: string
  version: string
  description?: string
  keywords?: string[]
  author?: string
  authors?: string[]
  license?: string
  cpu?: string[]
  os?: string[]
  libc?: string[]
  files?: string[]
  repository?: any
  homepage?: any
  engines?: Record<string, string>
  publishConfig?: any
  bugs?: any
  napi?: UserNapiConfig
  type?: 'module' | 'commonjs'
  scripts?: Record<string, string>
  main?: string
  module?: string
  types?: string
  browser?: string
  exports?: any
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  ava?: {
    timeout?: string
  }
}

export type NapiConfig = Required<
  Pick<UserNapiConfig, 'binaryName' | 'packageName' | 'npmClient'>
> &
  Pick<
    UserNapiConfig,
    | 'wasm'
    | 'dtsHeader'
    | 'dtsHeaderFile'
    | 'constEnum'
    | 'runtimeStringEnum'
    | 'rootPublisher'
    | 'fallbackBinding'
  > & {
    targets: Target[]
    packageJson: CommonPackageJsonFields
  }

async function fileExists(path: string): Promise<boolean> {
  try {
    const { stat } = await import('node:fs/promises')
    await stat(path)
    return true
  } catch {
    return false
  }
}

export async function readNapiConfig(
  path: string,
  configPath?: string,
): Promise<NapiConfig> {
  if (configPath && !(await fileExists(configPath))) {
    throw new Error(`NAPI-RS config not found at ${configPath}`)
  }
  if (!(await fileExists(path))) {
    throw new Error(`package.json not found at ${path}`)
  }
  const content = await readFile(path, 'utf8')
  let pkgJson: CommonPackageJsonFields
  try {
    pkgJson = JSON.parse(content) as CommonPackageJsonFields
  } catch (e) {
    throw new Error(`Failed to parse package.json at ${path}`, { cause: e })
  }

  let separatedConfig: UserNapiConfig | undefined
  if (configPath) {
    const configContent = await readFile(configPath, 'utf8')
    try {
      separatedConfig = JSON.parse(configContent) as UserNapiConfig
    } catch (e) {
      throw new Error(`Failed to parse NAPI-RS config at ${configPath}`, {
        cause: e,
      })
    }
  }

  const userNapiConfig: UserNapiConfig = { ...(pkgJson.napi ?? {}) }
  if (pkgJson.napi && separatedConfig) {
    console.warn(
      `Both napi field in ${path} and [NAPI-RS config](${configPath}) file are found, the NAPI-RS config file will be used.`,
    )
  }
  if (separatedConfig) {
    Object.assign(userNapiConfig, separatedConfig)
  }

  const napiConfig: NapiConfig = {
    binaryName: 'index',
    packageName: pkgJson.name,
    targets: [],
    packageJson: pkgJson,
    npmClient: 'npm',
    ...userNapiConfig,
  }

  if (userNapiConfig.fallbackBinding !== undefined) {
    normalizeFallbackBinding(userNapiConfig.fallbackBinding as any)
  }

  let targets: string[] = userNapiConfig.targets ? [...userNapiConfig.targets] : []

  if (userNapiConfig?.name) {
    console.warn(
      '[DEPRECATED] napi.name is deprecated, use napi.binaryName instead.',
    )
    napiConfig.binaryName = userNapiConfig.name
  }

  if (!targets.length) {
    let deprecatedWarned = false
    const warning =
      '[DEPRECATED] napi.triples is deprecated, use napi.targets instead.'
    if (userNapiConfig.triples?.defaults) {
      deprecatedWarned = true
      console.warn(warning)
      targets = targets.concat(DEFAULT_TARGETS)
    }
    if (userNapiConfig.triples?.additional?.length) {
      targets = targets.concat(userNapiConfig.triples.additional)
      if (!deprecatedWarned) {
        console.warn(warning)
      }
    }
  }

  const uniqueTargets = new Set(targets)
  if (uniqueTargets.size !== targets.length) {
    const duplicateTarget = targets.find(
      (target, index) => targets.indexOf(target) !== index,
    )
    throw new Error(`Duplicate targets are not allowed: ${duplicateTarget}`)
  }

  const parsedTargets = targets.map((target) =>
    parseTriple(cargoTargetTriple(target)),
  )
  const outputTargets = new Map<string, string>()
  for (const [index, target] of parsedTargets.entries()) {
    const previous = outputTargets.get(target.platformArchABI)
    if (previous) {
      throw new Error(
        `Targets ${previous} and ${targets[index]} produce the same ${target.platformArchABI} artifact set. Choose one target spelling.`,
      )
    }
    outputTargets.set(target.platformArchABI, targets[index])
  }
  napiConfig.targets = parsedTargets

  return napiConfig
}

export function resolveConfigPath(cwd: string, configPath?: string) {
  return configPath ? resolve(cwd, configPath) : undefined
}
