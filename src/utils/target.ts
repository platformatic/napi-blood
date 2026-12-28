import { execFileSync, execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export type Platform =
  | NodeJS.Platform
  | 'wasm'
  | 'wasi'
  | 'emscripten'
  | 'openharmony'

export const UNIVERSAL_TARGETS = {
  'universal-apple-darwin': ['aarch64-apple-darwin', 'x86_64-apple-darwin'],
} as const

const SUB_SYSTEMS = new Set(['android', 'ohos'])

export const AVAILABLE_TARGETS = [
  'aarch64-apple-darwin',
  'aarch64-linux-android',
  'aarch64-unknown-linux-gnu',
  'aarch64-unknown-linux-musl',
  'aarch64-unknown-linux-ohos',
  'aarch64-pc-windows-msvc',
  'aarch64-unknown-freebsd',
  'x86_64-apple-darwin',
  'x86_64-pc-windows-msvc',
  'x86_64-pc-windows-gnu',
  'x86_64-unknown-linux-gnu',
  'x86_64-unknown-linux-musl',
  'x86_64-unknown-linux-ohos',
  'x86_64-unknown-freebsd',
  'i686-pc-windows-msvc',
  'armv7-unknown-linux-gnueabihf',
  'armv7-unknown-linux-musleabihf',
  'armv7-linux-androideabi',
  'universal-apple-darwin',
  'loongarch64-unknown-linux-gnu',
  'riscv64gc-unknown-linux-gnu',
  'powerpc64le-unknown-linux-gnu',
  'powerpc64le-unknown-freebsd',
  's390x-unknown-linux-gnu',
  'wasm32-wasip1',
  'wasm32-wasip1-threads',
  'wasm32-unknown-emscripten',
] as const

export type TargetTriple = (typeof AVAILABLE_TARGETS)[number]

/**
 * Targets `napi new` offers. `wasm32-unknown-emscripten` is left out because
 * the Blood project template has no CI job for it.
 */
export const NEW_PROJECT_TARGETS: string[] = AVAILABLE_TARGETS.filter(
  (target) => target !== 'wasm32-unknown-emscripten',
)

export const DEFAULT_TARGETS = [
  'x86_64-apple-darwin',
  'aarch64-apple-darwin',
  'x86_64-pc-windows-msvc',
  'x86_64-unknown-linux-gnu',
] as const

export const TARGET_LINKER: Record<string, string> = {
  'aarch64-unknown-linux-musl': 'aarch64-linux-musl-gcc',
  'loongarch64-unknown-linux-gnu': 'loongarch64-linux-gnu-gcc-13',
  'riscv64gc-unknown-linux-gnu': 'riscv64-linux-gnu-gcc',
  'powerpc64le-unknown-linux-gnu': 'powerpc64le-linux-gnu-gcc',
  's390x-unknown-linux-gnu': 's390x-linux-gnu-gcc',
}

type NodeJSArch =
  | 'arm'
  | 'arm64'
  | 'ia32'
  | 'loong64'
  | 'mips'
  | 'mipsel'
  | 'ppc'
  | 'ppc64'
  | 'riscv64'
  | 's390'
  | 's390x'
  | 'x32'
  | 'x64'
  | 'universal'
  | 'wasm32'

const CpuToNodeArch: Record<string, NodeJSArch> = {
  x86_64: 'x64',
  aarch64: 'arm64',
  i686: 'ia32',
  armv7: 'arm',
  loongarch64: 'loong64',
  riscv64gc: 'riscv64',
  powerpc64le: 'ppc64',
  powerpc64: 'ppc64',
}

export const NodeArchToCpu: Record<string, string> = {
  x64: 'x86_64',
  arm64: 'aarch64',
  ia32: 'i686',
  arm: 'armv7',
  loong64: 'loongarch64',
  riscv64: 'riscv64gc',
  ppc64: 'powerpc64le',
}

const SysToNodePlatform: Record<string, Platform> = {
  linux: 'linux',
  freebsd: 'freebsd',
  darwin: 'darwin',
  windows: 'win32',
  ohos: 'openharmony',
}

export const UniArchsByPlatform: Partial<Record<Platform, NodeJSArch[]>> = {
  darwin: ['x64', 'arm64'],
}

export interface Target {
  triple: string
  platformArchABI: string
  platform: Platform
  arch: NodeJSArch
  abi: string | null
}

export type WasiFlavor = 'single' | 'threads'

export interface WasiTarget {
  canonicalTriple: string
  flavor: WasiFlavor
  platformArchABI: string
}

/** Blood short names accepted by `blood build --target`. */
export const BLOOD_TARGET_ALIASES: Record<string, string> = {
  'macos-arm64': 'aarch64-apple-darwin',
  'macos-x64': 'x86_64-apple-darwin',
  'linux-x64': 'x86_64-unknown-linux-gnu',
  'linux-arm64': 'aarch64-unknown-linux-gnu',
  'linux-x64-musl': 'x86_64-unknown-linux-musl',
  'linux-arm64-musl': 'aarch64-unknown-linux-musl',
  'windows-x64': 'x86_64-pc-windows-msvc',
  'windows-arm64': 'aarch64-pc-windows-msvc',
  wasm32: 'wasm32-unknown-unknown',
  'wasm32-unknown': 'wasm32-unknown-unknown',
  'wasm32-wasi': 'wasm32-wasip1',
  wasi: 'wasm32-wasip1',
  wasip1: 'wasm32-wasip1',
  'android-arm64': 'aarch64-linux-android',
  'ios-arm64': 'arm64-apple-ios17.4',
  'ios-sim-arm64': 'arm64-apple-ios17.4-simulator',
  'maccatalyst-arm64': 'arm64-apple-ios17.4-macabi',
  'tvos-arm64': 'arm64-apple-tvos17.4',
  'tvos-sim-arm64': 'arm64-apple-tvos17.4-simulator',
  'visionos-arm64': 'arm64-apple-xros1.1',
  'visionos-sim-arm64': 'arm64-apple-xros1.1-simulator',
  'watchos-arm64': 'arm64-apple-watchos26.0',
  'watchos-sim-arm64': 'arm64-apple-watchos10.4-simulator',
}

/** Resolve a Blood short name or napi-style triple to a canonical triple. */
export function normalizeTargetTriple(target: string): string {
  const trimmed = target.trim()
  return BLOOD_TARGET_ALIASES[trimmed] ?? trimmed
}

/**
 * Resolve historical WASI spellings to one build target and one artifact
 * identity. `wasm32-wasi` historically produced the threaded package.
 */
export function getWasiTarget(
  target: string | Pick<Target, 'triple'>,
): WasiTarget | undefined {
  const triple =
    typeof target === 'string' ? normalizeTargetTriple(target) : target.triple

  switch (triple) {
    case 'wasm32-wasi':
    case 'wasm32-wasi-preview1-threads':
    case 'wasm32-wasip1-threads':
      return {
        canonicalTriple: 'wasm32-wasip1-threads',
        flavor: 'threads',
        platformArchABI: 'wasm32-wasi',
      }
    case 'wasm32-wasip1':
      return {
        canonicalTriple: 'wasm32-wasip1',
        flavor: 'single',
        platformArchABI: 'wasm32-wasip1',
      }
    default:
      return
  }
}

export function wasiTargetHasThreads(target: string | Pick<Target, 'triple'>) {
  return getWasiTarget(target)?.flavor === 'threads'
}

export function emscriptenEnvironmentSupportsBrowser(
  environment?: string,
) {
  const effective = environment?.trim() || 'node'
  return effective
    .split(',')
    .map((entry) => entry.trim())
    .some(
      (entry) => entry === 'web' || entry === 'webview' || entry === 'worker',
    )
}

export function isWasmTarget(target: Pick<Target, 'platform'>) {
  return target.platform === 'wasi' || target.platform === 'emscripten'
}

export function isWasmArtifact(target: Pick<Target, 'platform'>) {
  return isWasmTarget(target) || target.platform === 'wasm'
}

export function onlyWasmTargets(targets: Pick<Target, 'platform'>[]) {
  return targets.length > 0 && targets.every((target) => isWasmTarget(target))
}

export function wasiPackageCpu(
  targets: Pick<Target, 'platform'>[],
  wasm?: { cpu?: boolean },
) {
  return onlyWasmTargets(targets) || wasm?.cpu === false
    ? undefined
    : ['wasm32']
}

export function cargoTargetTriple(target: string): string {
  if (target.endsWith('.json')) {
    const slash = Math.max(target.lastIndexOf('/'), target.lastIndexOf('\\'))
    return target.slice(slash + 1, -'.json'.length)
  }
  const dot = target.indexOf('.')
  return dot === -1 ? target : target.slice(0, dot)
}

export function parseTriple(rawTriple: string): Target {
  const normalized = normalizeTargetTriple(rawTriple)
  if (
    normalized === 'wasm32-unknown-unknown' ||
    normalized === 'wasm32-unknown'
  ) {
    return {
      triple: 'wasm32-unknown-unknown',
      platformArchABI: 'wasm32-unknown',
      platform: 'wasm',
      arch: 'wasm32',
      abi: 'unknown',
    }
  }
  if (normalized === 'wasm32-unknown-emscripten') {
    return {
      triple: 'wasm32-unknown-emscripten',
      platformArchABI: 'wasm32-emscripten',
      platform: 'emscripten',
      arch: 'wasm32',
      abi: 'emscripten',
    }
  }
  const wasiTarget = getWasiTarget(normalized)
  if (wasiTarget) {
    return {
      triple: wasiTarget.canonicalTriple,
      platformArchABI: wasiTarget.platformArchABI,
      platform: 'wasi',
      arch: 'wasm32',
      abi: 'wasi',
    }
  }
  if (/^wasm32-(?:wasip|wasi(?:-|$))/.test(normalized)) {
    throw new TypeError(
      `Unsupported WASI target ${rawTriple}. Supported targets are wasm32-wasip1, wasm32-wasip1-threads, wasm32-wasi, and wasm32-wasi-preview1-threads.`,
    )
  }
  const triple = normalized.endsWith('eabi')
    ? `${normalized.slice(0, -4)}-eabi`
    : normalized
  const triples = triple.split('-')
  let cpu: string
  let sys: string
  let abi: string | null = null
  if (triples.length === 2) {
    ;[cpu, sys] = triples
  } else if (triples.length === 3) {
    ;[cpu, , sys] = triples
  } else if (triples.length >= 4) {
    // aarch64-unknown-linux-gnu, aarch64-pc-windows-msvc,
    // arm64-apple-ios17.4-simulator
    cpu = triples[0]
    const isApple = triples[1] === 'apple'
    if (isApple) {
      sys = triples[2]
      abi = triples[3]
    } else {
      // Drop numeric/version-ish or vendor tokens but keep the OS token.
      const osIndex = triples.findIndex((part) =>
        ['linux', 'windows', 'darwin', 'android', 'ohos', 'freebsd'].includes(
          part,
        ),
      )
      if (osIndex >= 0) {
        sys = triples[osIndex]
        abi = triples[osIndex + 1] ?? null
      } else {
        sys = triples[triples.length - 1]
        abi = triples[triples.length - 2] ?? null
      }
    }
  } else {
    ;[cpu, sys] = [triples[0] ?? '', triples[1] ?? '']
  }

  if (abi && SUB_SYSTEMS.has(abi)) {
    sys = abi
    abi = null
  }
  const platform = SysToNodePlatform[sys] ?? (sys as Platform)
  const arch = CpuToNodeArch[cpu] ?? (cpu as NodeJSArch)

  return {
    triple: normalized,
    platformArchABI: abi ? `${platform}-${arch}-${abi}` : `${platform}-${arch}`,
    platform,
    arch,
    abi,
  }
}

function detectMuslSync(): boolean {
  try {
    if (readFileSync('/usr/bin/ldd', 'utf8').includes('musl')) {
      return true
    }
  } catch {
    // ignore
  }
  try {
    const report = process.report?.getReport?.() as
      | {
          header?: { glibcVersionRuntime?: string }
          sharedObjects?: string[]
        }
      | undefined
    if (report?.header?.glibcVersionRuntime) {
      return false
    }
    if (
      Array.isArray(report?.sharedObjects) &&
      report.sharedObjects.some(
        (file) => file.includes('libc.musl-') || file.includes('ld-musl-'),
      )
    ) {
      return true
    }
  } catch {
    // ignore
  }
  try {
    return execSync('ldd --version', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .toLowerCase()
      .includes('musl')
  } catch {
    return false
  }
}

export function getSystemDefaultTarget(): Target {
  const platform = process.platform
  const arch = process.arch
  let triple: string
  if (platform === 'linux') {
    const cpu = NodeArchToCpu[arch] ?? arch
    const abi = detectMuslSync() ? 'musl' : 'gnu'
    if (cpu === 'arm') {
      triple =
        abi === 'musl'
          ? 'armv7-unknown-linux-musleabihf'
          : 'armv7-unknown-linux-gnueabihf'
    } else {
      triple = `${cpu}-unknown-linux-${abi}`
    }
  } else if (platform === 'darwin') {
    const cpu = NodeArchToCpu[arch] ?? arch
    triple = `${cpu}-apple-darwin`
  } else if (platform === 'win32') {
    const cpu = NodeArchToCpu[arch] ?? arch
    triple = `${cpu}-pc-windows-msvc`
  } else if (platform === 'android') {
    triple =
      arch === 'arm64'
        ? 'aarch64-linux-android'
        : 'armv7-linux-androideabi'
  } else if (platform === 'freebsd') {
    const cpu = NodeArchToCpu[arch] ?? arch
    triple = `${cpu}-unknown-freebsd`
  } else if (platform === 'openharmony' || platform === 'ohos') {
    const cpu = NodeArchToCpu[arch] ?? arch
    triple = `${cpu}-unknown-linux-ohos`
  } else if (platform === 'linux' && arch === 'wasm32') {
    triple = 'wasm32-wasip1'
  } else {
    throw new TypeError(
      `Can not determine target triple from host ${platform}/${arch}`,
    )
  }
  return parseTriple(triple)
}

export function getTargetLinker(target: string): string | undefined {
  return TARGET_LINKER[normalizeTargetTriple(target)]
}

export function wasiLoaderSuffix(platformArchABI: string): string {
  return platformArchABI.replace(/^wasm32-/, '')
}

export function emscriptenPackageLayout(
  binaryName: string,
  platformArchABI: string,
  supportsBrowser: boolean,
) {
  const stem = `${binaryName}.${platformArchABI}`
  const loaderStem = `${binaryName}.${wasiLoaderSuffix(platformArchABI)}`
  const wasm = `${stem}.wasm`
  const wasmTypeDef = `${wasm}.d.ts`
  const glue = `${stem}.mjs`
  const loader = `${loaderStem}.mjs`
  const loaderTypeDef = `${loaderStem}.d.mts`
  const browser = supportsBrowser ? `${loaderStem}-browser.js` : undefined
  const deferred = `${loaderStem}-deferred.js`
  const deferredTypeDef = `${loaderStem}-deferred.d.ts`
  const loaderFiles = [
    glue,
    loader,
    loaderTypeDef,
    ...(browser ? [browser] : []),
    deferred,
    deferredTypeDef,
  ]
  return {
    wasm,
    wasmTypeDef,
    glue,
    loader,
    loaderTypeDef,
    browser,
    deferred,
    deferredTypeDef,
    loaderFiles,
    packageFiles: [wasm, ...loaderFiles, wasmTypeDef],
    exports: {
      '.': {
        types: `./${loaderTypeDef}`,
        ...(browser ? { browser: `./${browser}` } : {}),
        default: `./${loader}`,
      },
      './workerd': {
        types: `./${deferredTypeDef}`,
        default: `./${deferred}`,
      },
      './wasm': {
        types: `./${wasmTypeDef}`,
        default: `./${wasm}`,
      },
      './wasm.wasm': {
        types: `./${wasmTypeDef}`,
        default: `./${wasm}`,
      },
      './package.json': './package.json',
    },
  }
}

export function targetToEnvVar(target: string): string {
  return target.replace(/-/g, '_').toUpperCase()
}

/** Target capability matrix based on Blood's documented outputs. */
export function bloodTargetSupportsCdylib(target: Target): boolean {
  const triple = target.triple
  if (target.arch === 'universal') {
    return false
  }
  if (
    triple.includes('linux-musl') ||
    triple.includes('apple-ios') ||
    triple.includes('apple-tvos') ||
    triple.includes('apple-xros') ||
    triple.includes('apple-watchos')
  ) {
    return false
  }
  switch (triple) {
    case 'aarch64-apple-darwin':
    case 'x86_64-apple-darwin':
    case 'x86_64-unknown-linux-gnu':
    case 'aarch64-unknown-linux-gnu':
    case 'x86_64-pc-windows-msvc':
    case 'aarch64-pc-windows-msvc':
    case 'aarch64-unknown-linux-android':
    case 'wasm32-wasip1':
    case 'wasm32-wasip1-threads':
    case 'wasm32-wasi':
    case 'wasm32-unknown-unknown':
    case 'wasm32-unknown-emscripten':
      return true
    default:
      return false
  }
}

export function validateBloodTargetSupport(target: Target): void {
  if (target.arch === 'universal') {
    throw new Error(
      `Cannot build universal target ${target.triple} directly. Build ${UNIVERSAL_TARGETS['universal-apple-darwin'].join(
        ' and ',
      )} and run \`universalize\`.`,
    )
  }
  if (!bloodTargetSupportsCdylib(target)) {
    throw new Error(
      `Target ${target.triple} does not support \`--emit cdylib\` in Blood; a native Node-API addon cannot be built for it.`,
    )
  }
}
