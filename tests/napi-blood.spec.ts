import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import test from 'ava'

import {
  resolveBuildFormat,
  validateCrossCompileFlags,
} from '../src/api/build.ts'
import { createNpmDirs } from '../src/api/create-npm-dirs.ts'
import { newProject } from '../src/api/new.ts'
import { parseBloodExportsFromSource } from '../src/utils/blood.ts'
import {
  GENERATED_REGISTRATION_HEADER,
  renderRegistration,
  syncRegistration,
} from '../src/utils/register.ts'
import { readNapiConfig } from '../src/utils/config.ts'
import { generateTypeDef } from '../src/utils/typegen.ts'
import { napiEngineRequirement, restrictWasiNodeEngine } from '../src/utils/version.ts'
import {
  WASI_ARTIFACT_METADATA_PREFIX,
  parseWasiArtifactMetadata,
} from '../src/utils/wasi-metadata.ts'

async function makeTemp(t: any) {
  const dir = await mkdtemp(join(tmpdir(), 'napi-blood-test-'))
  t.teardown(async () => rm(dir, { recursive: true, force: true }))
  return dir
}

test('parses Blood @derive(napi.Export) signatures and renders dts', async (t) => {
  const exports = parseBloodExportsFromSource(`
namespace demo

@derive(napi.Export)
pub fn add(a: i64, b: i64) -> i64 needs { napi.Napi } { a + b }

@derive(napi.Export)
pub fn maybe(name: Option<str>, xs: Vec<i64>) -> Option<i64> needs { napi.Napi } { Option.None }

@derive(napi.Export)
pub fn nothing() -> () needs { napi.Napi } { () }
`)
  t.deepEqual(
    exports.map((entry) => entry.ident),
    ['add', 'maybe', 'nothing'],
  )
  const generated = await generateTypeDef({
    exports,
    noDtsHeader: true,
    declareBindingTarget: true,
    bindingTargetFlavors: ['wasm32-wasi'],
  })
  t.is(
    generated.dts,
    [
      'export declare function add(a: number, b: number): number',
      'export declare function maybe(name?: string | null | undefined, xs: Array<number>): number | null',
      'export declare function nothing(): void',
      "export declare const __napiBindingTarget: 'native' | 'wasm32-wasi'",
      '',
    ].join('\n'),
  )
})

test('parses buffers, object structs and classes and renders dts', async (t) => {
  const exports = parseBloodExportsFromSource(`
namespace demo

@derive(napi.Object)
pub struct Point {
    pub x: f64
    pub y: f64 = 0.0
    @std.Json(rename: "l") pub label: Option<str>
}

@derive(napi.Object, Eq)
pub struct Line { pub from: Point, pub to: demo.Point, pub tags: Vec<str>, pub raw: napi.Buffer }

// Not exported: no napi derive.
pub struct Hidden { pub n: i64 }

@derive(napi.Export)
pub fn digest(input: napi.Buffer, key: Option<napi.Buffer>) -> napi.Buffer { input }

@derive(napi.Export)
pub fn lines(points: Vec<Point>, hidden: Hidden) -> Vec<Option<Line>> { [] }

pub struct HttpServer { port: u16 }

@derive(napi.Constructor)
pub fn http_server_new(port: u16) -> HttpServer { HttpServer { port } }

@derive(napi.Method)
pub fn http_server_port(s: HttpServer) -> u16 { s.port }

@derive(napi.Method)
pub fn HttpServer.listen(mut s: HttpServer, at: Point) -> () fails { Busy } { () }

@derive(napi.Method)
pub fn restart(mut s: demo.HttpServer) -> bool { true }

pub struct Token { raw: str }

@derive(napi.Method)
pub fn token_text(t: Token) -> str { t.raw.clone() }
`)
  t.deepEqual(
    exports.map((entry) => [entry.kind, entry.ident]),
    [
      ['interface', 'Point'],
      ['interface', 'Line'],
      ['function', 'digest'],
      ['function', 'lines'],
      ['class', 'HttpServer'],
      ['class', 'Token'],
    ],
  )
  const generated = await generateTypeDef({ exports, noDtsHeader: true })
  // Interfaces are type-only: the loader must not re-export them.
  t.deepEqual(generated.exports, ['digest', 'lines', 'HttpServer', 'Token'])
  t.is(
    generated.dts,
    [
      'export interface Point {',
      '  x: number',
      '  y: number',
      '  label?: string | null',
      '}',
      'export interface Line {',
      '  from: Point',
      '  to: Point',
      '  tags: Array<string>',
      '  raw: Buffer',
      '}',
      'export declare function digest(input: Uint8Array, key?: Uint8Array | null | undefined): Buffer',
      'export declare function lines(points: Array<Point>, hidden: unknown): Array<Line | null>',
      'export declare class HttpServer {',
      '  constructor(port: number)',
      '  port(): number',
      '  listen(at: Point): void',
      '  restart(): boolean',
      '}',
      'export declare class Token {',
      '  private constructor()',
      '  text(): string',
      '}',
      '',
    ].join('\n'),
  )
})

