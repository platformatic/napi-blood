#!/usr/bin/env bash
set -euo pipefail

# Release napi-blood: bump the package version, push a vX.Y.Z tag, and let the
# Publish workflow publish to npm (trusted publishing via GitHub OIDC, with
# provenance) and create the GitHub release.
#
# The first release creates the package on npm, registers the GitHub Actions
# trusted publisher, and then lets the Publish workflow perform the first OIDC
# publish. That requires npm authentication (`npm login` + 2FA). Later
# releases need no local npm authentication.

REPO="${RELEASE_REPO:-platformatic/napi-blood}"
DEFAULT_BRANCH="${RELEASE_BRANCH:-main}"
WORKFLOW_FILE="publish.yml"
BOOTSTRAP_VERSION="0.0.0-bootstrap.0"

usage() {
  cat <<'EOF'
Usage: ./scripts/release.sh <patch|minor|major|X.Y.Z>

Arguments:
  patch|minor|major|X.Y.Z  Version to release. Semver increments and explicit
                           versions (including prereleases) are accepted.

Options:
  -h, --help   Show this help.

Environment overrides:
  RELEASE_REPO    GitHub repository (default: platformatic/napi-blood)
  RELEASE_BRANCH  Branch to release from (default: main)

Normal releases require no npm authentication: the Publish workflow uses
GitHub OIDC trusted publishing. The first release requires `npm login` (with
2FA) so the package can be bootstrapped and its trusted publisher configured
on npm.
EOF
}

version_arg=""
for arg in "$@"; do
  case "$arg" in
    -h|--help)
      usage
      exit 0
      ;;
    -*)
      echo "Unknown option: $arg" >&2
      usage >&2
      exit 1
      ;;
    *)
      if [[ -n "$version_arg" ]]; then
        echo "Unexpected extra argument: $arg" >&2
        usage >&2
        exit 1
      fi
      version_arg="$arg"
      ;;
  esac
done

if [[ -z "$version_arg" ]]; then
  usage >&2
  exit 1
fi

if [[ ! "$version_arg" =~ ^(patch|minor|major|[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?)$ ]]; then
  echo "Invalid version '$version_arg'. Expected patch, minor, major, or X.Y.Z." >&2
  exit 1
fi

cd "$(dirname "$0")/.."

if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "Not inside a git repository." >&2
  exit 1
fi

for cmd in node npm git; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Required command not found: $cmd" >&2
    exit 1
  fi
done

branch="$(git symbolic-ref --short HEAD 2>/dev/null || true)"
if [[ "$branch" != "$DEFAULT_BRANCH" ]]; then
  echo "Release must run from branch '$DEFAULT_BRANCH' (currently '${branch:-detached HEAD}')." >&2
  exit 1
fi

if [[ -n "$(git status --porcelain)" ]]; then
  echo "Working tree is not clean. Commit or stash changes before releasing." >&2
  exit 1
fi

remote_url="$(git remote get-url origin 2>/dev/null || true)"
case "$remote_url" in
  *"$REPO"*) ;;
  *)
    echo "origin is '$remote_url', but releases publish from '$REPO'." >&2
    echo "Point origin at git@github.com:${REPO}.git or set RELEASE_REPO." >&2
    exit 1
    ;;
esac

git fetch origin --tags

if [[ "$(git rev-parse HEAD)" != "$(git rev-parse "origin/${DEFAULT_BRANCH}")" ]]; then
  echo "Local ${DEFAULT_BRANCH} must match origin/${DEFAULT_BRANCH}. Pull or push first." >&2
  exit 1
fi

package_name="$(node -p "require('./package.json').name")"
current_version="$(node -p "require('./package.json').version")"

set +e
view_output="$(npm view "$package_name" version 2>&1)"
view_status=$?
set -e
package_exists=false
if [[ $view_status -eq 0 ]]; then
  package_exists=true
elif grep -qE 'E404|404 Not Found' <<<"$view_output"; then
  package_exists=false
else
  echo "Failed to check whether ${package_name} exists on npm:" >&2
  echo "$view_output" >&2
  exit 1
fi

needs_bootstrap=false
if [[ "$package_exists" == false ]]; then
  needs_bootstrap=true
fi

if [[ "$needs_bootstrap" == true ]]; then
  if ! npm whoami >/dev/null 2>&1; then
    echo "npm authentication is required for the initial release/trusted-publisher setup." >&2
    echo "Run 'npm login' (or 'npm adduser') and re-run this script." >&2
    exit 1
  fi
fi

echo "Installing dependencies and running tests..."
npm ci --no-audit --no-fund
npm test

