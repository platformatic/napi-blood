import { spawnSync } from 'node:child_process'
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'

import test from 'ava'

import { buildProject } from '../src/api/build.ts'
import { newProject } from '../src/api/new.ts'
import { resolveBloodBinary } from '../src/utils/blood.ts'

const fixture = new URL('./fixtures/values.blood', import.meta.url)

function hasBlood() {
  const result = spawnSync(resolveBloodBinary(), ['--version'], {
    stdio: 'ignore',
  })
  return !result.error && result.status === 0
}

// The addon is built once and shared: Blood builds are fast, but not free.
let addon: Promise<{ binding: any; dts: string }> | undefined

async function loadAddon() {
  const base = await mkdtemp(join(tmpdir(), 'napi-blood-e2e-'))
  const dir = join(base, 'values')
  await newProject({
    path: dir,
    enableDefaultTargets: true,
    minNodeApiVersion: 8,
    enableGithubActions: false,
  })
  await copyFile(fixture, join(dir, 'src', 'lib.blood'))
  await buildProject({ cwd: dir, platform: true })
  const binding = createRequire(join(dir, 'package.json'))(dir)
  const dts = await readFile(join(dir, 'index.d.ts'), 'utf8')
  return { binding, dts, base }
}

const e2e = hasBlood() ? test : test.skip

// CI installs the toolchain, so a missing `blood` there is a broken setup and
// must not pass as a run of skipped tests.
test('the Blood toolchain is available in CI', (t) => {
  t.true(hasBlood() || !process.env.CI, '`blood` is not installed in CI')
})

e2e('a fresh project builds with the scaffolded registration', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'napi-blood-e2e-'))
  t.teardown(() => rm(base, { recursive: true, force: true }))
  const dir = join(base, 'fresh')
  await newProject({
    path: dir,
    enableDefaultTargets: true,
    minNodeApiVersion: 8,
    enableGithubActions: false,
  })
  const generated = join(dir, 'src', 'napi_generated.blood')
  const before = await readFile(generated, 'utf8')
  await buildProject({ cwd: dir, platform: true })
  t.is(await readFile(generated, 'utf8'), before)
  const binding = createRequire(join(dir, 'package.json'))(dir)
  t.is(binding.add(20, 22), 42)
})

test.before(() => {
  if (hasBlood()) addon = loadAddon()
})

test.after.always(async () => {
  if (!addon) return
  const loaded = (await addon.catch(() => undefined)) as
    | { base?: string }
    | undefined
  if (loaded?.base) await rm(loaded.base, { recursive: true, force: true })
})

e2e('buffers cross as Buffer and accept any byte container', async (t) => {
  const { binding: m } = await addon!
  const reversed = m.reverse(Buffer.from('hello'))
  t.true(Buffer.isBuffer(reversed))
  t.is(reversed.toString(), 'olleh')
  t.deepEqual([...m.reverse(new Uint8Array([1, 2, 3]))], [3, 2, 1])
  t.deepEqual([...m.reverse(new Uint16Array([1, 2]).buffer)], [0, 2, 0, 1])
  t.deepEqual([...m.reverse(new DataView(new Uint8Array([7, 8]).buffer))], [8, 7])
  t.is(m.reverse(Buffer.alloc(0)).length, 0)
  t.throws(() => m.reverse('nope'), { code: 'ERR_BLOOD' })
  t.is(m.maybe_len(null), null)
  t.is(m.maybe_len(Buffer.alloc(0)), null)
  t.deepEqual([...m.maybe_len(Buffer.alloc(9))], [9])
})

