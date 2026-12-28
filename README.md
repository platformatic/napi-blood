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

## Development

```sh
npm test
```
