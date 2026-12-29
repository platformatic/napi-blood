# napi-blood documentation

`napi-blood` builds Node.js native addons written in [Blood](https://bloodlang.org/) and packages them with the same prebuilt-binary workflow made popular by [`@napi-rs/cli`](https://github.com/napi-rs/napi-rs).

The documentation is organised using [Diátaxis](https://diataxis.fr/). Pick the section that matches what you need right now:

| I want to… | Read |
| --- | --- |
| Learn by building my first addon, step by step | [Tutorial: Build your first addon](tutorials/build-your-first-addon.md) |
| Solve a specific task | [How-to guides](how-to/README.md) |
| Look up an exact option, type, target, or file layout | [Reference](reference/README.md) |
| Understand why the tooling is designed this way | [Explanation](explanation/README.md) |

## Tutorials

- [Build your first addon](tutorials/build-your-first-addon.md) — create, compile, load, and package a working Blood addon.

## How-to guides

- [Add an exported function](how-to/add-an-exported-function.md)
- [Build prebuilt platform packages](how-to/build-prebuilt-packages.md)
- [Configure WASI and Emscripten targets](how-to/configure-wasi-and-emscripten.md)
- [Publish platform packages](how-to/publish-platform-packages.md)
- [Release napi-blood](how-to/release-napi-blood.md)
- [Rename a project](how-to/rename-a-project.md)
- [Integrate with CI](how-to/integrate-with-ci.md)
- [Contribute to napi-blood](how-to/contribute.md)

## Reference

- [CLI commands and options](reference/cli.md)
- [Configuration reference](reference/configuration.md)
- [Blood project and runtime reference](reference/blood-manifest.md)
- [`napi` runtime reference](reference/napi-runtime.md)
- [Supported targets](reference/targets.md)
- [Artifacts and npm package layout](reference/artifacts-and-packages.md)
- [Programmatic API](reference/programmatic-api.md)
- [Environment variables](reference/environment-variables.md)

## Explanation

- [Architecture](explanation/architecture.md)
- [Why the N-API shim and FFI layer exist](explanation/napi-shim-and-ffi.md)
- [How prebuilt binary distribution works](explanation/prebuilt-distribution.md)
- [How TypeScript declarations are generated](explanation/type-definitions.md)
- [Security model and validation](explanation/security-model.md)
- [Relationship to napi-rs](explanation/napi-rs-comparison.md)