e2e('structs cross as plain objects, nested in options and arrays', async (t) => {
  const { binding: m } = await addon!
  t.deepEqual(m.translate({ x: 1, y: 2 }, 3), { x: 4, y: 2, label: null })
  t.deepEqual(
    m.translate({ x: 1, y: 2, label: 'a', ignored: () => 1 }, 3),
    { x: 4, y: 2, label: 'a' },
  )
  t.throws(() => m.translate({ x: 1 }, 3), { code: 'ERR_BLOOD' })
  t.throws(() => m.translate({ x: '1', y: 2 }, 3), { code: 'ERR_BLOOD' })
  t.throws(() => m.translate(null, 3), { code: 'ERR_BLOOD' })

  const shape = {
    name: 'tri',
    points: [{ x: 1, y: 2 }, { x: 3, y: 4, label: 'z' }],
    origin: { x: 0, y: 0 },
    data: Buffer.from([1, 2]),
    count: 41,
    closed: false,
  }
  t.deepEqual(m.describe(shape), {
    name: 'tri!',
    points: [
      { x: 2, y: 4, label: 'p0' },
      { x: 6, y: 8, label: 'p1' },
    ],
    origin: { x: 0, y: 0, label: null },
    data: Buffer.from([1, 2]),
    count: 42,
    closed: true,
  })
  // `count` is a u32: negative and fractional numbers are refused.
  t.throws(() => m.describe({ ...shape, count: -1 }), { code: 'ERR_BLOOD' })
  t.throws(() => m.describe({ ...shape, count: 1.5 }), { code: 'ERR_BLOOD' })

  t.deepEqual(
    m.centroids([[{ x: 0, y: 0 }, { x: 2, y: 4 }], []], null),
    [{ x: 1, y: 2, label: null }, null],
  )
  t.deepEqual(m.centroids([[]], { x: 9, y: 9, label: 'f' }), [
    { x: 9, y: 9, label: 'f' },
  ])

  const cyclic: any = { x: 1, y: 2 }
  cyclic.self = cyclic
  t.throws(() => m.translate(cyclic, 1), { code: 'ERR_BLOOD' })
})

e2e('classes keep Blood state behind JavaScript instances', async (t) => {
  const { binding: m } = await addon!
  const counter = new m.Counter(10)
  t.true(counter instanceof m.Counter)
  t.is(counter.value(), 10)
  t.is(counter.add(5), 15)
  // A declared failure throws under its own code.
  t.throws(() => counter.add(-1), { code: 'ERR_NEGATIVE', message: 'negative' })
  // A failed call gives the instance back.
  t.is(counter.add(1), 16)
  t.deepEqual(counter.log(), ['add 5', 'add 1'])
  t.deepEqual(counter.move_to({ x: 3, y: 1 }), { x: 3, y: 1, label: 'moved' })
  t.is(counter.value(), 3)
  t.throws(() => counter.add(), { code: 'ERR_BLOOD' })

  const second = new m.Counter(1)
  t.is(second.value(), 1)
  t.is(counter.value(), 3)

  t.throws(() => m.Counter(1), { code: 'ERR_BLOOD_CONSTRUCT' })
  t.throws(() => m.Counter.prototype.value.call({}), { code: 'ERR_BLOOD' })
  const other = new m.Other()
  t.is(other.get(), 7)
  // A method refuses an instance of another class and leaves it intact.
  t.throws(() => m.Counter.prototype.value.call(other), { code: 'ERR_BLOOD' })
  t.is(other.get(), 7)

  class Doubling extends m.Counter {
    twice() {
      return this.value() * 2
    }
  }
  t.is(new Doubling(4).twice(), 8)
})

e2e('garbage-collected instances free their Blood value', async (t) => {
  const { binding: m } = await addon!
  setFlagsFromString('--expose-gc')
  const collect = runInNewContext('gc') as () => void
  // More instances than can be alive at once, made over several turns.
  let made = 0
  for (let round = 0; round < 100; round++) {
    for (let i = 0; i < 1000; i++, made++) new m.Counter(i).add(1)
    collect()
    await nextTurn()
  }
  t.true(made > 65535)

  // Far more instances alive at once than a `std.hot` slot table holds, each
  // keeping its own value.
  const live: Array<{ add(n: number): number }> = []
  for (let i = 0; i < 200000; i++) live.push(new m.Counter(i))
  t.is(live[0].add(1), 1)
  t.is(live[70000].add(1), 70001)
  t.is(live[199999].add(2), 200001)
  t.is(live[199999].add(2), 200003)

  // Slots freed by collection are reused by later instances.
  live.length = 0
  collect()
  await nextTurn()
  const again = new m.Counter(5)
  t.is(again.add(1), 6)
})

e2e('a trap in Blood becomes a JavaScript error', async (t) => {
  const { binding: m } = await addon!
  t.is(m.pick([4, 5, 6], 1), 5)
  const error = t.throws(() => m.pick([4, 5, 6], 3), { code: 'ERR_BLOOD_TRAP' })
  t.regex(error!.message, /trap/)
  // The addon keeps working afterwards.
  t.is(m.pick([4, 5, 6], 2), 6)
})