version_changed=false
if [[ "$version_arg" == "$current_version" ]]; then
  if [[ "$needs_bootstrap" == true ]]; then
    echo "Using the current version (${current_version}) for the initial release..."
    new_version="$current_version"
  else
    echo "package.json is already at ${current_version}; pass patch, minor, major, or a different version." >&2
    exit 1
  fi
else
  echo "Bumping version (${version_arg})..."
  npm version "$version_arg" --no-git-tag-version >/dev/null
  new_version="$(node -p "require('./package.json').version")"
  version_changed=true
fi
tag="v${new_version}"

if git rev-parse -q --verify "refs/tags/${tag}" >/dev/null 2>&1; then
  git checkout -- package.json package-lock.json
  echo "Tag ${tag} already exists locally." >&2
  exit 1
fi
if git ls-remote --tags origin "refs/tags/${tag}" | grep -q .; then
  git checkout -- package.json package-lock.json
  echo "Tag ${tag} already exists on origin." >&2
  exit 1
fi

if [[ "$needs_bootstrap" == true ]]; then
  if ! node -e "const semver = require('semver'); process.exit(semver.gt(process.argv[1], process.argv[2]) ? 0 : 1)" "$new_version" "$BOOTSTRAP_VERSION"; then
    git checkout -- package.json package-lock.json
    echo "Cannot bootstrap: target version ${new_version} must be greater than ${BOOTSTRAP_VERSION}." >&2
    exit 1
  fi

  # A package must already exist on npm before `npm trust` can configure a
  # trusted publisher. Publish a throwaway lower prerelease first, register the
  # trusted publisher, then restore the requested version so the Publish
  # workflow performs the first real OIDC publish (which validates the trusted
  # publisher configuration).
  tmp_dir="$(mktemp -d)"
  trap 'rm -rf "$tmp_dir"' EXIT
  cp package.json package-lock.json "$tmp_dir/"

  echo "Bootstrapping ${package_name} on npm with ${BOOTSTRAP_VERSION}..."
  npm version "$BOOTSTRAP_VERSION" --no-git-tag-version >/dev/null
  if ! npm publish --access public --ignore-scripts --tag bootstrap; then
    cp "$tmp_dir/package.json" package.json
    cp "$tmp_dir/package-lock.json" package-lock.json
    echo "Bootstrap publish failed; package files were restored." >&2
    exit 1
  fi
  cp "$tmp_dir/package.json" package.json
  cp "$tmp_dir/package-lock.json" package-lock.json

  echo "Registering GitHub Actions trusted publisher for ${REPO} (${WORKFLOW_FILE})..."
  if ! npm trust github "$package_name" \
    --file "$WORKFLOW_FILE" \
    --repo "$REPO" \
    --allow-publish \
    -y; then
    echo "Trusted-publisher setup failed." >&2
    echo "Fix the error above, then run:" >&2
    echo "  npm trust github ${package_name} --file ${WORKFLOW_FILE} --repo ${REPO} --allow-publish -y" >&2
    if [[ "$version_changed" == true ]]; then
      echo "  git add package.json package-lock.json && git commit -m 'Release ${tag}'" >&2
    fi
    echo "  git tag -a ${tag} -m 'Release ${tag}'" >&2
    if [[ "$version_changed" == true ]]; then
      echo "  git push origin ${DEFAULT_BRANCH}" >&2
    fi
    echo "  git push origin ${tag}" >&2
    exit 1
  fi
fi

if [[ "$version_changed" == true ]]; then
  echo "Committing release ${tag}..."
  git add package.json package-lock.json
  git commit -m "Release ${tag}"
fi
git tag -a "$tag" -m "Release ${tag}"

if [[ "$version_changed" == true ]]; then
  echo "Pushing ${DEFAULT_BRANCH} and ${tag} to origin..."
  git push origin "$DEFAULT_BRANCH"
  git push origin "$tag"
else
  echo "Pushing ${tag} to origin..."
  git push origin "$tag"
fi

if [[ "$needs_bootstrap" == true ]]; then
  echo "Done: ${tag} was pushed. The Publish workflow will publish ${package_name}@${new_version} with provenance and create the GitHub release."
  echo "Optional cleanup after the workflow succeeds:"
  echo "  npm dist-tag rm ${package_name} bootstrap"
  echo "  npm unpublish ${package_name}@${BOOTSTRAP_VERSION}"
else
  echo "Done: ${tag} was pushed. The Publish workflow will test, publish ${package_name}@${new_version} with provenance, and create the GitHub release."
fi