test('parses WASI artifact metadata v1 and v2', (t) => {
  const parsed = parseWasiArtifactMetadata(
    `${WASI_ARTIFACT_METADATA_PREFIX}${JSON.stringify({
      version: 1,
      rootEntry: 'binding.cjs',
    })}\nmodule.exports = {}\n`,
  )
  t.deepEqual(parsed, {
    version: 1,
    rootEntry: 'binding.cjs',
    managedRootEntries: ['browser.js', 'binding.cjs'],
  })
})

test('napi engine requirements and WASI restriction', (t) => {
  t.is(napiEngineRequirement(8), '>= 12.22.0 < 13 || >= 14.17.0 < 15 || >= 15.12.0 < 16 || >= 16.0.0')
  t.is(restrictWasiNodeEngine('>=24'), '>=24')
  t.throws(() => restrictWasiNodeEngine('^18'), {
    message: /does not intersect/,
  })
})

test('build format and cross-flag validation', (t) => {
  t.is(resolveBuildFormat({}), 'commonjs')
  t.is(resolveBuildFormat({ format: 'esm' }), 'esm')
  t.throws(() => resolveBuildFormat({ format: 'bad' }), {
    message: /Invalid build format/,
  })
  t.throws(
    () => validateCrossCompileFlags({ useCross: true, crossCompile: true }),
    { message: /cannot be used together/ },
  )
  t.throws(
    () =>
      validateCrossCompileFlags({
        useNapiCross: true,
        target: 'riscv64gc-unknown-linux-gnu',
      }),
    { message: /--use-napi-cross/ },
  )
})

test('createNpmDirs writes platform package manifests', async (t) => {
  const dir = await makeTemp(t)
  await (await import('node:fs/promises')).writeFile(
    join(dir, 'package.json'),
    JSON.stringify(
      {
        name: 'demo-addon',
        version: '1.2.3',
        napi: {
          binaryName: 'demo-addon',
          targets: ['x86_64-unknown-linux-gnu'],
        },
      },
      null,
      2,
    ),
  )
  await createNpmDirs({ cwd: dir })
  const pkg = JSON.parse(
    await readFile(join(dir, 'npm', 'linux-x64-gnu', 'package.json'), 'utf8'),
  )
  t.is(pkg.name, 'demo-addon-linux-x64-gnu')
  t.deepEqual(pkg.cpu, ['x64'])
  t.deepEqual(pkg.os, ['linux'])
  t.deepEqual(pkg.libc, ['glibc'])
})

test('newProject creates a Blood workspace, manifest, and CI workflow', async (t) => {
  const base = await makeTemp(t)
  const dir = join(base, 'demo')
  await newProject({
    path: dir,
    enableDefaultTargets: true,
    minNodeApiVersion: 8,
    enableGithubActions: true,
  })
  const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
  t.is(pkg.name, 'demo')
  t.is(pkg.napi.binaryName, 'demo')
  const manifest = await readFile(join(dir, 'package.blood'), 'utf8')
  t.true(manifest.includes('name: "demo"'))
  const ci = await readFile(join(dir, '.github', 'workflows', 'CI.yml'), 'utf8')
  t.true(ci.includes('APP_NAME: demo'))
  t.is((await readNapiConfig(join(dir, 'package.json'))).binaryName, 'demo')
})

