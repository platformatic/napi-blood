# Artifacts and npm package layout

This reference describes the files produced by `build` and assembled by `artifacts`, `create-npm-dirs`, and `pre-publish`, and how the root package selects the correct platform artifact at runtime.

## Native artifact and root loader

For a native target built with `--platform`, `napi-blood build --output-dir <dir>` writes:

```text
<dir>/
├── <binaryName>.<platformArchABI>.node
├── index.js                 # unless --no-js (or --format esm changes syntax only)
├── index.d.ts               # unless --no-root-dts
└── ... (WASI/Emscripten loaders for WASM targets)
```

Without `--platform`, the artifact is named `<binaryName>.node` and no JS binding is generated. The artifact filename extension is `.wasm` for WASM targets (`platform === 'wasi' | 'emscripten' | 'wasm'`), otherwise `.node`.

### Generated JS binding

`writeJsBinding` runs only when `--platform` is set, `--no-js` is not set, and the package has at least one derived export or a WASI fallback. Default filename is `index.js`; `--js <name>` overrides it relative to `--output-dir`.

- `--format commonjs` (default) generates a CommonJS loader using `require`.
- `--format esm` (or `--esm`, or `--commonjs` for the opposite) generates an ES module loader that uses `createRequire` and re-exports each identifier. With no identifiers it emits a default export plus `__napiBindingTarget`.
- Both formats define `__napiBindingTarget`. The generated declaration for the root loader includes `export declare const __napiBindingTarget: 'native' | <wasiFlavor> ...` when the predicate decides a loader is present.

Loading order in the generated binding:

1. If `NAPI_RS_NATIVE_LIBRARY_PATH` is set, try to require that path. Its `__napiBindingTarget` is adopted when present; otherwise it reports `'native'`.
2. Unless WASI is forced (`NAPI_RS_FORCE_WASI=true` or `error`, or `NAPI_RS_WASI_FLAVOR` is set), try native resolution: local `<binaryName>.<platformArchABI>.node` candidates first, then installed platform packages `<packageName>-<platformArchABI>`.
3. If no native binding loaded (or WASI is forced), walk the WASI fallback chain: local `<binaryName>.<loaderSuffix>.cjs` files first, then installed `<packageName>-<platformArchABI>` packages.
4. A configured `fallbackBinding` can load an alternative module when native binding resolution did not produce a binding.
5. If nothing loads, the loader throws an error listing all collected load errors.

The `__napiBindingTarget` value is `'native'` for a native binary, or the selected WASI/Emscripten flavor string (for example `'wasm32-wasip1'` or `'wasm32-wasi'`) for a WASM loader. The identifier `__napiBindingTarget` is reserved: a napi export with that name causes a build error.

The loader also supports:

- `NAPI_RS_ENFORCE_VERSION_CHECK`: unless unset or `0`, verifies that an installed platform package's `package.json` version matches the root package version after stripping SemVer build metadata (`+...`).
- Package version fallback to `process.env.npm_new_version` when generating the binding (otherwise uses the root `package.json` version).

## Platform npm packages

`create-npm-dirs` creates `npm/<platformArchABI>/` for every target in `napi.targets`.

### Native package manifest

For `<packageName>: "my-addon"`, `<binaryName>: "my-addon"`, version `1.0.0`, target `x86_64-unknown-linux-gnu`:

```json
{
  "name": "my-addon-linux-x64-gnu",
  "version": "1.0.0",
  "cpu": ["x64"],
  "main": "my-addon.linux-x64-gnu.node",
  "files": ["my-addon.linux-x64-gnu.node"],
  "os": ["linux"],
  "libc": ["glibc"],
  "license": "MIT",
  "engines": { "node": ">= 12.22.0 ..." }
}
```

- `cpu` is `[target.arch]` for native targets and is omitted for universal targets.
- `os` is `[target.platform]` for native targets (omitted for WASM).
- `libc` is `["glibc"]` for `abi === 'gnu'`, `["musl"]` for `abi === 'musl'`.
- `main` and `files` point to `<binaryName>.<platformArchABI>.node`.
- Common metadata is copied from the root package (`description`, `keywords`, `author`, `authors`, `homepage`, `license`, `engines`, `repository`, `bugs`) plus `publishConfig.{registry,access}` when present.
- A `README.md` is written describing the platform binary.

### WASI package manifest

For `wasm32-wasip1` (`platformArchABI: wasm32-wasip1`) and threaded `wasm32-wasip1-threads` (`platformArchABI: wasm32-wasi`):

- `"type": "module"`.
- `main` is `<binaryName>.<loaderSuffix>.cjs` (`wasip1` or `wasi`).
- `types` is `<binaryName>.<loaderSuffix>.d.cts`.
- `browser` is `<binaryName>.<loaderSuffix>-browser.js`.
- `files` includes the `.wasm`, the CJS loader, `.d.cts` declaration, browser loader, and:
  - for threaded targets: `wasi-worker.mjs` and `wasi-worker-browser.mjs`;
  - for single-threaded targets: `<binaryName>.<loaderSuffix>-deferred.js`, `<binaryName>.<loaderSuffix>-deferred.d.ts`, and `<binaryName>.<platformArchABI>.wasm.d.ts`.
