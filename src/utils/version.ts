// Node-API version support tables and engine range helpers.

export const NapiVersion = {
  Napi1: 1,
  Napi2: 2,
  Napi3: 3,
  Napi4: 4,
  Napi5: 5,
  Napi6: 6,
  Napi7: 7,
  Napi8: 8,
  Napi9: 9,
  Napi10: 10,
} as const

const NAPI_VERSION_MATRIX = new Map<number, string>([
  [1, '8.6.0 | 9.0.0 | 10.0.0'],
  [2, '8.10.0 | 9.3.0 | 10.0.0'],
  [3, '6.14.2 | 8.11.2 | 9.11.0 | 10.0.0'],
  [4, '10.16.0 | 11.8.0 | 12.0.0'],
  [5, '10.17.0 | 12.11.0 | 13.0.0'],
  [6, '10.20.0 | 12.17.0 | 14.0.0'],
  [7, '10.23.0 | 12.19.0 | 14.12.0 | 15.0.0'],
  [8, '12.22.0 | 14.17.0 | 15.12.0 | 16.0.0'],
  [9, '18.17.0 | 20.3.0 | 21.1.0'],
  [10, '22.14.0 | 23.6.0'],
])

export const SUPPORTED_NAPI_VERSIONS = Object.values(NapiVersion).filter(
  (v): v is number => typeof v === 'number',
)

export const MINIMUM_WASI_NODE_VERSION =
  '^20.19.0 || ^22.13.0 || >=23.5.0'

interface NodeVersion {
  major: number
  minor: number
  patch: number
}

function parseNodeVersion(v: string): NodeVersion {
  const matches = v.match(/v?([0-9]+)\.([0-9]+)\.([0-9]+)/i)
  if (!matches) {
    throw new Error('Unknown node version number: ' + v)
  }
  const [, major, minor, patch] = matches
  return {
    major: parseInt(major),
    minor: parseInt(minor),
    patch: parseInt(patch),
  }
}

function requiredNodeVersions(napiVersion: number): NodeVersion[] {
  const requirement = NAPI_VERSION_MATRIX.get(napiVersion)
  if (!requirement) {
    return [parseNodeVersion('10.0.0')]
  }
  return requirement.split('|').map(parseNodeVersion)
}

function toEngineRequirement(versions: NodeVersion[]): string {
  const requirements: string[] = []
  versions.forEach((v, i) => {
    let req = ''
    if (i !== 0) {
      const lastVersion = versions[i - 1]
      req += `< ${lastVersion.major + 1}`
    }
    req += `${i === 0 ? '' : ' || '}>= ${v.major}.${v.minor}.${v.patch}`
    requirements.push(req)
  })
  return requirements.join(' ')
}

export function napiEngineRequirement(napiVersion: number): string {
  return toEngineRequirement(requiredNodeVersions(napiVersion))
}

interface SemVer {
  major: number
  minor: number
  patch: number
  prerelease: string | null
}

interface Comparator {
  op: '>=' | '>' | '<=' | '<' | '='
  version: SemVer
}

interface ComparatorSet {
  lower?: Comparator
  upper?: Comparator
  exact?: SemVer
}

function parseSemVer(raw: string): SemVer {
  const match =
    /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
      raw,
    )
  if (!match) {
    throw new Error(`Invalid version: ${raw}`)
  }
  return {
    major: Number(match[1]),
    minor: match[2] === undefined ? 0 : Number(match[2]),
    patch: match[3] === undefined ? 0 : Number(match[3]),
    prerelease: match[4] ?? null,
  }
}

function compareSemVer(a: SemVer, b: SemVer): number {
  if (a.major !== b.major) return a.major - b.major
  if (a.minor !== b.minor) return a.minor - b.minor
  if (a.patch !== b.patch) return a.patch - b.patch
  if (a.prerelease === null && b.prerelease === null) return 0
  if (a.prerelease === null) return 1
  if (b.prerelease === null) return -1
  return a.prerelease < b.prerelease
    ? -1
    : a.prerelease > b.prerelease
      ? 1
      : 0
}

