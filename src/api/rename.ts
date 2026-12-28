import { builtinModules } from 'node:module'
import { lstatSync } from 'node:fs'
import { readFile, readdir, rename, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

import { applyDefaultRenameOptions, type RenameOptions } from '../def/rename.ts'
import { sanitizeBloodPackageName } from '../utils/blood.ts'
import { readNapiConfig } from '../utils/config.ts'
import { writeFileAtomic, serializeJson } from '../utils/misc.ts'
import {
  emscriptenPackageLayout,
  wasiLoaderSuffix,
  type Target,
} from '../utils/target.ts'

const SCOPED_PACKAGE_PATTERN = /^(?:@([^/]+?)\/)?([^/]+?)$/
const EXCLUDED_PACKAGE_NAMES = new Set(['node_modules', 'favicon.ico'])
const WINDOWS_RESERVED_FILENAME =
  /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i

function assertSafeBinaryName(name: unknown, description: string) {
  const hasControlCharacter =
    typeof name === 'string' &&
    [...name].some((character) => character.charCodeAt(0) <= 0x1f)
  if (
    typeof name !== 'string' ||
    name.length === 0 ||
    name === '.' ||
    name === '..' ||
    name.trim() !== name ||
    isAbsolute(name) ||
    /[<>:"/\\|?*]/.test(name) ||
    hasControlCharacter ||
    name.endsWith('.') ||
    WINDOWS_RESERVED_FILENAME.test(name)
  ) {
    throw new Error(
      `${description} must be a safe filename stem: ${JSON.stringify(name)}`,
    )
  }
}

function npmPackageNameIssues(name: unknown) {
  if (typeof name !== 'string') {
    return { errors: ['name must be a string'], warnings: [] as string[] }
  }
  const errors: string[] = []
  const warnings: string[] = []
  if (name.length === 0) errors.push('name length must be greater than zero')
  if (name.length > 214)
    warnings.push('name can no longer contain more than 214 characters')
  if (name.startsWith('.')) errors.push('name cannot start with a period')
  if (name.startsWith('_')) errors.push('name cannot start with an underscore')
  if (name.trim() !== name)
    errors.push('name cannot contain leading or trailing spaces')
  if (name.toLowerCase() !== name)
    warnings.push('name can no longer contain capital letters')
  if (EXCLUDED_PACKAGE_NAMES.has(name.toLowerCase()))
    errors.push(`${name} is not a valid package name`)
  if (builtinModules.includes(name.toLowerCase()))
    warnings.push(`${name} is a core module name`)
  const match = name.match(SCOPED_PACKAGE_PATTERN)
  const scope = match?.[1]
  const packageName = match?.[2]
  if (packageName && /[~'!()*]/.test(packageName))
    warnings.push('name can no longer contain special characters ("~\'!()*")')
  if (
    !packageName ||
    packageName.startsWith('.') ||
    (scope
      ? encodeURIComponent(scope) !== scope ||
        encodeURIComponent(packageName) !== packageName
      : encodeURIComponent(name) !== name)
  ) {
    errors.push('name can only contain URL-friendly characters')
  }
  return { errors: [...new Set(errors)], warnings: [...new Set(warnings)] }
}

function assertValidNpmPackageName(
  name: unknown,
  description: string,
  strict: boolean,
): asserts name is string {
  const { errors, warnings } = npmPackageNameIssues(name)
  const issues = strict ? [...errors, ...warnings] : errors
  if (issues.length > 0) {
    throw new Error(
      `${description} is not a valid npm package name: ${issues.join('; ')}`,
    )
  }
}

function validatePackageIdentity(
  packageName: unknown,
  targets: Target[],
  description: string,
  strict: boolean,
) {
  assertValidNpmPackageName(packageName, description, strict)
  for (const target of targets) {
    assertValidNpmPackageName(
      `${packageName}-${target.platformArchABI}`,
      `${description} flavor for ${target.triple}`,
      strict,
    )
  }
}

interface ManagedRename {
  source: string
  destination: string
}

function managedBinaryFiles(binaryName: string, targets: Target[]) {
  const files = new Set<string>()
  const add = (suffix: string) => files.add(`${binaryName}.${suffix}`)
  for (const target of targets) {
    if (target.platform === 'wasi') {
      const suffix = wasiLoaderSuffix(target.platformArchABI)
      add(`${target.platformArchABI}.wasm`)
      add(`${suffix}.cjs`)
      add(`${suffix}.d.cts`)
      add(`${suffix}-browser.js`)
      add(`${suffix}-deferred.js`)
      add(`${suffix}-deferred.d.ts`)
      add(`${target.platformArchABI}.wasm.d.ts`)
    } else if (target.platform === 'emscripten') {
      const layout = emscriptenPackageLayout(
        binaryName,
        target.platformArchABI,
        true,
      )
      for (const file of layout.allFiles ?? layout.loaderFiles) {
        if (file.startsWith(`${binaryName}.`)) files.add(file)
      }
      add(`${target.platformArchABI}.wasm`)
    } else if (target.platform !== 'wasm') {
      add(`${target.platformArchABI}.node`)
      add(`${target.platformArchABI}.node.d.ts`)
    }
  }
  add('wasm')
  add('node')
  return files
}

function createManagedWasiRenames(oldName: string, newName: string, targets: Target[]) {
  const renames = new Map<string, string>()
  const oldFiles = managedBinaryFiles(oldName, targets)
  const newFiles = managedBinaryFiles(newName, targets)
  const oldSuffix = [...oldFiles].map((file) => file.slice(oldName.length))
  const newSuffix = [...newFiles].map((file) => file.slice(newName.length))
  for (let i = 0; i < oldSuffix.length; i += 1) {
    if (oldSuffix[i] === newSuffix[i]) {
      renames.set(`${oldName}${oldSuffix[i]}`, `${newName}${newSuffix[i]}`)
    }
  }
  // WASI/emscripten shared generated filenames
  const commonSuffixes = new Set<string>()
  for (const target of targets) {
    if (target.platform === 'wasi') {
      const suffix = wasiLoaderSuffix(target.platformArchABI)
      for (const part of [
        `.${target.platformArchABI}.wasm`,
        `.${target.platformArchABI}.wasm.d.ts`,
        `.${suffix}.cjs`,
        `.${suffix}.d.cts`,
        `.${suffix}-browser.js`,
        `.${suffix}-deferred.js`,
        `.${suffix}-deferred.d.ts`,
      ]) {
        commonSuffixes.add(part)
      }
    } else if (target.platform === 'emscripten') {
      const layout = emscriptenPackageLayout(
        oldName,
        target.platformArchABI,
        true,
      )
      for (const file of layout.loaderFiles) {
        if (file.startsWith(`${oldName}.`)) {
          commonSuffixes.add(file.slice(oldName.length))
        }
      }
      commonSuffixes.add(`.${target.platformArchABI}.wasm`)
    } else {
      commonSuffixes.add(`.${target.platformArchABI}.node`)
    }
  }
  for (const suffix of commonSuffixes) {
    renames.set(`${oldName}${suffix}`, `${newName}${suffix}`)
  }
  for (const [oldFile, newFile] of renames) {
    if (oldFile === newFile) renames.delete(oldFile)
  }
  return renames
}

function createManagedPackageRenames(
  oldPackageName: string,
  newPackageName: string,
  targets: Target[],
) {
  const renames = new Map<string, string>()
  renames.set(oldPackageName, newPackageName)
  for (const target of targets) {
    renames.set(
      `${oldPackageName}-${target.platformArchABI}`,
      `${newPackageName}-${target.platformArchABI}`,
    )
  }
  return renames
}

function replaceReferences(
  content: string,
  fileRenames: Map<string, string>,
  packageRenames: Map<string, string>,
) {
  const references = new Map<
    string,
    { replacement: string; packageName: boolean }
  >()
  for (const [name, replacement] of fileRenames) {
    references.set(name, { replacement, packageName: false })
  }
  for (const [name, replacement] of packageRenames) {
    references.set(name, { replacement, packageName: true })
  }
  if (references.size === 0) return content
  const pattern = new RegExp(
    [...references.keys()]
      .sort((left, right) => right.length - left.length)
      .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('|'),
    'g',
  )
  return content.replace(pattern, (name: string, offset: number, whole: string) => {
    const reference = references.get(name)!
    const previous = whole[offset - 1]
    const next = whole[offset + name.length]
    if (reference.packageName) {
      if (previous && /[A-Za-z0-9._~@/-]/.test(previous)) return name
      if (next && next !== '/' && /[A-Za-z0-9._~-]/.test(next)) return name
    } else {
      if (previous && /[A-Za-z0-9._-]/.test(previous)) return name
      if (next && /[A-Za-z0-9._-]/.test(next)) return name
    }
    return reference.replacement
  })
}

function rewriteManifestValue(
  value: unknown,
  key: string,
  fileRenames: Map<string, string>,
  packageRenames: Map<string, string>,
): unknown {
  if (typeof value === 'string') {
    return replaceReferences(value, fileRenames, packageRenames)
  }
  if (Array.isArray(value)) {
    return value.map((entry) =>
      rewriteManifestValue(entry, key, fileRenames, packageRenames),
    )
  }
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {}
    for (const [entryKey, entryValue] of Object.entries(value)) {
      if (
        (key === 'dependencies' ||
          key === 'devDependencies' ||
          key === 'optionalDependencies' ||
          key === 'peerDependencies') &&
        typeof entryKey === 'string'
      ) {
        result[
          replaceReferences(entryKey, new Map(), packageRenames)
        ] = entryValue
      } else {
        result[entryKey] = rewriteManifestValue(
          entryValue,
          entryKey,
          fileRenames,
          packageRenames,
        )
      }
    }
    return result
  }
  return value
}

function rewriteManifest(
  manifest: Record<string, unknown>,
  fileRenames: Map<string, string>,
  packageRenames: Map<string, string>,
) {
  const referenceFields = new Set([
    'browser',
    'exports',
    'files',
    'imports',
    'main',
    'man',
    'module',
    'types',
    'typesVersions',
    'typings',
    'bin',
    'scripts',
    'publishConfig',
  ])
  const result: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(manifest)) {
    if (key === 'name' && typeof value === 'string') {
      result[key] = replaceReferences(value, new Map(), packageRenames)
    } else if (referenceFields.has(key)) {
      result[key] = rewriteManifestValue(
        value,
        key,
        fileRenames,
        packageRenames,
      )
    } else if (
      key === 'dependencies' ||
      key === 'devDependencies' ||
      key === 'optionalDependencies' ||
      key === 'peerDependencies'
    ) {
      const deps: Record<string, unknown> = {}
      for (const [dep, version] of Object.entries(value as Record<string, unknown>)) {
        deps[replaceReferences(dep, new Map(), packageRenames)] = version
      }
      result[key] = deps
    } else {
      result[key] = value
    }
  }
  return result
}

async function readJsonObject(path: string) {
  const content = await readFile(path, 'utf8')
  const parsed = JSON.parse(content)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`package.json must contain a JSON object: ${path}`)
  }
  return parsed as Record<string, unknown>
}

