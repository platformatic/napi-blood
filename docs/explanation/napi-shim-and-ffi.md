# Why the N-API shim and FFI layer exist

Node addons normally link against Node.js's N-API symbols (or dynamically resolve them through `node-gyp`-provided settings) and export a registration function. Blood compiles native libraries as cdylibs with stricter symbol availability rules and does not provide a Node.js-specific ABI layer, so `napi-blood` supplies a thin runtime package that bridges the two.

## Why a C shim with dynamic lookup

On ELF platforms, a Blood cdylib does not permit undefined symbols by default. Node-API functions such as `napi_create_int64` are supplied by the Node.js executable at load time, not by a library linkable at build time. To compile the addon without unresolved symbol errors, `napi/napi_shim.c` defines wrapper functions with the N-API names:

- On Linux/ELF, each wrapper resolves the real symbol lazily with `dlsym(RTLD_DEFAULT, name)`.
- On Windows, each wrapper checks the current module with `GetModuleHandleA(NULL)` and falls back to `GetModuleHandleA("node.dll")`, then calls `GetProcAddress`.

The C wrappers are built into the Blood package via `common: Link { c_sources: ["napi_shim.c"] }`; `libs: ["dl"]` provides `dlsym` on Linux. Because the wrappers only resolve symbols when called, the addon also loads successfully in environments that do not expose every N-API symbol until the host process initializes them.

The `blood_napi_*` helpers add conversions Blood can call ergonomically—for example, `blood_napi_create_function` accepts a `[u8]` name slice and allocates a temporary null-terminated string, and `blood_napi_get_arg_count`/`blood_napi_get_arg` wrap `napi_get_cb_info`.

## Why callback thunks use `@c_fn` and `@c_symbol`

Node-API callbacks are C function pointers with the signature `napi_value (*)(napi_env, napi_callback_info)`. Blood's FFI model distinguishes `@c_fn`-annotated functions (which can be passed as C function pointers) from ordinary functions, and closures that need capabilities such as `napi.Napi` cannot simply be passed as direct function arguments. The registration that `napi-blood build` generates therefore uses the idiom:

1. `@derive(napi.Export)` generates `Export_for_<fn>` with the Node-API callback signature.
2. A `@c_fn("symbol")` thunk calls that generated wrapper.
3. An `extern service NapiSymbols` with `@c_symbol("symbol") fn cb() -> std.ffi.CFn<fn(napi.Env, napi.CallbackInfo) -> napi.Value>` exposes a `CFn` pointer value.
4. `napi_register_module_v1` passes that `CFn` to `napi.define_function` (or `define_class` / `define_method`), which creates the function and attaches it to the exports object.

Steps 2 to 4 are mechanical and identical for every export, which is why the CLI writes them to `napi_generated.blood` instead of asking for them by hand. They cannot live in the deriver itself: a derive expands next to one function, while the `NapiSymbols` service and `napi_register_module_v1` must list all of them.

This keeps the unsafe ABI boundary in the runtime crate and out of user helper code, and it lets the addon pass capabilities (`needs { napi.Napi }`) through the generated wrapper.

## Error and argument boundary

N-API reports errors through status codes, while Blood uses `fails { ... }` with a typed error value. The runtime translates between them:

- Helper functions return `Error { status: i32 }` when an N-API call returns non-zero, or synthetic status values `-1` (range/argument/negative u64 checks) and `-2` (invalid UTF-8).
- `check_args` verifies the JS argument count equals the declared parameter count. On mismatch it calls `napi_throw_error(env, "ERR_BLOOD", "Blood native function failed")` and fails.
- The generated wrapper catches each failure the function declares and throws an error whose code and message come from the failure type. Any other failure reaches a last arm, which calls `napi.throw_blood_error(env)` to throw `ERR_BLOOD`. Every arm returns a null `napi.Value`. Because JS exceptions are already pending, the return value is ignored by Node.

The code and the message of a declared failure cross the boundary, but its other fields do not. Failures of the runtime itself, such as a bad argument, still surface as `ERR_BLOOD` with a generic message, and their status code is only available to Blood-side callers.

## Why `Option` maps to `null` and `Vec` to JS arrays

The conversion helpers follow napi-rs conventions where practical:

- `Option<T>` is encoded as `null` by `put_option_*` (via `napi_get_null`), and both `null` and `undefined` are accepted as `Option.None` inputs using `napi_typeof` (kind 0 = undefined, 1 = null).
- `Vec<T>` is encoded as a JS array created with `napi_create_array_with_length` and filled with `napi_set_element`; decoding uses `napi_get_array_length` and `napi_get_element`.
- `()` is encoded as `undefined` via `napi_get_undefined`.
- Strings are UTF-8 byte slices copied through `napi_create_string_utf8`/`napi_get_value_string_utf8` rather than NUL-terminated C strings, avoiding interior-NUL issues and matching Blood's `str` representation.

Scalar helpers enforce range checks for narrower types and bridge `u64` through `f64` because the current API uses JS `number` for all numeric Blood types rather than BigInt. This is a documented trade-off: very large `u64` values lose integer precision in JavaScript.

## Boundaries and future work

The runtime covers scalars, strings, booleans, units, buffers, plain objects, classes, `Option` and `Vec`, and functions that return a promise. Callbacks as values, BigInt and enums are not derived yet. The shim can be extended incrementally: add raw N-API wrappers to `napi_shim.c` and the `Napi` extern service, add typed helpers to `src/lib.blood`, and extend `get_helper_name`/`put_helper_name` and the deriver uses list.

## Related

- [`napi` runtime reference](../reference/napi-runtime.md)
- [Blood project and runtime reference](../reference/blood-manifest.md)
- [Architecture](architecture.md)
