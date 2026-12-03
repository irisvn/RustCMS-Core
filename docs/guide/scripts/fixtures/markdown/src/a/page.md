# Page A

Page A explains `perpage_size` and **things**. Second sentence.

## Quick start {#creating-one}

See [B](../b.md#there), [here](#creating-one), [root](/b.md) and [out](https://example.com/x.md).
An image: ![shot](/img/shot.webp). Inline `[not](a-link.md)` stays, and ``[`not`](either.md)`` too.
Code in a label: [`Json<T>`](../b.md#there). Titles: [d]("../b.md" "B"), [s](../b.md 'B'), [p](../b.md (B)).
Angle: [a](<../b.md#there>). Parens: [q](../b.md?x=1#there), [e](../b), [404](/404.html).
<img src="/img/shot.webp" alt="shot"> and a [ref].

[ref]: ../b.md#there
[next]:
  ../b.md

Escaped: [x](../b.md "a \"q\" b"). HTML: <a HREF = "../b.md">b</a> <img src=/img/shot.webp>.
Code spanning lines: `x
[ref]: absent.md` stays.

- A list item, then a snippet indented four spaces:

    <<< @/../code.rs#shown

- ```md
  [in a list fence](absent.md)
  <<< not an import
  ```

>     [quoted indented code](absent.md)

> A quote.
>
>     [quote blank, then code](absent.md)

-     [code on the marker line](absent.md)

- ```md
  [list fence ended by the list](absent.md)
Back at the margin: [B again](../b.md).

<img alt="x src=missing.md" src="/img/shot.webp">
<img alt="x > y" src="/img/shot.webp">

- <<< @/../code.rs#shown

::: tip
```md
[in a container fence](absent.md)
:::

<<< @/../code.rs#shown{rust} [after the container]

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
