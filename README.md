# napi-blood

Node-API native addon tooling for the [Blood](https://bloodlang.org/) programming language, modeled on [`@napi-rs/cli`](https://github.com/napi-rs/napi-rs).

## Highlights

- `napi-blood new` scaffolds a Blood workspace (`package.blood`, `workspace.blood`, `napi/` runtime crate) with pre-configured build and publish metadata.
- `napi-blood build` compiles Blood packages with `blood build --emit cdylib`, writes platform artifacts, generates CommonJS/ESM loaders, TypeScript declarations, and WASI/Emscripten loaders.
- `napi-blood artifacts`, `create-npm-dirs`, `pre-publish`, `rename`, `universalize`, and `version` implement the napi-rs-style prebuilt binary workflow with platform-specific optional npm packages.
- The `napi/` Blood package provides N-API handles, `@derive(napi.Export)` wrappers, and JS value conversions for scalars, strings, booleans, `Option<T>`, and `Vec<T>`.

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

Releases are published to npm from GitHub Actions using npm trusted publishing (OIDC) and provenance. Run the release script from a clean `main` branch:

```sh
# first release (publishes the current 0.1.0 version)
./scripts/release.sh 0.1.0

# later releases
./scripts/release.sh patch
```

The first release bootstraps the package on npm and registers the trusted publisher (requires `npm login`); see [Release napi-blood](docs/how-to/release-napi-blood.md) for details.

## Development

```sh
npm test
```
