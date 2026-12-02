// After `vitepress build`: the guide as Markdown for AI agents and other
// tools, next to the HTML of the same build (same DOCS_OUT and DOCS_BASE):
//
//   md/<page>.md    each page; snippet imports replaced by their code, links
//                   and images made absolute URLs of this version's site
//   llms.txt        the pages in sidebar order, with a one-line summary
//   llms-full.txt   every page in sidebar order, one file
//
// Anchors are kept as written: check-site.mjs checks them on the HTML pages.
//
//   node scripts/markdown.mjs [pages directory, default src] [output, default DOCS_OUT or .vitepress/dist]
// DOCS_ORIGIN: the site's origin, https://irisvn.github.io by default.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, extname, join, posix, resolve } from 'node:path'
import { dedent, findRegion, parseImport } from './snippets.mjs'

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

// The sidebar, in reading order: [{ text, items: [{ text, page }] }].
export function readSidebar(source) {
  const groups = []
  for (const m of source.matchAll(/text:\s*"([^"]+)",\s*(?:items:|link:\s*'([^']+)')/g)) {
    if (m[2] === undefined) groups.push({ text: m[1], items: [] })
    else groups.at(-1)?.items.push({ text: m[1], page: m[2].replace(/^\//, '') })
  }
  return groups
}

const pageUrl = (page) => `${site}${page}.html`
const mdUrl = (page) => `${site}md/${page}.md`

// A link or image target of `page` → an absolute URL (unchanged when it leaves the guide).
function absolute(page, target) {
  if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(target)) return target
  const [path, fragment] = target.split('#')
  const hash = fragment !== undefined ? `#${fragment}` : ''
  if (path === '') return pageUrl(page) + hash
  const resolved = path.startsWith('/') ? path.slice(1) : posix.join(posix.dirname(page), path)
  const doc = resolved.replace(/\.(md|html)$/, '')
  if (/\.(md|html)$/.test(path)) {
    if (!existsSync(join(root, `${doc}.md`))) throw new Error(`${page}.md: link ${target} reaches no page`)
    return pageUrl(doc) + hash
  }
  return site + resolved + hash
}

// One page as Markdown.
export function convert(page, text) {
  const file = join(root, `${page}.md`)
  let body = text.replace(/\r\n/g, '\n')
  const front = /^---\n[\s\S]*?\n---\n/.exec(body)
  if (front) body = body.slice(front[0].length)
  const lines = []
  let fence = null
  for (const line of body.split('\n')) {
    const open = /^\s*(```+|~~~+)/.exec(line)
    if (fence) {
      lines.push(line)
      if (open && line.trim().startsWith(fence)) fence = null
      continue
    }
    if (open) {
      fence = open[1]
      lines.push(line)
      continue
    }
    const imp = parseImport(line, file, root)
    if (imp) {
      if (!imp.region || !existsSync(imp.file) || !statSync(imp.file).isFile())
        throw new Error(`${page}.md: cannot import ${imp.raw}`)
      const code = findRegion(readFileSync(imp.file, 'utf8').replace(/\r\n/g, '\n').split('\n'), imp.region)
      if (!code) throw new Error(`${page}.md: no region ${imp.region} in ${imp.raw}`)
      const lang = LANG[extname(imp.file).slice(1)] ?? ''
      lines.push('```' + lang + (imp.label ? ` [${imp.label}]` : ''), ...dedent(code), '```')
      continue
    }
    let l = line.replace(/^(#{1,6} .*?)\s*\{#[^}]+\}\s*$/, '$1')
    // Links and images outside inline code: [text](target) / ![alt](target "title").
    l = l.split(/(`+[^`]*`+)/).map((part, i) => (i % 2 ? part
      : part.replace(/(!?\[[^\]]*\]\()([^)\s]+)((?:\s+"[^"]*")?\))/g, (_, a, t, b) => a + absolute(page, t) + b)))
      .join('')
    lines.push(l)
  }
  return lines.join('\n').replace(/^\n+/, '').replace(/\n*$/, '\n')
}

// The first sentence of a page's first paragraph, without Markdown.
export function summary(markdown) {
  const para = markdown.split(/\n\s*\n/).find((p) => {
    const t = p.trim()
    return t && !/^(#|```|~~~|:::|<|\||[-*] |\d+\. |!\[)/.test(t)
  })
  if (!para) return ''
  const plain = para.replace(/\s+/g, ' ').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[`*_]/g, '').trim()
  const sentence = /^(.+?[.!?])(\s|$)/.exec(plain)?.[1] ?? plain
  return sentence.length > 200 ? sentence.slice(0, 197) + '...' : sentence
}

function main() {
  const groups = readSidebar(readFileSync(sidebarFile, 'utf8'))
  if (!groups.length) throw new Error('the sidebar has no pages')
  const listed = new Set(groups.flatMap((g) => g.items.map((i) => i.page)))
  const pages = new Map()
  for (const page of listed) {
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
    '> Rust framework for admin panels and headless CMS backends. The guide of this version, one Markdown file per page; every page in one file: '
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

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    main()
  } catch (e) {
    console.error(`markdown: ${e.message}`)
    process.exit(1)
  }
}
