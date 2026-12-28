# Architecture

`napi-blood` consists of a TypeScript CLI/tooling layer that mirrors `@napi-rs/cli` and a small Blood runtime package that adapts Blood's FFI facilities to Node-API. Keeping the two layers separate makes the build and packaging logic reusable across Blood versions while isolating the C shim and N-API declarations in a vendored Blood package.

## Layers

```text
┌──────────────────────────────────────────────────────────────┐
│ CLI commands (src/cli.ts, src/commands/*)                     │
│ Clipanion option parsing, interactive prompts, exit codes     │
└──────────────────────────┬───────────────────────────────────┘
                           │ option objects
┌──────────────────────────▼───────────────────────────────────┐
│ API layer (src/api/*)                                        │
│ new, build, artifacts, createNpmDirs, prePublish, rename,    │
│ universalize, version                                         │
└──────────────┬──────────────────────────────┬────────────────┘
               │                              │
┌──────────────▼──────────────┐  ┌────────────▼────────────────┐
│ Config/target/blood/typegen │  │ Templates (src/api/templates)│
│ utils (src/utils/*)         │  │ CJS/ESM bindings, WASI and   │
│ package/manifest parsing    │  │ Emscripten loaders, workers  │
└──────────────┬──────────────┘  └────────────┬────────────────┘
               │                              │
┌──────────────▼──────────────────────────────▼────────────────┐
│ External tools: blood build, npm pack/publish, lipo, npm     │
└──────────────────────────────────────────────────────────────┘
```

The runtime side lives under `napi/`:

```text
package.blood ──► dependency from the addon package (allow_ffi: true)
src/lib.blood ──► handles, raw Napi extern service, helpers, @derive(napi.Export)
napi_shim.c   ──► lazy N-API symbol resolution and small helpers
```

## Build flow

`buildProject` performs these steps:

1. **Validate flags and options.** Cross-compile flag combinations, build format aliases (`--format`, `--esm`, `--commonjs`), and unsupported Cargo options are checked before touching the filesystem.
2. **Read configuration.** `readNapiConfig` loads `package.json` (and an optional separate config file), merges defaults, validates fallback bindings, resolves targets to `Target` objects, and rejects duplicate target identities.
3. **Resolve the Blood package.** `resolveBloodPackage` looks for `--manifest-path`, a root `package.blood`, or workspace members from `workspace.blood`. If a workspace has multiple member packages, it prefers the single one that contains `napi.Export` derives.
4. **Collect Blood exports.** `collectBloodExports` scans Blood source files (skipping nested packages, `_tests.blood`, build outputs) and parses functions annotated with `@derive(napi.Export)` to build the identifier list and TypeScript signatures.
5. **Select target and validate backend support.** The explicit `--target` or host default is parsed; unsupported or universal targets are rejected before invoking Blood.
6. **Compile with Blood.** The CLI runs `blood build <package> --release|--dev --emit cdylib -o <temporary>`, optionally with `--target`. The temporary artifact is staged in `--target-dir` (or `--output-dir`) and moved to the final `<binaryName>[.<platformArchABI>].node|.wasm` path.
7. **Generate outputs.** Unless `--binary-only` is set:
   - render and write the root declaration (`index.d.ts` by default) via `generateTypeDef`,
   - write the CJS or ESM binding (`index.js` by default) via `writeJsBinding` when `--platform` is set,
   - for WASI/Emscripten, write the target-specific loader files and worker/deferred files through the templates.
8. **Return a result.** `BuildResult` contains output descriptors, the parsed target, artifact path, export identifiers, and generated declaration data; a `task` promise and no-op `abort()` mirror napi-rs's command contract.

The CLI's optional `--pipe` step runs a user-supplied command against each generated output path after the build.

## Packaging flow

The packaging commands share the root `package.json` and the `npm/` directory as their contract:

1. `create-npm-dirs` writes `npm/<platformArchABI>/{package.json,README.md}` for every configured target, filling platform fields (`os`, `cpu`, `libc`, `type`, `main`, `types`, `browser`, `exports`, `files`, `dependencies`, `engines`, `publishConfig`).
2. `artifacts` collects artifacts produced in CI and populates both the package root and platform directories, reconciles the root loader/entry, and removes stale managed outputs.
3. `version` updates platform package versions. `pre-publish` performs full release validation, updates versions and root optional dependencies, restricts WASI engine ranges when appropriate, and publishes platform packages.

This separation lets CI build targets on separate runners, upload artifacts, and perform all validation on a single release runner. `pre-publish --dry-run` uses the same validation path as publishing without writing or running npm publish.

## Configuration and target model

Configuration is a normalized object built from the root manifest's `napi` field and an optional separate JSON file. Targets are parsed once into `Target` values carrying a canonical triple, a `platformArchABI` identity, platform/arch/ABI metadata, and normalized handling for historical WASI spellings and Blood short-name aliases. Every packaging step derives names from that identity, which keeps artifact filenames, optional dependency keys, and platform package directory names consistent.

## Generated file templates

The loaders are ported from napi-rs templates with `.ts` specifier updates, so their runtime resolution behavior matches the napi-rs contract:

- Native CJS/ESM loaders try local platform-qualified `.node` files, then installed platform packages, and fall back to WASI loaders when configured.
- WASI loaders embed artifact metadata (`// napi-rs-artifact-metadata:`) used by `artifacts` to identify managed root entries and clean up stale outputs safely.
- Version checks strip SemVer build metadata before comparing versions, matching `npm pack` behavior.

## Runtime layer

The `napi/` Blood package provides the FFI surface. Its C shim exists because Blood cdylibs do not link against Node.js import libraries; it resolves N-API symbols from the host process at runtime. The `@derive(napi.Export)` deriver constructs wrapper functions during Blood compilation using `std.meta` builders, calling typed conversion helpers and guarding argument counts and errors. Registration of those wrappers into the Node-API exports object remains explicit Blood code in `napi_register_module_v1`, matching the current compiler's supported FFI/callback model.

## Related

- [Why the N-API shim and FFI layer exist](napi-shim-and-ffi.md)
- [How prebuilt binary distribution works](prebuilt-distribution.md)
- [Blood project and runtime reference](../reference/blood-manifest.md)
