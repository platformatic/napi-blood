# `napi` runtime reference

The embedded `napi` Blood package (`napi/src/lib.blood` and `napi/napi_shim.c`) provides the FFI layer and conversion helpers used by `@derive(napi.Export)` wrappers. This page documents the public runtime surface and the generated wrapper contract.

## Handles and error type

| Type | Definition | Purpose |
| --- | --- | --- |
| `napi.Env` | `@repr(transparent) @derive(Copy, Eq) pub struct Env { priv raw: u64 }` | Opaque Node-API `napi_env`. Construct with `Env.from_raw(raw)` (requires `std.Unsafe`), read with `.raw()`, or use `Env.null()`. |
| `napi.Value` | opaque wrapper around `u64` | Opaque Node-API `napi_value`. Construct with `Value.from_raw(raw)` (`std.Unsafe`), read with `.raw()`, or use `Value.null()`. |
| `napi.CallbackInfo` | opaque wrapper around `u64` | Opaque Node-API `napi_callback_info`. Construct with `CallbackInfo.from_raw(raw)` (`std.Unsafe`) or read with `.raw()`. |
| `napi.Error` | `@derive(Copy, Show) pub struct Error { pub status: i32 }` | Error returned by runtime helpers when an N-API call reports a non-zero status (or `-1`/`-2` for range/UTF-8 conversion failures). |

## Raw `Napi` extern service

`src/lib.blood` declares an `extern service Napi` with the N-API entry points used by the runtime. All have the form `fn <name>(...) -> i32 = "<symbol>"` unless noted:

- Scalar creation/reading: `napi_create_int64`, `napi_create_int32`, `napi_create_uint32`, `napi_create_double`, `napi_get_boolean`, `napi_get_undefined`, `napi_get_null`, `napi_get_value_int64`, `napi_get_value_int32`, `napi_get_value_uint32`, `napi_get_value_double`, `napi_get_value_bool`.
- Strings: `napi_create_string_utf8`, `napi_get_value_string_utf8`.
- Functions and properties: `napi_create_function`, `blood_napi_create_function`, `napi_set_named_property`, `blood_napi_set_named_property`. The `blood_napi_*` variants accept `[u8]` names and convert them to null-terminated C strings in the shim.
- Callback argument access: `blood_napi_get_arg_count`, `blood_napi_get_arg` (implemented with `napi_get_cb_info`).
- Arrays: `napi_get_array_length`, `napi_get_element`, `napi_create_array_with_length`, `napi_set_element`.
- Type inspection: `napi_typeof`.
- Error throwing: `blood_napi_throw_blood_error`.

The `napi/napi_shim.c` file implements all symbols with lazy lookup: `dlsym(RTLD_DEFAULT, name)` on non-Windows platforms, and `GetModuleHandleA`/`GetProcAddress` (falling back to `node.dll`) on Windows.

## Utility functions

| Function | Signature / behaviour |
| --- | --- |
| `check_args(env, info, want)` | Reads the callback argument count and compares it to `want` (`u64`). On mismatch throws `ERR_BLOOD` with message `Blood native function failed` and fails with `Error { status: -1 }`. |
| `throw_blood_error(env)` | Calls `blood_napi_throw_blood_error`, which invokes `napi_throw_error(env, "ERR_BLOOD", "Blood native function failed")`. |
| `is_nullish(env, value)` | Returns `true` when `napi_typeof` reports `undefined` (0) or `null` (1). |
| `put_null(env)` | Creates a JS `null` value via `napi_get_null`. |
| `put_unit(env)` | Creates JS `undefined` via `napi_get_undefined`. |
| `get_<ty>_value(env, value)` | Converts a `napi.Value` to a Blood scalar/string/bool. Available for `i8`, `i16`, `i32`, `i64`, `u8`, `u16`, `u32`, `u64`, `f32`, `f64`, `bool`, `str`. |
| `get_<ty>(env, info, index)` | Reads argument `index` from `CallbackInfo` and converts it with `get_<ty>_value`. Same type list. |
| `put_<ty>(env, value)` | Converts a Blood scalar/string/bool to a `napi.Value`: `i8`, `i16`, `i32`, `i64`, `u8`, `u16`, `u32`, `u64`, `f32`, `f64`, `bool`, `str`. |
| `get_option_<ty>(env, info, index)` | Returns `Option.None` when argument `index` is `null`/`undefined`; otherwise `Option.Some { value }` using `get_<ty>`. |
| `put_option_<ty>(env, value)` | `Option.Some` maps through `put_<ty>`; `Option.None` maps to JS `null` via `put_null`. |
| `get_vec_<ty>(env, info, index)` | Reads a JS array argument of length `napi_get_array_length` and converts each element with `get_<ty>_value` into `Vec<T>`. |
| `put_vec_<ty>(env, value)` | Creates a JS array with `napi_create_array_with_length` and fills elements with `put_<ty>`. |
| `put_value(env, value)` | Returns the `Value` unchanged after propagating any error path (helper for wrappers). |

