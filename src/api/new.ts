import { exec, execSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import path, { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  applyDefaultNewOptions,
  type NewOptions as RawNewOptions,
} from '../def/new.ts'
import { createCjsBinding } from './templates/js-binding.ts'
import {
  debugFactory,
  DEFAULT_TARGETS,
  getWasiTarget,
  mkdirAsync,
  NEW_PROJECT_TARGETS,
  parseTriple,
  serializeJson,
  wasiTargetHasThreads,
} from '../utils/index.ts'
import {
  napiEngineRequirement,
  restrictWasiNodeEngine,
  SUPPORTED_NAPI_VERSIONS,
} from '../utils/version.ts'
import { sanitizeBloodPackageName } from '../utils/blood.ts'

const debug = debugFactory('new')

type NewOptions = Required<RawNewOptions>

export const GENERATED_WASI_BINDING =
  /(?:\.(?:wasi|wasip\d+)(?:-browser|-deferred)?\.(?:cjs|js|d\.[cm]?ts)|wasi-worker(?:-browser)?\.mjs)/
const TYPE_DEF_FILE = /\.d\.[cm]?ts$/
const GLOB_PATTERN = /[*?[\]{}]/

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const NAPI_CRATE_DIR = path.resolve(THIS_DIR, '../../napi')

function createWasiBrowserEntry(
  packageName: string,
  platformArchABI: string,
  enableTypeDef: boolean,
) {
  const packageSpecifier = `${packageName}-${platformArchABI}`
  return (
    `export * from '${packageSpecifier}'\n` +
    (enableTypeDef ? '' : `export { default } from '${packageSpecifier}'\n`)
  )
}

async function checkGitCommand(): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const cp = exec('git --version')
    cp.on('error', () => resolve(false))
    cp.on('exit', (code) => resolve(code === 0))
  })
}

async function ensurePath(targetPath: string, dryRun = false) {
  const stats = await stat(targetPath).catch(() => undefined)
  if (stats) {
    if (stats.isFile()) {
      throw new Error(
        `Path ${targetPath} for creating new napi-blood project already exists and it's not a directory.`,
      )
    }
    if (stats.isDirectory()) {
      const files = await readdir(targetPath)
      if (files.length) {
        throw new Error(
          `Path ${targetPath} for creating new napi-blood project already exists and it's not empty.`,
        )
      }
    }
  }
  if (!dryRun) {
    try {
      await mkdir(targetPath, { recursive: true })
    } catch (e) {
      throw new Error(`Failed to create target directory: ${targetPath}`, {
        cause: e,
      })
    }
  }
}

async function copyDirectory(src: string, dest: string) {
  await mkdir(dest, { recursive: true })
  const entries = await readdir(src, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue
    const srcPath = join(src, entry.name)
    const destPath = join(dest, entry.name)
    if (entry.isDirectory()) {
      await copyDirectory(srcPath, destPath)
    } else if (entry.isFile()) {
      const content = await readFile(srcPath)
      await writeFile(destPath, content)
    }
  }
}

function stripTypeDefOutput(packageJson: Record<string, any>) {
  const typeDefPaths = new Set<string>(['index.d.ts'])
  for (const field of ['types', 'typings']) {
    if (typeof packageJson[field] === 'string') {
      typeDefPaths.add(packageJson[field])
    }
    delete packageJson[field]
  }
  delete packageJson.typesVersions
  if (Array.isArray(packageJson.files)) {
    packageJson.files = packageJson.files.filter((file: unknown) => {
      if (typeof file !== 'string' || !TYPE_DEF_FILE.test(file)) return true
      typeDefPaths.add(file)
      return false
    })
  }
  if (packageJson.exports && typeof packageJson.exports === 'object') {
    const strip = (value: unknown): unknown => {
      if (Array.isArray(value)) {
        const entries = value.map(strip).filter((entry) => entry !== undefined)
        return entries.length ? entries : undefined
      }
      if (!value || typeof value !== 'object') return value
      const result: Record<string, unknown> = {}
      for (const [key, entry] of Object.entries(value)) {
        if (key === 'types') continue
        const stripped = strip(entry)
        if (stripped !== undefined) result[key] = stripped
      }
      return Object.keys(result).length ? result : undefined
    }
    const stripped = strip(packageJson.exports)
    if (stripped === undefined) delete packageJson.exports
    else packageJson.exports = stripped
  }
  return [...typeDefPaths]
}

