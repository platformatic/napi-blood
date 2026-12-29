# Export buffers, objects, and classes

This guide shows how to pass binary data, structured values, and stateful objects between JavaScript and Blood. It assumes you can already [add an exported function](add-an-exported-function.md). As there, `napi-blood build` registers everything you derive; you write no thunks or registration code.

## Pass binary data with `napi.Buffer`

Use `napi.Buffer` for bytes. `Vec<u8>` still maps to a JavaScript array of numbers, which is slow for anything large.

```blood
@derive(napi.Export)
pub fn reverse(input: napi.Buffer) -> napi.Buffer {
    let out = Vec.new<u8>()
    let n = input.data.len()
    for i in 0..n { out.push(input.data[n - 1 - i]) }
    napi.Buffer.from_vec(move out)
}
```

```js
addon.reverse(Buffer.from('hello')).toString() // 'olleh'
addon.reverse(new Uint8Array([1, 2, 3]))       // <Buffer 03 02 01>
```

- A `napi.Buffer` parameter accepts a `Buffer`, any `TypedArray`, a `DataView`, or an `ArrayBuffer`. A returned `napi.Buffer` is always a Node.js `Buffer`.
- The bytes are copied once in each direction. Blood never holds a pointer into JavaScript memory, and JavaScript never sees Blood memory.
- `Option<napi.Buffer>` works for parameters and returns.

## Pass structured values with `@derive(napi.Object)`

Derive `napi.Object` on a struct to pass it as a plain JavaScript object with one property per field:

```blood
@derive(napi.Object)
pub struct Point { pub x: f64, pub y: f64, pub label: Option<str> }

@derive(napi.Export)
pub fn translate(p: Point, dx: f64) -> Point {
    Point { x: p.x + dx, y: p.y, label: p.label.clone() }
}
```

```js
addon.translate({ x: 1, y: 2 }, 3) // { x: 4, y: 2, label: null }
```

- Field types can be numbers, `bool`, `str`, `napi.Buffer`, other `napi.Object` structs, and `Option` or `Vec` of any of those, nested as deeply as you like.
- Once a type implements `napi.Object`, it also works in signatures the scalar helpers do not cover, such as `Vec<Point>`, `Option<Point>`, or `Vec<Vec<i64>>`.
- When reading an object, a missing property is `.None` for an `Option` field and an error for any other field. Extra properties are ignored. Integer fields refuse fractional and out-of-range numbers.
- Property names are the Blood field names, unchanged.
- Objects are copied by value. To share state that JavaScript can mutate over time, use a class.

## Keep state in a class

A class is a Blood struct that lives behind a JavaScript instance. Derive `napi.Constructor` on a function that returns the struct, and `napi.Method` on functions that take it as their first parameter:

```blood
pub struct Counter { count: i64 }

@derive(napi.Constructor)
pub fn counter_new(start: i64) -> Counter { Counter { count: start } }

@derive(napi.Method)
pub fn counter_add(mut c: Counter, n: i64) -> i64 {
    c.count = c.count + n
    c.count
}

@derive(napi.Method)
pub fn counter_value(c: Counter) -> i64 { c.count }
```

Declare the first parameter `mut` when the method changes the instance. The build registers the class under the name of the struct:

```js
const counter = new addon.Counter(10)
counter.add(5)   // 15
counter.value()  // 15
```

The class struct needs no derive, and its fields can be private and of any type. The Blood value is dropped when the JavaScript instance is garbage collected.

### How methods are named

The JavaScript name of a method comes from the name of the Blood function, in both the registration and `index.d.ts`:

| Blood function | Class | JavaScript method |
| --- | --- | --- |
| `counter_add` | `Counter` | `add` (the `counter_` prefix is dropped) |
| `Counter.add` | `Counter` | `add` |
| `bump` | `Counter` | `bump` |

Prefer the `counter_add` form. Wrapper names use only the last segment of a function name, so `Counter.add` and `Stack.add` would both generate `Method_for_add` and collide.

### Limits

- At most 65,535 class instances can be alive at once. Creating more throws `ERR_BLOOD_INSTANCES`. Instances are released by garbage collection, so a tight loop that creates many short-lived instances without returning to the event loop can reach the limit.
- A method cannot run on an instance that is already inside another method call.
- Methods cannot take or return class instances. Pass the data as a `napi.Object` struct instead.
- There are no getters, setters, or static methods yet. For a static member, create a function with `napi.create_function` and attach it to the class with `napi.set_property`.

## Verify

Rebuild and check both the behaviour and the generated declarations:

```sh
napi-blood build --platform --release
```

```ts
export interface Point {
  x: number
  y: number
  label?: string | null
}
export declare function reverse(input: Uint8Array): Buffer
export declare function translate(p: Point, dx: number): Point
export declare class Counter {
  constructor(start: number)
  add(n: number): number
  value(): number
}
```

## Troubleshooting

- ``no impl of `napi.Object` for `<type>` `` at a `@derive(napi.Export)` site means a parameter or return type is a struct without `@derive(napi.Object)`.
- A thrown error with code `ERR_BLOOD_TRAP` means the Blood code trapped, for example on an index out of range. The message names the function and source line.
- `ERR_BLOOD_CONSTRUCT` means the class was called without `new`.
- If a method is `undefined` in JavaScript but present in `index.d.ts`, the registration is stale or hand-written: build with `napi-blood build`, and if your source defines `napi_register_module_v1` itself, register the method there with `napi.define_method`.
- ``Class `X` has `@derive(napi.Method)` functions but no `@derive(napi.Constructor)` function`` from the build means the class cannot be registered. Add a constructor that returns `X`.

## Related

- [`napi` runtime reference](../reference/napi-runtime.md)
- [How TypeScript declarations are generated](../explanation/type-definitions.md)
