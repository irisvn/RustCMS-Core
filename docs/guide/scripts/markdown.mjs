// After `vitepress build`: the guide as Markdown for AI agents and other
// tools, next to the HTML of the same build (same DOCS_OUT and DOCS_BASE):
//
//   md/<page>.md    each page of the sidebar; snippet imports replaced by their
//                   code, links and images made absolute URLs of this version
//   llms.txt        the sidebar's pages in order, with a one-line summary
//   llms-full.txt   the sidebar's pages in order, one file
//
// Anchors are kept as written: check-site.mjs checks them on the HTML pages.
//
//   node scripts/markdown.mjs [pages directory, default src] [output, default DOCS_OUT or .vitepress/dist]
// DOCS_ORIGIN: the site's origin, https://irisvn.github.io by default.
// DOCS_SIDEBAR: the sidebar module, .vitepress/sidebar.ts by default.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, extname, join, posix, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { dedent, findRegion, parse } from './snippets.mjs'

const here = new URL('..', import.meta.url).pathname
const root = resolve(process.argv[2] ?? join(here, 'src'))
const out = resolve(here, process.argv[3] ?? process.env.DOCS_OUT ?? '.vitepress/dist')
const base = process.env.DOCS_BASE || '/'
const site = (process.env.DOCS_ORIGIN || 'https://irisvn.github.io').replace(/\/$/, '') + base
const sidebarFile = process.env.DOCS_SIDEBAR || join(here, '.vitepress/sidebar.ts')
const version = process.env.DOCS_VERSION
  || /^version = "([^"]+)"/m.exec(readFileSync(join(here, '../../Cargo.toml'), 'utf8'))?.[1] || 'unknown'

const LANG = { rs: 'rust', ts: 'ts', tsx: 'tsx', js: 'js', mjs: 'js', toml: 'toml', html: 'html', css: 'css',
  json: 'json', sh: 'sh', yml: 'yaml', yaml: 'yaml', md: 'md', sql: 'sql' }

