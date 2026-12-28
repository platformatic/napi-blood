# Add an exported function

This guide shows how to expose another Blood function to JavaScript from an existing `napi-blood` project. It assumes the project builds and loads successfully (see the [tutorial](../tutorials/build-your-first-addon.md)).

## Supported Blood signatures

The `@derive(napi.Export)` deriver generates the wrapper for a `pub fn` whose parameters and return type are supported:

- scalar types: `i8`, `i16`, `i32`, `i64`, `u8`, `u16`, `u32`, `u64`, `f32`, `f64`, `bool`, `str`,
- `()` (returned as `undefined`),
- `Option<T>` and `Vec<T>` where `T` is one of the scalar/string types above.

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

## 2. Add the callback thunk

Node-API callbacks have the signature `fn(env: napi.Env, info: napi.CallbackInfo) -> napi.Value`. The derive generates a function named `<Trait>_for_<fn>`, so export `greet` through a thunk:

```blood
@c_fn("blood_napi_cb_greet")
fn blood_napi_cb_greet(env: napi.Env, info: napi.CallbackInfo) -> napi.Value needs { napi.Napi } {
    Export_for_greet(env, info)
}
```

The symbol name must be unique within the addon.

## 3. Declare the symbol in an extern service

Add a matching `@c_symbol` declaration to the `NapiSymbols` extern service, returning a `std.ffi.CFn` callback pointer:

```blood
pub extern service NapiSymbols {
    @c_symbol("blood_napi_cb_add")
    fn cb_add() -> std.ffi.CFn<fn(napi.Env, napi.CallbackInfo) -> napi.Value>;

    @c_symbol("blood_napi_cb_greet")
    fn cb_greet() -> std.ffi.CFn<fn(napi.Env, napi.CallbackInfo) -> napi.Value>;
}
```

## 4. Register the function in `napi_register_module_v1`

Update the `register` function so the new function is created and attached to the exports object:

```blood
@export("napi_register_module_v1")
pub fn register(env: napi.Env, exports: napi.Value) -> napi.Value needs { napi.Napi, NapiSymbols } {
    let f1 = napi.Value.null()
    let _ = napi.Napi.blood_napi_create_function(env, "add", NapiSymbols.cb_add(), Option.None, mut f1)
    let _ = napi.Napi.blood_napi_set_named_property(env, exports, "add", f1)

    let f2 = napi.Value.null()
    let _ = napi.Napi.blood_napi_create_function(env, "greet", NapiSymbols.cb_greet(), Option.None, mut f2)
    let _ = napi.Napi.blood_napi_set_named_property(env, exports, "greet", f2)

    exports
}
```

Keep `api_version()` as it is unless you intentionally change the minimum Node-API version.

## 5. Rebuild and verify

```sh
napi-blood build --platform --release
node -e "const addon = require('.'); console.log(addon.greet('Ada'))"
```

Expected output:

```text
Hello, Ada!
```

Rebuild also refreshes `index.d.ts`; it should now contain declarations for both `add` and `greet`:

```ts
export declare function add(a: number, b: number): number
export declare function greet(name: string): string
export declare const __napiBindingTarget: 'native'
```

## Troubleshooting

- A derive error such as `unsupported parameter type` or `unsupported return type` means the signature uses a type the current deriver does not support.
- If Node reports `addon.greet is not a function`, confirm that the thunk is declared with `@c_fn`, listed in the `NapiSymbols` service with `@c_symbol`, and attached in `register`.
- The build regenerates type definitions from the Blood sources, not from the `.node` binary, so keep the `@derive(napi.Export)` annotation on exported functions.

## Related

- [`napi` runtime reference](../reference/napi-runtime.md)
- [Blood project and runtime reference](../reference/blood-manifest.md)
- [How TypeScript declarations are generated](../explanation/type-definitions.md)
