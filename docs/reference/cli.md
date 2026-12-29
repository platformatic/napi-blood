# CLI reference

The `napi-blood` executable exposes the following commands. It is implemented with Clipanion, uses Node's native TypeScript type stripping, and prints help with `--help` or `-h`. The version is printed by `napi-blood --version` or `-v`.

Most path options are resolved relative to `--cwd` (default: `process.cwd()`).

## Global options

| Option | Description |
| --- | --- |
| `-h`, `--help` | Print the usage summary for all commands. |
| `-v`, `--version` | Print the CLI version (`0.1.0`). |

## `napi-blood new`

Create a new Blood Node-API project with a pre-configured workspace, runtime crate, loader, type declarations, and optional GitHub Actions workflow.

```sh
napi-blood new <path> [options]
```

The command runs interactively by default. Pass `--no-interactive` to use the supplied option values and defaults without prompting.

### Arguments and options

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `<path>` | string | — | Target directory. Required in non-interactive mode; prompted for interactively. Must not exist as a non-empty directory. |
| `--name`, `-n` | string | basename of `<path>` | npm package name written to `package.json`. |
| `--min-node-api`, `-v` | integer | `4` | Minimum Node-API version; must be one of 1–10. Used for `node_api_module_get_api_version_v1` and `engines.node`. |
| `--license`, `-l` | string | `MIT` | `license` field in `package.json`. |
| `--targets`, `-t` | string[] | `[]` | Target triple(s) for the project; may be repeated. |
| `--enable-default-targets` | boolean | `true` | When `--targets` is empty, use the four default targets (`x86_64-apple-darwin`, `aarch64-apple-darwin`, `x86_64-pc-windows-msvc`, `x86_64-unknown-linux-gnu`). |
| `--enable-all-targets` | boolean | `false` | When `--targets` is empty, use all `new`-supported targets (all available targets except `wasm32-unknown-emscripten`). Overrides default targets. |
| `--enable-type-def` | boolean | `true` | Emit `index.d.ts` and include it in `package.json` `files`/`types`. |
| `--enable-github-actions` | boolean | `true` | Write `.github/workflows/CI.yml`. |
| `--dry-run` | boolean | `false` | Validate and report the target directory without writing files. |
| `--interactive`, `-i` | boolean | `true` | Prompt for project path, package name, Node-API version, targets, license, type definitions, and GitHub Actions. Negate with `--no-interactive`. |
| `--package-manager` | string | `yarn` | Accepted for napi-rs compatibility; the Blood scaffold does not generate package-manager-specific files. |
| `--test-framework` | string | `ava` | Accepted for napi-rs compatibility; the scaffold always writes an `ava` test script and devDependency. |

### Generated files

`new` writes `package.json`, `package.blood`, `workspace.blood`, `src/lib.blood`, `src/napi_generated.blood`, `napi/` (copied from this repository), `index.js`, `index.d.ts` (when enabled), `browser.js` for WASI targets, `README.md`, `.gitignore`, `.gitattributes`, and optionally `.github/workflows/CI.yml`.

Requirements and validation:

- Git must be available on `PATH`.
- `--min-node-api` must be an integer in `SUPPORTED_NAPI_VERSIONS` (`1`–`10`).
- At least one target must be selected.
- Targets that resolve to the same `platformArchABI` are rejected.
- The path must not be an existing file or a non-empty directory.

## `napi-blood build`

Compile the Blood package into a native `.node` or `.wasm` artifact, generate the JS binding and TypeScript declarations, and (for WASM targets) generate loaders and worker files.

Before compiling, `build` rewrites `napi_generated.blood` in the package's source directory with the registration of every derived export, unless the addon defines `napi_register_module_v1` itself. See [Registering exports](blood-manifest.md#registering-exports). `--verbose` prints whether the file was written, unchanged or skipped.

```sh
napi-blood build [options]
```

### Path and target options

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `--target`, `-t` | string | host target | Target triple passed to Blood after normalization. Must be supported by Blood's cdylib backend. |
| `--cwd` | string | `process.cwd()` | Working directory all paths are relative to. |
| `--manifest-path` | string | resolved from `cwd` | Path to the Blood manifest or a directory containing `package.blood`. Despite the napi-rs-compatible name, this is the Blood manifest, not `Cargo.toml`. |
| `--package`, `-p` | string | — | Blood package name or manifest path to build. |
| `--config-path`, `-c` | string | — | Path to a separate JSON `napi` config file. |
| `--package-json-path` | string | `package.json` | Path to the root `package.json`. |
| `--target-dir` | string | `--output-dir` | Staging directory for the compiler's temporary output before it is moved to `--output-dir`. |
| `--output-dir`, `-o` | string | project root | Directory for the built artifact, generated binding, declarations, and WASM loaders. |