function formatSemVer(v: SemVer): string {
  return `${v.major}.${v.minor}.${v.patch}${v.prerelease ? `-${v.prerelease}` : ''}`
}

function makeVersion(
  major: number,
  minor: number,
  patch: number,
  prerelease: string | null = null,
): SemVer {
  return { major, minor, patch, prerelease }
}

function expandToken(token: string): Comparator[] {
  const match = /^(>=|<=|>|<|=|\^|~)?\s*(.+)$/.exec(token)
  if (!match) throw new Error('bad token')
  const op = match[1] ?? ''
  const version = parseSemVer(match[2])
  if (op === '^') {
    const upper =
      version.major > 0
        ? makeVersion(version.major + 1, 0, 0, '0')
        : version.minor > 0
          ? makeVersion(0, version.minor + 1, 0, '0')
          : makeVersion(0, 0, version.patch + 1, '0')
    return [
      { op: '>=', version },
      { op: '<', version: upper },
    ]
  }
  if (op === '~') {
    const upper = makeVersion(version.major, version.minor + 1, 0, '0')
    return [
      { op: '>=', version },
      { op: '<', version: upper },
    ]
  }
  if (op === '' || op === '=') {
    return [
      { op: '>=', version },
      { op: '<=', version },
    ]
  }
  return [{ op: op as Comparator['op'], version }]
}

function combineComparators(comparators: Comparator[]): ComparatorSet | null {
  let lower: Comparator | undefined
  let upper: Comparator | undefined
  for (const c of comparators) {
    if (c.op === '>=' || c.op === '>' || c.op === '=') {
      const cmp = c.op === '=' ? { op: '>=' as const, version: c.version } : c
      if (
        !lower ||
        compareSemVer(cmp.version, lower.version) > 0 ||
        (compareSemVer(cmp.version, lower.version) === 0 &&
          cmp.op === '>' &&
          lower.op === '>=')
      ) {
        lower = cmp
      }
    } else {
      const cmp = c.op === '=' ? { op: '<=' as const, version: c.version } : c
      if (
        !upper ||
        compareSemVer(cmp.version, upper.version) < 0 ||
        (compareSemVer(cmp.version, upper.version) === 0 &&
          cmp.op === '<' &&
          upper.op === '<=')
      ) {
        upper = cmp
      }
    }
    if (c.op === '=') {
      const eqLower: Comparator = { op: '>=', version: c.version }
      const eqUpper: Comparator = { op: '<=', version: c.version }
      if (!lower || compareSemVer(eqLower.version, lower.version) > 0) {
        lower = eqLower
      }
      if (!upper || compareSemVer(eqUpper.version, upper.version) < 0) {
        upper = eqUpper
      }
    }
  }
  const set: ComparatorSet = { lower, upper }
  if (lower && upper) {
    const cmp = compareSemVer(lower.version, upper.version)
    if (cmp > 0) return null
    if (cmp === 0) {
      const includesPoint = lower.op === '>=' && upper.op === '<='
      if (!includesPoint) return null
      set.exact = lower.version
    }
  }
  return set
}

