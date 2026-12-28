# Security model and validation

`napi-blood` is build and packaging tooling: it runs a compiler, writes files into a user project, invokes npm, and generates native addons. Its security posture focuses on preventing accidental or malicious filesystem escapes during packaging, validating package metadata before publication, and making external command assumptions explicit. It does not sandbox the Blood compiler or native addon code.

## Trust boundaries

| Component | Trust level | Notes |
| --- | --- | --- |
| `napi-blood` CLI itself | Trusted tool | Runs with the invoking user's filesystem and process privileges. |
| Blood compiler (`BLOOD_BIN`/`PATH`) | Trusted executable | Invoked with `blood build ...`; a malicious compiler can execute arbitrary code. |
| Project config (`package.json`, `napi` config, Blood sources) | Untrusted input for validation | Parsed and validated before writes; still controls build commands and package names within allowed forms. |
| `npm`/configured `npmClient` | Trusted executable | Used for `npm pack --dry-run --json --ignore-scripts` validation and `npm publish`; publish may run package lifecycle scripts according to npm configuration. |
| `lipo` (macOS universalize) | Trusted executable | Invoked with generated input paths. |
| `--pipe` command | Trusted explicit user command | Executed via shell with generated output paths appended; only use trusted values. |
| Generated addon | Trusted native code | Runs in-process with full Node.js privileges; users should only load addons they trust. |

## Filesystem and path validation

Packaging commands that derive paths from project metadata apply containment checks:

- Target identities and configured binary names must be safe single path segments (`assertSafeManagedPathSegment` rejects empty values, `.`, `..`, NUL bytes, separators, and absolute paths).
- Root and platform package paths are resolved and verified to stay within their package roots (`resolveWithinRoot`, `pathIsWithin`), including cleanup of managed files and WASI/Emscripten sidecars.
- `artifacts` resolves the output directory with `realpath` when it exists, detects artifacts by validated identity, compares against configured targets, and protects source artifacts from stale-destination cleanup. Symlink and path-escape cases are rejected rather than followed outside the package.
- WASI loader metadata is parsed strictly: the prefix is verified, JSON is decoded with error handling, versions must be 1 or 2, `rootEntry` must be `null` or a string, managed root entries must be string arrays, and `exports` (when present) must be a string array. Metadata-declared paths are resolved relative to the package root and rejected if they escape it.
- File writes use `writeFileAtomic` (write to a temporary file in the destination directory, then rename) to avoid partially written manifests and loaders.
- `rename` validates npm package names strictly (including target-suffixed variants), validates binary names as safe filename stems (including Windows reserved device names and trailing dots), and rewrites only managed files within known roots, skipping `node_modules`, `.git`, `artifacts`, and `target`.

## Generated identifier safety

The generated JS binding reserves the export identifier `__napiBindingTarget`. `assertBindingTargetIdentFree` rejects any Blood export using that name, preventing a package from overriding the loader's binding-target marker. Type declaration generation also checks and throws for this reserved name.

## Manifest and release validation

Before publishing or updating manifests, `pre-publish` validates platform packages:

- Required files exist for each configured target (including complete WASI/Emscripten loader sets).
- Manifest-referenced paths (`main`, `types`, `browser`, `module`, `exports`) stay inside the package and exist.
- `npm pack --dry-run --json --ignore-scripts` is run in each package to confirm every referenced file is included in the published tarball. `--ignore-scripts` prevents lifecycle scripts from running during validation.
- Symlink escapes and omitted files are reported as errors instead of silently publishing broken packages.
- WASM runtime dependencies are checked against static imports in generated JS loaders (`@napi-rs/async-runtime`, direct `buffer` dependency), preventing undeclared runtime dependencies or stale ones.
- WASI engine restrictions enforce the supported Node.js range and fail when the declared `engines.node` does not intersect it.
- Root `optionalDependencies` are reconciled so only managed platform entries are replaced; unrelated dependencies are preserved.

## Registry and dependency resolution

`create-npm-dirs` resolves `emnapi`, `@napi-rs/wasm-runtime`, and `@napi-rs/async-runtime` versions from the local project or CLI dependency tree first, then optionally queries the registry configured by `npm_config_registry`, then falls back to built-in defaults. This reduces unexpected network resolution, but local package manifests and the configured registry are still trust inputs; use lockfiles and a trustworthy registry in CI.

## Runtime loader protections

Generated loaders apply several defensive checks:

- Platform package version checks are opt-in via `NAPI_RS_ENFORCE_VERSION_CHECK` (any value other than unset/`0`) and strip SemVer build metadata before comparing.
- `NAPI_RS_NATIVE_LIBRARY_PATH` is an explicit override; treat it as a privileged environment variable because it loads arbitrary code into the process.
- WASI flavor selection rejects unknown flavors rather than guessing and never silently crosses flavors or falls back to native when `NAPI_RS_WASI_FLAVOR` is set.
- Version mismatch errors and aggregated load errors surface failures instead of silently loading stale or missing binaries.

## Reporting vulnerabilities

Do not open public issues for security problems. Follow `.github/SECURITY.md` and use GitHub Security Advisories for the repository to report vulnerabilities privately. The repository is currently private; its security configuration enables vulnerability alerts and automated security fixes, while private vulnerability reporting availability depends on GitHub's plan/repository visibility rules.

## Related

- [Artifacts and npm package layout](../reference/artifacts-and-packages.md)
- [How prebuilt binary distribution works](prebuilt-distribution.md)
- [Publish platform packages](../how-to/publish-platform-packages.md)
