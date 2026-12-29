# Release napi-blood

This guide explains how to publish a new version of the `napi-blood` CLI itself to npm and create a GitHub release. It is for maintainers of `platformatic/napi-blood` with write access to the repository.

## How the pipeline works

The repository has two workflows:

- `.github/workflows/ci.yml` runs `npm ci && npm test` on Node.js 22, 24 and 26, with the Blood toolchain installed, for pushes to `main` and pull requests.
- `.github/workflows/publish.yml` is a `workflow_dispatch` workflow with a required `version` input (`patch`, `minor`, `major`, or an explicit semver version) and an optional `prerelease` boolean input. It:
  1. checks out the selected ref, installs dependencies, and runs the tests,
  2. bumps `package.json` and `package-lock.json` to the requested version,
  3. commits `Release vX.Y.Z`, creates the annotated tag `vX.Y.Z`, and pushes the branch and tag,
  4. publishes the package to npm with provenance via GitHub OIDC trusted publishing (`latest` for normal releases, `next` for prereleases), and
  5. creates a GitHub release for the tag with generated notes (`--latest` or `--prerelease`).

No npm token secret is stored in GitHub: npm authenticates the workflow through the trusted publisher configured with `npm trust github napi-blood --file publish.yml --repo platformatic/napi-blood --allow-publish`. The workflow filename must stay `publish.yml` so it matches that trusted-publisher configuration.

Because the workflow pushes the release commit and tag with `GITHUB_TOKEN`, the `publish` job has `contents: write` and `id-token: write` permissions. The repository's `main` branch must allow workflow pushes (it is currently unprotected).

## Prerequisites

- A GitHub account with write access to `platformatic/napi-blood` and permission to run workflows (or the `gh` CLI authenticated with such an account).
- The `napi-blood` package must already exist on npm with its trusted publisher configured for `.github/workflows/publish.yml`. This is already configured; it is only needed once, since `npm trust` requires the package to exist first.
- Node.js is provided by the workflow; no local Node.js or npm login is required to trigger a release.

## 1. Trigger a release

From the Actions UI, choose **Publish release** → **Run workflow**, select the branch (`main`), enter a version such as `patch` or `0.2.0`, and optionally check `prerelease`.

From the command line:

```sh
gh workflow run publish.yml \
  --repo platformatic/napi-blood \
  --ref main \
  -f version=patch
```

You can also use the helper script, which wraps `gh workflow run`:

```sh
./scripts/release.sh patch
```

Use `minor`, `major`, or an explicit semver version such as `0.2.0` or `0.2.0-rc.1` instead of `patch`. For prereleases, pass a prerelease version or `--prerelease`:

```sh
./scripts/release.sh 0.2.0-rc.1 --prerelease
```

The `version` input accepts a leading `v`; it is stripped before bumping.

## 2. Watch the workflow

```sh
gh run list --repo platformatic/napi-blood --workflow publish.yml --limit 5
gh run watch <run-id> --repo platformatic/napi-blood
```

The workflow fails if:

- the requested version equals the current `package.json` version,
- the resulting tag already exists locally or on `origin`,
- tests fail, or
- npm publishing fails (for example, if the trusted publisher configuration does not match the workflow filename or repository).

## 3. Verify the release

```sh
npm view napi-blood version dist-tags --json
gh release view "v<version>" --repo platformatic/napi-blood
gh run list --repo platformatic/napi-blood --workflow publish.yml --limit 5
```

## Updating the trusted publisher

npm currently allows one trusted publisher configuration per package. If it needs to be replaced (for example after changing the workflow filename or repository), revoke the existing configuration and recreate it manually while logged in to npm with 2FA:

```sh
npm trust list napi-blood
npm trust revoke napi-blood --id=<trust-id>
npm trust github napi-blood \
  --file publish.yml \
  --repo platformatic/napi-blood \
  --allow-publish \
  -y
```

The workflow filename must match `.github/workflows/publish.yml`.

## Initial npm bootstrap

Routine releases use the workflow above. The package was originally created with a placeholder version (`0.0.0-bootstrap.0`) and later published via trusted publishing (`0.1.0`). If a new package ever needs bootstrapping:

1. log in to npm with 2FA and publish a placeholder version such as `0.0.0-bootstrap.0`,
2. register the trusted publisher with `npm trust github ... --file publish.yml --repo platformatic/napi-blood --allow-publish -y`,
3. trigger the `Publish release` workflow for the real first version so the first OIDC publish validates the trusted-publisher configuration within two days of configuring it.

## Related

- [Publish platform packages](publish-platform-packages.md) — publishing generated addon platform packages (a different flow from releasing this CLI).
- [Integrate with CI](integrate-with-ci.md)
- [Contribute to napi-blood](contribute.md)
