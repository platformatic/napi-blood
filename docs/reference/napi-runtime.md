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
- Error throwing: `blood_napi_throw_blood_error`, `blood_napi_throw_error`.
- Bytes: `blood_napi_get_bytes_len`, `blood_napi_copy_bytes`, `blood_napi_create_buffer`.
- Objects: `blood_napi_value_kind`, `napi_create_object`, `napi_get_property_names`, `napi_get_property`.
- Async functions: `blood_napi_async_phase`, `blood_napi_async_job`, `blood_napi_async_settles`, `blood_napi_async_env`, `blood_napi_async_start`, `blood_napi_async_resolve`, `blood_napi_async_reject`.
- Classes: `blood_napi_define_class`, `blood_napi_define_method`, `blood_napi_wrap`, `blood_napi_unwrap`, `blood_napi_class_store`, `blood_napi_class_set_store`, `blood_napi_instance_store`, `blood_napi_instance_index`, `blood_napi_is_finalize`, `blood_napi_finalize_store`, `blood_napi_finalize_index`, `blood_napi_finalize_is_class`.

The `napi/napi_shim.c` file implements all symbols with lazy lookup: `dlsym(RTLD_DEFAULT, name)` on non-Windows platforms, and `GetModuleHandleA`/`GetProcAddress` (falling back to `node.dll`) on Windows.

## Utility functions

| Function | Signature / behaviour |
| --- | --- |
| `check_args(env, info, want)` | Reads the callback argument count and compares it to `want` (`u64`). On mismatch throws `ERR_BLOOD` with message `Blood native function failed` and fails with `Error { status: -1 }`. |
| `throw_blood_error(env)` | Calls `blood_napi_throw_blood_error`, which invokes `napi_throw_error(env, "ERR_BLOOD", "Blood native function failed")`. |
| `throw_error(env, code, message)` | Throws a JavaScript `Error` with the given code and message. The first error thrown during a call wins, so throw before failing to replace the generic `ERR_BLOOD` error. |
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

## Buffers

`napi.Buffer` is `pub struct Buffer { pub data: Vec<u8> }` with `Buffer.new()`, `Buffer.from_vec(move data)`, `Buffer.from_slice(bytes)`, `Buffer.into_vec(move b)`, `Buffer.len(b)` and `Buffer.is_empty(b)`.

| Function | Behaviour |
| --- | --- |
| `get_bytes_value(env, value)` | Copies the bytes of a `Buffer`, `TypedArray`, `DataView` or `ArrayBuffer` into a `Vec<u8>`. A typed array contributes its raw bytes in platform byte order. Any other value fails with `status: 1`. |
| `put_bytes(env, bytes)` | Creates a Node.js `Buffer` holding a copy of a `[u8]` slice (`napi_create_buffer_copy`). |
| `get_buffer_value(env, value)`, `get_buffer(env, info, index)`, `put_buffer(env, value)` | The same for `napi.Buffer`. |
| `get_option_buffer(env, info, index)`, `put_option_buffer(env, value)` | `null`/`undefined` map to `Option.None`; `Option.None` is written as `null`. |

## JavaScript values as data: `napi.JsValue`

Blood traits cannot use services, so a trait method cannot call Node-API. Structured values therefore cross in two steps: the runtime copies between the engine and a `napi.JsValue`, and the pure `napi.Object` trait converts between a `JsValue` and a Blood type.

```blood
pub enum JsValue {
    Undefined, Null,
    Bool { value: bool }, Number { value: f64 }, Str { value: str },
    Bytes { value: Vec<u8> }, Array { items: Vec<JsValue> }, Object { props: JsProps },
}
pub struct JsProp { pub key: str, pub value: JsValue }
pub struct JsProps { pub items: Vec<JsProp> }
```

| Function | Behaviour |
| --- | --- |
| `get_js_value(env, value)` | Copies a JavaScript value into a `JsValue`. Objects contribute their enumerable string-keyed properties. Functions, symbols, bigints and externals become `Undefined`. Nesting deeper than `MAX_JS_DEPTH` (64), which includes cyclic values, fails with `status: -4`. |
| `put_js_value(env, value)` | Creates the JavaScript value. Properties whose value is `Undefined` are left out of the object. |
| `JsProps.new()`, `.len()`, `.push(key, move value)`, `.take(key)`, `.into_object()`, `JsProps.from_value(move v)` | Build and take apart objects. `take` removes a property and returns `Undefined` when it is absent; `from_value` fails with `status: -3` for a non-object. |

## `napi.Object`

```blood
pub trait Object {
    fn to_js(x: Self) -> JsValue;
    fn from_js(move v: JsValue) -> Self from {} fails { Error };
}
```

The runtime implements `Object` for `i8`–`i64`, `u8`–`u64`, `f32`, `f64`, `bool`, `str`, `napi.Buffer`, `napi.JsValue`, `Option<T: Object>` and `Vec<T: Object>`.

