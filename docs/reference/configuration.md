# Configuration reference

`napi-blood` reads project configuration from `package.json`. The `napi` object may instead be placed in a separate JSON file and selected with `--config-path` / `-c` (or passed as the `configPath` programmatic option). If both are present, the separate file takes precedence and a warning is printed.

```json
{
  "name": "my-addon",
  "version": "1.0.0",
  "napi": {
    "binaryName": "my-addon",
    "packageName": "my-addon",
    "targets": ["x86_64-unknown-linux-gnu"],
    "npmClient": "npm"
  }
}
```

The root `package.json` fields `name` and `version` are required; `version` is propagated to platform packages by `pre-publish` and `version`. Other standard package fields are copied into platform package manifests where applicable: `description`, `keywords`, `author`, `authors`, `homepage`, `license`, `engines`, `repository`, `bugs`, and `publishConfig` (`registry`, `access`).

## `napi` configuration fields

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `binaryName` | string | `index` | Stem used for built artifacts (`<binaryName>.<platformArchABI>.node`), generated WASI files, and root loader lookup. Must be a single safe path segment. |
| `packageName` | string | root `package.json` `name` | Prefix for platform npm packages (`<packageName>-<platformArchABI>`) and optional dependency keys. |
| `targets` | string[] | `[]` | Target triples to build/package. Duplicate targets or targets that map to the same `platformArchABI` are rejected. |
| `npmClient` | string | `npm` | Executable used by `pre-publish` to publish platform packages. |
| `rootPublisher` | `npm` \| `pnpm` \| `yarn` \| `yarn-classic` | — | Accepted and validated for napi-rs compatibility; not used to rewrite root exports. |
| `constEnum` | boolean | `false` | Forwarded to declaration generation for napi-rs compatibility. |
| `runtimeStringEnum` | boolean | `false` | Forwarded to declaration generation for napi-rs compatibility. |
| `dtsHeader` | string | auto-generated header | Inline header text for generated type declarations. |
| `dtsHeaderFile` | string | — | Path (relative to `cwd`) to a file whose contents are used as the declaration header. Takes precedence over `dtsHeader` and `--dts-header`. |
| `fallbackBinding` | string \| object | — | Optional module specifier loaded by the generated binding when the native binding is unavailable. String form is `{ specifier }`; object form is `{ specifier: string, processVersion?: string }`. With `processVersion`, the fallback is loaded only when `process.versions[processVersion]` exists. |
| `name` | string | — | **Deprecated** alias for `binaryName` (prints a warning). |
| `package.name` | string | — | **Deprecated** alias for `packageName`. |
| `triples.defaults` / `triples.additional` | boolean / string[] | — | **Deprecated** alias for `targets` (prints a warning). |

`targets` may also use Blood-style aliases; triples are normalized with `normalizeTargetTriple` before parsing. `.json` target paths and suffix-style triples are normalized by `cargoTargetTriple` (for compatibility with napi-rs target lists).

## `napi.wasm`

All fields are optional and apply to WASI and Emscripten builds.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `initialMemory` | number | — | Parsed for napi-rs compatibility; the current Blood loader template uses its built-in initial memory value. |
| `threadlessInitialMemory` | number | — | Parsed for napi-rs compatibility; not currently applied by the Blood template. |
| `maximumMemory` | number | — | Parsed for napi-rs compatibility; not currently applied by the Blood template. |
| `stackSizeBytes` | number | — | Parsed for napi-rs compatibility; not currently applied by the Blood template. |
| `optionalDependency` | boolean | `true` | When `false`, `pre-publish` omits WASI platform packages from the root `optionalDependencies` (Emscripten packages are always omitted). |
| `cpu` | boolean | — | Controls `cpu` metadata on WASI package manifests. Default: omitted when all configured targets are WASM, otherwise `["wasm32"]`. Set `false` to omit it explicitly. |
| `asyncRuntime` | boolean | `false` | Enables async-runtime integration in generated WASI/Emscripten loaders and adds `@napi-rs/async-runtime` to WASM platform package dependencies when a version resolves. |

### `napi.wasm.browser`

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `fs` | boolean | `false` | Enables filesystem proxy support in generated WASI browser loaders and workers. |
| `asyncInit` | boolean | `false` | Uses asynchronous initialization in WASI browser loaders. |
| `buffer` | boolean | `false` | Uses direct `buffer` imports; adds the `buffer` dependency to generated WASI packages when the loader imports it directly. |
| `errorEvent` | boolean | `false` | Adds browser error-event handling to WASI browser loaders/workers. |

### `napi.wasm.emscripten`

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `environment` | string | `node` | Comma-separated target environments. Browser loaders and the root `browser.js` facade are emitted when any entry is `web`, `webview`, or `worker`. `node` alone produces Node-only loaders. |
| `stackSizeBytes` | number | — | Accepted for napi-rs compatibility. |
| `nodeRawFs` | boolean | — | Accepted for napi-rs compatibility. |
| `nodeRawSockets` | boolean | — | Accepted for napi-rs compatibility. |
| `nodeHostEnv` | boolean | — | Accepted for napi-rs compatibility. |
| `jspi` | boolean | — | Accepted for napi-rs compatibility. |
| `exnref` | boolean | — | Accepted for napi-rs compatibility. |
| `tokioHostedEventLoop` | boolean | — | Accepted for napi-rs compatibility. |

## Validation and defaults

- `fallbackBinding` strings and `specifier` fields must be non-empty after trimming; `processVersion` must be a non-empty string when supplied. Invalid shapes throw descriptive errors during config loading.
- If `napi.targets` is empty, `build` still builds the host target selected by the system or `--target`; `create-npm-dirs`, `artifacts`, `pre-publish`, `rename`, and `version` process zero targets. Use `new` or set `targets` for packaging workflows.
- `engines.node` is derived from `minNodeApiVersion` during `new` using the Node-API version matrix in `src/utils/version.ts` (for example `minNodeApiVersion: 8` produces `>= 12.22.0 < 13 || >= 14.17.0 < 15 || >= 15.12.0 < 16 || >= 16.0.0`).
- WASI package engine ranges are intersected with the WASI-supported Node range `^20.19.0 || ^22.13.0 || >=23.5.0`; an empty intersection fails.

## Related

- [CLI reference](cli.md)
- [Targets reference](targets.md)
- [Artifacts and npm package layout](artifacts-and-packages.md)
