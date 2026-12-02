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
    assert.match(a, /^## Quick start$/m)
    assert.ok(a.includes(`[B](${site}b.html#there)`), 'relative link with an anchor')
    assert.ok(a.includes(`[here](${site}a/page.html#creating-one)`), 'same-page anchor')
    assert.ok(a.includes(`[root](${site}b.html)`), 'root link')
    assert.ok(a.includes('[out](https://example.com/x.md)'), 'external link kept')
    assert.ok(a.includes(`![shot](${site}img/shot.webp)`), 'image')
    assert.ok(a.includes('`[not](a-link.md)`'), 'inline code kept')
    assert.ok(a.includes('```rust [src/code.rs]\nfn shown() -> u8 {\n    1\n}\n```'), 'import resolved and dedented')
    assert.ok(a.includes('<<< @/../code.rs#shown\n[inside](fence.md)'), 'fence kept')
    assert.ok(!a.includes('{#'), 'no explicit ids')
    const b = readFileSync(join(out, 'md/b.md'), 'utf8')
    assert.ok(b.includes(`[A](${site}a/page.html)`), 'link into a folder')
    const index = readFileSync(join(out, 'md/index.md'), 'utf8')
    assert.ok(index.includes(`- [Page A](${site}a/page.html)`), 'home page contents')
    const llms = readFileSync(join(out, 'llms.txt'), 'utf8')
    assert.ok(llms.includes(`- [Page A](${site}md/a/page.md): Page A explains things.`), 'llms.txt entry')
    assert.ok(llms.includes(`- [Page B](${site}md/b.md)`), 'llms.txt lists every page')
    const full = readFileSync(join(out, 'llms-full.txt'), 'utf8')
    assert.ok(full.indexOf('# Page A') < full.indexOf('# Page B'), 'llms-full.txt in sidebar order')
    assert.ok(full.includes(`# Page B\n\nSource: ${site}b.html`), 'llms-full.txt sources')
    assert.match(markdown('bad-sidebar.ts'), /broken\.md: no region missing/)
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}
console.log('checks fail on broken input')
