import { join, resolve } from 'node:path'

import {
  applyDefaultVersionOptions,
  type VersionOptions,
} from '../def/version.ts'
import { readNapiConfig } from '../utils/config.ts'
import { updatePackageJson } from '../utils/misc.ts'
import { debugFactory } from '../utils/log.ts'

const debug = debugFactory('version')

export async function version(userOptions: VersionOptions = {}) {
  const options = applyDefaultVersionOptions(userOptions)
  const packageJsonPath = resolve(options.cwd, options.packageJsonPath)

  const config = await readNapiConfig(
    packageJsonPath,
    options.configPath ? resolve(options.cwd, options.configPath) : undefined,
  )

  for (const target of config.targets) {
    const pkgDir = resolve(options.cwd, options.npmDir, target.platformArchABI)
    debug(`Update version to %s in [%s]`, config.packageJson.version, pkgDir)
    await updatePackageJson(join(pkgDir, 'package.json'), {
      version: config.packageJson.version,
    })
  }
}