- Integer types accept only JavaScript numbers that are integers within the type's range (`status: -1` otherwise). A value of the wrong kind fails with `status: -3`.
- `Option<T>` reads `null` and `undefined` as `Option.None` and writes `Option.None` as `null`.
- `napi.JsValue` converts to itself, for fields and parameters that can hold any JavaScript value.

`@derive(napi.Object)` on a non-generic struct implements the trait: `to_js` writes one property per field, named after the field, and `from_js` reads each field's property. A missing property converts from `Undefined`, so it is `Option.None` for an `Option` field and a failure for any other; unknown properties are ignored. The deriver refuses enums, functions and generic structs.

`get_object<T: Object>(env, info, index)` and `put_object<T: Object>(env, value)` combine the two steps.

## Classes

| Function | Behaviour |
| --- | --- |
| `define_class(env, name, ctor)` | Calls `napi_define_class` with a `Constructor_for_<fn>` callback and returns the class. |
| `define_method(env, class_value, name, cb)` | Adds a `Method_for_<fn>` callback to the class prototype. |
| `create_function(env, name, cb)`, `define_function(env, object, name, cb)` | Create a function, and create one and attach it as `object[name]`. |
| `set_property(env, object, name, value)` | Sets `object[name] = value`; exports a class or adds a static member. |
| `class_wrap<T>(env, info, move value)` | Moves `value` into the class's instance store, attaches its index to `this` with `napi_wrap`, and returns `this`. Throws `ERR_BLOOD_CONSTRUCT` when called without `new`. |
| `class_handle(env, info)` | A token naming the instance attached to `this` (`napi_unwrap`). |
| `class_take<T>(raw)`, `class_put<T>(raw, move value)` | Take the instance value out of the store for one call and put it back. `class_take` fails with `status: -5` when the token does not belong to a `T` or the instance is already taken. |
| `is_finalize(env)`, `class_drop<T>(info)` | Used by generated constructors; see below. |

`T` must be `std.Storable`.

### Instance storage

Each class keeps the values of its instances in one `napi.Instances<T>`, a growable list held in a single `std.hot` box that the first construction creates. An instance is named by its class and its index in that list. The number of live instances is therefore bounded only by memory, and a class uses one `std.hot` slot however many instances it has. The index of a collected instance is reused.

The box is typed, so a method called on an instance of another class fails instead of misreading memory. Each environment that loads the addon, such as a worker thread, defines its own classes and has its own stores.

### Finalization

Blood cannot export a function with the Node-API finalizer signature per class. Instead the shim calls the class's constructor callback again when an instance is garbage collected, passing a sentinel `env` and a record naming the store and the index in place of the callback info. The same call, flagged as such, drops the store once the class and all its instances are gone. Generated constructors start with `if napi.is_finalize(env) { napi.class_drop<T>(info); return napi.Value.null() }`. The sentinel `env` must not be passed to any Node-API call.

## Traps

Every callback created through `blood_napi_create_function`, `define_method` or `define_class` runs through a trampoline in the shim. A Blood entry point that traps returns zero to C, which JavaScript would otherwise see as `undefined`; the trampoline checks `blood_last_trap_code()` after the call and throws an `Error` with code `ERR_BLOOD_TRAP` and the trap message. The check is compiled out on WebAssembly targets, where a trap is a WebAssembly trap. The `data` argument of `blood_napi_create_function` is ignored, because the trampoline uses that slot for the callback.

A raw extern op with a `mut result: Value` parameter traps if the handle is still null when the call returns, so a failing Node-API call can surface as `ERR_BLOOD_TRAP` rather than `ERR_BLOOD`.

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
5. Wraps the body in a catch with one arm per declared failure, which throws an error with that failure's code and message through `napi.throw_error` (see [Failures](#failures)), and a last arm that throws `ERR_BLOOD` via `napi.throw_blood_error`. Every arm returns a null value.

The deriver refuses:

- non-function targets: `only a function derives \`napi.Export\``,
- `mut` (in-out) parameters: `exported functions cannot take \`mut\` parameters`,
- a `()` parameter: ``unsupported parameter type `()` ``.

Each parameter and the return type is converted by the first helper that applies:

1. scalars, `bool` and `str`, alone or in one `Option` or `Vec`: the `get_<ty>` / `get_option_<ty>` / `get_vec_<ty>` helpers above, which read straight from Node-API;
2. `napi.Buffer` and `Option<napi.Buffer>`: `get_buffer` / `get_option_buffer`;
3. every other type: `get_object` / `put_object`, so the type must implement `napi.Object`. This covers derived structs and nested generics such as `Option<Vec<i64>>`, `Vec<Point>` or `Vec<napi.Buffer>`. A type without an impl is a compile error at the derive site: ``no impl of `napi.Object` for `<type>` ``.

A `()` return uses `put_unit`. A parameter declared `move` receives its argument by move.

## Failures

For each type in the `fails` clause of a derived function, the wrapper catches the failure and reports it under its own code. This applies to `napi.Export`, `napi.Constructor`, `napi.Method` and `napi.Async`.