function generateBloodSource(options: {
  name: string
  packageName: string
  minNodeApiVersion: number
}) {
  const binaryName = sanitizeBloodPackageName(options.name)
  return `namespace ${binaryName}

@derive(napi.Export)
pub fn add(a: i64, b: i64) -> i64 needs { napi.Napi } { a + b }

@c_fn("blood_napi_cb_add")
fn blood_napi_cb_add(env: napi.Env, info: napi.CallbackInfo) -> napi.Value needs { napi.Napi } {
    Export_for_add(env, info)
}

pub extern service NapiSymbols {
    @c_symbol("blood_napi_cb_add")
    fn cb_add() -> std.ffi.CFn<fn(napi.Env, napi.CallbackInfo) -> napi.Value>;
}

@export("napi_register_module_v1")
pub fn register(env: napi.Env, exports: napi.Value) -> napi.Value needs { napi.Napi, NapiSymbols } {
    let f1 = napi.Value.null()
    let _ = napi.Napi.blood_napi_create_function(env, "add", NapiSymbols.cb_add(), Option.None, mut f1)
    let _ = napi.Napi.blood_napi_set_named_property(env, exports, "add", f1)
    exports
}

@export("node_api_module_get_api_version_v1")
pub fn api_version() -> i32 { ${options.minNodeApiVersion} }
`
}

function updateGitAttributes(
  filePath: string,
  binaryName: string,
  targets: ReturnType<typeof parseTriple>[],
) {
  const lines = existsSync(filePath)
    ? readFileSync(filePath, 'utf8')
        .split('\n')
        .filter((line: string) => !GENERATED_WASI_BINDING.test(line))
    : ['*.node binary']
  const generatedFiles = new Set<string>()
  for (const target of targets) {
    if (target.platform !== 'wasi') continue
    const suffix = target.platformArchABI.replace(/^wasm32-/, '')
    generatedFiles.add(`${binaryName}.${suffix}.cjs`)
    generatedFiles.add(`${binaryName}.${suffix}.d.cts`)
    generatedFiles.add(`${binaryName}.${suffix}-browser.js`)
    if (wasiTargetHasThreads(target)) {
      generatedFiles.add('wasi-worker.mjs')
      generatedFiles.add('wasi-worker-browser.mjs')
    } else {
      generatedFiles.add(`${binaryName}.${suffix}-deferred.js`)
      generatedFiles.add(`${binaryName}.${suffix}-deferred.d.ts`)
    }
  }
  while (lines.length && lines[lines.length - 1] === '') lines.pop()
  if (generatedFiles.size > 0) {
    lines.push(
      '',
      ...[...generatedFiles].map((file) => `${file} linguist-detectable=false`),
    )
  }
  return `${lines.join('\n')}\n`
}

