# napi-blood

Node-API native addon tooling for the [Blood](https://bloodlang.org/) programming language, modeled on [`@napi-rs/cli`](https://github.com/napi-rs/napi-rs).

## Highlights

- `napi-blood new` scaffolds a Blood workspace (`package.blood`, `workspace.blood`, `napi/` runtime crate) with pre-configured build and publish metadata.
- `napi-blood build` compiles Blood packages with `blood build --emit cdylib`, writes platform artifacts, generates CommonJS/ESM loaders, TypeScript declarations, and WASI/Emscripten loaders.
- `napi-blood artifacts`, `create-npm-dirs`, `pre-publish`, `rename`, `universalize`, and `version` implement the napi-rs-style prebuilt binary workflow with platform-specific optional npm packages.
- The `napi/` Blood package provides N-API handles, `@derive(napi.Export)` wrappers, and JS value conversions for scalars, strings, booleans, `Option<T>`, and `Vec<T>`.
- `@derive(napi.Async)` exports a function that returns a `Promise` and runs on the libuv thread pool, and a failure declared in `fails` reaches JavaScript as an `Error` with its own `code`.
- `napi.Buffer` passes bytes as a Node.js `Buffer`, `@derive(napi.Object)` passes structs as plain objects, and `@derive(napi.Constructor)` / `@derive(napi.Method)` expose a Blood struct as a JavaScript class.

## Usage

```sh
napi-blood new my-addon --no-interactive
cd my-addon
napi-blood build --platform --release
node -e "console.log(require('.').add(20, 22))"
```

## Documentation

Documentation follows the [Diátaxis](https://diataxis.fr/) framework and lives under [`docs/`](docs/README.md):

- [Tutorial: Build your first addon](docs/tutorials/build-your-first-addon.md)
- [How-to guides](docs/how-to/README.md)
- [Reference](docs/reference/README.md)
- [Explanation](docs/explanation/README.md)

## Agent skill

An agent skill for building and publishing Blood Node-API addons ships in [`.agents/skills/napi-blood/SKILL.md`](.agents/skills/napi-blood/SKILL.md).

## Publishing

Releases are published from GitHub Actions using npm trusted publishing (OIDC) and provenance. Trigger the `Publish release` workflow with a version (via the Actions UI or CLI):

```sh
gh workflow run publish.yml --repo platformatic/napi-blood --ref main -f version=patch

# or use the helper script
./scripts/release.sh patch

# prerelease
./scripts/release.sh 0.2.0-rc.1 --prerelease
```

The workflow runs tests, bumps `package.json`/`package-lock.json`, commits and tags the release, publishes to npm, and creates the GitHub release. See [Release napi-blood](docs/how-to/release-napi-blood.md) for details.

## Development

```sh
npm test
```