- `exports` for single-threaded WASI exposes `.` (types/browser/require/default), `./workerd`, `./wasm`, `./wasm.wasm`, and `./package.json`, with a `./workerd` deferred loader and a `.wasm` module type declaration.
- `dependencies`: `@napi-rs/wasm-runtime`, `@emnapi/core`, `@emnapi/runtime`, optionally `@napi-rs/async-runtime` when `wasm.asyncRuntime` is true, and optionally `buffer` when `wasm.browser.buffer` is true and the loader imports it directly.
- `cpu`: `wasiPackageCpu(targets, wasm)` — omitted when all configured targets are WASM or `wasm.cpu === false`; otherwise `["wasm32"]`.
- `engines.node`: root `engines.node` restricted to the WASI-supported range, or `^20.19.0 || ^22.13.0 || >=23.5.0` when none is declared.

Generated WASI loader filenames use the loader suffix (`<binaryName>.wasip1.cjs` / `<binaryName>.wasi.cjs`, matching `.d.cts`, `-browser.js`, `-deferred.js`, `-deferred.d.ts`). Threaded packages include `wasi-worker.mjs` and `wasi-worker-browser.mjs`; single-threaded packages include the deferred loader and `.wasm.d.ts`.

### Emscripten package manifest

For `wasm32-unknown-emscripten` (`platformArchABI: wasm32-emscripten`):

- `"type": "module"`.
- No `os`, `cpu`, or `libc` fields.
- Layout from `emscriptenPackageLayout(binaryName, 'wasm32-emscripten', supportsBrowser)`:
  - `.wasm`: `<binaryName>.wasm32-emscripten.wasm`, plus `.wasm.d.ts`.
  - glue: `<binaryName>.wasm32-emscripten.mjs`.
  - loader: `<binaryName>.emscripten.mjs`, declaration `<binaryName>.emscripten.d.mts`.
  - browser loader: `<binaryName>.emscripten-browser.js` when `napi.wasm.emscripten.environment` includes `web`, `webview`, or `worker`.
  - deferred loader: `<binaryName>.emscripten-deferred.js`, declaration `<binaryName>.emscripten-deferred.d.ts`.
- `main`/`types`/`browser` point to the loader/declaration/browser files; `files` contains the complete layout; `exports` exposes `.`, `./workerd`, `./wasm`, `./wasm.wasm`, and `./package.json` (browser condition included when supported).
- `dependencies`: `@emnapi/runtime`, optionally `@napi-rs/async-runtime`; no `@napi-rs/wasm-runtime` (that is WASI-specific).
- `engines.node`: restricted to the WASI-supported range.

## Root package optional dependencies

`pre-publish` rewrites the root `package.json` `optionalDependencies` so consumers install only the platform package matching their `os`/`cpu`/`libc`:

```json
{
  "optionalDependencies": {
    "my-addon-linux-x64-gnu": "1.0.0",
    "my-addon-darwin-arm64": "1.0.0"
  }
}
```

Rules:

- One entry `<packageName>-<platformArchABI>` per configured target at the root version.
- Emscripten targets are excluded.
- WASI targets are included unless `napi.wasm.optionalDependency === false`.
- Managed entries for the root package's target suffixes are removed/replaced; unrelated optional dependencies are preserved.
- If all targets are WASM, the root `engines.node` is restricted to the WASI-supported range.

## Artifacts workflow details

`napi-blood artifacts`:

- Scans `--output-dir` (default `./artifacts`) recursively for `.node` and `.wasm` files, excluding `node_modules` and the npm directory when it is inside the scanned output.
- Matches files by artifact identity `<binaryName>.<platformArchABI>.(node|wasm)`. Duplicate identities and artifacts for unconfigured targets are errors.
- Requires every configured target to be present; if missing, removes stale managed destinations for those targets and fails with the missing list.
- Copies each artifact to both package root and `npm/<platformArchABI>/`.
- Copies Emscripten loader sets and WASI loader sets, rewriting WASI browser worker imports to the published package specifier.
- Writes `browser.js` at the root for the preferred WASI target (single-threaded first, then threaded) re-exporting the package's platform package.
- Creates or updates a root entry when needed (`index.js`/`index.<flavor>.cjs`/`index.node` candidates based on `package.json` `main`, `publishConfig.main`, `exports`, and WASI loader metadata). If `main` cannot be resolved, it falls back to package-root `index.js`/`index.json`/`index.node` candidates.
- Cleans stale managed root entries and target files using WASI loader metadata (version 1 and version 2 formats, prefix `// napi-rs-artifact-metadata:`). Invalid metadata or paths escaping the package root fail the command.
- Protects regular files in `--output-dir` from being overwritten by stale cleanup when the output directory is inside the npm directory.

## Release validation in `pre-publish`

For each platform package, validation checks:

- The directory and `package.json` exist.
- Required binary/loader files exist for the target, including complete WASI/Emscripten sidecar sets.
- Manifest-referenced files (`main`, `types`, `browser`, `module`, `exports`) exist and are included by `npm pack --dry-run --json --ignore-scripts` (run through the `npm` executable).
- For WASM targets, static module imports in JS/CJS/MJS files match declared runtime dependencies: `@napi-rs/async-runtime` is required when imported and forbidden when not imported; `buffer` is required when the loader imports a direct buffer dependency and forbidden otherwise.
- For WASI packages, the manifest version and `cpu` metadata are checked/updated; the root manifest engine and optional dependency rules are applied as described above.

Validation runs before writes, so `pre-publish --dry-run` is safe and reports package problems without side effects.

## Related

- [Build prebuilt platform packages](../how-to/build-prebuilt-packages.md)
- [Publish platform packages](../how-to/publish-platform-packages.md)
- [Configuration reference](configuration.md)
- [Security model and validation](../explanation/security-model.md)