function generateCiWorkflow(options: {
  appName: string
  targets: string[]
}) {
  const parsed = options.targets.map((target) => ({
    target,
    parsed: parseTriple(target),
  }))
  const settings = parsed
    .map(({ target }) => `          - target: ${target}`)
    .join('\n')
  const linuxTargets = parsed
    .filter(
      ({ parsed: target }) =>
        target.platform === 'linux' ||
        (target.platform === 'android' && target.triple.includes('linux')),
    )
    .map(({ target }) => target)
  const macWindowsTargets = parsed
    .filter(
      ({ parsed: target }) =>
        target.platform === 'darwin' || target.platform === 'win32',
    )
    .map(({ target }) => target)
  const wasiTargets = parsed
    .filter(({ parsed: target }) => target.platform === 'wasi')
    .map(({ target }) => target)
  const freebsdTargets = parsed
    .filter(({ parsed: target }) => target.platform === 'freebsd')
    .map(({ target }) => target)

  const jobs: string[] = []
  jobs.push(`  build:
    name: Build - \${{ matrix.settings.target }}
    strategy:
      fail-fast: false
      matrix:
        settings:
${settings || '          []'}
    steps:
      - uses: actions/checkout@v4
      - run: blood build --release
      - uses: actions/upload-artifact@v4
        with:
          name: bindings-\${{ matrix.settings.target }}
          path: |
            *.node
            index.js
            browser.js
            *.wasi*.cjs
            *.wasi*.d.cts
            *.wasi*-browser.js
            *.wasi*-deferred.js
            *.wasi*-deferred.d.ts
            wasi-worker*.mjs`)

  let testLinuxJob = false
  if (linuxTargets.length > 0) {
    testLinuxJob = true
    jobs.push(`  test-linux-binding:
    needs: build
    name: Test Linux binding
    strategy:
      fail-fast: false
      matrix:
        target:
${linuxTargets.map((target) => `          - ${target}`).join('\n')}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/download-artifact@v4
        with:
          name: bindings-x86_64-unknown-linux-gnu
      - run: npm test`)
  }

  let testMacWindowsJob = false
  if (macWindowsTargets.length > 0) {
    testMacWindowsJob = true
    jobs.push(`  test-macOS-windows-binding:
    needs: build
    name: Test macOS and Windows binding
    strategy:
      fail-fast: false
      matrix:
        settings:
${macWindowsTargets.map((target) => `          - target: ${target}`).join('\n')}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/download-artifact@v4
        with:
          name: bindings-\${{ matrix.settings.target }}
      - run: npm test`)
  }

  let testWasiJob = false
  if (wasiTargets.length > 0) {
    testWasiJob = true
    const wasiName =
      wasiTargets.length > 1
        ? 'Test WASI target - ${{ matrix.target }}'
        : `Test WASI target - ${wasiTargets[0]}`
    const strategy =
      wasiTargets.length > 1
        ? `    strategy:
      fail-fast: false
      matrix:
        target:
${wasiTargets.map((target) => `          - ${target}`).join('\n')}
`
        : ''
    const artifactName =
      wasiTargets.length === 1
        ? `bindings-${wasiTargets[0]}`
        : 'bindings-${{ matrix.target }}'
    jobs.push(`  test-wasi:
    needs: build
    name: ${wasiName}
${strategy}    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/download-artifact@v4
        with:
          name: ${artifactName}
      - run: npm test
        env:
          NAPI_RS_FORCE_WASI: 'true'`)
  }

  let buildFreebsdJob = false
  if (freebsdTargets.length > 0) {
    buildFreebsdJob = true
    jobs.push(`  build-freebsd:
    name: Build FreeBSD - ${freebsdTargets.join(', ')}
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: blood build --release --target ${freebsdTargets[0]}`)
  }

  const needs = ['build']
  if (testLinuxJob) needs.push('test-linux-binding')
  if (testMacWindowsJob) needs.push('test-macOS-windows-binding')
  if (testWasiJob) needs.push('test-wasi')
  if (buildFreebsdJob) needs.push('build-freebsd')
  jobs.push(`  publish:
    needs:
${needs.map((job) => `      - ${job}`).join('\n')}
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm publish`)
  return `name: CI
on:
  push:
    branches:
      - main
env:
  APP_NAME: ${options.appName}
jobs:
${jobs.join('\n')}
`
}
function processOptions(options: RawNewOptions): NewOptions {
  const minNodeApiVersion = options.minNodeApiVersion ?? 4
  if (
    !Number.isInteger(minNodeApiVersion) ||
    !SUPPORTED_NAPI_VERSIONS.some((version) => version === minNodeApiVersion)
  ) {
    throw new RangeError(
      `Unsupported Node-API version ${minNodeApiVersion}. Expected one of: ${SUPPORTED_NAPI_VERSIONS.join(', ')}`,
    )
  }
  options.minNodeApiVersion = minNodeApiVersion
  if (!options.path) {
    throw new Error('Please provide the path as the argument')
  }
  options.path = path.resolve(process.cwd(), options.path)
  if (!options.name) {
    options.name = path.parse(options.path).base
  }
  if (!options.targets?.length) {
    if (options.enableAllTargets) {
      options.targets = NEW_PROJECT_TARGETS.concat()
    } else if (options.enableDefaultTargets) {
      options.targets = DEFAULT_TARGETS.concat()
    } else {
      throw new Error('At least one target must be enabled')
    }
  }
  const requestedTargets = options.targets.map((target) => ({
    target,
    parsed: parseTriple(target),
  }))
  options.targets = requestedTargets.map(({ parsed }) => parsed.triple)
  const outputTargets = new Map<string, string>()
  for (const { target, parsed } of requestedTargets) {
    const { platformArchABI } = parsed
    const previous = outputTargets.get(platformArchABI)
    if (previous) {
      throw new Error(
        `Targets ${previous} and ${target} produce the same ${platformArchABI} artifact set. Choose one target spelling.`,
      )
    }
    outputTargets.set(platformArchABI, target)
  }
  return applyDefaultNewOptions(options) as NewOptions
}

function getBinaryName(name: string): string {
  return name.split('/').pop()!
}

