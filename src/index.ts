import { Cli } from 'clipanion'

import { collectArtifacts } from './api/artifacts.ts'
import { buildProject } from './api/build.ts'
import { createNpmDirs } from './api/create-npm-dirs.ts'
import { newProject } from './api/new.ts'
import { prePublish } from './api/pre-publish.ts'
import { renameProject } from './api/rename.ts'
import { universalizeBinaries } from './api/universalize.ts'
import { version } from './api/version.ts'
import { ArtifactsCommand } from './commands/artifacts.ts'
import { BuildCommand } from './commands/build.ts'
import { CliVersionCommand } from './commands/cli-version.ts'
import { CreateNpmDirsCommand } from './commands/create-npm-dirs.ts'
import { HelpCommand } from './commands/help.ts'
import { NewCommand } from './commands/new.ts'
import { PrePublishCommand } from './commands/pre-publish.ts'
import { RenameCommand } from './commands/rename.ts'
import { UniversalizeCommand } from './commands/universalize.ts'
import { VersionCommand } from './commands/version.ts'
import { CLI_VERSION } from './utils/misc.ts'

export const cli = new Cli({
  binaryName: 'napi-blood',
  binaryVersion: CLI_VERSION,
})

cli.register(NewCommand)
cli.register(BuildCommand)
cli.register(CreateNpmDirsCommand)
cli.register(ArtifactsCommand)
cli.register(UniversalizeCommand)
cli.register(RenameCommand)
cli.register(PrePublishCommand)
cli.register(VersionCommand)
cli.register(HelpCommand)
cli.register(CliVersionCommand)

/**
 * napi-blood programmatic API, modeled on `@napi-rs/cli`.
 */
export class NapiCli {
  artifacts = collectArtifacts
  new = newProject
  build = buildProject
  createNpmDirs = createNpmDirs
  prePublish = prePublish
  rename = renameProject
  universalize = universalizeBinaries
  version = version
}

export function createBuildCommand(args: string[]): BuildCommand {
  return cli.process(['build', ...args]) as BuildCommand
}
export function createArtifactsCommand(args: string[]): ArtifactsCommand {
  return cli.process(['artifacts', ...args]) as ArtifactsCommand
}
export function createCreateNpmDirsCommand(
  args: string[],
): CreateNpmDirsCommand {
  return cli.process(['create-npm-dirs', ...args]) as CreateNpmDirsCommand
}
export function createPrePublishCommand(args: string[]): PrePublishCommand {
  return cli.process(['pre-publish', ...args]) as PrePublishCommand
}
export function createRenameCommand(args: string[]): RenameCommand {
  return cli.process(['rename', ...args]) as RenameCommand
}
export function createUniversalizeCommand(
  args: string[],
): UniversalizeCommand {
  return cli.process(['universalize', ...args]) as UniversalizeCommand
}
export function createVersionCommand(args: string[]): VersionCommand {
  return cli.process(['version', ...args]) as VersionCommand
}
export function createNewCommand(args: string[]): NewCommand {
  return cli.process(['new', ...args]) as NewCommand
}

export { parseTriple } from './utils/target.ts'
export { type WriteJsBindingOptions, writeJsBinding } from './api/build.ts'
export {
  type GenerateTypeDefOptions,
  generateTypeDef,
} from './utils/typegen.ts'
export { type FallbackBindingConfig, readNapiConfig } from './utils/config.ts'
export {
  WASI_ARTIFACT_METADATA_PREFIX,
  type WasiArtifactMetadata,
  parseWasiArtifactMetadata,
  readWasiArtifactMetadata,
  readWasiArtifactMetadataSync,
} from './utils/wasi-metadata.ts'
