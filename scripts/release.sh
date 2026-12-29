#!/usr/bin/env bash
set -euo pipefail

# Trigger a napi-blood release through the GitHub Actions workflow. The
# workflow runs tests, bumps package.json/package-lock.json, pushes the release
# commit and tag, publishes to npm via OIDC trusted publishing with provenance,
# and creates the GitHub release.

REPO="${RELEASE_REPO:-platformatic/napi-blood}"
REF="${RELEASE_REF:-main}"
WORKFLOW_FILE="publish.yml"

usage() {
  cat <<'EOF'
Usage: ./scripts/release.sh <patch|minor|major|X.Y.Z> [--prerelease]

Arguments:
  patch|minor|major|X.Y.Z  Version to release. Semver increments and explicit
                           versions (including prereleases) are accepted.

Options:
  --prerelease  Publish with the npm `next` dist-tag and mark the GitHub
                release as a prerelease. Implied for prerelease versions.
  -h, --help    Show this help.

Environment overrides:
  RELEASE_REPO  GitHub repository (default: platformatic/napi-blood)
  RELEASE_REF   Branch/ref to run the workflow from (default: main)

Requires the GitHub CLI (`gh`) authenticated with permission to trigger
workflows. No npm login is needed locally: npm authentication uses GitHub OIDC
trusted publishing inside the workflow.
EOF
}

version_arg=""
prerelease=false
for arg in "$@"; do
  case "$arg" in
    --prerelease)
      prerelease=true
      ;;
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

if [[ ! "$version_arg" =~ ^v?(patch|minor|major|[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?)$ ]]; then
  echo "Invalid version '$version_arg'. Expected patch, minor, major, or X.Y.Z." >&2
  exit 1
fi

if ! command -v gh >/dev/null 2>&1; then
  echo "Required command not found: gh" >&2
  exit 1
fi

gh workflow run "$WORKFLOW_FILE" \
  --repo "$REPO" \
  --ref "$REF" \
  -f "version=${version_arg#v}" \
  -f "prerelease=${prerelease}"

echo "Triggered Publish release workflow in ${REPO} from ${REF} for version ${version_arg#v}."
echo "Follow it with:"
echo "  gh run list --repo ${REPO} --workflow ${WORKFLOW_FILE} --limit 5"
