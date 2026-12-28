# Publish platform packages

This guide shows how to update manifests and publish the per-platform optional npm packages, then publish the root package that selects the right binary at install time. It assumes the artifacts and platform package directories have already been prepared (see [Build prebuilt platform packages](build-prebuilt-packages.md)).

## 1. Authenticate with npm

Publishing requires an npm token or an interactive login with access to the package scope. Verify the active registry and authentication before continuing:

```sh
npm whoami
```

The `pre-publish` command uses the npm executable configured by `napi.npmClient` (default `npm`) for each platform package.

## 2. Confirm the package metadata

- Every directory under `npm/<platformArchABI>/` contains its `package.json`, `README.md`, and release artifact(s).
- The root `package.json` has the version and `engines` you want to publish.
- For scoped packages, add `publishConfig.access: "public"` (or pass `--access` via your npm config); `create-npm-dirs` copies `publishConfig.registry` and `publishConfig.access` into each platform manifest.

Run a dry-run validation first:

```sh
napi-blood pre-publish --dry-run
```

This validates every platform package (artifact presence, loader files, runtime dependency consistency, and that `npm pack` includes all referenced files) and exits without writing or publishing.

## 3. Update manifests and publish platform packages

Run:

```sh
napi-blood pre-publish
```

This command:

1. Validates every configured release package.
2. Sets each platform package's `version` to the root `package.json` version.
3. Updates WASI/Emscripten platform `cpu` metadata where appropriate.
4. Rewrites the root `package.json` `optionalDependencies` to reference `<root-package>-<platformArchABI>` at the root version. Emscripten targets are omitted; WASI targets are included unless `napi.wasm.optionalDependency` is `false`.
5. Publishes each platform package with the configured npm client.

If a platform package version is already published, `npm publish`'s `You cannot publish over the previously published versions` response is treated as a skip rather than a failure, so reruns are safe.

To perform only steps 1–4 without publishing, run:

```sh
napi-blood pre-publish --skip-optional-publish
```

To update version fields without full validation/publishing, `napi-blood version` copies the root version into every platform package manifest.

## 4. Publish the root package

`pre-publish` publishes the platform packages, not the root package. Publish the root package with your normal npm workflow after the optional dependencies exist:

```sh
npm publish
```

The root package is what consumers install. Its `optionalDependencies` tell npm which platform package to fetch for the consumer's `os`, `cpu`, and `libc`. The generated root loader (`index.js`) loads the matching platform artifact at runtime.

## 5. Verify the published packages

Install the root package in a clean directory and load it:

```sh
mkdir /tmp/my-addon-consumer && cd /tmp/my-addon-consumer
npm init -y
npm install my-addon
node -e "console.log(require('my-addon').add(20, 22))"
```

Inspect `npm ls my-addon` to confirm exactly one platform optional dependency was installed for the current machine.

## Compatibility options and limitations

The CLI accepts several napi-rs compatibility options for existing scripts:

- `--root-publisher` and `napi.rootPublisher` accept `npm`, `pnpm`, `yarn`, or `yarn-classic` and validate the value. The current Blood publication flow does not rewrite `exports` to `publishConfig.exports` for pnpm or Yarn Berry.
- `--tag-style`, `--gh-release`, `--gh-release-name`, and `--gh-release-id` are accepted but do not currently create git tags or GitHub releases.

If you need those behaviours, create tags and releases in your CI workflow around `napi-blood pre-publish` and `npm publish`.

## Related

- [CLI reference: `pre-publish`](../reference/cli.md#napi-blood-pre-publish)
- [Configuration reference: `npmClient`, `rootPublisher`](../reference/configuration.md)
- [Artifacts and npm package layout](../reference/artifacts-and-packages.md)
- [Security model and validation](../explanation/security-model.md)