test('renders the registration of functions and classes', (t) => {
  const exports = parseBloodExportsFromSource(`
namespace demo.core

@derive(napi.Object)
pub struct Point { pub x: f64 }

@derive(napi.Export)
pub fn add(a: i64, b: i64) -> i64 { a + b }

pub struct Counter { count: i64 }

@derive(napi.Constructor)
pub fn counter_new(start: i64) -> Counter { Counter { count: start } }

@derive(napi.Method)
pub fn Counter.add(mut c: Counter, n: i64) -> i64 { c.count = c.count + n; c.count }
`)
  const source = renderRegistration(exports, {
    namespace: 'demo.core.napi_generated',
    apiVersion: 8,
  })
  t.true(source.startsWith(GENERATED_REGISTRATION_HEADER))
  t.true(source.includes('namespace demo.core.napi_generated\n'))
  t.true(source.includes('{ demo.core.Export_for_add(env, info) }'))
  t.true(source.includes('{ demo.core.Constructor_for_counter_new(env, info) }'))
  t.true(source.includes('{ demo.core.Method_for_add(env, info) }'))
  t.true(source.includes('napi.define_function(env, exports, "add", NapiSymbols.cb_0_add())?'))
  t.true(source.includes('let class_0 = napi.define_class(env, "Counter", NapiSymbols.cb_1_counter_new())?'))
  t.true(source.includes('napi.define_method(env, class_0, "add", NapiSymbols.cb_2_Counter_add())?'))
  t.true(source.includes('napi.set_property(env, exports, "Counter", class_0)?'))
  t.true(source.includes('@c_symbol("blood_napi_cb_2_Counter_add")'))
  t.true(source.includes('pub fn api_version() -> i32 { 8 }'))
  t.false(source.includes('Point'))

  const asyncExports = parseBloodExportsFromSource(`
namespace demo
@derive(napi.Async)
pub fn slow(input: napi.Buffer, times: u32) -> Vec<str> fails { Oops } { [] }
@derive(napi.Async)
pub fn quiet() -> () {}
`)
  t.deepEqual(
    asyncExports.map((entry) => [entry.name, entry.async, entry.tsParams, entry.tsReturn]),
    [
      ['slow', true, 'input: Uint8Array, times: number', 'Promise<Array<string>>'],
      ['quiet', true, '', 'Promise<void>'],
    ],
  )
  const asyncSource = renderRegistration(asyncExports, { namespace: 'demo.napi_generated' })
  t.true(asyncSource.includes('{ demo.Async_for_slow(env, info) }'))
  t.true(asyncSource.includes('napi.define_function(env, exports, "slow", NapiSymbols.cb_0_slow())?'))

  const empty = renderRegistration([], { namespace: 'demo.napi_generated' })
  t.false(empty.includes('NapiSymbols'))
  t.false(empty.includes('api_version'))

  const noConstructor = parseBloodExportsFromSource(`
namespace demo
pub struct Lone { v: i64 }
@derive(napi.Method)
pub fn lone_get(l: Lone) -> i64 { l.v }
`)
  t.throws(() => renderRegistration(noConstructor, { namespace: 'demo.napi_generated' }), {
    message: /Class `Lone` has .* no `@derive\(napi\.Constructor\)`/,
  })
})

test('syncRegistration writes, keeps and steps aside for hand-written registration', async (t) => {
  const dir = await makeTemp(t)
  const manifest = 'Package {\n    name: "demo"\n    src: "src"\n}\n'
  await mkdir(join(dir, 'src'))
  const lib = join(dir, 'src', 'lib.blood')
  const generated = join(dir, 'src', 'napi_generated.blood')
  const addon = `namespace demo
@derive(napi.Export)
pub fn add(a: i64, b: i64) -> i64 { a + b }
`
  const sync = async (source: string) => {
    await writeFile(lib, source)
    return syncRegistration(dir, manifest, 'demo', parseBloodExportsFromSource(source))
  }

  t.is((await sync(addon)).status, 'written')
  const first = await readFile(generated, 'utf8')
  t.true(first.includes('namespace demo.napi_generated'))
  t.true(first.includes('pub fn api_version() -> i32 { 8 }'))
  t.is((await sync(addon)).status, 'unchanged')

  // A hand-written API version is kept; the generated one goes away.
  const versioned = `${addon}@export("node_api_module_get_api_version_v1")\npub fn api_version() -> i32 { 9 }\n`
  t.is((await sync(versioned)).status, 'written')
  t.false((await readFile(generated, 'utf8')).includes('api_version'))

  // Hand-written registration wins and the stale generated file is removed.
  const manual = `${addon}@export("napi_register_module_v1")\npub fn register(env: napi.Env, exports: napi.Value) -> napi.Value { exports }\n`
  t.is((await sync(manual)).status, 'skipped')
  await t.throwsAsync(readFile(generated, 'utf8'), { code: 'ENOENT' })

  // A file of the same name that napi-blood did not write is never replaced.
  await writeFile(generated, 'namespace demo\n')
  await t.throwsAsync(sync(addon), { message: /was not generated by napi-blood/ })
})

test('the package entry points are compiled JavaScript', async (t) => {
  // Node.js does not strip types for files under node_modules.
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  const entries = [...Object.values(pkg.bin), pkg.main, pkg.exports['.'].default]
  for (const entry of entries) t.regex(entry as string, /^\.\/dist\/.*\.js$/)
  t.true(pkg.files.includes('dist'))
  const { CLI_VERSION } = await import('../src/utils/log.ts')
  t.is(CLI_VERSION, pkg.version)
})
