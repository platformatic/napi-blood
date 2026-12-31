# Throw typed errors and run functions asynchronously

This guide shows how to make a Blood failure reach JavaScript as an error with its own `code`, and how to export a function that returns a `Promise` and runs off the JavaScript thread.

## Prerequisites

- A project created with `napi-blood new` that builds with `napi-blood build`.
- The runtime in `napi/` from napi-blood 0.4.0 or later. napi-blood is tested with Blood 0.0.26.

## Throw an error with its own code

Declare the failure in the function's `fails` clause. Nothing else is needed:

```blood
/// Nothing is stored under that key.
pub struct MissingKey {}

pub struct TooLong { message: str }

@derive(napi.Export)
pub fn lookup(key: str) -> str fails { MissingKey, TooLong } {
    if key.len() > 8u64 { fail TooLong { message: "the key `${key}` is longer than 8 bytes" } }
    if key != "name" { fail MissingKey {} }
    "blood"
}
```

```js
try {
  lookup('nope')
} catch (err) {
  err.code // 'ERR_MISSING_KEY'
  err.message // 'Nothing is stored under that key.'
}
```

The code comes from the name of the failure type, written in capitals after `ERR_`. A trailing `Error` in the type name is left out.

| Failure | `code` |
| --- | --- |
| `struct MissingKey` | `ERR_MISSING_KEY` |
| `struct ParseError` | `ERR_PARSE` |
| `enum ParseError { Empty, BadDigit }` | `ERR_PARSE_EMPTY`, `ERR_PARSE_BAD_DIGIT` |
| `enum Error { Timeout }` | `ERR_TIMEOUT` |

The message is the first of these that exists:

1. the `message` field of the struct or variant, when it is a `str` and not `priv`;
2. the doc comment of the struct or variant;
3. its name in words, such as `out of range` for `OutOfRange`.

An enum gets one code per variant:

```blood
pub enum ParseError {
    /// The input is empty.
    Empty,
    BadDigit { pub message: str },
    OutOfRange { pub limit: i64 },
}

@derive(napi.Export)
pub fn parse_digits(text: str) -> i64 fails { ParseError } { digits(text)? }
```

The same holds for `@derive(napi.Constructor)`, `@derive(napi.Method)` and `@derive(napi.Async)` functions.

Failures the wrapper cannot name still throw the generic `ERR_BLOOD` error: `napi.Error`, generic failure types, a wrong number of arguments and an argument of the wrong type.

To choose the code yourself, call `napi.throw_error(env, code, message)` before failing. The first error thrown during a call wins.

## Return a promise

Use `@derive(napi.Async)` in place of `@derive(napi.Export)`:

```blood
@derive(napi.Async)
pub fn sum_async(xs: Vec<i64>) -> i64 {
    let total: i64 = 0i64
    for i in 0..xs.len() { total = total + xs[i] }
    total
}
```

```js
const total = await sum_async([1, 2, 3]) // 6
```

```ts
export declare function sum_async(xs: Array<number>): Promise<number>
```

The call copies its arguments and returns at once. The function then runs on a thread of the libuv pool, so the event loop keeps running, and the promise settles with the result.

- A declared failure rejects the promise with the same `code` and `message` a synchronous function would throw.
- An argument of the wrong type rejects with `ERR_BLOOD`. A wrong number of arguments throws `ERR_BLOOD` from the call itself.
- A trap rejects with `ERR_BLOOD_TRAP`.

### Limits

- Every parameter type and the return type must implement `napi.Object`. Scalars, `bool`, `str`, `napi.Buffer`, `@derive(napi.Object)` structs and `Option` / `Vec` over them all do.
- The function runs off the JavaScript thread, so it cannot take `napi.Env` or `napi.Value`, and it cannot be a class method.
- The pool has four threads by default. Set `UV_THREADPOOL_SIZE` before Node.js starts to change it.
- Arguments and results are copied, so a large `napi.Buffer` is copied once in each direction.

## Troubleshooting

- ``no impl of `napi.Object` for `<type>` `` at a `@derive(napi.Async)` site means a parameter or return type is a struct without `@derive(napi.Object)`.
- A test that expected `ERR_BLOOD` from a function with a `fails` clause now gets the code of the failure. This changed in 0.4.0.

## Related

- [`napi` runtime reference](../reference/napi-runtime.md)
- [Export buffers, objects, and classes](export-buffers-objects-and-classes.md)
