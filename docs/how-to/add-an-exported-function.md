# Add an exported function

This guide shows how to expose another Blood function to JavaScript from an existing `napi-blood` project. It assumes the project builds and loads successfully (see the [tutorial](../tutorials/build-your-first-addon.md)).

## Supported Blood signatures

The `@derive(napi.Export)` deriver generates the wrapper for a `pub fn` whose parameters and return type are supported:

- scalar types: `i8`, `i16`, `i32`, `i64`, `u8`, `u16`, `u32`, `u64`, `f32`, `f64`, `bool`, `str`,
- `()` (returned as `undefined`),
- `Option<T>` and `Vec<T>` where `T` is one of the scalar/string types above,
- `napi.Buffer`, `@derive(napi.Object)` structs, and nested `Option`/`Vec` types; see [Export buffers, objects, and classes](export-buffers-objects-and-classes.md).

JavaScript passes integers and floats as `number`, arrays as JS arrays, and strings as strings. `Option.None` is returned as `null`, and parameter `Option` values accept both `null` and `undefined`. See the [`napi` runtime reference](../reference/napi-runtime.md) for the exact marshalling rules.

## 1. Write the Blood function

Add a function annotated with `@derive(napi.Export)` in `src/lib.blood`. For example, add `greet`:

```blood
@derive(napi.Export)
pub fn greet(name: str) -> str needs { napi.Napi } {
    "Hello, ${name}!"
}
```

Functions must declare `needs { napi.Napi }` so the generated wrapper can call the N-API runtime.

## 2. Rebuild and verify


```sh
napi-blood build --platform --release
node -e "const addon = require('.'); console.log(addon.greet('Ada'))"
```

Expected output:

```text
Hello, Ada!
```

The build also registers the function with Node.js: it rewrites `src/napi_generated.blood`, which holds the callback thunk for every export and the `napi_register_module_v1` entry point. Commit that file and do not edit it; see [Registering exports](../reference/blood-manifest.md#registering-exports).

Rebuild also refreshes `index.d.ts`; it should now contain declarations for both `add` and `greet`:

```ts
export declare function add(a: number, b: number): number
export declare function greet(name: string): string
export declare const __napiBindingTarget: 'native'
```

## Troubleshooting

- An error ``no impl of `napi.Object` for `<type>` `` means the signature uses a type the runtime cannot convert. Structs need `@derive(napi.Object)`.
- A thrown error with code `ERR_BLOOD_TRAP` means the Blood code trapped; the message names the function and source line.
- If Node reports `addon.greet is not a function`, the registration is stale: build with `napi-blood build` rather than `blood build`, and check that the function has `@derive(napi.Export)`. If your source defines `napi_register_module_v1` itself, the CLI leaves registration to you.
- The build regenerates type definitions from the Blood sources, not from the `.node` binary, so keep the `@derive(napi.Export)` annotation on exported functions.

## Related

- [`napi` runtime reference](../reference/napi-runtime.md)
- [Blood project and runtime reference](../reference/blood-manifest.md)
- [How TypeScript declarations are generated](../explanation/type-definitions.md)
