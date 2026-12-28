# Environment variables

## CLI environment

| Variable | Read by | Effect |
| --- | --- | --- |
| `BLOOD_BIN` | `resolveBloodBinary` | Absolute or relative path to the Blood compiler executable. If set, it is used verbatim instead of searching `PATH` and `$HOME/.blood/bin/blood`. |
| `PATH` | `resolveBloodBinary` | Searches for `blood` (or `blood.exe` on Windows). If not found, checks `$HOME/.blood/bin/blood` (`.exe` on Windows), then falls back to the bare command name. |
| `DEBUG` | `debugFactory` | Enables `napi:*` debug logging when set to `*`, `napi`, `napi:*`, or `napi-blood` forms. Errors from `debug.error` are always printed. |
| `npm_config_registry` | `create-npm-dirs` | Registry base URL used when resolving `@napi-rs/wasm-runtime` and `@napi-rs/async-runtime` versions. Trailing slashes are normalized; falls back to `https://registry.npmjs.org/`. A localhost/127.0.0.1 registry that fails is reported as an error instead of falling back to built-in defaults. |
| `npm_new_version` | `build` | Used as the root package version embedded in the generated JS binding when set; otherwise the version from `package.json` is used. |
| `npm_config_user_agent` | `pre-publish` helper | Used by `sniffRewritingPublisherFromUserAgent()` to detect pnpm/yarn publishers (the exported compatibility helper; it does not rewrite exports in the current Blood pre-publish flow). |

`DEBUG` matching recognizes tokens such as `*`, `napi`, `napi:*`, or `napi-blood` in a comma/space-separated value. Namespace logs are prefixed with `napi:<namespace>`.

## Generated loader environment

These variables are read at runtime by the generated JS/WASI/Emscripten loaders:

| Variable | Effect |
| --- | --- |
| `NAPI_RS_NATIVE_LIBRARY_PATH` | Loads the specified module as the native binding override before normal resolution. The loaded module's `__napiBindingTarget` is adopted if present; otherwise the loader reports `'native'`. |
| `NAPI_RS_FORCE_WASI` | Tri-state WASI selector: unset/other values prefer native with WASI fallback; `true` prefers WASI but keeps native as a lazy fallback; `error` requires WASI without initializing a native fallback. Values such as `false` or `0` do not force WASI. |
| `NAPI_RS_WASI_FLAVOR` | Selects one exact generated WASI flavor (for example `wasm32-wasip1` or `wasm32-wasi`), implies strict WASI loading, and never crosses into another flavor or falls back to native. Unknown flavors throw `Unsupported WASI flavor ...`. |
| `NAPI_RS_ENFORCE_VERSION_CHECK` | Unless unset or `0`, verifies installed platform package versions match the loader's expected root version after stripping build metadata. On mismatch throws `Native binding package version mismatch` or `WASI binding package version mismatch`. |
| `NAPI_RS_ASYNC_WORK_POOL_SIZE` | Threaded WASI async work pool size; checked before `UV_THREADPOOL_SIZE`. Must be > 0 to take effect; default is 4. |
| `UV_THREADPOOL_SIZE` | Fallback for the threaded WASI async work pool size when `NAPI_RS_ASYNC_WORK_POOL_SIZE` is unset or not > 0. |

## Related

- [CLI reference](cli.md)
- [Configuration reference](configuration.md)
- [Artifacts and npm package layout](artifacts-and-packages.md)
- [Configure WASI and Emscripten targets](../how-to/configure-wasi-and-emscripten.md)
