# Rename a project

This guide shows how to rename the root npm package, the binary name used in artifact filenames, or the platform package prefix without breaking the generated loaders and manifests. It assumes a working project with its generated files in place.

## What the pieces are

In a `napi-blood` project, naming is split across several fields:

- **Root npm package name** — the `name` field in `package.json`, set with `--name` (or `--name` when scaffolding).
- **Binary name** — `napi.binaryName` in `package.json` (or `binaryName` in a separate config file), used for `.node`/`.wasm` filenames and generated helper names. Set with `--binary-name`.
- **Platform package prefix** — `napi.packageName` (defaults to the root npm package name), used for optional dependency names `${packageName}-${platformArchABI}` and platform package names. Set with `--package-name`.
- **Blood package name** — the `name` field in `package.blood`, derived from the binary name in snake-case-safe form.

`napi-blood rename` updates all of these together, including renamed WASI/Emscripten sidecar files, target `package.json` and `README.md` references, and the `APP_NAME` value in `.github/workflows/CI.yml`.

## 1. Choose the new names

For example, to rename the npm package to `@acme/widget` and the binary prefix to `widget`:

```sh
napi-blood rename --name @acme/widget --binary-name widget --package-name @acme/widget
```

Notes:

- `--name` is validated strictly as an npm package name, including target-suffixed platform package names.
- `--binary-name` must be a safe filename stem (no path separators, reserved Windows device names, trailing dots, or control characters).
- `--package-name` is the prefix for the platform package names. If omitted, it defaults to the current configured package name.
- `--repository` and `--description` update the matching fields in `package.json`.
- `--manifest-path` defaults to `Cargo.toml` for napi-rs compatibility; if you keep a non-default Blood manifest, pass its path. The command also checks `package.blood` by default.

## 2. Run the rename

Run the command from the project root:

```sh
napi-blood rename --name @acme/widget --binary-name widget --package-name @acme/widget --repository https://github.com/acme/widget --description "Widget addon"
```

The command:

1. Rewrites the root `package.json` fields and the Blood manifest `name:`.
2. Renames managed root and platform package files when the binary name changes (for example `<oldBinary>.<platform>.node` → `widget.<platform>.node`).
3. Updates references inside generated loaders, declaration files, platform `package.json` files, and target `README.md` files.
4. Updates WASI/Emscripten sidecar filenames and browser worker references.
5. Rewrites `APP_NAME` in `.github/workflows/CI.yml` when present.

## 3. Rebuild and verify

Artifact filenames and TypeScript declarations embed the new binary name, so rebuild the project:

```sh
napi-blood build --platform --release
node -e "const addon = require('.'); console.log(addon.add(20, 22))"
```

If you publish platform packages, regenerate platform package directories or check that their names and `main` fields were updated as expected:

```sh
napi-blood version
napi-blood pre-publish --dry-run
```

## Expected result

- `package.json` has the new `name`, `napi.binaryName`, and `napi.packageName`.
- `package.blood` has a valid Blood package name derived from the new binary name.
- Platform package directories contain manifests named `<newPackageName>-<platformArchABI>` and matching artifact filenames.
- The rebuilt addon loads from the project root.

## Related

- [CLI reference: `rename`](../reference/cli.md#napi-blood-rename)
- [Configuration reference: `binaryName`, `packageName`](../reference/configuration.md)
- [Blood project and runtime reference](../reference/blood-manifest.md)