`<ty>` in the option/vector helpers is one of `i8`, `i16`, `i32`, `i64`, `u8`, `u16`, `u32`, `u64`, `f32`, `f64`, `bool`, `str`.

### Scalar conversion details

- `i8`/`u8`/`i16`/`u16` read through `napi_get_value_int32` and enforce the type's inclusive range (`-128..127`, `0..255`, `-32768..32767`, `0..65535`), failing with `status: -1` outside the range.
- `i64` uses `napi_get_value_int64`; `u64` reads `i64` and fails if negative.
- `u32` uses `napi_get_value_uint32`; `i32` uses `napi_get_value_int32`; `f32`/`f64` use `napi_get_value_double` (with `f32` narrowing); `bool` uses `napi_get_value_bool`.
- `str` first queries length with `napi_get_value_string_utf8(..., null, 0, &len)`, allocates `len + 1` bytes, copies the UTF-8 bytes, and validates them with `std.text.from_utf8_slice`. Invalid UTF-8 fails with `status: -2`.
- Creation: `i64` uses `napi_create_int64`; `i32` uses `napi_create_int32`; `u32` uses `napi_create_uint32`; `f64`/`f32` use `napi_create_double`; `i8`/`i16` widen to `i32`, `u8`/`u16` widen to `u32`, and `u64` passes through `f64` (`value.to_f64()`). JavaScript receives these as numbers, not BigInt.

## `@derive(napi.Export)`

The deriver `derive_napi` is registered for the `Export` trait (`napi.Export`). It accepts only functions and generates a wrapper named `Export_for_<fn>` with the signature:

```blood
fn(env: napi.Env, info: napi.CallbackInfo) -> napi.Value
```

Wrapper behaviour:

1. Calls `check_args(env, info, <number of declared parameters>)`. The argument count must equal the number of declared parameters; pass `null` or `undefined` explicitly for `Option` parameters.
2. For each parameter, in order, calls the matching `get_<helper>` or `get_option_*`/`get_vec_*` helper with the argument index and binds it to a local named `__napi_arg_<i>`.
3. Calls the target function, propagating `fails` errors.
4. Converts the return value with the matching `put_*` helper (`()` becomes `put_unit`, returning `undefined`; `Option.None` becomes `null`; vectors become JS arrays).
5. Wraps the body in a catch that throws `ERR_BLOOD` via `napi.throw_blood_error` and returns a null value.

The deriver refuses:

- non-function targets: `only a function derives \`napi.Export\``,
- `mut` (in-out) parameters: `exported functions cannot take \`mut\` parameters`,
- unsupported scalar/nested types with `unsupported numeric type for @derive(napi.Export)`, `unsupported nested type for @derive(napi.Export)`, `unsupported parameter type for @derive(napi.Export)`, or `unsupported return type for @derive(napi.Export)`.

Supported shapes are scalars (`i8`–`f64`, `u8`–`u64`, `f32`, `f64`), `bool`, `str`, `()`, `Option<T>`, and `Vec<T>` where `T` is one of those scalar/string types. Nested generics such as `Option<Vec<i64>>` or `Vec<Option<i64>>` are not supported.

## TypeScript declaration mapping

`src/utils/blood.ts` parses `@derive(napi.Export)` functions from Blood source and converts signatures to TypeScript declarations:

| Blood type | TypeScript type |
| --- | --- |
| `()`, `Unit`, `unit` | `void` (returns only) |
| `bool` | `boolean` |
| `str`, `Str`, `std.text.Str`, `String` | `string` |
| `i8`–`i64`, `isize`, `u8`–`u64`, `usize`, `f16`, `f32`, `f64` | `number` |
| `Option<T>` parameter | `T | null | undefined` (parameter emitted as optional `name?: ...`) |
| `Option<T>` return | `T | null` |
| `Vec<T>`, `std.Vec<T>` | `Array<T>` |
| `[T]`, `[T; N]` | `Array<T>` |
| `std.buf.Buf<T>` | `Buffer` |
| `(A, B, ...)` | `[A, B, ...]` |
| `napi.Value`, `std.ffi.CFn`, unknown/named types | `unknown` |

The runtime wrapper requires the declared argument count; the `?` emitted for `Option` parameters is a TypeScript convenience and does not make omitted trailing arguments bypass `check_args`.

## Related

- [Blood project and runtime reference](blood-manifest.md)
- [Add an exported function](../how-to/add-an-exported-function.md)
- [How TypeScript declarations are generated](../explanation/type-definitions.md)
- [Why the N-API shim and FFI layer exist](../explanation/napi-shim-and-ffi.md)