function parseRange(range: string): ComparatorSet[] {
  const parts = range
    .trim()
    .split('||')
    .map((part) => part.trim())
    .filter(Boolean)
  if (parts.length === 0) throw new Error('empty range')
  const sets: ComparatorSet[] = []
  for (const part of parts) {
    const tokens = part.match(
      /(?:>=|<=|>|<|=|\^|~)?\s*v?\d+(?:\.\d+){0,2}(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?/g,
    )
    if (!tokens) throw new Error('bad range')
    const comparators: Comparator[] = []
    for (const raw of tokens) {
      comparators.push(...expandToken(raw.replace(/\s+/g, '')))
    }
    const set = combineComparators(comparators)
    if (set) sets.push(set)
  }
  return sets
}

function lowerCovers(a?: Comparator, b?: Comparator): boolean {
  if (!b) return true
  if (!a) return false
  const cmp = compareSemVer(a.version, b.version)
  if (cmp > 0) return true
  if (cmp < 0) return false
  return a.op === b.op || a.op === '>'
}

function upperCovers(a?: Comparator, b?: Comparator): boolean {
  if (!b) return true
  if (!a) return false
  const cmp = compareSemVer(a.version, b.version)
  if (cmp < 0) return true
  if (cmp > 0) return false
  return a.op === b.op || a.op === '<'
}

function setContainedIn(a: ComparatorSet, b: ComparatorSet): boolean {
  return lowerCovers(a.lower, b.lower) && upperCovers(a.upper, b.upper)
}

function intersectSets(
  a: ComparatorSet,
  b: ComparatorSet,
): ComparatorSet | null {
  let lower: Comparator | undefined
  if (!a.lower) lower = b.lower
  else if (!b.lower) lower = a.lower
  else {
    const cmp = compareSemVer(a.lower.version, b.lower.version)
    if (cmp > 0) lower = a.lower
    else if (cmp < 0) lower = b.lower
    else
      lower =
        a.lower.op === '>' || b.lower.op === '>'
          ? { op: '>', version: a.lower.version }
          : a.lower
  }
  let upper: Comparator | undefined
  if (!a.upper) upper = b.upper
  else if (!b.upper) upper = a.upper
  else {
    const cmp = compareSemVer(a.upper.version, b.upper.version)
    if (cmp < 0) upper = a.upper
    else if (cmp > 0) upper = b.upper
    else
      upper =
        a.upper.op === '<' || b.upper.op === '<'
          ? { op: '<', version: a.upper.version }
          : a.upper
  }
  if (lower && upper) {
    const cmp = compareSemVer(lower.version, upper.version)
    if (cmp > 0) return null
    if (cmp === 0 && !(lower.op === '>=' && upper.op === '<=')) return null
  }
  return { lower, upper }
}

function formatComparatorSet(set: ComparatorSet): string {
  const parts: string[] = []
  if (set.lower) parts.push(`${set.lower.op}${formatSemVer(set.lower.version)}`)
  if (set.upper) parts.push(`${set.upper.op}${formatSemVer(set.upper.version)}`)
  return parts.join(' ')
}

export function restrictWasiNodeEngine(nodeRange: string): string {
  let supportedSets: ComparatorSet[]
  try {
    supportedSets = parseRange(MINIMUM_WASI_NODE_VERSION)
  } catch {
    throw new Error(
      `Invalid MINIMUM_WASI_NODE_VERSION: ${MINIMUM_WASI_NODE_VERSION}`,
    )
  }
  let rangeSets: ComparatorSet[]
  try {
    rangeSets = parseRange(nodeRange)
  } catch {
    return MINIMUM_WASI_NODE_VERSION
  }
  if (rangeSets.length === 0) {
    return MINIMUM_WASI_NODE_VERSION
  }

  if (
    rangeSets.every((set) =>
      supportedSets.some((supported) => setContainedIn(set, supported)),
    )
  ) {
    return nodeRange.trim()
  }

  if (
    supportedSets.every((supported) =>
      rangeSets.some((set) => setContainedIn(supported, set)),
    )
  ) {
    return MINIMUM_WASI_NODE_VERSION
  }

  const intersections: ComparatorSet[] = []
  for (const supported of supportedSets) {
    for (const set of rangeSets) {
      const intersection = intersectSets(supported, set)
      if (intersection) intersections.push(intersection)
    }
  }
  if (intersections.length === 0) {
    throw new Error(
      `Cannot restrict engines.node "${nodeRange}" to the Node.js versions supported by WASI packages: it does not intersect "${MINIMUM_WASI_NODE_VERSION}". Broaden engines.node to include a supported Node.js version or remove the WASI targets.`,
    )
  }
  return intersections.map(formatComparatorSet).join(' || ')
}

export function stripSemverBuildMetadata(version: string): string {
  const plusIndex = version.indexOf('+')
  return plusIndex > 0 ? version.slice(0, plusIndex) : version
}
