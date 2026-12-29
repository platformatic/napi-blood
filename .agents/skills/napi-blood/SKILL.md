---
name: napi-blood
description: "Build, package, and publish Blood Node-API addons, or work on the napi-blood CLI. Use when a task mentions napi-blood, a package.blood addon, @derive(napi.Export), napi_register_module_v1, napi.CFn thunks, platform-specific npm packages, napi-blood build/artifacts/create-npm-dirs/pre-publish/rename/universalize, or prebuilt .node/.wasm addon distribution. Load the `blood` skill as well when editing Blood source or runtime code."
metadata:
  tags: blood, node-api, napi, native-addons, prebuilt-binaries, npm, cli
---

# napi-blood

Tooling for building Node.js native addons written in [Blood](https://bloodlang.org/), modeled on `@napi-rs/cli`. It compiles Blood packages with `blood build --emit cdylib`, generates JS/ESM bindings and TypeScript declarations, and assembles napi-rs-style platform npm packages.

## Start here

- **New addon:** `napi-blood new my-addon --no-interactive --name my-addon --min-node-api 8`
- **Build host target:** `napi-blood build --platform --release`
- **Verify binding:** `node -e "const a = require('.'); console.log(a.add(20, 22), a.__napiBindingTarget)"` → `42 native`
- **Prebuilt packages:** build each target → `napi-blood create-npm-dirs` → `napi-blood artifacts --output-dir artifacts` → `napi-blood pre-publish --dry-run`

Requirements: Node.js 22.13+ or 23.5+ (native TS type stripping; 24 recommended), `blood` on `PATH` or `BLOOD_BIN`, and a C toolchain for native builds. From a checkout use `node src/cli.ts ...` or `npm link`.

Read the docs before inventing behavior: [`docs/README.md`](../../../docs/README.md), [`docs/reference/cli.md`](../../../docs/reference/cli.md), [`docs/reference/napi-runtime.md`](../../../docs/reference/napi-runtime.md), [`docs/reference/blood-manifest.md`](../../../docs/reference/blood-manifest.md).

## Adding or changing a Blood export

The current runtime supports `@derive(napi.Export)` on functions only. Each export needs four coordinated pieces in `src/lib.blood`:

```blood
@derive(napi.Export)
pub fn greet(name: str) -> str needs { napi.Napi } {
    "Hello, ${name}!"
}

@c_fn("blood_napi_cb_greet")
fn blood_napi_cb_greet(env: napi.Env, info: napi.CallbackInfo) -> napi.Value needs { napi.Napi } {
    Export_for_greet(env, info)
}

pub extern service NapiSymbols {
    @c_symbol("blood_napi_cb_greet")
    fn cb_greet() -> std.ffi.CFn<fn(napi.Env, napi.CallbackInfo) -> napi.Value>;
}

@export("napi_register_module_v1")
pub fn register(env: napi.Env, exports: napi.Value) -> napi.Value needs { napi.Napi, NapiSymbols } {
    let f = napi.Value.null()
    let _ = napi.Napi.blood_napi_create_function(env, "greet", NapiSymbols.cb_greet(), Option.None, mut f)
    let _ = napi.Napi.blood_napi_set_named_property(env, exports, "greet", f)
    exports
}
```

Keep the existing `add` export for scaffolded projects, and keep `@export("node_api_module_get_api_version_v1")` returning the configured minimum Node-API version.

### Signature rules

- Supported: `i8`–`i64`, `u8`–`u64`, `f32`, `f64`, `bool`, `str`, `()`, `Option<T>`, `Vec<T>` where `T` is one of the scalar/string types. No nested generics (`Option<Vec<i64>>`) and no `mut` parameters.
- Wrapper name is `Export_for_<fn>`; the `@c_fn` symbol must be declared in the `NapiSymbols` service and attached in `register`. Directly passing named functions as callbacks fails Blood closure rules — use the `CFn` thunk idiom.
- Generated wrappers check exact argument count. `Option.None` returns JS `null`; inputs accept `null` or `undefined`, but callers must still pass the argument (despite TS optional `?`).
- JS gets `number` for all numerics (including `i64`/`u64`, no BigInt), `string` for `str`, arrays for `Vec<T>`. `()` returns `undefined`.
- Failures in Blood wrappers surface as JS `Error` with code `ERR_BLOOD`; current `check_args` arity mismatch and caught Blood failures use `Blood native function failed`.
- Reserved identifier: never export `__napiBindingTarget` (build/typegen reject it).
- Type declarations are parsed from Blood source (`@derive(napi.Export)` signatures), not from the compiled binary. Rebuild to refresh `index.d.ts`.

## Packaging and publishing flow

1. Declare `napi.targets` (and optional `napi.wasm`, `napi.binaryName`, `napi.packageName`) in root `package.json`; use `--config-path`/`-c` for separate JSON. Duplicate target identities are rejected.
2. Build per target on a matching runner: `napi-blood build --platform --release --target <triple> --output-dir artifacts` (add `--binary-only` for native-only CI; do **not** use it for WASI/Emscripten, which need loader sidecars).
3. `napi-blood create-npm-dirs` writes `npm/<platformArchABI>/{package.json,README.md}` with `os`/`cpu`/`libc`, WASM exports/loaders, engine floors, runtime dependencies and copied `publishConfig`.
4. `napi-blood artifacts --output-dir ./artifacts` validates expected/unexpected targets, copies artifacts to root + platform packages, assembles WASI/Emscripten sidecars and `browser.js`, reconciles root entry, and cleans stale managed files. Use `--build-output-dir` if WASI loaders live elsewhere.
5. `napi-blood pre-publish --dry-run` validates release packages (file sets via `npm pack --dry-run --json --ignore-scripts`, WASM dependency imports, artifact/loader presence). `--skip-optional-publish` updates manifests/root `optionalDependencies`/WASI engine ranges without publishing; `pre-publish` publishes platform packages with `napi.npmClient` but **not** the root package — publish root separately.

`pre-publish` updates each platform package version to the root version, populates root `optionalDependencies` for all targets except Emscripten (and WASI only when `napi.wasm.optionalDependency !== false`), and restricts root `engines.node` when all targets are WASM.

### Publishing constraints and compatibility flags

- Cargo-only flags are rejected: `--features`, `--all-features`, `--no-default-features`; `--bin` also throws.
- `--manifest-path`/`--package` operate on **Blood** manifests (`package.blood`/workspace), not `Cargo.toml`, despite help text inherited from napi-rs. `--package` accepts a Blood package name/path.
- Cross flags: `--cross-compile`, `--use-cross`, `--use-napi-cross` are validated for combinations but do not invoke Cargo/Docker; Blood compiles the requested target. `--use-napi-cross` rejects targets other than `x86_64-unknown-linux-gnu`, `aarch64-unknown-linux-gnu`, `x86_64-apple-darwin`, `aarch64-apple-darwin`. `--watch` builds once.
- `pre-publish` accepts `--root-publisher`, `--tag-style`, `--gh-release*` for compatibility, but current Blood flow does not rewrite root exports for pnpm/Yarn or create tags/GitHub releases.
- `universal-apple-darwin` cannot be built directly; build thin `darwin-x64`/`darwin-arm64` binaries, then run `napi-blood universalize --output-dir artifacts` (`lipo` on macOS).
- Blood cdylib support is narrower than `AVAILABLE_TARGETS`: musl, Apple mobile, universal and other unsupported targets fail `build`. Check [`docs/reference/targets.md`](../../../docs/reference/targets.md).
- The `blood` skill/Blood language pitfalls still apply: strings use interpolation not `+`, `needs` before `fails`, no `let mut`, use `mut` at call sites.

## Working on this repository

- Node native TS type stripping: relative imports use `.ts` extensions; use `import type`; no `tsc` build step. Do not use `node --check` on `.ts` files — use dynamic `import()` or `npm test`.
- Tests: `npm test` (ava, `tests/**/*.spec.ts`, 5m timeout, workerThreads false). Keep permanent coverage in `tests/napi-blood.spec.ts`.
- CLI commands: `src/commands/*` (Clipanion option extensions + interactive prompts), base defs in `src/def/*`, API logic in `src/api/*`, utilities in `src/utils/*`, loaders in `src/api/templates/*`.
- Runtime changes: add raw symbol to `napi/napi_shim.c` (lazy `dlsym`/`GetProcAddress`), declare in `Napi` extern service, add typed helpers in `napi/src/lib.blood`, and update `derive_napi` `uses:`/helper dispatch if generated wrappers need them. Verify end-to-end with a scratch project build and Node require.
- Docs follow Diátaxis under `docs/{tutorials,how-to,reference,explanation}`; update relevant docs when CLI/config/runtime behavior changes.
- Releases trigger `.github/workflows/publish.yml` via `workflow_dispatch` (`version`, optional `prerelease`), either from the Actions UI, `gh workflow run publish.yml -f version=patch`, or `./scripts/release.sh patch`. The workflow bumps/commits/tags, publishes via npm trusted publishing with provenance, and creates the GitHub release. See `docs/how-to/release-napi-blood.md`.

## Verify before finishing

- [ ] `blood check <blood_package_name>` (when Blood edits/build are involved)
- [ ] `npm test`
- [ ] End-to-end addon build/load if runtime/templates changed (`napi-blood build --platform --release`, then `node -e "require('.').add(20, 22)"`)
- [ ] Packaging checks if manifests/artifacts changed (`napi-blood create-npm-dirs`, `napi-blood artifacts --output-dir ./artifacts`, `napi-blood pre-publish --dry-run`)
- [ ] Docs/links updated when behavior or options changed
