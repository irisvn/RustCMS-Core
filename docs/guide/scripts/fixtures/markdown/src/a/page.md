# Page A

Page A explains `perpage_size` and **things**. Second sentence.

## Quick start {#creating-one}

See [B](../b.md#there), [here](#creating-one), [root](/b.md) and [out](https://example.com/x.md).
An image: ![shot](/img/shot.webp). Inline `[not](a-link.md)` stays, and ``[`not`](either.md)`` too.
Code in a label: [`Json<T>`](../b.md#there). Titles: [d]("../b.md" "B"), [s](../b.md 'B'), [p](../b.md (B)).
Angle: [a](<../b.md#there>). Parens: [q](../b.md?x=1#there), [e](../b), [404](/404.html).
<img src="/img/shot.webp" alt="shot"> and a [ref].

[ref]: ../b.md#there

1. A step:

   <<< @/../code.rs#shown{rust} [src/[main].rs]

2. Next.

```md
<<< @/../code.rs#shown
[inside](fence.md)
```

````md
```rust
[still inside](absent.md)
```
````

    <<< @/../code.rs#indented-code-not-an-import
    [indented](absent.md)
