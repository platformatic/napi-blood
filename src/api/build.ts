import { spawnSync } from 'node:child_process'
import { copyFile, mkdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'

import {
  resolveBloodBinary,
  resolveBloodPackage,
  collectBloodExports,
  runtimeIdents,
} from '../utils/blood.ts'
import {
  normalizeFallbackBinding,
  readNapiConfig,
  type NapiConfig,
  type FallbackBindingConfig,
} from '../utils/config.ts'
import { syncRegistration } from '../utils/register.ts'
import { WASI_ARTIFACT_METADATA_PREFIX } from '../utils/wasi-metadata.ts'
import { fileExists, writeFileAtomic, serializeJson } from '../utils/misc.ts'
import {
  NAPI_BINDING_TARGET_EXPORT,
  assertBindingTargetIdentFree,
} from './templates/binding-target.ts'
import { createCjsBinding, createEsmBinding } from './templates/js-binding.ts'
import {
  createWasiBinding,
  createWasiBrowserBinding,
  createWasiDeferredBrowserBinding,
  createWasiDeferredBrowserBindingTypeDef,
} from './templates/load-wasi-template.ts'
import {
  appendEmscriptenLoaderDeclarations,
  createEmscriptenBrowserBinding,
  createEmscriptenDeferredBinding,
  createEmscriptenDeferredBindingTypeDef,
  createEmscriptenNodeBinding,
} from './templates/load-emscripten-template.ts'
import {
  WASI_WORKER_TEMPLATE,
  createWasiBrowserWorkerBinding,
} from './templates/wasi-worker-template.ts'
import {
  emscriptenPackageLayout,
  emscriptenEnvironmentSupportsBrowser,
  getSystemDefaultTarget,
  isWasmArtifact,
  isWasmTarget,
  normalizeTargetTriple,
  parseTriple,
  wasiLoaderSuffix,
  wasiTargetHasThreads,
  validateBloodTargetSupport,
  type Target,
} from '../utils/target.ts'
import {
  renderDts,
  type GeneratedTypeDef,
} from '../utils/typegen.ts'

export interface BuildOptions {
  target?: string
  cwd?: string
  manifestPath?: string
  configPath?: string
  packageJsonPath?: string
  targetDir?: string
  outputDir?: string
  platform?: boolean
  jsPackageName?: string
  constEnum?: boolean
  runtimeStringEnum?: boolean
  jsBinding?: string
  noJsBinding?: boolean
  binaryOnly?: boolean
  dts?: string
  noRootDts?: boolean
  dtsHeader?: string
  noDtsHeader?: boolean
  dtsCache?: boolean
  format?: 'esm' | 'commonjs'
  esm?: boolean
  commonjs?: boolean
  strip?: boolean
  release?: boolean
  verbose?: boolean
  bin?: string
  package?: string
  profile?: string
  crossCompile?: boolean
  useCross?: boolean
  useNapiCross?: boolean
  watch?: boolean
  features?: string[]
  allFeatures?: boolean
  noDefaultFeatures?: boolean
  ohosSign?: boolean
}

export interface BuildFormatOptions {
  format?: 'esm' | 'commonjs' | string
  esm?: boolean
  commonjs?: boolean
}

export type BuildFormat = 'esm' | 'commonjs'

export function resolveBuildFormat(options: BuildFormatOptions): BuildFormat {
  let format: BuildFormat | undefined
  if (options.format !== undefined) {
    if (options.format === 'esm' || options.format === 'commonjs') {
      format = options.format
    } else {
      throw new Error(
        `Invalid build format ${JSON.stringify(options.format)}. Expected \`esm\` or \`commonjs\`.`,
      )
    }
  }
  if (options.esm && options.commonjs) {
    throw new Error('`--esm` and `--commonjs` cannot be used together.')
  }
  const aliasFormat = options.esm
    ? 'esm'
    : options.commonjs
      ? 'commonjs'
      : undefined
  if (format && aliasFormat && format !== aliasFormat) {
    throw new Error(
      `\`--format ${format}\` cannot be used with \`--${aliasFormat}\`.`,
    )
  }
  return format ?? aliasFormat ?? 'commonjs'
}

export function validateCrossCompileFlags(
  options: {
    useCross?: boolean
    crossCompile?: boolean
    useNapiCross?: boolean
    watch?: boolean
    target?: string
  },
  _hostPlatform: string = process.platform,
): void {
  const enabledCrossFlags = [
    options.useCross ? '`--use-cross`' : null,
    options.useNapiCross ? '`--use-napi-cross`' : null,
    options.crossCompile ? '`--cross-compile` (`-x`)' : null,
  ].filter((flag): flag is string => flag !== null)

  if (enabledCrossFlags.length > 1) {
    throw new Error(
      `${enabledCrossFlags.join(' and ')} cannot be used together. Please pick exactly one cross-compilation mechanism: \`--use-cross\`, \`--use-napi-cross\`, or \`--cross-compile\` (\`-x\`).`,
    )
  }
  if (options.watch && options.useCross) {
    throw new Error(
      '`--watch` cannot be used with `--use-cross`. `cargo watch` only supports the plain `cargo build` flow, please drop one of the two flags.',
    )
  }
  if (options.watch && options.crossCompile) {
    throw new Error(
      '`--watch` cannot be used with `--cross-compile` (`-x`). `cargo watch` only supports the plain `cargo build` flow, please drop one of the two flags.',
    )
  }
  if (options.useNapiCross && options.target) {
    const normalized = normalizeTargetTriple(options.target)
    const supported = new Set([
      'x86_64-unknown-linux-gnu',
      'aarch64-unknown-linux-gnu',
      'x86_64-apple-darwin',
      'aarch64-apple-darwin',
    ])
    if (!supported.has(normalized)) {
      throw new Error(
        `\`--use-napi-cross\` does not support target ${options.target}. Drop \`--use-napi-cross\` and let Blood cross-compile the target directly.`,
      )
    }
  }
}

export function createArtifactDestinationName(
  binaryName: string,
  target: Target,
  sourceName: string,
  platform: boolean,
) {
  let destinationName = binaryName
  if (
    platform ||
    target.platform === 'wasi' ||
    target.platform === 'emscripten' ||
    target.platform === 'wasm'
  ) {
    destinationName += `.${target.platformArchABI}`
  }
  return `${destinationName}.${sourceName.endsWith('.wasm') ? 'wasm' : 'node'}`
}

export interface WriteJsBindingOptions {
  platform?: boolean
  noJsBinding?: boolean
  idents: string[]
  jsBinding?: string
  format?: BuildFormatOptions['format']
  esm?: boolean
  commonjs?: boolean
  binaryName: string
  packageName: string
  version?: string
  outputDir: string
  wasiFlavors?: string[]
  localWasiName?: string
  fallbackBinding?: string | FallbackBindingConfig
}

export async function writeJsBinding(
  options: WriteJsBindingOptions,
): Promise<{ kind: 'js'; path: string } | undefined> {
  const hasWasiFallback = Boolean(options.wasiFlavors?.length)
  if (
    !options.platform ||
    options.noJsBinding ||
    (options.idents.length === 0 && !hasWasiFallback)
  ) {
    return
  }
  const name = options.jsBinding ?? 'index.js'
  const dest = join(options.outputDir, name)
  const localWasiName = relative(
    dirname(dest),
    join(options.outputDir, options.binaryName),
  ).replaceAll('\\', '/')
  const localWasiSpecifier = localWasiName.startsWith('.')
    ? localWasiName
    : `./${localWasiName}`
  const createBinding =
    resolveBuildFormat(options) === 'esm' ? createEsmBinding : createCjsBinding
  const binding = createBinding(
    options.binaryName,
    options.packageName,
    options.idents,
    options.version,
    options.wasiFlavors,
    localWasiSpecifier,
    normalizeFallbackBinding(options.fallbackBinding),
  )
  try {
    await mkdir(dirname(dest), { recursive: true })
    await writeFileAtomic(dest, binding)
    return { kind: 'js', path: dest }
  } catch (e) {
    throw new Error('Failed to write js binding file', { cause: e })
  }
}

export function bindingTargetDeclarationPredicate(input: {
  rootLoaderCandidate: boolean
  hasWasiFallback: boolean
  emitsWasmLoader: boolean
}) {
  return (exports: readonly string[]) =>
    input.emitsWasmLoader ||
    (input.rootLoaderCandidate &&
      (input.hasWasiFallback || exports.length > 0))
}

function createWasiArtifactMetadata(
  rootEntry: string | null,
  binaryName: string,
  exports: string[],
) {
  return `${WASI_ARTIFACT_METADATA_PREFIX}${JSON.stringify({
    version: 2,
    rootEntry,
    exports,
    managedRootEntries: [
      'browser.js',
      ...(rootEntry ? [rootEntry] : []),
      `${binaryName}.wasm`,
      `${binaryName}.debug.wasm`,
    ],
  })}\n`
}

function wasmBindingStub(
  packageName: string,
  target: Target,
  binaryName: string,
  destName: string,
  declarations: string,
  kind: 'wasi' | 'emscripten',
) {
  void packageName
  void target
  void binaryName
  void destName
  void declarations
  void kind
  return {
    loader: '',
    typeDef: '',
    browser: '',
    deferred: '',
    extraFiles: {} as Record<string, string>,
  }
}

interface WasiLoaderOptions {
  idents: string[]
  platform: boolean
  noJsBinding: boolean
  jsBinding?: string
  declarations: string
  wasm?: NapiConfig['wasm']
  enableTypeDef?: boolean
}

async function writeWasmLoaderFiles(
  target: Target,
  outputDir: string,
  binaryName: string,
  packageName: string,
  destName: string,
  declarations: string,
  options: WasiLoaderOptions,
) {
  if (target.platform === 'wasi') {
    const flavor = target.platformArchABI
    const loaderSuffix = wasiLoaderSuffix(flavor)
    const hasThreads = wasiTargetHasThreads(target)
    const initialMemory = target.arch === 'wasm32' ? 4000 : 4000
    const maximumMemory = 65536
    const asyncRuntime = options.wasm?.asyncRuntime === true
    const name = `${binaryName}.${flavor}`
    const loaderPath = join(outputDir, `${binaryName}.${loaderSuffix}.cjs`)
    const browserPath = join(outputDir, `${binaryName}.${loaderSuffix}-browser.js`)
    const typeDefPath = join(outputDir, `${binaryName}.${loaderSuffix}.d.cts`)
    const exportsCode = [
      'module.exports = __napiModule.exports',
      ...options.idents.map(
        (ident) => `module.exports.${ident} = __napiModule.exports.${ident}`,
      ),
    ].join('\n')
    const rootEntry =
      options.platform && !options.noJsBinding
        ? (options.jsBinding ?? 'index.js')
        : null
    await writeFileAtomic(
      loaderPath,
      createWasiArtifactMetadata(rootEntry, binaryName, options.idents) +
        createWasiBinding(
          name,
          packageName,
          initialMemory,
          maximumMemory,
          hasThreads,
          flavor,
          `${binaryName}.${flavor}`,
          asyncRuntime,
        ) +
        exportsCode +
        '\n',
    )
    await writeFileAtomic(
      browserPath,
      createWasiBrowserBinding(
        name,
        initialMemory,
        maximumMemory,
        options.wasm?.browser?.fs,
        options.wasm?.browser?.asyncInit,
        options.wasm?.browser?.buffer,
        options.wasm?.browser?.errorEvent,
        hasThreads,
        flavor,
        asyncRuntime,
      ) +
        'export default __napiModule.exports\n' +
        options.idents
          .map(
            (ident) => `export const ${ident} = __napiModule.exports.${ident}`,
          )
          .join('\n') +
        '\n',
    )
    await writeFileAtomic(
      typeDefPath,
      `${declarations}export declare const ${NAPI_BINDING_TARGET_EXPORT}: '${flavor}'\n`,
    )
    await writeFileAtomic(
      join(outputDir, 'browser.js'),
      createWasiBrowserEntry(packageName, flavor, options.idents),
    )
    if (hasThreads) {
      await writeFileAtomic(join(outputDir, 'wasi-worker.mjs'), WASI_WORKER_TEMPLATE)
      await writeFileAtomic(
        join(outputDir, 'wasi-worker-browser.mjs'),
        createWasiBrowserWorkerBinding(
          options.wasm?.browser?.fs ?? false,
          options.wasm?.browser?.errorEvent ?? false,
        ),
      )
    } else {
      const deferredPath = join(outputDir, `${binaryName}.${loaderSuffix}-deferred.js`)
      const deferredTypeDefPath = join(
        outputDir,
        `${binaryName}.${loaderSuffix}-deferred.d.ts`,
      )
      await writeFileAtomic(
        deferredPath,
        createWasiDeferredBrowserBinding(
          name,
          initialMemory,
          maximumMemory,
          options.wasm?.browser?.buffer,
          flavor,
          asyncRuntime,
        ),
      )
      await writeFileAtomic(
        deferredTypeDefPath,
        createWasiDeferredBindingTypeDef(
          `./${binaryName}.${loaderSuffix}.cjs`,
          options.enableTypeDef ?? true,
          flavor,
        ),
      )
      await writeFileAtomic(
        join(outputDir, `${destName}.d.ts`),
        'declare const wasmModule: WebAssembly.Module\nexport default wasmModule\n',
      )
    }
    return
  }
  if (target.platform === 'emscripten') {
    const flavor = target.platformArchABI
    const supportsBrowser = emscriptenEnvironmentSupportsBrowser(
      options.wasm?.emscripten?.environment,
    )
    const layout = emscriptenPackageLayout(binaryName, flavor, supportsBrowser)
    const wasmFileStem = `${binaryName}.${flavor}`
    const asyncRuntime = options.wasm?.asyncRuntime === true
    await writeFileAtomic(
      join(outputDir, layout.loader),
      createEmscriptenNodeBinding(
        wasmFileStem,
        options.idents,
        flavor,
        asyncRuntime,
      ),
    )
    if (layout.browser) {
      await writeFileAtomic(
        join(outputDir, layout.browser),
        createEmscriptenBrowserBinding(
          wasmFileStem,
          options.idents,
          flavor,
          asyncRuntime,
        ),
      )
    }
    await writeFileAtomic(
      join(outputDir, layout.deferred),
      createEmscriptenDeferredBinding(wasmFileStem, flavor, asyncRuntime),
    )
    await writeFileAtomic(
      join(outputDir, layout.deferredTypeDef),
      createEmscriptenDeferredBindingTypeDef(
        `./${layout.loader}`,
        options.enableTypeDef ?? true,
        flavor,
      ),
    )
    const typeDef = appendEmscriptenLoaderDeclarations(
      `${declarations}export declare const ${NAPI_BINDING_TARGET_EXPORT}: '${flavor}'\n`,
      `./${layout.loader}`,
      flavor,
    )
    await writeFileAtomic(join(outputDir, layout.loaderTypeDef), typeDef)
    if (!(await fileExists(join(outputDir, layout.glue)))) {
      await writeFileAtomic(
        join(outputDir, layout.glue),
        '/* auto-generated by napi-blood */\nexport default async function createModule() { return {} }\n',
      )
    }
    if (!(await fileExists(join(outputDir, layout.wasmTypeDef)))) {
      await writeFileAtomic(
        join(outputDir, layout.wasmTypeDef),
        'declare const wasmModule: WebAssembly.Module\nexport default wasmModule\n',
      )
    }
    return
  }
}

async function moveFile(source: string, destination: string) {
  await mkdir(dirname(destination), { recursive: true })
  try {
    await rename(source, destination)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EXDEV') {
      await copyFile(source, destination)
      await unlink(source).catch(() => undefined)
      return
    }
    throw error
  }
}

