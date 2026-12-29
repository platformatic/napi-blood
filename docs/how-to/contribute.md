# Contribute to napi-blood

This guide shows how to set up a development checkout, run the tests, and make changes safely. It assumes familiarity with Node.js 22+ TypeScript (native type stripping) and basic Blood syntax.

## Prerequisites

- Node.js 22.13+ or 23.5+ (Node 24 recommended; this repository's CI runs Node 22, 24 and 26).
- npm 10+.
- A Blood compiler (`blood`) on `PATH` when working on the Blood `napi/` runtime crate or running end-to-end builds. Set `BLOOD_BIN` to override the binary location. Without it, `npm test` skips the end-to-end tests in `tests/e2e.spec.ts`; CI installs the version pinned as `BLOOD_VERSION` in `.github/workflows/ci.yml` and fails when `blood` is missing.
- `clang`/a C toolchain for building native artifacts in end-to-end checks.
- Git.

## 1. Install dependencies

```sh
git clone git@github.com:platformatic/napi-blood.git
cd napi-blood
npm install
```

The project uses Node's native type stripping: `.ts` files import each other with explicit `.ts` extensions, and development needs no build step: run `node src/cli.ts`. The published package is different. Node.js refuses to strip types under `node_modules`, so `npm run build` compiles `src/` to `dist/` with `tsc`, and `bin`, `main` and `exports` in `package.json` point there. `prepare` runs the build on `npm install` and for Git dependencies; the release workflow runs it before publishing. The build does not type-check (`noCheck`).

## 2. Run the test suite

```sh
npm test
```

Tests use `ava` with `extensions: ["ts"]`, `files: ["tests/**/*.spec.ts"]`, `workerThreads: false`, and a 5-minute timeout. Test files whose names start with `_` are ignored by ava.

Some tests run `blood` or build scratch projects; ensure `blood` is installed or those tests will be skipped/fail depending on the test. The permanent suite lives in `tests/napi-blood.spec.ts` and covers derivation/typegen, WASI metadata, Node engine helpers, build flag validation, platform manifests, and project scaffolding.

## 3. Validate a change

- Run `npm test`.
- If you changed CLI options, check `node src/cli.ts <command> --help` and update `docs/reference/cli.md`.
- If you changed config fields, update `src/utils/config.ts` and `docs/reference/configuration.md`.
- If you changed the Blood runtime API in `napi/src/lib.blood`, update `napi/napi_shim.c` for any new N-API symbol and `docs/reference/napi-runtime.md`.
- Run a manual smoke build against a scratch project:

  ```sh
  node src/cli.ts new /tmp/nb-check --name nb-check --min-node-api 8 --no-interactive
  cd /tmp/nb-check
  blood check nb_check
  node /path/to/napi-blood/src/cli.ts build --platform --release
  node -e "console.log(require('.').add(20, 22))"
  ```

  Replace `/path/to/napi-blood` with your checkout location.

## 4. Keep TypeScript and Blood conventions

TypeScript side:

- Use native type stripping, `import type` for type-only imports, and explicit `.ts` extensions on relative imports.
- Prefer `const` objects/arrays over enums; avoid namespaces and constructor parameter properties.
- Keep napi-rs-compatible messages and npm/package validation behaviour intact when porting changes.

Blood side:

- `needs` blocks come before `fails` blocks; there is no `let mut`—use `mut` at call sites and functions with `mut` parameters where required.
- Mutability on function parameters must match the call site (`mut f1`).
- Blood `str` concatenation uses interpolation (`"Hello, ${name}"`) or `.clone()` plus `.push`, not `+`.
- New N-API functions require three coordinated changes: an extern declaration in `napi/src/lib.blood`, an implementation in `napi/napi_shim.c` (using `dlsym`/`GetProcAddress` on the shim symbols), and a helper function (often with `@deriver`'s `uses:` list when generated wrappers should use it).
- Generated wrapper code must not use `std.Unsafe`; expose safe helpers from the runtime crate instead.

## 5. Run a Blood end-to-end check

If you are modifying `napi/`:

```sh
cd /tmp/nb-check
blood check nb_check
node /path/to/napi-blood/src/cli.ts build --release --platform --target x86_64-unknown-linux-gnu
node -e "const addon = require('.'); console.log(Object.keys(addon), addon.add(20,22))"
```

Run `napi-blood create-npm-dirs` as well if you touched manifest generation.

## 6. Open a pull request

- Keep changes focused and include or update tests in `tests/napi-blood.spec.ts`.
- Describe user-facing changes and update the relevant tutorial/how-to/reference/explanation page.
- Report security issues privately as described in `.github/SECURITY.md` rather than opening a public issue.

## Related

- [Architecture](../explanation/architecture.md)
- [Blood project and runtime reference](../reference/blood-manifest.md)
- [Programmatic API](../reference/programmatic-api.md)
