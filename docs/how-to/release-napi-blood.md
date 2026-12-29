# Release napi-blood

This guide explains how to publish a new version of the `napi-blood` CLI itself to npm and create a GitHub release. It is for maintainers of `platformatic/napi-blood` with write access to the repository and npm publishing rights for the `napi-blood` package.

## How the pipeline works

The repository has two workflows:

- `.github/workflows/ci.yml` runs `npm ci && npm test` on Node.js 22 and 24 for pushes to `main` and pull requests.
- `.github/workflows/publish.yml` runs on version tags (`v*`) and manual `workflow_dispatch`. It:
  1. installs and tests the package,
  2. verifies the tag matches `package.json`'s version (`v<version>`),
  3. publishes the package with npm provenance via GitHub OIDC trusted publishing (`npm publish --provenance --access public`), skipping the publish step if that version already exists, and
  4. creates a GitHub release for the tag with generated notes.

After the first release, no npm token secret is required in GitHub: npm authenticates the workflow through the trusted publisher configured with `npm trust github napi-blood --file publish.yml --repo platformatic/napi-blood --allow-publish`.

## Prerequisites

- Node.js 22.13+ or 23.5+ and npm 11.21+ (recommended).
- `git` and push access to `platformatic/napi-blood`.
- npm account authentication via `npm login` (with account-level 2FA enabled) and permission to publish `napi-blood`. Required only for the initial package creation and trusted-publisher setup.

## 1. Update the working tree

Make sure `main` is clean and matches `origin/main`:

```sh
git switch main
git pull --ff-only
npm test
```

The release script refuses to run on a dirty tree, another branch, or a local branch that is behind/ahead of `origin/main`.

## 2. Run the release script

For the first release, publish the current version as-is:

```sh
./scripts/release.sh 0.1.0
```

For later releases, use `patch`, `minor`, `major`, or an explicit semver version such as `0.2.0` or `0.2.0-rc.1`:

```sh
./scripts/release.sh patch
```

### First release (bootstrap)

`npm trust` requires the package to already exist on npm, and a new trusted publisher must complete its first OIDC publish within two days. The script handles both constraints automatically:

1. requires `npm whoami` to succeed (run `npm login` first if needed),
2. installs dependencies and runs `npm test`,
3. bumps `package.json` and `package-lock.json` if needed,
4. publishes a throwaway placeholder version `0.0.0-bootstrap.0` locally with `npm publish --access public --ignore-scripts --tag bootstrap` so the package exists on npm,
5. registers the GitHub Actions trusted publisher with `npm trust github "$package_name" --file publish.yml --repo platformatic/napi-blood --allow-publish -y`,
6. restores the requested release version in `package.json`/`package-lock.json`,
7. commits `Release vX.Y.Z` when the version changed, creates an annotated tag `vX.Y.Z`, and pushes `main` and the tag.

The pushed tag triggers `.github/workflows/publish.yml`. The workflow runs the tests, publishes the requested release version (for example `0.1.0`) with OIDC trusted publishing and provenance, validates the trusted publisher configuration, and creates the GitHub release.

After the workflow succeeds, the placeholder version is no longer needed. You can optionally remove it locally (requires `npm login`):

```sh
npm dist-tag rm napi-blood bootstrap
npm unpublish napi-blood@0.0.0-bootstrap.0
```

### Subsequent releases

When the package already exists on npm, the script does not need npm authentication locally:

1. installs dependencies and runs `npm test`,
2. bumps the version,
3. commits `Release vX.Y.Z`, creates tag `vX.Y.Z`, and pushes both to `origin`.

The tag triggers the Publish workflow, which publishes the new version to npm with provenance and creates the GitHub release.

### Updating the trusted publisher

npm currently allows one trusted publisher configuration per package. If it needs to be replaced (for example after changing the workflow filename or repository), revoke the existing configuration and recreate it manually while logged in to npm:

```sh
npm trust list napi-blood
npm trust revoke napi-blood --id=<trust-id>
npm trust github napi-blood \
  --file publish.yml \
  --repo platformatic/napi-blood \
  --allow-publish \
  -y
```

The updated workflow filename must match `.github/workflows/publish.yml`.

## 3. Verify the release

Check the workflow run and npm package:

```sh
gh run list --repo platformatic/napi-blood --workflow publish.yml --limit 5
npm view napi-blood version dist-tags --json
gh release view "v$(node -p "require('./package.json').version")" --repo platformatic/napi-blood
```

You can also manually dispatch the workflow on a tag ref if a rerun is needed:

```sh
gh workflow run publish.yml --repo platformatic/napi-blood --ref "v$(node -p "require('./package.json').version")"
```

## Changing the package name or scope

The release script reads the package name from `package.json` and uses `platformatic/napi-blood` as the trusted-publisher repository. If the package name changes (for example to a scoped `@platformatic/napi-blood`), update:

- `package.json` `name`, and the scaffold's `devDependencies` entry in `src/api/new.ts` / docs that reference `napi-blood`,
- the trusted publisher configuration (the bootstrap flow's `npm trust github` command uses the package name from `package.json`; `--repo` stays `platformatic/napi-blood`),
- the release documentation and script if the repository is renamed (scripts accept `RELEASE_REPO` and `RELEASE_BRANCH` overrides).

## Related

- [Publish platform packages](publish-platform-packages.md) — publishing generated addon platform packages (a different flow from releasing this CLI).
- [Integrate with CI](integrate-with-ci.md)
- [Contribute to napi-blood](contribute.md)