async function listFilesRecursive(root: string, skipDirs = new Set(['node_modules', '.git'])) {
  const result: string[] = []
  async function visit(dir: string) {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!skipDirs.has(entry.name)) await visit(path)
      } else if (entry.isFile()) {
        result.push(path)
      }
    }
  }
  await visit(root)
  return result
}

async function pathExists(path: string) {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

function isTextManagedFile(path: string) {
  const name = basename(path)
  if (
    name === 'package.json' ||
    name === 'package-lock.json' ||
    name === 'yarn.lock' ||
    name === 'pnpm-lock.yaml'
  ) {
    return false
  }
  return /\.(?:js|cjs|mjs|ts|cts|mts|json|md|yml|yaml|gitattributes)$/.test(name) ||
    name === '.gitattributes'
}

export async function renameProject(userOptions: RenameOptions = {}) {
  const options = applyDefaultRenameOptions(userOptions)
  const cwd = resolve(options.cwd)
  const packageJsonPath = resolve(cwd, options.packageJsonPath)
  const configPath = options.configPath
    ? resolve(cwd, options.configPath)
    : undefined
  const config = await readNapiConfig(packageJsonPath, configPath)
  const oldName = config.binaryName
  const oldPackageName = config.packageName
  assertSafeBinaryName(oldName, 'Configured binary name')
  validatePackageIdentity(oldPackageName, config.targets, 'Configured package name', false)
  if (options.binaryName !== undefined) {
    assertSafeBinaryName(options.binaryName, 'Requested binary name')
  }
  if (options.name !== undefined) {
    assertValidNpmPackageName(options.name, 'Requested root package name', true)
  }
  if (options.packageName !== undefined) {
    validatePackageIdentity(options.packageName, config.targets, 'Requested package name', true)
  }
  const newName = options.binaryName ?? oldName
  const newPackageName = options.packageName ?? oldPackageName
  const binaryNameChanged =
    options.binaryName !== undefined && oldName !== options.binaryName
  const packageNameChanged =
    options.packageName !== undefined && oldPackageName !== options.packageName
  const fileRenames = binaryNameChanged
    ? createManagedWasiRenames(oldName, newName, config.targets)
    : new Map<string, string>()
  const packageRenames = packageNameChanged
    ? createManagedPackageRenames(oldPackageName, newPackageName, config.targets)
    : new Map<string, string>()

  const packageJson = await readJsonObject(packageJsonPath)
  if (options.name !== undefined) packageJson.name = options.name
  if (options.description !== undefined) packageJson.description = options.description
  if (options.repository !== undefined) {
    const repository = packageJson.repository
    if (repository && typeof repository === 'object' && !Array.isArray(repository)) {
      ;(repository as Record<string, unknown>).url = options.repository
    } else {
      packageJson.repository = options.repository
    }
  }
  if (options.binaryName !== undefined || options.packageName !== undefined) {
    if (configPath) {
      const separated = await readJsonObject(configPath)
      if (options.binaryName !== undefined) separated.binaryName = options.binaryName
      if (options.packageName !== undefined) separated.packageName = options.packageName
      await writeFileAtomic(configPath, serializeJson(separated))
    } else {
      const napi = { ...((packageJson.napi as Record<string, unknown> | undefined) ?? {}) }
      if (options.binaryName !== undefined) napi.binaryName = options.binaryName
      if (options.packageName !== undefined) napi.packageName = options.packageName
      packageJson.napi = napi
    }
  }
  const rewrittenPackageJson = rewriteManifest(
    packageJson,
    fileRenames,
    packageRenames,
  )
  await writeFileAtomic(packageJsonPath, serializeJson(rewrittenPackageJson))

  // Update Blood manifest package name.
  const manifestCandidates = [
    resolve(cwd, options.manifestPath),
    join(cwd, 'package.blood'),
  ]
  for (const manifestPath of new Set(manifestCandidates)) {
    if (!(await pathExists(manifestPath))) continue
    try {
      if (!(await stat(manifestPath)).isFile()) continue
    } catch {
      continue
    }
    let content = await readFile(manifestPath, 'utf8')
    const replacementName = sanitizeBloodPackageName(newName)
    if (manifestPath.endsWith('.toml')) {
      content = content.replace(
        /(^\s*name\s*=\s*")[^"]*(")/m,
        (_, prefix: string, suffix: string) =>
          `${prefix}${sanitizeBloodPackageName(newName).replace(/_/g, '_')}${suffix}`,
      )
    } else {
      content = content.replace(
        /(\bname\s*:\s*")[^"]*(")/,
        (_, prefix: string, suffix: string) =>
          `${prefix}${replacementName}${suffix}`,
      )
    }
    await writeFileAtomic(manifestPath, content)
  }

  // Rename files in root and npm target dirs.
  const npmRoot = resolve(cwd, options.npmDir)
  const searchRoots = [cwd, ...config.targets.map((target) => join(npmRoot, target.platformArchABI))]
  const actualRenames: ManagedRename[] = []
  for (const root of searchRoots) {
    if (!(await pathExists(root))) continue
    const entries = await readdir(root, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isFile()) continue
      const renamed = fileRenames.get(entry.name)
      if (!renamed) continue
      const source = join(root, entry.name)
      const destination = join(root, renamed)
      actualRenames.push({ source, destination })
    }
  }
  for (const { source, destination } of actualRenames) {
    if (serializePath(source) === serializePath(destination)) continue
    await rename(source, destination)
  }

  // Rewrite text references in managed files and target manifests.
  if (fileRenames.size > 0 || packageRenames.size > 0) {
    const files = new Set<string>(await listFilesRecursive(cwd))
    for (const target of config.targets) {
      const dir = join(npmRoot, target.platformArchABI)
      for (const file of await listFilesRecursive(dir)) files.add(file)
    }
    for (const file of files) {
      const rel = file.slice(cwd.length).replace(/^\//, '')
      if (!isTextManagedFile(file)) continue
      if (
        rel.startsWith('artifacts/') ||
        rel.startsWith('target/') ||
        rel.startsWith('.git/') ||
        rel.includes('/node_modules/')
      ) {
        continue
      }
      const content = await readFile(file, 'utf8')
      const updated = replaceReferences(content, fileRenames, packageRenames)
      if (updated !== content) await writeFileAtomic(file, updated)
    }
    for (const target of config.targets) {
      const dir = join(npmRoot, target.platformArchABI)
      for (const fileName of ['package.json', 'README.md']) {
        const file = join(dir, fileName)
        if (!(await pathExists(file))) continue
        if (fileName === 'package.json') {
          const manifest = await readJsonObject(file)
          const updated = rewriteManifest(manifest, fileRenames, packageRenames)
          await writeFileAtomic(file, serializeJson(updated))
        } else {
          const content = await readFile(file, 'utf8')
          const updated = replaceReferences(content, fileRenames, packageRenames)
          if (updated !== content) await writeFileAtomic(file, updated)
        }
      }
    }
  }

  // Update CI env APP_NAME when binary changed.
  const ciPath = join(cwd, '.github', 'workflows', 'CI.yml')
  if (await pathExists(ciPath)) {
    const content = await readFile(ciPath, 'utf8')
    const updated = content.replace(
      /(\bAPP_NAME\s*:\s*)([^\s#]+)/,
      (_, prefix: string) => `${prefix}${newName}`,
    )
    if (updated !== content) await writeFileAtomic(ciPath, updated)
  }
}

function serializePath(path: string) {
  return path.replaceAll('\\', '/')
}