// The sidebar module, loaded as data: its type annotations removed, then imported.
async function loadSidebar(file) {
  const source = readFileSync(file, 'utf8')
    .replace(/^import\s+type\b.*$/gm, '')
    .replace(/(export\s+const\s+sidebar)\s*:[^=]+=/, '$1 =')
  const dir = mkdtempSync(join(tmpdir(), 'rustcms-sidebar-'))
  try {
    writeFileSync(join(dir, 'sidebar.mjs'), source)
    return (await import(pathToFileURL(join(dir, 'sidebar.mjs')).href)).sidebar
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// The sidebar in reading order: [{ text, items: [{ text, page }] }]. Nested
// groups join their top-level group; anything but a page or a group fails.
export function readSidebar(sidebar) {
  if (!Array.isArray(sidebar)) throw new Error('the sidebar is not a list')
  const pagesOf = (items, where) => items.flatMap((item) => {
    if (item.items) return pagesOf(item.items, `${where} > ${item.text}`)
    if (typeof item.link === 'string' && item.link.startsWith('/') && !item.link.startsWith('//'))
      return [{ text: item.text, page: item.link.replace(/^\//, '').replace(/\.(md|html)$/, '') }]
    throw new Error(`sidebar: ${where} > ${item.text ?? '?'}: neither a page of the guide nor a group`)
  })
  return sidebar.map((entry) => (entry.items
    ? { text: entry.text, items: pagesOf(entry.items, entry.text) }
    : { text: entry.text, items: pagesOf([entry], 'sidebar') }))
}

const pageUrl = (page) => `${site}${page}.html`
const mdUrl = (page) => `${site}md/${page}.md`

// A link or image target of `page` → an absolute URL of this version's site.
// Targets outside the guide (a scheme, `//host`) are kept.
export function absolute(page, target) {
  if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(target)) return target
  const [, path, query = '', fragment = ''] = /^([^?#]*)(\?[^#]*)?(#.*)?$/.exec(target)
  if (path === '') return pageUrl(page) + query + fragment
  const resolved = posix.normalize(path.startsWith('/') ? path.slice(1) : posix.join(posix.dirname(page), path))
  if (resolved.startsWith('..')) throw new Error(`${page}.md: ${target} leaves the guide`)
  const doc = resolved.replace(/\.(md|html)$/, '')
  const source = existsSync(join(root, `${decodeURIComponent(doc)}.md`))
  if (extname(resolved) === '.md' && !source) throw new Error(`${page}.md: link ${target} reaches no page`)
  // A page of the guide (`x.md`, `x.html`, `x`); anything else is a file of the site.
  const isPage = source && (extname(resolved) === '.md' || extname(resolved) === '.html' || extname(resolved) === '')
  return (isPage ? pageUrl(doc) : site + resolved) + query + fragment
}

// Code spans: the length of the backtick run at `i`, and where its closing run ends (or -1).
function codeSpan(text, i) {
  const run = /^`+/.exec(text.slice(i))[0].length
  let j = i + run
  for (;;) {
    const k = text.indexOf('`', j)
    if (k < 0) return { run, end: -1 }
    const close = /^`+/.exec(text.slice(k))[0].length
    if (close === run) return { run, end: k + close }
    j = k + close
  }
}

// `[label](destination "title")` starting at `i` (the `[`), or null.
function parseLink(text, i) {
  let j = i + 1
  let depth = 1
  while (j < text.length) {
    const c = text[j]
    if (c === '\\') { j += 2; continue }
    if (c === '`') {
      const span = codeSpan(text, j)
      j = span.end < 0 ? j + span.run : span.end
      continue
    }
    if (c === '[') depth++
    if (c === ']' && --depth === 0) break
    j++
  }
  if (depth !== 0 || text[j + 1] !== '(') return null
  const label = text.slice(i + 1, j)
  let k = j + 2
  const ws = () => { const s = k; while (/[ \t\n]/.test(text[k] ?? '')) k++; return text.slice(s, k) }
  const before = ws()
  let dest
  let angle = false
  if (text[k] === '<') {
    const close = text.indexOf('>', k)
    if (close < 0 || text.slice(k, close).includes('\n')) return null
    dest = text.slice(k + 1, close)
    angle = true
    k = close + 1
  } else {
    const start = k
    let parens = 0
    while (k < text.length && !/[ \t\n]/.test(text[k])) {
      if (text[k] === '\\') { k += 2; continue }
      if (text[k] === '(') parens++
      if (text[k] === ')') { if (parens === 0) break; parens-- }
      k++
    }
    dest = text.slice(start, k)
  }
  const afterStart = k
  ws()
  const opener = text[k]
  const closer = { '"': '"', "'": "'", '(': ')' }[opener]
  if (closer && k > afterStart) {
    let end = k + 1
    while (end < text.length && text[end] !== closer) end += text[end] === '\\' ? 2 : 1
    if (end >= text.length) return null
    k = end + 1
    ws()
  }
  if (text[k] !== ')') return null
  return { label, before, dest, angle, after: text.slice(afterStart, k), end: k + 1 }
}

// The `href`/`src` of an HTML tag rewritten, the attributes read one after
// the other so a value's text (`alt="… src=…"`) is never taken for one.
function rewriteTag(tag, fix) {
  const name = /^<[A-Za-z][\w-]*/.exec(tag)[0]
  const attr = /([ \t\n]+)([^\s"'>\/=]+)(?:([ \t\n]*=[ \t\n]*)(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/y
  let out = name
  let at = (attr.lastIndex = name.length)
  let m
  while ((m = attr.exec(tag))) {
    const [all, space, key, , d1, d2, d3] = m
    const value = d1 ?? d2 ?? d3
    out += /^(href|src)$/i.test(key) && value !== undefined ? `${space}${key}="${fix(value)}"` : all
    at = attr.lastIndex
  }
  return out + tag.slice(at)
}

// Link and image destinations, reference definitions and HTML `href`/`src`
// of a run of prose rewritten by `fix`; code spans kept as they are.
export function rewriteProse(text, fix) {
  let result = ''
  let i = 0
  while (i < text.length) {
    const c = text[i]
    // A reference definition at the start of a line; its destination may be on the next line.
    if (i === 0 || text[i - 1] === '\n') {
      const def = /^([ \t]{0,3}\[[^\]\n]+\]:[ \t]*\n?[ \t]*)(<[^>\n]*>|[^\s<]\S*)/.exec(text.slice(i))
      if (def) {
        const dest = def[2]
        result += def[1] + (dest.startsWith('<') ? `<${fix(dest.slice(1, -1))}>` : fix(dest))
        i += def[0].length
        continue
      }
    }
    if (c === '\\') { result += text.slice(i, i + 2); i += 2; continue }
    if (c === '`') {
      const span = codeSpan(text, i)
      const end = span.end < 0 ? i + span.run : span.end
      result += text.slice(i, end)
      i = end
      continue
    }
    if (c === '<') {
      const tag = /^<(?:a|img|source)\b(?:[^>"']|"[^"]*"|'[^']*')*>/i.exec(text.slice(i))
      if (tag) {
        result += rewriteTag(tag[0], fix)
        i += tag[0].length
        continue
      }
    }
    const bang = c === '!' && text[i + 1] === '['
    if (c === '[' || bang) {
      const link = parseLink(text, bang ? i + 1 : i)
      if (link) {
        const dest = link.dest === '' ? '' : fix(link.dest)
        result += `${bang ? '!' : ''}[${rewriteProse(link.label, fix)}](${link.before}${link.angle ? `<${dest}>` : dest}${link.after})`
        i = link.end
        continue
      }
    }
    result += c
    i++
  }
  return result
}

// One page as Markdown.
export function convert(page, text) {
  const file = join(root, `${page}.md`)
  let body = text.replace(/\r\n/g, '\n')
  const front = /^---\n[\s\S]*?\n---\n/.exec(body)
  if (front) body = body.slice(front[0].length)
  const output = []
  let prose = []
  const flush = () => {
    if (prose.length) output.push(rewriteProse(prose.join('\n'), (t) => absolute(page, t)))
    prose = []
  }
  const { code, imports } = parse(body, file, root)
  for (const [n, line] of body.split('\n').entries()) {
    if (code.has(n)) {
      flush()
      output.push(line)
      continue
    }
    const imp = imports.get(n)
    if (imp) {
      flush()
      if (!imp.region || !existsSync(imp.file) || !statSync(imp.file).isFile())
        throw new Error(`${page}.md: cannot import ${imp.raw}`)
      const code = findRegion(readFileSync(imp.file, 'utf8').replace(/\r\n/g, '\n').split('\n'), imp.region)
      if (!code) throw new Error(`${page}.md: no region ${imp.region} in ${imp.raw}`)
      const lang = imp.lang ?? LANG[extname(imp.file).slice(1)] ?? ''
      // Inside a list item or a quote the block keeps what precedes `<<<`.
      const fence = code.some((l) => l.includes('```')) ? '````' : '```'
      // The first line keeps a list marker; the next ones continue the item.
      const lead = imp.continuation
      const blank = lead.replace(/[ \t]+$/, '')
      output.push(imp.prefix + fence + lang + (imp.label ? ` [${imp.label}]` : ''),
        ...dedent(code).map((l) => (l ? lead + l : blank)), lead + fence)
      continue
    }
    prose.push(line.replace(/^(#{1,6} .*?)\s*\{#[^}]+\}\s*$/, '$1'))
  }
  flush()
  return output.join('\n').replace(/^\n+/, '').replace(/\n*$/, '\n')
}

// The first sentence of a page's first paragraph of prose, without Markdown
// (the text of code spans kept as written).
export function summary(markdown) {
  const { tokens } = parse(markdown, join(root, 'page.md'), root)
  // The first paragraph at the top level (not in a list, a quote or a table)
  // that is text, not a container line, an image or HTML.
  const inline = tokens.find((t, i) => t.type === 'inline' && t.level === 1 && tokens[i - 1].type === 'paragraph_open'
    && !/^(:::|!\[|<)/.test(t.content))
  if (!inline) return ''
  const plain = inline.children
    .map((c) => (c.type === 'text' || c.type === 'code_inline' ? c.content : /break$/.test(c.type) ? ' ' : ''))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
  const sentence = /^(.+?[.!?])(\s|$)/.exec(plain)?.[1] ?? plain
  return sentence.length > 200 ? sentence.slice(0, 197) + '...' : sentence
}

async function main() {
  const groups = readSidebar(await loadSidebar(sidebarFile))
  if (!groups.some((g) => g.items.length)) throw new Error('the sidebar has no pages')
  const pages = new Map()
  for (const { page } of groups.flatMap((g) => g.items)) {
    if (pages.has(page)) continue
    if (!existsSync(join(root, `${page}.md`))) throw new Error(`sidebar: no page ${page}.md`)
    pages.set(page, convert(page, readFileSync(join(root, `${page}.md`), 'utf8')))
  }
  // The home page is a hero in its frontmatter: its Markdown is the contents.
  const contents = groups.map((g) => `## ${g.text}\n\n${g.items.map((i) => `- [${i.text}](${pageUrl(i.page)})`).join('\n')}`)
  pages.set('index', `# RustCMS ${version}\n\nThe developer guide of RustCMS ${version}: ${site}\n\n${contents.join('\n\n')}\n`)

  for (const [page, markdown] of pages) {
    const path = join(out, 'md', `${page}.md`)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, markdown)
  }
  const index = [`# RustCMS ${version}`, '',
    '> Rust framework for admin panels and headless CMS backends. The guide of this version, one Markdown file per page; all of them in one file: '
      + `${site}llms-full.txt`, '']
  for (const g of groups) {
    index.push(`## ${g.text}`, '')
    for (const i of g.items) {
      const s = summary(pages.get(i.page).replace(/^# .*\n/, ''))
      index.push(`- [${i.text}](${mdUrl(i.page)})${s ? `: ${s}` : ''}`)
    }
    index.push('')
  }
  writeFileSync(join(out, 'llms.txt'), index.join('\n'))
  const full = groups.flatMap((g) => g.items).map((i) => {
    const md = pages.get(i.page)
    const titled = md.startsWith('# ') ? md : `# ${i.text}\n\n${md}`
    return titled.replace(/^(# .*\n)/, `$1\nSource: ${pageUrl(i.page)}\n`)
  })
  writeFileSync(join(out, 'llms-full.txt'), `# RustCMS ${version}\n\n${full.join('\n')}`)
  console.log(`markdown: ${pages.size} page(s), llms.txt, llms-full.txt`)
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(`markdown: ${e.message}`)
    process.exit(1)
  })
}
