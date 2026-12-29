# Programmatic API

The CLI is exposed as an importable module from `src/index.ts`. From this repository, import the `.ts` entry directly; Node.js 22.13+/23.5+ strips the types. When installed as a package, import from `napi-blood`, which resolves to the compiled `dist/index.js`.

```ts
import { NapiCli } from './src/index.ts'

const cli = new NapiCli()
await cli.build({
  cwd: process.cwd(),
  platform: true,
  release: true,
  target: 'x86_64-unknown-linux-gnu',
})
```

## `NapiCli`

`NapiCli` exposes the API functions as instance properties; methods accept the same option objects as the corresponding CLI commands:

| Property | Underlying function | Purpose |
| --- | --- | --- |
| `artifacts` | `collectArtifacts` | Copy artifacts into root and platform packages. |
| `new` | `newProject` | Scaffold a new Blood addon project. |
| `build` | `buildProject` | Build the Blood package and generate bindings/declarations. |
| `createNpmDirs` | `createNpmDirs` | Generate platform package manifests and READMEs. |
| `prePublish` | `prePublish` | Validate, update, and optionally publish platform packages. |
| `rename` | `renameProject` | Rename package/binary/platform prefixes and managed files. |
| `universalize` | `universalizeBinaries` | Combine macOS thin binaries with `lipo`. |
| `version` | `version` | Sync platform package versions with the root version. |

All methods are async except where noted by the underlying implementation. Options are plain objects using camelCase names corresponding to CLI flags:

```ts
await cli.createNpmDirs({ cwd: '/path/to/project', npmDir: 'npm', dryRun: false })
await cli.artifacts({ cwd: '/path/to/project', outputDir: 'artifacts', npmDir: 'npm' })
await cli.prePublish({ cwd: '/path/to/project', dryRun: true })
await cli.version({ cwd: '/path/to/project' })
await cli.rename({ cwd: '/path/to/project', name: '@acme/addon', binaryName: 'addon' })
await cli.universalize({ cwd: '/path/to/project', outputDir: 'artifacts' })
```

`newProject` accepts `RawNewOptions` (including `path`, `name`, `minNodeApiVersion`, `targets`, `license`, `enableTypeDef`, `enableGithubActions`, `dryRun`, and compatibility fields). `buildProject` returns a result object with `{ outputs, target, artifactPath, exports, dts }` plus a `task` promise (already resolved as a promise) and an `abort()` no-op for napi-rs compatibility.

## Command factories

The module also exports Clipanion command instances and factories:

| Export | Description |
| --- | --- |
| `cli` | A configured `Cli` instance with all commands registered (`new`, `build`, `artifacts`, `create-npm-dirs`, `pre-publish`, `rename`, `universalize`, `version`, help, version). |
| `createBuildCommand(args)` | Parse `args` as the `build` command and return the command instance. |
| `createArtifactsCommand(args)` | Parse `args` as `artifacts`. |
| `createCreateNpmDirsCommand(args)` | Parse `args` as `create-npm-dirs`. |
| `createPrePublishCommand(args)` | Parse `args` as `pre-publish`. |
| `createRenameCommand(args)` | Parse `args` as `rename`. |
| `createUniversalizeCommand(args)` | Parse `args` as `universalize`. |
| `createVersionCommand(args)` | Parse `args` as `version`. |
| `createNewCommand(args)` | Parse `args` as `new`. |

## Utility exports

| Export | Source | Description |
| --- | --- | --- |
| `parseTriple(rawTriple)` | `src/utils/target.ts` | Parse a target triple into `{ triple, platformArchABI, platform, arch, abi }`. |
| `writeJsBinding(options)` | `src/api/build.ts` | Write a CommonJS or ESM binding loader; returns `{ kind: 'js', path }` or `undefined` when skipped. |
| `generateTypeDef(options)` | `src/utils/typegen.ts` | Generate a `.d.ts` string from Blood exports (`{ exports, declaredExports, dts, dtsWithTypeImports, header }`). |
| `readNapiConfig(packageJsonPath, configPath?)` | `src/utils/config.ts` | Read and validate root package and `napi` configuration. |
| `WASI_ARTIFACT_METADATA_PREFIX` | `src/utils/wasi-metadata.ts` | Header prefix `// napi-rs-artifact-metadata:`. |
| `parseWasiArtifactMetadata(content, source?)` | `src/utils/wasi-metadata.ts` | Parse loader metadata (versions 1/2) or return `undefined`. |
| `readWasiArtifactMetadata(filePath)` | `src/utils/wasi-metadata.ts` | Async read and parse loader metadata; throws on unsupported/invalid metadata. |
| `readWasiArtifactMetadataSync(filePath)` | `src/utils/wasi-metadata.ts` | Synchronous variant. |

Additional helpers and types are available from `src/utils/index.ts` and individual API modules (for example `collectArtifacts`, `createBuildCommand` internals, `validateCrossCompileFlags`, `resolveRootOptionalDependencies`, target tables, and Node engine helpers).

## `src/utils/index.ts` exports

The utils barrel re-exports:

- `./config.ts` — configuration types, `readNapiConfig`, `normalizeFallbackBinding`, `SupportedPackageManagers`, `SupportedTestFrameworks`, `RootPublishers`, option defaults.
- `./log.ts` — `debugFactory`, `CLI_VERSION`.
- `./misc.ts` — file helpers, `serializeJson`, `updatePackageJson`, `readNpmPackFiles`, snapshot/fs-transaction helpers.
- `./serialize.ts` — `serializeYaml` re-export.
- `./target.ts` — target tables, parsing, aliases, loader suffix, package layout, cdylib validation.
- `./version.ts` — Node-API version constants, `napiEngineRequirement`, `restrictWasiNodeEngine`, `stripSemverBuildMetadata`.
- `./wasi-metadata.ts` — metadata constants, types, and parsers.
- `./blood.ts` — Blood manifest/source parsing, type mapping, export collection, `resolveBloodBinary`, `sanitizeBloodPackageName`.
- `./typegen.ts` — `generateTypeDef`, `renderDts`, default header, WASM module declaration.

## Related

- [CLI reference](cli.md)
- [Configuration reference](configuration.md)
- [Contributing guide](../how-to/contribute.md)
