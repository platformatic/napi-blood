# Relationship to napi-rs

`napi-blood` intentionally mirrors the command surface, artifact/package layout, loader contracts, and validation behaviour of [`@napi-rs/cli`](https://github.com/napi-rs/napi-rs). The difference is the native language and build backend: addons are written in Blood and compiled with `blood build --emit cdylib`, not Rust/Cargo. Understanding what is shared and what differs helps when migrating napi-rs workflows or deciding which compatibility flags are meaningful.

## What is shared

- **Command set and option names.** `new`, `build`, `artifacts`, `create-npm-dirs`, `pre-publish` (alias `prepublish`), `rename`, `universalize`, and `version` exist with napi-rs-style options and defaults.
- **Prebuilt package workflow.** Platform packages are named `<packageName>-<platformArchABI>`, use `os`/`cpu`/`libc` constraints, are referenced from root `optionalDependencies`, and are assembled by `create-npm-dirs` + `artifacts` + `pre-publish`.
- **Generated loaders.** CommonJS and ESM bindings, WASI/Emscripten loaders, worker templates, deferred loaders, and browser facades are ported from napi-rs templates with TypeScript/JavaScript specifier updates. Environment variables such as `NAPI_RS_FORCE_WASI`, `NAPI_RS_WASI_FLAVOR`, `NAPI_RS_NATIVE_LIBRARY_PATH`, and `NAPI_RS_ENFORCE_VERSION_CHECK` retain their semantics.
- **Reserved marker and metadata.** `__napiBindingTarget` and `// napi-rs-artifact-metadata:` (versions 1 and 2) are preserved so artifact reconciliation and cleanup behave the same way.
- **Validation and messages.** Many error strings, package validation checks, `npm pack` validation, WASI engine range intersection, optional dependency reconciliation, and rename validation follow napi-rs behaviour.
- **Target and engine tables.** Available target identities, WASI flavor mapping, macOS universal targets, Node-API version support matrix, and WASI Node engine floor are maintained in `src/utils/target.ts` and `src/utils/version.ts`.

## What differs

| Area | napi-rs | napi-blood |
| --- | --- | --- |
| Native language | Rust + Cargo / napi-rs macros | Blood + `blood build --emit cdylib` |
| Manifest | `Cargo.toml` | `package.blood` (plus `workspace.blood`) |
| Native build command | Cargo/napi-codegen and cross tools | `blood build <package> --release|--dev --emit cdylib -o <out>` |
| Export authoring | `#[napi]` functions/classes/structs, rich type conversions | `@derive(napi.Export)` functions with explicit thunk + registration in `napi_register_module_v1` |
| Supported value types | Broad: objects, classes, callbacks, async, BigInt, TypedArrays, enums, etc. | Scalars, `str`, `bool`, `()`, `Option<T>`, and `Vec<T>` over those types |
| Type definition source | Rust source/macros metadata | Lightweight scanner over Blood source for `@derive(napi.Export)` signatures |
| Engine type generation | napi-rs own emitter with many Rust-specific features | Simple TypeScript function declarations; `--const-enum`/`--runtime-string-enum` accepted but no enums emitted yet |
| Cargo-specific build flags | Fully functional (`--features`, `--bin`, cross-compile tools, watch) | Cargo flags rejected; cross flags validated for compatibility but Blood builds directly; `--watch` behaves as a single build |
| GitHub release/tag handling | `pre-publish` can create tags/releases | `--tag-style`/`--gh-release*` accepted but not implemented |
| Root publisher export rewriting | Handles pnpm/Yarn Berry `publishConfig.exports` | `--root-publisher`/`rootPublisher` validated but export rewriting not implemented |
| Universal binaries | macOS universal tooling | `universalize` builds `darwin-universal` via `lipo`; direct universal build rejected |
| Runtime ABI shim | Linked against Node's N-API | C shim dynamically resolves N-API symbols (`dlsym`/`GetProcAddress`) |

## Why the differences are structured this way

The goal is to keep the **packaging and distribution contract identical** so existing release infrastructure, package naming, loader behavior, and user expectations carry over, while adapting the parts that depend on the native language. Blood's current FFI model requires explicit callback thunks and registration code, so `napi-blood` makes that pattern visible instead of hiding it behind a proc-macro-like API. Likewise, Blood package management uses `package.blood`/`workspace.blood` rather than Cargo files, so `--manifest-path` and `rename` operate on Blood manifests while keeping the same semantics.

The C shim is a consequence of Blood cdylibs not linking Node import libraries: it trades a small runtime symbol lookup per N-API function for portable compilation without requiring platform-specific Node link setups. The current scalar/Option/Vec runtime is a deliberate starting point; adding objects, callbacks, async, and buffer types follows the same extension path described in the runtime reference.

## Migrating from a napi-rs workflow

- Reuse target lists, package naming, optional dependency, and validation steps; replace the native build step with `napi-blood build --platform --target ...`.
- Replace `#[napi]` functions with `@derive(napi.Export)` Blood functions plus callback thunks and registration; add parameter/return types supported by the runtime, or extend `napi/`.
- Replace `Cargo.toml` naming changes with `package.blood` updates; `napi-blood rename` handles both `package.json` and Blood manifest rewrites.
- Drop or expect errors for Cargo-only flags (`--features`, `--all-features`, `--no-default-features`, `--bin`). Cross-compilation flags are validated but delegate to Blood's target support.
- Do not rely on release tags/GitHub releases or root publisher export rewriting from the CLI; add those CI steps explicitly.

## Related

- [Architecture](architecture.md)
- [`napi` runtime reference](../reference/napi-runtime.md)
- [CLI reference](../reference/cli.md)
- [Blood project and runtime reference](../reference/blood-manifest.md)
