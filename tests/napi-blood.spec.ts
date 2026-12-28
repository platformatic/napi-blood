import { mkdtemp, readFile, rm } from 'node:fs/promises'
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