e2e('a declared failure throws an error with its own code and message', async (t) => {
  const { binding: m } = await addon!
  t.is(m.lookup('name'), 'blood')
  // A struct: the code comes from its name, the message from its doc comment.
  const missing = t.throws(() => m.lookup('nope'), { code: 'ERR_MISSING_KEY' })
  t.is(missing!.message, 'Nothing is stored under that key.')
  t.true(missing instanceof Error)
  // A `message` field is the message.
  t.throws(() => m.lookup('a-very-long-key'), {
    code: 'ERR_TOO_LONG',
    message: 'the key `a-very-long-key` is longer than 8 bytes',
  })
  // An enum: one code per variant, without the `Error` of the type name.
  t.is(m.parse_digits('42'), 42)
  t.throws(() => m.parse_digits(''), { code: 'ERR_PARSE_EMPTY', message: 'The input is empty.' })
  t.throws(() => m.parse_digits('4x'), { code: 'ERR_PARSE_BAD_DIGIT', message: 'byte 1 is not a digit' })
  // Neither a `message` field nor a doc comment: the name in words.
  t.throws(() => m.parse_digits('99999'), { code: 'ERR_PARSE_OUT_OF_RANGE', message: 'out of range' })
  // A bad argument is still the generic error.
  t.throws(() => m.parse_digits(3), { code: 'ERR_BLOOD' })
})

e2e('an async function returns a promise and runs off the JavaScript thread', async (t) => {
  const { binding: m } = await addon!
  const pending = m.sum_async([1, 2, 3])
  t.true(pending instanceof Promise)
  t.is(await pending, 6)
  t.is(await m.parse_async('17'), 17)
  t.deepEqual(await m.translate_async({ x: 1, y: 2 }, 3, 'moved'), { x: 4, y: 2, label: 'moved' })
  t.deepEqual(await m.translate_async({ x: 1, y: 2 }, 3, null), { x: 4, y: 2, label: null })
  t.deepEqual(await m.reverse_async(Buffer.from('abc')), Buffer.from('cba'))
  t.is(await m.nothing_async(), undefined)
  t.not(await m.thread_id_async(), m.thread_id())

  // The arguments are copied before the call returns.
  const xs = [1, 2, 3]
  const later = m.sum_async(xs)
  xs[0] = 100
  t.is(await later, 6)

  // Many calls at once, more than the pool has threads.
  const all = await Promise.all(Array.from({ length: 500 }, (_, i) => m.sum_async([i, 1])))
  t.deepEqual(all, Array.from({ length: 500 }, (_, i) => i + 1))
})

e2e('an async function rejects with failures, bad arguments and traps', async (t) => {
  const { binding: m } = await addon!
  const empty = await t.throwsAsync(() => m.parse_async(''), { code: 'ERR_PARSE_EMPTY' })
  t.is(empty!.message, 'The input is empty.')
  t.true(empty instanceof Error)
  await t.throwsAsync(() => m.parse_async('1x'), { code: 'ERR_PARSE_BAD_DIGIT', message: 'byte 1 is not a digit' })
  // An argument of the wrong type rejects; a wrong number of arguments throws.
  await t.throwsAsync(() => m.sum_async('nope'), { code: 'ERR_BLOOD' })
  t.throws(() => m.sum_async(), { code: 'ERR_BLOOD' })
  const trap = await t.throwsAsync(() => m.pick_async([4, 5, 6], 3), { code: 'ERR_BLOOD_TRAP' })
  t.regex(trap!.message, /trap/)
  // The addon keeps working afterwards.
  t.is(await m.pick_async([4, 5, 6], 2), 6)
})

e2e('declarations describe interfaces and classes', async (t) => {
  const { dts } = await addon!
  t.true(dts.includes('export declare function sum_async(xs: Array<number>): Promise<number>'))
  t.true(dts.includes('export declare function nothing_async(): Promise<void>'))
  t.true(dts.includes('export declare function reverse_async(input: Uint8Array): Promise<Buffer>'))
  t.true(dts.includes('export interface Point {\n  x: number\n  y: number\n  label?: string | null\n}'))
  t.true(dts.includes('  data: Buffer\n'))
  t.true(dts.includes('export declare function reverse(input: Uint8Array): Buffer'))
  t.true(dts.includes('export declare function describe(s: Shape): Shape'))
  t.true(
    dts.includes(
      'export declare class Counter {\n  constructor(start: number)\n  add(n: number): number\n  value(): number\n  log(): Array<string>\n  move_to(p: Point): Point\n}',
    ),
  )
})