export async function newProject(userOptions: RawNewOptions) {
  debug('Processing options...')
  const options = processOptions(userOptions)
  if (!(await checkGitCommand())) {
    throw new Error(
      'Git is not installed or not available in PATH. Please install Git to continue.',
    )
  }
  await ensurePath(options.path, options.dryRun)
  if (options.dryRun) {
    debug(`Project would be created at: ${options.path}`)
    return
  }

  const projectPath = options.path!
  const packageName = options.name!
  const binaryName = getBinaryName(packageName)
  const bloodPackageName = sanitizeBloodPackageName(binaryName)
  try {
    // package.json
    const targets = options.targets
    const wasiTargets = targets
      .map(parseTriple)
      .filter((target) => target.platform === 'wasi')
    const includeWasiBindings = wasiTargets.length > 0
    const files = ['index.js', 'index.d.ts', 'README.md']
    const packageJson: Record<string, any> = {
      name: packageName,
      version: '0.0.0',
      description: '',
      license: options.license,
      main: 'index.js',
      types: 'index.d.ts',
      files,
      scripts: {
        build: 'napi-blood build --platform --release',
        test: 'ava',
      },
      devDependencies: {
        'napi-blood': '^0.1.0',
        ava: '^8.3.0',
      },
      napi: {
        binaryName,
        targets,
      },
    }
    if (options.enableTypeDef) {
      packageJson.types = 'index.d.ts'
    } else {
      delete packageJson.types
      files.splice(files.indexOf('index.d.ts'), 1)
    }
    const wasiOnly = targets.every(
      (target) => parseTriple(target).platform === 'wasi',
    )
    packageJson.engines = {
      node: wasiOnly
        ? restrictWasiNodeEngine(
            napiEngineRequirement(options.minNodeApiVersion!),
          )
        : napiEngineRequirement(options.minNodeApiVersion!),
    }

    if (includeWasiBindings) {
      packageJson.browser = 'browser.js'
      if (!files.includes('browser.js')) files.push('browser.js')
      const browserTarget =
        wasiTargets.find((target) => getWasiTarget(target)?.flavor === 'single') ??
        wasiTargets[0]
      await writeFile(
        join(projectPath, 'browser.js'),
        createWasiBrowserEntry(
          packageName,
          browserTarget.platformArchABI,
          options.enableTypeDef!,
        ),
      )
      if (!options.enableTypeDef) {
        const wasiFlavors = [
          ...wasiTargets.filter(wasiTargetHasThreads),
          ...wasiTargets.filter((target) => !wasiTargetHasThreads(target)),
        ].map((target) => target.platformArchABI)
        await writeFile(
          join(projectPath, 'index.js'),
          createCjsBinding(
            binaryName,
            packageName,
            [],
            packageJson.version,
            wasiFlavors,
          ),
        )
      }
    }

    // index.js binding
    if (!existsSync(join(projectPath, 'index.js'))) {
      await writeFile(
        join(projectPath, 'index.js'),
        createCjsBinding(binaryName, packageName, ['add'], packageJson.version),
      )
    }
    if (options.enableTypeDef) {
      await writeFile(
        join(projectPath, 'index.d.ts'),
        '/* auto-generated by napi-blood */\ndeclare function add(a: number, b: number): number\nexport { add }\n',
      )
    }

    // Blood manifest, workspace and source
    await writeFile(
      join(projectPath, 'package.blood'),
      `Package {
    name: "${bloodPackageName}"
    src: "src"
    caps: []
    deps: [Dep { name: "napi", source: .Path { path: "./napi" }, allow_ffi: true }]
    ffi: Ffi { symbols: ["blood_napi_cb_*", "napi_register_module_v1", "node_api_*"] }
}
`,
    )
    await writeFile(
      join(projectPath, 'workspace.blood'),
      'Workspace { members: [".", "napi"] }\n',
    )
    await mkdir(join(projectPath, 'src'), { recursive: true })
    await writeFile(
      join(projectPath, 'src', 'lib.blood'),
      generateBloodSource({
        name: binaryName,
        packageName,
        minNodeApiVersion: options.minNodeApiVersion!,
      }),
    )
    if (existsSync(NAPI_CRATE_DIR)) {
      await copyDirectory(NAPI_CRATE_DIR, join(projectPath, 'napi'))
    }

    // README, .gitignore, .gitattributes
    await writeFile(
      join(projectPath, 'README.md'),
      `# ${packageName}\n\nNode-API native addon built with [Blood](https://bloodlang.org/).\n`,
    )
    await writeFile(
      join(projectPath, '.gitignore'),
      'node_modules\n*.node\nnpm\nartifacts\n.blood\ntarget\n',
    )
    await writeFile(
      join(projectPath, '.gitattributes'),
      updateGitAttributes(
        join(projectPath, '.gitattributes'),
        binaryName,
        targets.map(parseTriple),
      ),
    )

    // GitHub Actions CI
    if (options.enableGithubActions) {
      const workflowDir = join(projectPath, '.github', 'workflows')
      await mkdir(workflowDir, { recursive: true })
      await writeFile(
        join(workflowDir, 'CI.yml'),
        generateCiWorkflow({
          appName: binaryName,
          targets,
        }),
      )
    }

    await writeFile(
      join(projectPath, 'package.json'),
      serializeJson(packageJson),
    )
  } catch (error) {
    throw new Error(`Failed to create project: ${error}`)
  }
  debug(`Project created at: ${options.path}`)
}

export type { NewOptions }
