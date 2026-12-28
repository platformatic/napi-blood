# Supported targets

Target parsing lives in `src/utils/target.ts`. It defines the valid target triples, maps them to Node.js platform/architecture/ABI identities, and determines which targets Blood can build as a cdylib.

## Target identity

Each parsed target has:

| Field | Description |
| --- | --- |
| `triple` | Normalized target triple (for example `x86_64-unknown-linux-gnu`). |
| `platformArchABI` | Package/artifact identity used in filenames and npm package suffixes (for example `linux-x64-gnu`). |
| `platform` | Node.js platform: `linux`, `darwin`, `win32`, `android`, `freebsd`, `openharmony`, `wasi`, or `emscripten` (with `wasm` for `wasm32-unknown-unknown`). |
| `arch` | Node.js CPU architecture: `x64`, `arm64`, `arm`, `ia32`, `loong64`, `riscv64`, `ppc64`, `s390x`, `universal`, or `wasm32`. |
| `abi` | ABI token where applicable (`gnu`, `musl`, `msvc`, `wasi`, `emscripten`, etc.), otherwise `null`. |

Artifact and platform package names use `<binaryName>.<platformArchABI>.node` (or `.wasm`) and `<packageName>-<platformArchABI>`.

## Available targets

The following table lists every triple in `AVAILABLE_TARGETS`, its derived identity, and whether `bloodTargetSupportsCdylib` allows `napi-blood build` to compile it. Targets with `false` may still be referenced by config/package tooling, but a direct `build` fails with a cdylib-unsupported error.

| Triple | Platform | Arch | ABI | `platformArchABI` | Blood cdylib |
| --- | --- | --- | --- | --- | --- |
| `aarch64-apple-darwin` | darwin | arm64 | — | `darwin-arm64` | yes |
| `aarch64-linux-android` | android | arm64 | — | `android-arm64` | yes |
| `aarch64-unknown-linux-gnu` | linux | arm64 | gnu | `linux-arm64-gnu` | yes |
| `aarch64-unknown-linux-musl` | linux | arm64 | musl | `linux-arm64-musl` | no |
| `aarch64-unknown-linux-ohos` | openharmony | arm64 | — | `openharmony-arm64` | no |
| `aarch64-pc-windows-msvc` | win32 | arm64 | msvc | `win32-arm64-msvc` | yes |
| `aarch64-unknown-freebsd` | freebsd | arm64 | — | `freebsd-arm64` | no |
| `x86_64-apple-darwin` | darwin | x64 | — | `darwin-x64` | yes |
| `x86_64-pc-windows-msvc` | win32 | x64 | msvc | `win32-x64-msvc` | yes |
| `x86_64-pc-windows-gnu` | win32 | x64 | gnu | `win32-x64-gnu` | no |
| `x86_64-unknown-linux-gnu` | linux | x64 | gnu | `linux-x64-gnu` | yes |
| `x86_64-unknown-linux-musl` | linux | x64 | musl | `linux-x64-musl` | no |
| `x86_64-unknown-linux-ohos` | openharmony | x64 | — | `openharmony-x64` | no |
| `x86_64-unknown-freebsd` | freebsd | x64 | — | `freebsd-x64` | no |
| `i686-pc-windows-msvc` | win32 | ia32 | msvc | `win32-ia32-msvc` | no |
| `armv7-unknown-linux-gnueabihf` | linux | arm | gnueabihf | `linux-arm-gnueabihf` | no |
| `armv7-unknown-linux-musleabihf` | linux | arm | musleabihf | `linux-arm-musleabihf` | no |
| `armv7-linux-androideabi` | android | arm | — | `android-arm` | no |
| `universal-apple-darwin` | darwin | universal | — | `darwin-universal` | no (use `universalize`) |
| `loongarch64-unknown-linux-gnu` | linux | loong64 | gnu | `linux-loong64-gnu` | no |
| `riscv64gc-unknown-linux-gnu` | linux | riscv64 | gnu | `linux-riscv64-gnu` | no |
| `powerpc64le-unknown-linux-gnu` | linux | ppc64 | gnu | `linux-ppc64-gnu` | no |
| `powerpc64le-unknown-freebsd` | freebsd | ppc64 | — | `freebsd-ppc64` | no |
| `s390x-unknown-linux-gnu` | linux | s390x | gnu | `linux-s390x-gnu` | no |
| `wasm32-wasip1` | wasi | wasm32 | wasi | `wasm32-wasip1` | yes |
| `wasm32-wasip1-threads` | wasi | wasm32 | wasi | `wasm32-wasi` | yes |
| `wasm32-unknown-emscripten` | emscripten | wasm32 | emscripten | `wasm32-emscripten` | yes |

Additional targets that parse but are not in `AVAILABLE_TARGETS`:

- `wasm32-unknown-unknown` / `wasm32-unknown` → `platformArchABI: wasm32-unknown`, `platform: wasm`; `bloodTargetSupportsCdylib` allows `wasm32-unknown-unknown`.
- Apple mobile targets from aliases (iOS, tvOS, watchOS, visionOS, Mac Catalyst) parse to their platform/arch/ABI identities but are rejected by Blood cdylib validation because the triple contains `apple-ios`, `apple-tvos`, `apple-xros`, or `apple-watchos`.

