---
name: napi-blood
description: "Build, package, and publish Blood Node-API addons, or work on the napi-blood CLI. Use when a task mentions napi-blood, a package.blood addon, @derive(napi.Export) / napi.Object / napi.Constructor / napi.Method, napi.Buffer, exposing Blood functions, structs or classes to JavaScript, napi_generated.blood, napi_register_module_v1, platform-specific npm packages, napi-blood build/artifacts/create-npm-dirs/pre-publish/rename/universalize, or prebuilt .node/.wasm addon distribution. Load the `blood` skill as well when editing Blood source or runtime code."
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

Derive the export in `src/lib.blood` and build with `napi-blood build`; nothing else is needed:

```blood
@derive(napi.Export)
pub fn greet(name: str) -> str needs { napi.Napi } {
    "Hello, ${name}!"
}
```

`napi-blood build` rewrites `src/napi_generated.blood` (thunks, `NapiSymbols`, `napi_register_module_v1`) from the derives before compiling. Never edit that file; commit it. A plain `blood build` does not refresh it. If the addon's own source defines `napi_register_module_v1`, the CLI generates nothing and registration is manual.

Keep `@export("node_api_module_get_api_version_v1")` returning the configured minimum Node-API version.

### Signature rules

- Supported: `i8`–`i64`, `u8`–`u64`, `f32`, `f64`, `bool`, `str`, `()`, `napi.Buffer`, `@derive(napi.Object)` structs, and `Option<T>` / `Vec<T>` over any of them, nested. No `mut` parameters (except a method's instance).
- Bytes: use `napi.Buffer` (`.data: Vec<u8>`, `napi.Buffer.from_vec(move v)`); accepts Buffer/TypedArray/DataView/ArrayBuffer, returns Buffer, copies both ways. `Vec<u8>` is a JS number array.
- Objects: `@derive(napi.Object) pub struct P { pub x: f64, pub tag: Option<str> }` crosses as a plain object by value; field types must implement `napi.Object`. Missing property = `.None` for `Option`, error otherwise.
- Classes: `@derive(napi.Constructor) pub fn counter_new(n: i64) -> Counter`, `@derive(napi.Method) pub fn counter_add(mut c: Counter, n: i64) -> i64` (first param is the instance). The class is exported under the struct name; a method's JS name is the fn name minus the `counter_` prefix (`Counter.add` also gives `add`). A class needs a constructor. Live instances are bounded only by memory.
- Manual registration only: wrappers are `Export_for_<fn>` / `Async_for_<fn>` / `Constructor_for_<fn>` / `Method_for_<fn>`; each needs a `@c_fn` thunk and a `@c_symbol` op in an extern service, then `napi.define_function` / `define_class` / `define_method` / `set_property` from a `fails { napi.Error }` function that `register` wraps in `try`.
- Generated wrappers check exact argument count. `Option.None` returns JS `null`; inputs accept `null` or `undefined`, but callers must still pass the argument (despite TS optional `?`).
- JS gets `number` for all numerics (including `i64`/`u64`, no BigInt), `string` for `str`, arrays for `Vec<T>`. `()` returns `undefined`.
- Async: `@derive(napi.Async) pub fn work(xs: Vec<i64>) -> i64` exports a function returning `Promise<number>`. Arguments are copied on call, the function runs on a libuv pool thread, the promise settles with the result. Plain functions only (no class methods, no `napi.Env`/`napi.Value`); every parameter and the return type must implement `napi.Object`. Wrapper name is `Async_for_<fn>`.
- Typed errors: a failure in the `fails` clause throws (or rejects with) a JS `Error` whose `code` comes from the type name: `struct MissingKey` gives `ERR_MISSING_KEY`, `enum ParseError { BadDigit }` gives `ERR_PARSE_BAD_DIGIT` (trailing `Error` dropped; enum named `Error` gives `ERR_<VARIANT>`). The message is the `message: str` field if present, else the doc comment, else the name in words. Other fields do not cross.
- A Blood trap (index out of range, overflow, failed assertion) surfaces as JS `Error` with code `ERR_BLOOD_TRAP` and the trap message. `napi.throw_error(env, code, message)` before failing still overrides the derived code.
- `ERR_BLOOD` with `Blood native function failed` remains for arity mismatch, arguments of the wrong type, `napi.Error` and generic failure types.
- Reserved identifier: never export `__napiBindingTarget` (build/typegen reject it).
- Type declarations are parsed from Blood source (the `napi` derives on functions and structs), not from the compiled binary. Rebuild to refresh `index.d.ts`.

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

- Node native TS type stripping in development: relative imports use `.ts` extensions; use `import type`; only erasable syntax. The published package runs from `dist/` (`npm run build`, `tsc` with `rewriteRelativeImportExtensions`), because Node will not strip types under `node_modules`; anything that locates files relative to `import.meta.url` must resolve from both `src/` and `dist/`. Do not use `node --check` on `.ts` files — use dynamic `import()` or `npm test`.
- Tests: `npm test` (ava, `tests/**/*.spec.ts`, 5m timeout, workerThreads false). Unit coverage goes in `tests/napi-blood.spec.ts`. `tests/e2e.spec.ts` scaffolds a project, builds `tests/fixtures/values.blood` and loads it in Node; it skips without `blood` locally and fails without it in CI, which installs the version pinned as `BLOOD_VERSION` in `.github/workflows/ci.yml`. Add a fixture export and an e2e assertion for every runtime feature.
- CLI commands: `src/commands/*` (Clipanion option extensions + interactive prompts), base defs in `src/def/*`, API logic in `src/api/*`, utilities in `src/utils/*`, loaders in `src/api/templates/*`.
- Runtime changes: add raw symbol to `napi/napi_shim.c` (lazy `dlsym`/`GetProcAddress`), declare in `Napi` extern service, add typed helpers in `napi/src/lib.blood`, and update the shared `uses:` list of the `Export`/`Constructor`/`Method` traits and the `helper_name` dispatch in `derive_callback` if generated wrappers need them. Blood traits are pure, so `napi.Object` impls convert to and from the `napi.JsValue` tree and only the runtime calls N-API. Every callback must go through the shim trampoline (`blood_napi_create_function`, `define_method`, `define_class`) so traps become `ERR_BLOOD_TRAP`.
- Source scanning and generation: `src/utils/blood.ts` parses the derives (one parser feeds both outputs), `src/utils/typegen.ts` renders `index.d.ts`, `src/utils/register.ts` renders `napi_generated.blood`. A new kind of export needs all three, so names in the declarations and the registration cannot drift.
- Docs follow Diátaxis under `docs/{tutorials,how-to,reference,explanation}`; update relevant docs when CLI/config/runtime behavior changes.
- Releases trigger `.github/workflows/publish.yml` via `workflow_dispatch` (`version`, optional `prerelease`), either from the Actions UI, `gh workflow run publish.yml -f version=patch`, or `./scripts/release.sh patch`. The workflow bumps/commits/tags, publishes via npm trusted publishing with provenance, and creates the GitHub release. See `docs/how-to/release-napi-blood.md`.

## Verify before finishing

- [ ] `blood check <blood_package_name>` (when Blood edits/build are involved)
- [ ] `npm test`
- [ ] End-to-end addon build/load if runtime/templates/generators changed: `npm test` with `blood` installed runs `tests/e2e.spec.ts`; check its tests ran rather than skipped
- [ ] Packaging checks if manifests/artifacts changed (`napi-blood create-npm-dirs`, `napi-blood artifacts --output-dir ./artifacts`, `napi-blood pre-publish --dry-run`)
- [ ] Docs/links updated when behavior or options changed