### Build and output options

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `--release`, `-r` | boolean | `false` | Build with `--release`. |
| `--profile` | string | — | Blood profile: `release`, `dev`, or `debug`. Overrides `--release`; other values fail. |
| `--platform` | boolean | `false` | Include `.<platformArchABI>` in the artifact filename (for example `my-addon.linux-x64-gnu.node`). Also required for the generated root JS binding. |
| `--format` | `esm` \| `commonjs` | `commonjs` | Format of the generated JS binding file. |
| `--esm` | boolean | `false` | Alias for `--format esm`. Cannot be combined with `--commonjs`. |
| `--commonjs` | boolean | `false` | Alias for `--format commonjs`. Cannot be combined with `--esm`. |
| `--js`, `--js-binding` | string | `index.js` | Path/filename of the generated JS binding, relative to `--output-dir`. Effective only with `--platform`. |
| `--no-js` | boolean | `false` | Do not generate the JS binding. Effective only with `--platform`. |
| `--js-package-name` | string | root package name | Package name used inside the generated JS binding. |
| `--dts` | string | `index.d.ts` | Path/filename of the root type definition file, relative to `--output-dir`. |
| `--no-root-dts` | boolean | `false` | Skip writing the root declaration file while still generating WASM target declarations. |
| `--dts-header` | string | generated header | Custom header text for generated declarations. |
| `--no-dts-header` | boolean | `false` | Omit the header from generated declarations. |
| `--dts-cache`, `--no-dts-cache` | boolean | cache enabled | Accepted for compatibility; negate with `--no-dts-cache`. The current implementation does not cache declarations. |
| `--binary-only` | boolean | `false` | Emit only compiled binary artifacts (`.node`, `.wasm`); skip JS binding, declarations, and WASM loader generation. |
| `--strip`, `-s` | boolean | `false` | Strip symbols from native `.node` artifacts. |
| `--const-enum` | boolean | config value | Accepted and forwarded to declaration generation for napi-rs compatibility. |
| `--runtime-string-enum` | boolean | config value | Accepted and forwarded to declaration generation for napi-rs compatibility. |
| `--verbose`, `-v` | boolean | `false` | Print the Blood command and forward compiler stdout. |
| `--pipe` | string | — | Command run once per generated output file, with the output path appended. |
| `--watch`, `-w` | boolean | `false` | Accepted; the current Blood implementation treats this as a single build. |
| `--ohos-sign` | boolean | `true` | Accepted for napi-rs compatibility; signing is not implemented by the Blood build backend. |

### Supported and rejected compatibility options

| Option | Behaviour |
| --- | --- |
| `--cross-compile`, `-x` | Validated against the other cross flags, but Blood compiles with the requested `--target` directly. |
| `--use-cross` | Validated against cross-flag combinations; not used to invoke Cargo or Docker. |
| `--use-napi-cross` | Validated against cross-flag combinations. Rejected for targets other than `x86_64-unknown-linux-gnu`, `aarch64-unknown-linux-gnu`, `x86_64-apple-darwin`, and `aarch64-apple-darwin`. |
| `--features`, `-F` | Rejected: `Cargo feature flags are not supported by Blood packages`. |
| `--all-features` | Rejected with the same Cargo feature error. |
| `--no-default-features` | Rejected with the same Cargo feature error. |
| `--bin` | Rejected: `` `--bin` is not supported by Blood packages ``. |
| Extra trailing arguments (`Option.Rest`) | Accepted but ignored (napi-rs Cargo passthrough compatibility). |

Mutually exclusive options: `--cross-compile`, `--use-cross`, and `--use-napi-cross` cannot be combined; `--watch` cannot be combined with `--use-cross` or `--cross-compile`; `--esm` and `--commonjs` cannot be combined.

Blood backend limitations: universal triples cannot be built directly (use `universalize`); targets Blood cannot emit as a cdylib (for example musl targets and Apple mobile targets) fail with `Target <triple> does not support --emit cdylib in Blood`. `--target` is normalized through targeted aliases and passed to `blood build` with `--emit cdylib`.

### Outputs

The command returns a `BuildResult` containing `outputs` (`{ kind, path }` for the artifact and generated files), `target`, `artifactPath`, `exports` (the derived export identifiers), and `dts`. The CLI wrapper pipes outputs when `--pipe` is set.