| Failure type | Code |
| --- | --- |
| A struct `Name` | `ERR_<NAME>` |
| A variant `V` of an enum `Name` | `ERR_<NAME>_<V>` |
| A variant `V` of an enum named `Error` | `ERR_<V>` |
| `napi.Error`, a generic type, or anything that is not a struct or an enum | `ERR_BLOOD`, through the last arm |

Names are split into words at capitals and written in capitals joined by `_`: `PixelLimit` is `PIXEL_LIMIT`, and `HTTPError` is `HTTP`. A trailing `Error` in the type name is dropped before the code is made.

The message is the `message` field of the struct or variant when it has one of type `str` that is not `priv`; otherwise its doc comment; otherwise its name in lower-case words.

A synchronous wrapper throws with `napi.throw_error(env, code, message)`. An async wrapper records the pair with `napi.async_fail` and the promise rejects with an `Error` carrying them. An error thrown by the function itself with `napi.throw_error` before it fails still wins.

## `@derive(napi.Async)`

Generates `Async_for_<fn>`, a function that returns a `Promise`. Node-API calls the wrapper once from JavaScript; the shim then calls it twice more with a sentinel `env` and a request record in place of the callback info.

1. **Call**, on the JavaScript thread. `async_start(env, info, n)` checks the argument count, copies every argument into a `JsValue`, stores them in an `AsyncJob` in a shared `std.hot` box, creates the promise and queues the work with `napi_create_async_work`. A failure here throws `ERR_BLOOD` from the call.
2. **Run**, on a thread of the libuv pool. The wrapper takes the arguments with `async_args`, converts each with `async_arg<T>`, calls the function, and records the result with `async_done<T>` or `async_done_unit`. A declared failure is recorded with `async_fail`; any other failure, including an argument that does not convert, is recorded as `ERR_BLOOD`.
3. **Settle**, on the JavaScript thread. `async_finish` removes the job, converts the result with `put_js_value` and resolves the promise, or rejects it with an `Error` carrying the recorded code and message.

A trap during the run or while settling rejects the promise with `ERR_BLOOD_TRAP` and the trap message. The job is dropped in every case.

Every parameter type and the return type must implement `napi.Object`; `()` is allowed as a return type only. `mut` parameters are refused. Scalars that the synchronous wrapper reads directly go through `napi.Object` here, so an integer argument with a fraction, or out of range, rejects instead of being truncated. The wrapper must be registered as a plain function, not as a class method: the shim reads the callback from the function's `data` slot.

## `@derive(napi.Constructor)` and `@derive(napi.Method)`

Both derive from the same wrapper as `napi.Export` and convert arguments the same way.

- `@derive(napi.Constructor)` generates `Constructor_for_<fn>`. The function must return a named type, the class struct. The wrapper handles finalization first, then converts the arguments, calls the function and passes the result to `class_wrap`. It refuses other return types with `a constructor must return the class struct`.
- `@derive(napi.Method)` generates `Method_for_<fn>`. The first parameter is the instance and may be read-only or `mut`; the remaining parameters are the JavaScript arguments, and `check_args` expects only those. The wrapper converts the arguments, takes the instance with `class_handle` and `class_take`, calls the function, and puts the instance back in a `defer`, so it is returned even when the function fails. It refuses a missing or non-struct first parameter, and one taken by `move`.

Wrapper names use the last segment of the function name: `fn Counter.add` generates `Method_for_add`.

## TypeScript declaration mapping

`src/utils/blood.ts` parses `@derive(napi.Export)`, `@derive(napi.Constructor)` and `@derive(napi.Method)` functions and `@derive(napi.Object)` structs from Blood source and converts them to TypeScript declarations:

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
| `napi.Buffer` | `Uint8Array` as a direct parameter (or `Option` parameter); `Buffer` in returns, struct fields and `Vec` elements |
| a `@derive(napi.Object)` struct | `export interface <Name>`; `Option` fields are optional (`name?: T \| null`) |
| a class struct | `export declare class <Name>` with its constructor and methods; `private constructor()` when no constructor is derived |
| `(A, B, ...)` | `[A, B, ...]` |
| `napi.Value`, `napi.JsValue`, `std.ffi.CFn`, unknown/named types | `unknown` |

A method's JavaScript name is the function name without its `<class_in_snake_case>_` prefix (`counter_add` on `Counter` is `add`), or the last segment of a dotted name (`Counter.add`). A namespace prefix on a type (`demo.Point`) is ignored when matching it to a declared interface or class.

The runtime wrapper requires the declared argument count; the `?` emitted for `Option` parameters is a TypeScript convenience and does not make omitted trailing arguments bypass `check_args`.

## Related

- [Blood project and runtime reference](blood-manifest.md)
- [Add an exported function](../how-to/add-an-exported-function.md)
- [How TypeScript declarations are generated](../explanation/type-definitions.md)
- [Why the N-API shim and FFI layer exist](../explanation/napi-shim-and-ffi.md)