## Default and scaffold targets

- `DEFAULT_TARGETS`: `x86_64-apple-darwin`, `aarch64-apple-darwin`, `x86_64-pc-windows-msvc`, `x86_64-unknown-linux-gnu`.
- `NEW_PROJECT_TARGETS`: every `AVAILABLE_TARGETS` entry except `wasm32-unknown-emscripten` (the Blood project template has no CI job for it).
- `UNIVERSAL_TARGETS`: `universal-apple-darwin` maps to `aarch64-apple-darwin` and `x86_64-apple-darwin`.
- `UniArchsByPlatform.darwin`: `['x64', 'arm64']`, used by `universalize`.

## Blood short-name aliases

`normalizeTargetTriple` maps Blood short names to canonical triples before parsing:

| Alias | Canonical triple |
| --- | --- |
| `macos-arm64` | `aarch64-apple-darwin` |
| `macos-x64` | `x86_64-apple-darwin` |
| `linux-x64` | `x86_64-unknown-linux-gnu` |
| `linux-arm64` | `aarch64-unknown-linux-gnu` |
| `linux-x64-musl` | `x86_64-unknown-linux-musl` |
| `linux-arm64-musl` | `aarch64-unknown-linux-musl` |
| `windows-x64` | `x86_64-pc-windows-msvc` |
| `windows-arm64` | `aarch64-pc-windows-msvc` |
| `wasm32`, `wasm32-unknown` | `wasm32-unknown-unknown` |
| `wasm32-wasi`, `wasi`, `wasip1` | `wasm32-wasip1` |
| `android-arm64` | `aarch64-linux-android` |
| `ios-arm64` | `arm64-apple-ios17.4` |
| `ios-sim-arm64` | `arm64-apple-ios17.4-simulator` |
| `maccatalyst-arm64` | `arm64-apple-ios17.4-macabi` |
| `tvos-arm64` | `arm64-apple-tvos17.4` |
| `tvos-sim-arm64` | `arm64-apple-tvos17.4-simulator` |
| `visionos-arm64` | `arm64-apple-xros1.1` |
| `visionos-sim-arm64` | `arm64-apple-xros1.1-simulator` |
| `watchos-arm64` | `arm64-apple-watchos26.0` |
| `watchos-sim-arm64` | `arm64-apple-watchos10.4-simulator` |

`cargoTargetTriple` also accepts napi-rs-style target paths: a `.json` suffix is stripped using the filename stem, and any other target string is cut at the first `.`.

## WASI target mapping

| Input (after alias normalization) | Canonical `triple` | Flavour | `platformArchABI` | Loader suffix |
| --- | --- | --- | --- | --- |
| `wasm32-wasip1` | `wasm32-wasip1` | single | `wasm32-wasip1` | `wasip1` |
| `wasm32-wasip1-threads` | `wasm32-wasip1-threads` | threads | `wasm32-wasi` | `wasi` |
| `wasm32-wasi-preview1-threads` | `wasm32-wasip1-threads` | threads | `wasm32-wasi` | `wasi` |

`wasiLoaderSuffix(platformArchABI)` strips the `wasm32-` prefix. Unsupported WASI spellings (for example `wasm32-wasi-threads`) throw `Unsupported WASI target ...`.

Emscripten uses `platformArchABI: wasm32-emscripten`; `emscriptenEnvironmentSupportsBrowser` returns true when `napi.wasm.emscripten.environment` includes `web`, `webview`, or `worker` (default `node`).

## Host default target

When `build` is called without `--target`, `getSystemDefaultTarget()` selects:

- Linux: `<arch>-unknown-linux-gnu` or `<arch>-unknown-linux-musl` (detected from `ldd`/runtime report); armv7 uses the matching `eabihf` triple.
- macOS: `<arch>-apple-darwin`.
- Windows: `<arch>-pc-windows-msvc`.
- Android: `aarch64-linux-android` or `armv7-linux-androideabi`.
- FreeBSD: `<arch>-unknown-freebsd`.
- OpenHarmony/OHOS: `<arch>-unknown-linux-ohos`.
- Unknown platforms throw `Can not determine target triple from host <platform>/<arch>`.

## Target linkers

`TARGET_LINKER` maps these triples to conventional linker executable names (exported by `getTargetLinker`):

| Triple | Linker |
| --- | --- |
| `aarch64-unknown-linux-musl` | `aarch64-linux-musl-gcc` |
| `loongarch64-unknown-linux-gnu` | `loongarch64-linux-gnu-gcc-13` |
| `riscv64gc-unknown-linux-gnu` | `riscv64-linux-gnu-gcc` |
| `powerpc64le-unknown-linux-gnu` | `powerpc64le-linux-gnu-gcc` |
| `s390x-unknown-linux-gnu` | `s390x-linux-gnu-gcc` |

## Related

- [Configuration reference: `targets`](configuration.md#napi-configuration-fields)
- [Build prebuilt platform packages](../how-to/build-prebuilt-packages.md)
- [Configure WASI and Emscripten targets](../how-to/configure-wasi-and-emscripten.md)
