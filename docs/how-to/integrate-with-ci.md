# Integrate with CI

This guide shows how to wire `napi-blood` into a CI workflow that builds one binary per target, assembles the prebuilt packages, and publishes them. It assumes a project scaffolded with `napi-blood new` and that the `blood` compiler and `napi-blood` CLI are available on the runners.

## 1. Start from the generated workflow

`napi-blood new` writes a starter workflow at `.github/workflows/CI.yml` (unless `--enable-github-actions` is disabled). It defines a `build` job with a target matrix, test jobs for Linux, macOS/Windows, and WASI when configured, and a `publish` job. Inspect it before relying on it:

```sh
sed -n '1,220p' .github/workflows/CI.yml
```

## 2. Ensure the toolchain is available

Runners need:

- Node.js with native TypeScript type stripping (Node 22.13+ or 23.5+; Node 24 recommended by this repository's own CI).
- The `blood` compiler on `PATH` (or set `BLOOD_BIN` to its absolute path). Install or download the compiler in a setup step appropriate for your runners.
- Git for `napi-blood new` only; not needed for build, artifacts, or publish commands.
- Platform build tools: a C compiler and linker for native targets, and a C toolchain/Docker if cross-compiling; `lipo` on macOS for universal binaries.

Example setup steps:

```yaml
- uses: actions/checkout@v4
- uses: actions/setup-node@v4
  with:
    node-version: 24
    cache: npm
- name: Install Blood
  run: |
    curl -fsSL -o "$RUNNER_TEMP/install-blood.sh" https://github.com/anomalyco/blood/raw/HEAD/tools/install/install.sh
    sh "$RUNNER_TEMP/install-blood.sh" --version 0.0.26
    echo "$HOME/.blood/bin" >> "$GITHUB_PATH"
- run: npm ci
```

Pin the Blood version: the language is pre-alpha and releases change it. Make sure `blood --version` and `napi-blood --version` succeed before the build steps.

Build with `napi-blood build`, not `blood build`, so the registration in `src/napi_generated.blood` matches the source. A plain `blood build` compiles whatever registration is committed.

## 3. Build each target separately

Build each target on a matching runner and upload the platform-qualified binary as an artifact:

```yaml
strategy:
  fail-fast: false
  matrix:
    include:
      - target: x86_64-unknown-linux-gnu
        runner: ubuntu-latest
      - target: aarch64-unknown-linux-gnu
        runner: ubuntu-24.04-arm
      - target: x86_64-apple-darwin
        runner: macos-13
      - target: aarch64-apple-darwin
        runner: macos-14
      - target: x86_64-pc-windows-msvc
        runner: windows-latest
runs-on: ${{ matrix.runner }}
steps:
  - uses: actions/checkout@v4
  - uses: actions/setup-node@v4
    with:
      node-version: 24
      cache: npm
  - run: npm ci
  - run: napi-blood build --platform --release --target ${{ matrix.target }} --output-dir artifacts
  - uses: actions/upload-artifact@v4
    with:
      name: bindings-${{ matrix.target }}
      path: artifacts/
```

Use `--binary-only` if you do not want each job to generate the root `index.js` and `index.d.ts` files. For WASI builds, do not use `--binary-only`: the loader sidecar files must be uploaded together with the `.wasm` file.

## 4. Assemble artifacts and package directories

In a downstream job, download all target artifacts into `artifacts/` and prepare the platform packages:

```yaml
- uses: actions/download-artifact@v4
  with:
    path: artifacts
    pattern: bindings-*
    merge-multiple: true
- run: napi-blood create-npm-dirs
- run: napi-blood artifacts --output-dir ./artifacts
- run: napi-blood pre-publish --dry-run
```

Notes:

- `download-artifact` with `merge-multiple: true` places all `.node`/`.wasm` files directly in `artifacts/`, which matches `artifacts --output-dir ./artifacts`.
- `artifacts` verifies that every configured target is present and has the expected `<binaryName>.<platformArchABI>` filename.
- For WASI targets built in a job where sidecar files are elsewhere, pass `--build-output-dir <dir>`.
- `pre-publish --dry-run` should be part of every CI pull request; it validates package contents with `npm pack` without writing files.

## 5. Publish from a tag or main branch

On a release job (for example on `push` tags), configure npm authentication and publish:

```yaml
- run: napi-blood pre-publish
- run: npm publish
```

`pre-publish` publishes the optional platform packages and updates root `optionalDependencies`; `npm publish` publishes the root package that consumers install. If you prefer to inspect the updated root manifest before publishing, run with `--skip-optional-publish`, commit or verify the manifest, then run the publish steps.

For scoped packages, configure `NODE_AUTH_TOKEN` and `publishConfig.access` or registry settings. If you need tags or GitHub releases, create them in a workflow step around these commands: the CLI's `--tag-style` and `--gh-release*` flags are accepted for napi-rs compatibility but do not perform those actions in the Blood flow.

## Related

- [Build prebuilt platform packages](build-prebuilt-packages.md)
- [Publish platform packages](publish-platform-packages.md)
- [CLI reference](../reference/cli.md)
- [Environment variables](../reference/environment-variables.md)
