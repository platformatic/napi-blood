# Configure WASI and Emscripten targets

This guide shows how to add WebAssembly targets to a `napi-blood` project and package their generated loaders. It assumes you are familiar with [building prebuilt platform packages](build-prebuilt-packages.md).

## 1. Choose and declare a WASM target

Add one of these targets to `napi.targets` in `package.json`:

| Target triple | Artifact/package suffix | Loader suffix | Runtime flavour |
| --- | --- | --- | --- |
| `wasm32-wasip1` (aliases `wasm32-wasi`, `wasi`, `wasip1`) | `wasm32-wasip1` | `wasip1` | single-threaded WASI |
| `wasm32-wasip1-threads` (alias `wasm32-wasi-preview1-threads`) | `wasm32-wasi` | `wasi` | threaded WASI |
| `wasm32-unknown-emscripten` | `wasm32-emscripten` | `emscripten` | Emscripten (Node.js, web, worker) |

For example:

```json
{
  "napi": {
    "binaryName": "my-addon",
    "targets": ["x86_64-unknown-linux-gnu", "wasm32-wasip1"],
    "wasm": {
      "browser": { "fs": true, "buffer": true },
      "emscripten": { "environment": "node,web" }
    }
  }
}
```

All `napi.wasm` fields are optional; the defaults are designed for Node.js. See the [configuration reference](../reference/configuration.md#napiwasm) for every accepted option.

## 2. Build the WASM target

Build with `--platform` and the chosen target:

```sh
napi-blood build --platform --release --target wasm32-wasip1 --output-dir artifacts
```

For a WASI build, Blood emits `<binaryName>.wasm32-wasip1.wasm`, and the CLI generates the supporting loader files alongside it:

```text
artifacts/
├── my-addon.wasm32-wasip1.wasm
├── my-addon.wasip1.cjs
├── my-addon.wasip1.d.cts
├── my-addon.wasip1-browser.js
├── my-addon.wasip1-deferred.js
├── my-addon.wasip1-deferred.d.ts
└── my-addon.wasm32-wasip1.wasm.d.ts
```

For the threaded target (`wasm32-wasip1-threads`), the two worker files `wasi-worker.mjs` and `wasi-worker-browser.mjs` replace the deferred loader files.

For Emscripten, the build emits a `.wasm` file plus the Node/browser loader files and `.d.ts` declarations for the configured environment. When `napi.wasm.emscripten.environment` includes `web`, `webview`, or `worker`, the browser root facade is emitted as well.

Do not use `--binary-only` when you need the WASI/Emscripten loader files, because it suppresses loader generation.

## 3. Keep the sidecar files together

The CLI's `artifacts` command needs both the `.wasm` binary and the generated loader sidecars:

- For WASI, the default location is the directory containing the `.wasm` artifact (`./artifacts` when the build used `--output-dir artifacts`).
- If your build wrote loaders to a different directory, pass `--build-output-dir <dir>` to `artifacts`.
- For Emscripten, the loader files are found next to the `.wasm` artifact.

Create the platform package directories and copy the artifacts:

```sh
napi-blood create-npm-dirs
napi-blood artifacts --output-dir ./artifacts
```

`artifacts` copies the WASI files into `npm/<platformArchABI>/`, writes a root `browser.js` facet for the browser-compatible WASI target, and rewrites the browser worker's URL to import `wasi-worker-browser.mjs` from the published platform package. For Emscripten it copies the complete loader file set to both the root and platform directories.

## 4. Publish-time dependency and engine checks

WASI and Emscripten platform manifests are generated with:

- `"type": "module"`,
- the loader as `main`, `types`, and `browser` entries as appropriate,
- dependencies on `@emnapi/runtime` (for Emscripten) and, for WASI, `@napi-rs/wasm-runtime` plus `@emnapi/core`,
- `@napi-rs/async-runtime` when `napi.wasm.asyncRuntime` is enabled,
- `buffer` when `napi.wasm.browser.buffer` is true and the generated loaders import it directly,
- a Node.js `engines.node` floor intersecting with the WASI-supported range `^20.19.0 || ^22.13.0 || >=23.5.0`.

`pre-publish` validates that the manifest's declared runtime dependencies match what the generated loaders actually import, and fails if files referenced by the manifest are omitted by `npm pack`.

If all configured targets are WASM targets, the root package's `engines.node` is restricted to the WASI-supported range. If a WASI package's engine range does not intersect that range, `pre-publish` or `create-npm-dirs` fails with an error explaining how to broaden `engines.node` or remove the WASI targets.

## 5. Test the WASM build locally

Load the single-threaded WASI package from Node.js:

```sh
node -e "const addon = require('./npm/wasm32-wasip1'); console.log(addon.add(20, 22))"
```

The scaffolded CI workflow (when WASI targets are configured) runs the test suite with `NAPI_RS_FORCE_WASI: 'true'` so the generated binding selects the WASI fallback.

## Related

- [Configuration reference: `napi.wasm`](../reference/configuration.md#napiwasm)
- [Artifacts and npm package layout](../reference/artifacts-and-packages.md#wasi-package-manifest)
- [Supported targets](../reference/targets.md)
- [How prebuilt binary distribution works](../explanation/prebuilt-distribution.md)
