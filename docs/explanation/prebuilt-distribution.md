# How prebuilt binary distribution works

Shipping a native addon to npm users on many platforms without compiling on install requires two mechanisms: a root package that contains no platform-specific binary by default, and one optional platform package per target. `napi-blood` implements the same distribution model as napi-rs so CI can build each target on a suitable runner and users receive only the binary matching their machine.

## The two-package-level model

The root npm package (`<packageName>`) contains:

- the generated JS/ESM loader (`index.js`, or a configured entry),
- TypeScript declarations (`index.d.ts`),
- any WASI/Emscripten root facades (`browser.js` and loader files),
- an `optionalDependencies` map naming `<packageName>-<platformArchABI>` for each target.

Each platform package (`<packageName>-<platformArchABI>`) contains:

- a `package.json` with `os`, `cpu`, and for Linux `libc` constraints matching the target,
- the binary (`<binaryName>.<platformArchABI>.node` or `.wasm`),
- generated WASI/Emscripten loaders and worker/deferred files where applicable,
- a `README.md`.

When npm installs the root package on, for example, Linux x64 glibc, it evaluates the optional dependencies' `os`/`cpu`/`libc` fields and installs only `my-addon-linux-x64-gnu`. Packages for other platforms are skipped. The root loader then tries local artifacts first and falls back to resolving the installed platform package by name.

## Why optional dependencies

Optional dependencies avoid post-install scripts and network fetches at runtime. They also keep `npm install` working on platforms with no prebuilt artifact: the optional package simply fails to install while the root package still installs. At runtime, if no compatible binding is found, the loader throws an aggregated error listing the failed `require` paths so users can diagnose missing platform support.

The same model works for WASI: WASI packages declare `cpu: ["wasm32"]` only when the project mixes native and WASM targets, allowing the root package to install both the native and WASM platform packages where appropriate. Emscripten packages omit platform constraints and are excluded from root optional dependencies by `pre-publish` because they are consumed differently (typically as ESM/browser facades).

## The build and assembly pipeline

The prebuilt flow splits work across stages:

1. **Per-target build.** Each CI runner builds with `napi-blood build --platform --target <triple>`. The artifact gets a target-qualified name, and WASI builds also emit loader sidecars.
2. **Collect artifacts.** `napi-blood artifacts` verifies that the artifact set exactly matches the configured targets, copies each artifact to the package root and its platform directory, copies WASI/Emscripten sidecars, writes the root browser facade, and updates the root loader entry.
3. **Platform metadata.** `napi-blood create-npm-dirs` creates or refreshes platform package manifests. `napi-blood pre-publish` validates each release package (including running `npm pack --dry-run`), synchronizes versions, updates root `optionalDependencies`, and optionally publishes platform packages.
4. **Root publish.** Publishing the root package after its optional dependencies exist ensures consumers can resolve them.

This ordering lets pull requests run validation (`pre-publish --dry-run`) without publishing, while release jobs reuse the exact same artifacts.

## Version alignment and validation

Mixing root and platform package versions causes subtle runtime failures, so the tooling performs several integrity checks:

- Platform manifests are updated to the root version by `version` and `pre-publish`.
- The generated loader embeds the root version and, when `NAPI_RS_ENFORCE_VERSION_CHECK` is set, compares it to the installed platform package's version after stripping SemVer build metadata. Build metadata is excluded because `npm pack`/`pnpm pack` may strip it from published manifests.
- `pre-publish` invokes `npm pack --dry-run --json --ignore-scripts` and verifies that every file referenced by `main`, `types`, `browser`, `module`, and `exports` is actually included. This catches `files` configuration mistakes before publishing.
- WASM package validation inspects static module imports in JS loaders and requires dependency declarations to match (`@napi-rs/async-runtime`, direct `buffer` imports).

## Engine constraints

Native packages copy the root `engines.node`; the scaffold derives it from `minNodeApiVersion` using Node-API's Node.js support matrix. WASI packages further restrict `engines.node` to versions supported by the WASI runtime (`^20.19.0 || ^22.13.0 || >=23.5.0`). If the root engine range does not intersect that range, the tool fails early rather than publishing an uninstallable WASI package. When all targets are WASM, the root engine range is restricted too.

## Trade-offs

- Prebuilt binaries require CI to build one artifact per target; cross-compilation support depends on Blood's target backend and host toolchains.
- Optional dependencies make installs fast but leave no single artifact that works everywhere; users on unsupported platforms receive a clear runtime error rather than a compile attempt.
- Validation via `npm pack` invokes npm and can be slower than purely static checks, but it catches real publishing mistakes that `files`/manifest checks can miss.
- The current publication flow does not create git tags or GitHub releases, and does not implement pnpm/Yarn `publishConfig.exports` rewriting; those must be added in CI or future CLI work.

## Related

- [Build prebuilt platform packages](../how-to/build-prebuilt-packages.md)
- [Publish platform packages](../how-to/publish-platform-packages.md)
- [Artifacts and npm package layout](../reference/artifacts-and-packages.md)
- [Security model and validation](security-model.md)
