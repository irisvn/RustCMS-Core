// The checks fail on broken input (fixtures in scripts/fixtures).
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'

const run = (script, arg) => {
  try {
    execFileSync('node', [new URL(script, import.meta.url).pathname, arg], { stdio: 'pipe', env: { ...process.env, DOCS_BASE: '/' } })
    return ''
  } catch (e) {
    return String(e.stderr)
  }
}
const fixture = (name) => new URL(`fixtures/${name}`, import.meta.url).pathname

const snippets = run('check-snippets.mjs', fixture('snippets'))
assert.match(snippets, /page\.md:3: no region missing/)
assert.match(snippets, /page\.md:13: no region hashed/)
assert.match(snippets, /page\.md:15: no region mixed/)
assert.match(snippets, /page\.md:17: region empty is empty/)
assert.doesNotMatch(snippets, /page\.md:19/)
assert.match(snippets, /page\.md:5: import a #region/)
assert.match(snippets, /page\.md:7: no file/)
assert.doesNotMatch(snippets, /inside-a-fence/)
assert.match(snippets, /front\.md:8: no region after-front/, 'line numbers kept after front matter')
assert.doesNotMatch(snippets, /in-front/, 'front matter is not Markdown')

const site = run('check-site.mjs', fixture('site'))
assert.match(site, /link \.\/a\/page\.html#nowhere reaches no heading/)
assert.match(site, /link \.\/missing\.html reaches no page/)
assert.match(site, /image \/img\/missing\.webp is missing/)
assert.match(site, /404\.html is missing/)
assert.doesNotMatch(site, /#there|example\.com/)
{
  let kit = ''
  try {
    execFileSync('node', [new URL('check-kit.mjs', import.meta.url).pathname, fixture('site'), fixture('kit')], { stdio: 'pipe' })
  } catch (e) {
    kit = String(e.stderr)
  }
  assert.match(kit, /AGENTS\.md: a\/page\.html#nowhere reaches no heading/)
  assert.match(kit, /AGENTS\.md: missing\.html reaches no page/)
  assert.doesNotMatch(kit, /#there|index\.html|<page>/)
}

// Markdown export: imports, links, images, headings, contents, llms.txt.
{
  const { mkdtempSync, readFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const out = mkdtempSync(join(tmpdir(), 'rustcms-md-'))
  const markdown = (sidebar) => {
    try {
      execFileSync('node', [new URL('markdown.mjs', import.meta.url).pathname, fixture('markdown/src'), out], {
        stdio: 'pipe',
        env: { ...process.env, DOCS_BASE: '/RustCMS/v/1.2.3/', DOCS_VERSION: '1.2.3', DOCS_SIDEBAR: fixture(`markdown/${sidebar}`) },
      })
      return ''
    } catch (e) {
      return String(e.stderr)
    }
  }
  try {
    assert.equal(markdown('sidebar.ts'), '')
    const site = 'https://irisvn.github.io/RustCMS/v/1.2.3/'
    const a = readFileSync(join(out, 'md/a/page.md'), 'utf8')
    const has = (text, what) => assert.ok(a.includes(text), `${what}: ${text}\n${a}`)
    assert.match(a, /^## Quick start$/m)
    has(`[B](${site}b.html#there)`, 'relative link with an anchor')
    has(`[here](${site}a/page.html#creating-one)`, 'same-page anchor')
    has(`[root](${site}b.html)`, 'root link')
    has('[out](https://example.com/x.md)', 'external link kept')
    has(`![shot](${site}img/shot.webp)`, 'image')
    has('`[not](a-link.md)`', 'inline code kept')
    has('``[`not`](either.md)``', 'double-backtick code kept')
    has(`[\`Json<T>\`](${site}b.html#there)`, 'code in a label')
    has(`[s](${site}b.html 'B')`, 'single-quoted title')
    has(`[p](${site}b.html (B))`, 'parenthesized title')
    has(`[a](<${site}b.html#there>)`, 'angle destination')
    has(`[q](${site}b.html?x=1#there)`, 'query and anchor')
    has(`[e](${site}b.html)`, 'extensionless page')
    has(`[404](${site}404.html)`, 'a page of the site that is not a source')
    has(`<img src="${site}img/shot.webp" alt="shot">`, 'HTML image')
    has(`[ref]: ${site}b.html#there`, 'reference definition')
    has(`[next]:\n  ${site}b.html`, 'reference destination on the next line')
    has(`[x](${site}b.html "a \\"q\\" b")`, 'escaped quotes in a title')
    has(`<a HREF="${site}b.html">`, 'HTML attribute with spaces, any case')
    has(`<img src="${site}img/shot.webp">`, 'unquoted HTML attribute')
    has('`x\n[ref]: absent.md`', 'code span across lines kept')
    has('    ```rust\n    fn shown()', 'import indented in a list item')
    has('- ```md\n  [in a list fence](absent.md)', 'fence after a list marker')
    has('>     [quoted indented code](absent.md)', 'indented code in a quote')
    has('>     [quote blank, then code](absent.md)', 'indented code after a blank quote line')
    has('-     [code on the marker line](absent.md)', 'indented code on a list marker line')
    has(`Back at the margin: [B again](${site}b.html).`, 'a list fence ends with its list')
    has(`<img alt="x src=missing.md" src="${site}img/shot.webp">`, 'attribute text inside a value')
    has(`<img alt="x > y" src="${site}img/shot.webp">`, '> inside a quoted value')
    has('- ```rust\n  fn shown() -> u8 {\n      1\n  }\n  ```', 'import on a list marker line')
    has('```rust [after the container]\nfn shown()', 'a container ends a fence left open')
    has('   ```rust [src/[main].rs]\n   fn shown() -> u8 {\n       1\n   }\n   ```', 'import in a list item, label with brackets')
    has('<<< @/../code.rs#shown\n[inside](fence.md)', 'fence kept')
    has('```rust\n[still inside](absent.md)\n```\n````', 'longer fence holds a shorter one')
    has('    <<< @/../code.rs#indented-code-not-an-import', 'indented code kept')
    assert.ok(!a.includes('{#'), 'no explicit ids')
    const b = readFileSync(join(out, 'md/b.md'), 'utf8')
    assert.ok(b.includes(`[A](${site}a/page.html)`), 'link into a folder')
    const index = readFileSync(join(out, 'md/index.md'), 'utf8')
    assert.ok(index.includes(`- [Page A](${site}a/page.html)`), 'home page contents')
    const llms = readFileSync(join(out, 'llms.txt'), 'utf8')
    assert.ok(llms.includes(`- [Page A](${site}md/a/page.md): Page A explains perpage_size and things.`), `summary\n${llms}`)
    assert.ok(llms.includes(`- [Page B](${site}md/b.md)`), 'double-quoted link in the sidebar')
    assert.ok(llms.includes(`- [Page C](${site}md/c.md): The real summary.`), 'nested group, summary outside code')
    const full = readFileSync(join(out, 'llms-full.txt'), 'utf8')
    assert.ok(full.indexOf('# Page A') < full.indexOf('# Page B'), 'llms-full.txt in sidebar order')
    assert.ok(full.includes(`# Page B\n\nSource: ${site}b.html`), 'llms-full.txt sources')
    assert.match(markdown('bad-sidebar.ts'), /broken\.md: no region missing/)
    assert.match(markdown('odd-sidebar.ts'), /neither a page of the guide nor a group/)
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}
console.log('checks fail on broken input')