## `napi-blood artifacts`

Copy built artifacts into the package root and the per-platform npm package directories, and create or update the root loader entry. Intended for use after CI downloads all target artifacts into one directory.

```sh
napi-blood artifacts [options]
```

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `--cwd` | string | `process.cwd()` | Working directory. |
| `--config-path`, `-c` | string | — | Path to a separate JSON `napi` config file. |
| `--package-json-path` | string | `package.json` | Root package manifest. |
| `--output-dir`, `-o`, `-d` | string | `./artifacts` | Directory containing the built per-target artifacts. |
| `--npm-dir` | string | `npm` | Directory containing platform package directories. |
| `--build-output-dir` | string | — | Directory containing WASI loader sidecar files when they are not next to the artifacts. Only needed for WASI targets. |

Behaviour:

- Finds every configured target artifact `<binaryName>.<platformArchABI>.node` (or `.wasm` for WASM targets).
- Rejects artifacts for unconfigured targets and duplicate artifact identities.
- Fails when a configured target's artifact is missing, after removing stale managed destinations for that target.
- Copies each artifact to both the package root and `npm/<platformArchABI>/`.
- For Emscripten, copies the complete loader file set (`requiredEmscriptenFiles`) to both locations.
- For WASI, copies the required loader files to the platform package, rewrites the browser worker import to the published package specifier, and writes/updates `browser.js`.
- Reconciles the root entry (`index.js`/`index.<flavor>.cjs` or the package `main`/`exports` target) using metadata embedded in WASI loader files. If the configured `main` cannot be resolved, it falls back to the package-root `index.js`/`index.json`/`index.node` candidate.
- Cleans up previously managed root and target files that are no longer produced, while protecting source artifacts in `--output-dir`.
- Fails if a WASI loader contains an unsupported artifact metadata header or escapes the package root.

## `napi-blood create-npm-dirs`

Create or refresh the platform npm package manifests and README files for every configured target.

```sh
napi-blood create-npm-dirs [options]
```

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `--cwd` | string | `process.cwd()` | Working directory. |
| `--config-path`, `-c` | string | — | Path to a separate JSON `napi` config file. |
| `--package-json-path` | string | `package.json` | Root package manifest. |
| `--npm-dir` | string | `npm` | Root directory for platform packages. |
| `--dry-run` | boolean | `false` | Compute manifests without writing files. |

Behaviour:

- Writes `npm/<platformArchABI>/package.json` and `README.md` for each configured target.
- Package name is `<packageName>-<platformArchABI>`; version, description, keywords, author(s), homepage, license, engines, repository, bugs, and `publishConfig.{registry,access}` are copied from the root manifest where present.
- Native packages get `os: [platform]`, `cpu: [arch]` (except universal), and `libc` for Linux GNU/musl targets.
- WASI/Emscripten packages get `"type": "module"`, generated loader `main`/`types`/`browser`/`exports`, engine restrictions, and runtime dependencies (`@emnapi/runtime`; WASI adds `@napi-rs/wasm-runtime` and `@emnapi/core`; optional async runtime and `buffer` dependencies).
- Resolves local `emnapi`, `@napi-rs/wasm-runtime`, and `@napi-rs/async-runtime` versions from the project or CLI dependencies before querying the npm registry or falling back to built-in defaults. `npm_config_registry` controls registry resolution.
- Removes stale managed WASI package directories when a WASI target is removed from the configuration, but only when the directory matches the managed package shape.

## `napi-blood pre-publish`

Validate release packages, synchronise manifest versions and root optional dependencies, and by default publish the per-platform packages.

```sh
napi-blood pre-publish [options]
# alias: napi-blood prepublish
```

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `--cwd` | string | `process.cwd()` | Working directory. |
| `--config-path`, `-c` | string | — | Path to a separate JSON `napi` config file. |
| `--package-json-path` | string | `package.json` | Root package manifest. |
| `--npm-dir`, `-p` | string | `npm` | Directory containing platform packages. |
| `--skip-optional-publish` | boolean | `false` | Validate and update manifests but do not run `npm publish` for platform packages. |
| `--dry-run` | boolean | `false` | Validate only; do not write manifests or publish. |
| `--root-publisher` | `npm` \| `pnpm` \| `yarn` \| `yarn-classic` | config `napi.rootPublisher` | Accepted and validated for napi-rs compatibility. |
| `--tag-style`, `--tagstyle`, `-t` | `npm` \| `lerna` | `lerna` | Accepted for napi-rs compatibility; no tag is created. |
| `--gh-release` | boolean | `true` | Accepted for napi-rs compatibility; no GitHub release is created. |
| `--gh-release-name` | string | — | Accepted for napi-rs compatibility. |
| `--gh-release-id` | string | — | Accepted for napi-rs compatibility. |

