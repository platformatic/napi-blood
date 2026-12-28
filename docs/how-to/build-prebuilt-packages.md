# Build prebuilt platform packages

This guide shows how to compile one binary per configured target and assemble the napi-rs-style platform npm packages. It assumes you have a project scaffolded with `napi-blood new` and a Blood compiler that can target each platform you list.

## 1. Declare the targets to package

The targets to package are listed in `package.json` under `napi.targets`:

```json
{
  "name": "my-addon",
  "napi": {
    "binaryName": "my-addon",
    "targets": [
      "x86_64-unknown-linux-gnu",
      "aarch64-unknown-linux-gnu",
      "x86_64-apple-darwin",
      "aarch64-apple-darwin",
      "x86_64-pc-windows-msvc"
    ]
  }
}
```

Each target must be buildable by Blood's `--emit cdylib` backend on the host doing the build. Targets that Blood cannot build as a cdylib (musl targets, Apple mobile targets, universal triples) are rejected by `napi-blood build`. Build universal macOS binaries by combining the two architecture binaries with `universalize` instead (see [Build a universal macOS binary](#build-a-universal-macos-binary)).

## 2. Build each target into an artifacts directory

On a machine or CI runner for each target, build with `--platform` so the binary gets a target-qualified filename:

```sh
napi-blood build --platform --release --target x86_64-unknown-linux-gnu \
  --output-dir artifacts --binary-only
```

For a target named in `package.json`, `--binary-only` writes only the compiled binary (no `index.js` or `index.d.ts`), producing:

```text
artifacts/my-addon.linux-x64-gnu.node
```

Repeat for every target and collect all resulting `.node` files into a single `artifacts/` directory (for example with CI upload/download-artifact steps).

The artifact filename is `<binaryName>.<platformArchABI>.node`. `platformArchABI` is the same identity used for the platform npm package name suffix.

## 3. Create the platform package directories

From the project root run:

```sh
napi-blood create-npm-dirs
```

This creates or refreshes `npm/<platformArchABI>/` for every configured target. Each directory receives a `package.json` with the package name `<root-package>-<platformArchABI>`, matching `os`, `cpu`, and (for Linux) `libc` fields, plus a `README.md`.

The command respects `publishConfig` fields (`registry`, `access`) copied from the root manifest and enforces Node engine floors for WASI packages.

## 4. Copy artifacts into the package directories

With all target binaries present in `./artifacts`, run:

```sh
napi-blood artifacts --output-dir ./artifacts
```

`artifacts` verifies that every configured target has an artifact and that no artifact belongs to an unconfigured target, then copies each binary to:

- the package root (`./<binaryName>.<platformArchABI>.node`), and
- the matching platform package (`./npm/<platformArchABI>/<binaryName>.<platformArchABI>.node`).

It also maintains the root loader entry and removes previously managed artifacts for targets that are no longer configured. Do not put unrelated files with matching `<binaryName>.*` names in `artifacts/`.

If your build output is not the default `./artifacts` directory, pass the same path to both `--output-dir` options, or use `--build-output-dir` for WASI/Emscripten build outputs (see the [WASI and Emscripten guide](configure-wasi-and-emscripten.md)).

## 5. Update versions and validate packages

If you have changed the root `package.json` version, run:

```sh
napi-blood version
```

This copies the root version into every `npm/<platformArchABI>/package.json`. `napi-blood pre-publish` also synchronizes versions.

Validate the packages without publishing them:

```sh
napi-blood pre-publish --dry-run
```

A dry run checks that every release artifact and loader file exists, validates the platform package file sets with `npm pack`, checks runtime dependency consistency for WASM packages, and exits without modifying files. Run `napi-blood pre-publish --skip-optional-publish` to write the updated platform manifests and root `optionalDependencies` without invoking `npm publish`.

## 6. Verify the package layout

For a native-only project, the resulting layout looks like this:

```text
my-addon/
├── package.json
├── index.js
├── index.d.ts
├── artifacts/
│   ├── my-addon.linux-x64-gnu.node
│   └── my-addon.darwin-arm64.node
└── npm/
    ├── linux-x64-gnu/
    │   ├── package.json
    │   ├── README.md
    │   └── my-addon.linux-x64-gnu.node
    └── darwin-arm64/
        ├── package.json
        ├── README.md
        └── my-addon.darwin-arm64.node
```

`package.json` in each platform directory has `"main"` pointing to its `.node` file. The root package's `optionalDependencies` are populated by `pre-publish` with one `<root-package>-<platformArchABI>` dependency per target at the root version.

## Build a universal macOS binary

`napi-blood universalize` expects `universal-apple-darwin` to be present in `napi.targets` (its artifact identity is `darwin-universal`). Build the two thin macOS binaries into the same directory:

```sh
napi-blood build --platform --release --target x86_64-apple-darwin --output-dir artifacts --binary-only
napi-blood build --platform --release --target aarch64-apple-darwin --output-dir artifacts --binary-only
```

Then, on macOS where `lipo` is available, combine them:

```sh
napi-blood universalize --output-dir artifacts
```

This reads `artifacts/<binaryName>.darwin-x64.node` and `artifacts/<binaryName>.darwin-arm64.node` and writes `artifacts/<binaryName>.darwin-universal.node`. `universalize` only supports `darwin` and fails if either input is missing; adjust `napi.targets` and the artifacts set according to whether you publish universal-only or also thin macOS packages.

## Related

- [Publish platform packages](publish-platform-packages.md)
- [Artifacts and npm package layout](../reference/artifacts-and-packages.md)
- [Supported targets](../reference/targets.md)
- [How prebuilt binary distribution works](../explanation/prebuilt-distribution.md)