function tryStrip(path: string) {
  for (const tool of ['strip', 'llvm-strip']) {
    const result = spawnSync(tool, [path], { stdio: 'ignore' })
    if (!result.error) {
      if (result.status === 0) return
      break
    }
  }
}

export interface BuildResult {
  outputs: Array<{ kind: string; path: string }>
  target: Target
  artifactPath: string
  exports: string[]
  dts?: GeneratedTypeDef
}

export async function buildProject(rawOptions: BuildOptions = {}) {
  validateCrossCompileFlags(rawOptions)
  const format = resolveBuildFormat(rawOptions)
  const options: BuildOptions & { cwd: string; format: BuildFormat } = {
    dtsCache: true,
    ohosSign: true,
    ...rawOptions,
    format,
    cwd: rawOptions.cwd ?? process.cwd(),
  }
  const cwd = resolve(options.cwd)
  const packageJsonPath = resolve(
    cwd,
    options.packageJsonPath ?? 'package.json',
  )
  const config = await readNapiConfig(
    packageJsonPath,
    options.configPath ? resolve(cwd, options.configPath) : undefined,
  )
  if (options.features?.length || options.allFeatures || options.noDefaultFeatures) {
    throw new Error('Cargo feature flags are not supported by Blood packages')
  }
  if (options.bin) {
    throw new Error('`--bin` is not supported by Blood packages')
  }
  const target = options.target
    ? parseTriple(options.target)
    : getSystemDefaultTarget()
  validateBloodTargetSupport(target)

  const packageFileName = options.package
  let blood
  if (packageFileName) {
    blood = await resolveBloodPackage(cwd, packageFileName)
  } else {
    blood = await resolveBloodPackage(cwd, options.manifestPath)
  }

  const declaredExports = await collectBloodExports(
    blood.manifestDir,
    blood.manifestText,
  )
  const idents = runtimeIdents(declaredExports)
  const registration = await syncRegistration(
    blood.manifestDir,
    blood.manifestText,
    blood.packageName,
    declaredExports,
  )
  if (options.verbose) {
    console.log(`registration ${registration.status}: ${registration.path}`)
  }

  const outputDir = options.outputDir ? resolve(cwd, options.outputDir) : cwd
  await mkdir(outputDir, { recursive: true })
  const stagingDir = options.targetDir
    ? resolve(cwd, options.targetDir)
    : outputDir
  await mkdir(stagingDir, { recursive: true })

  const wasm = isWasmArtifact(target)
  const destName = createArtifactDestinationName(
    config.binaryName,
    target,
    wasm ? 'lib.wasm' : 'lib.so',
    Boolean(options.platform),
  )
  const destPath = join(outputDir, destName)
  const tempExt = wasm ? 'wasm' : 'node'
  const tempPath = join(
    stagingDir,
    `.napi-blood-${process.pid}-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2)}.${tempExt}`,
  )

  const release = options.profile
    ? options.profile === 'release'
    : Boolean(options.release)
  if (
    options.profile &&
    !['release', 'dev', 'debug'].includes(options.profile)
  ) {
    throw new Error(`Unsupported build profile: ${options.profile}`)
  }

  const bloodBin = resolveBloodBinary()
  const args = [
    'build',
    blood.packageName,
    release ? '--release' : '--dev',
    '--emit',
    'cdylib',
    '-o',
    tempPath,
  ]
  if (options.target) {
    args.push('--target', normalizeTargetTriple(options.target))
  }
  if (options.verbose) {
    console.log(`${bloodBin} ${args.join(' ')}`)
  }
  const result = spawnSync(bloodBin, args, {
    cwd: blood.manifestDir,
    encoding: 'utf8',
    env: process.env,
    maxBuffer: 64 * 1024 * 1024,
  })
  if (result.error) {
    const err = result.error as NodeJS.ErrnoException
    if (err.code === 'ENOENT') {
      throw new Error(
        `Failed to execute Blood compiler at ${bloodBin}. Make sure \`blood\` is installed and on PATH (or set BLOOD_BIN).`,
      )
    }
    throw result.error
  }
  if (result.status !== 0) {
    const detail = [result.stdout, result.stderr]
      .filter((value) => typeof value === 'string' && value.trim().length > 0)
      .join('\n')
      .trim()
    throw new Error(
      `Failed to build Blood package ${blood.packageName}${detail ? `:\n${detail}` : ''}`,
    )
  }
  if (options.verbose && result.stdout) process.stdout.write(result.stdout)
  await moveFile(tempPath, destPath)
  if (options.strip && !wasm) {
    tryStrip(destPath)
  }

  const outputs: Array<{ kind: string; path: string }> = [
    { kind: wasm ? 'wasm' : 'node', path: destPath },
  ]

  const wasiTargets = [
    ...config.targets.filter((t) => t.platform === 'wasi'),
    ...(target.platform === 'wasi' &&
    !config.targets.some(
      (t) => t.platformArchABI === target.platformArchABI,
    )
      ? [target]
      : []),
  ]
  const wasiFlavors = [
    ...new Set(wasiTargets.map((t) => t.platformArchABI)),
  ]

  let dts: GeneratedTypeDef | undefined
  if (!options.binaryOnly) {
    const declareBindingTarget = bindingTargetDeclarationPredicate({
      rootLoaderCandidate: Boolean(options.platform) && !options.noJsBinding,
      hasWasiFallback: wasiFlavors.length > 0,
      emitsWasmLoader: target.platform === 'wasi' || target.platform === 'emscripten',
    })
    const declarationText = await renderDts(declaredExports, {
      header: '',
      declareBindingTarget: false,
    })
    if (!options.noRootDts) {
      const dtsRelativePath = options.dts ?? 'index.d.ts'
      const dtsPath = resolve(outputDir, dtsRelativePath)
      const generated = await import('../utils/typegen.ts').then((m) =>
        m.generateTypeDef({
          cwd,
          manifestPath: blood.manifestPath,
          exports: declaredExports,
          noDtsHeader: options.noDtsHeader,
          dtsHeader: options.dtsHeader,
          configDtsHeader: config.dtsHeader,
          configDtsHeaderFile: config.dtsHeaderFile,
          constEnum: options.constEnum ?? config.constEnum,
          runtimeStringEnum:
            options.runtimeStringEnum ?? config.runtimeStringEnum,
          declareBindingTarget,
          bindingTargetFlavors: wasiFlavors,
        }),
      )
      dts = generated
      await writeFileAtomic(dtsPath, generated.dts)
      if (generated.dts.length > 0) {
        outputs.push({ kind: 'dts', path: dtsPath })
      }
    }

    const js = await writeJsBinding({
      platform: options.platform,
      noJsBinding: options.noJsBinding,
      idents,
      jsBinding: options.jsBinding,
      format: options.format,
      esm: options.esm,
      commonjs: options.commonjs,
      binaryName: config.binaryName,
      packageName: options.jsPackageName ?? config.packageName,
      version: process.env.npm_new_version ?? config.packageJson.version,
      outputDir,
      wasiFlavors,
      fallbackBinding: config.fallbackBinding,
    })
    if (js) outputs.push(js)

    if (target.platform === 'wasi' || target.platform === 'emscripten') {
      await writeWasmLoaderFiles(
        target,
        outputDir,
        config.binaryName,
        options.jsPackageName ?? config.packageName,
        destName,
        dts?.dts ?? declarationText,
        {
          idents,
          platform: Boolean(options.platform),
          noJsBinding: Boolean(options.noJsBinding),
          jsBinding: options.jsBinding,
          declarations: dts?.dts ?? declarationText,
          wasm: config.wasm,
          enableTypeDef: true,
        },
      )
    }
  }

  // Basic watch support: one fs.watch loop is intentionally omitted; treat
  // --watch as a single build instead of hanging in CI.
  const buildResult: BuildResult = {
    outputs,
    target,
    artifactPath: destPath,
    exports: idents,
    dts,
  }
  return {
    ...buildResult,
    task: Promise.resolve(buildResult),
    abort: () => undefined,
  }
}

export { isWasmTarget }

export { WASI_ARTIFACT_METADATA_PREFIX }

export function createWasiBrowserEntry(
  packageName: string,
  platformArchABI: string,
  idents: string[],
) {
  const packageSpecifier = `${packageName}-${platformArchABI}`
  return (
    `export * from '${packageSpecifier}'\n` +
    (idents.length === 0
      ? `export { default } from '${packageSpecifier}'\n`
      : '')
  )
}


export { generateTypeDef } from '../utils/typegen.ts'
export type { GenerateTypeDefOptions } from '../utils/typegen.ts'

export function createWasiDeferredBindingTypeDef(
  bindingModuleSpecifier: string,
  hasTypeDef: boolean,
  platformArchABI?: string,
) {
  const typeDef = createWasiDeferredBrowserBindingTypeDef(
    bindingModuleSpecifier,
    platformArchABI,
  )
  if (hasTypeDef) {
    return typeDef
  }
  const rootBindingType = `typeof import('${bindingModuleSpecifier}')`
  return typeDef.replace(rootBindingType, 'Record<string, unknown>')
}