Behaviour:

- Validates each configured platform package before making changes: required artifact and loader files exist, manifests reference existing files, `npm pack --dry-run --json --ignore-scripts` includes every referenced file, and WASM runtime dependency declarations match the loader imports.
- Updates each platform package's `version` to the root `package.json` version.
- Updates WASI package `cpu` metadata (removed for Emscripten; `wasiPackageCpu(...)` for WASI).
- Rewrites the root `package.json` `optionalDependencies` with `<rootPackage>-<platformArchABI>: <rootVersion>` for each target except Emscripten, and except WASI when `napi.wasm.optionalDependency === false`. Existing managed optional dependency entries are replaced; unrelated entries are preserved.
- When all configured targets are WASM targets, restricts the root `engines.node` to the WASI-supported range (`^20.19.0 || ^22.13.0 || >=23.5.0`).
- Unless `--skip-optional-publish` is set, runs `npm publish` in each platform package directory using `napi.npmClient` (default `npm`). A "previously published versions" failure is treated as a successful skip for that package.
- Does not publish the root package itself; publish it separately with `npm publish`.

## `napi-blood rename`

Rename the root package, binary prefix, platform package prefix, and managed files/references.

```sh
napi-blood rename [options]
```

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `--cwd` | string | `process.cwd()` | Working directory. |
| `--config-path`, `-c` | string | — | Path to a separate JSON `napi` config file. |
| `--package-json-path` | string | `package.json` | Root package manifest. |
| `--npm-dir` | string | `npm` | Platform package directory. |
| `--name`, `-n` | string | — | New root npm package name (`package.json` `name`). Strictly validated. |
| `--binary-name`, `-b` | string | — | New binary name (`napi.binaryName`/config `binaryName`). Must be a safe filename stem. |
| `--package-name` | string | — | New platform package prefix (`napi.packageName`/config `packageName`). Strictly validated including target suffixes. |
| `--manifest-path` | string | `Cargo.toml` | Additional manifest to rewrite; `package.blood` is also checked. JSON manifests rewrite `name`; TOML manifests rewrite `name = "..."`. |
| `--repository` | string | — | New repository URL in `package.json`. |
| `--description` | string | — | New `description` in `package.json`. |

The command rewrites only the properties supplied; it does not require all rename options at once. See [Rename a project](../how-to/rename-a-project.md) for the workflow.

## `napi-blood universalize`

Combine architecture-specific macOS binaries into a universal binary.

```sh
napi-blood universalize [options]
```

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `--cwd` | string | `process.cwd()` | Working directory. |
| `--config-path`, `-c` | string | — | Path to a separate JSON `napi` config file. |
| `--package-json-path` | string | `package.json` | Root package manifest. |
| `--output-dir`, `-o` | string | `./` | Directory containing the input binaries and receiving the universal output. |

Behaviour and errors:

- Requires a configured target with `arch: 'universal'` for the current platform (`universal-apple-darwin` on macOS). Otherwise fails with `'universal' arch for platform '<platform>' not found in config!`.
- Only `darwin` is supported; other platforms fail with `'universal' arch for platform '<platform>' not supported.`
- Reads `<binaryName>.darwin-x64.node` and `<binaryName>.darwin-arm64.node` from `--output-dir` and combines them with `lipo -create` into `<binaryName>.darwin-universal.node`.
- Fails if any input file is missing or if `lipo` exits non-zero or is terminated by a signal.

## `napi-blood version`

Synchronise each platform package's `version` with the root `package.json` version.

```sh
napi-blood version [options]
```

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `--cwd` | string | `process.cwd()` | Working directory. |
| `--config-path`, `-c` | string | — | Path to a separate JSON `napi` config file. |
| `--package-json-path` | string | `package.json` | Root package manifest. |
| `--npm-dir` | string | `npm` | Platform package directory. |

For each configured target, updates `version` in `npm/<platformArchABI>/package.json`. Missing or invalid target manifests cause the underlying file/JSON read to fail.

## Related

- [Configuration reference](configuration.md)
- [Artifacts and npm package layout](artifacts-and-packages.md)
- [Programmatic API](programmatic-api.md)
