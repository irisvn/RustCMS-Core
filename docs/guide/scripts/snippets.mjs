// Markdown structure shared by check-snippets.mjs and markdown.mjs: code
// blocks, snippet imports (`<<< @/path#region{lang} [label]`) and the
// region's code as VitePress shows it.
import { dirname, join, resolve } from 'node:path'
import MarkdownIt from 'markdown-it'
import container from 'markdown-it-container'

// VitePress 1.6.4's `findRegion` (node/chunk-*.js), ported as is: the first start
// marker of any known syntax, then the first end marker of the same syntax.
const REGION = [
  /^\/\/ ?#?((?:end)?region) ([\w*-]+)$/,
  /^\/\* ?#((?:end)?region) ([\w*-]+) ?\*\/$/,
  /^#pragma ((?:end)?region) ([\w*-]+)$/,
  /^<!-- #?((?:end)?region) ([\w*-]+) -->$/,
  /^#((?:End )Region) ([\w*-]+)$/,
  /^::#((?:end)region) ([\w*-]+)$/,
  /^# ?((?:end)?region) ([\w*-]+)$/,
]
function isMarker(line, regexp, name, end) {
  const [full, tag, found] = regexp.exec(line.trim()) || []
  return full && tag && found === name && tag.match(end ? /^[Ee]nd ?[rR]egion$/ : /^[rR]egion$/)
}
export function findRegion(lines, name) {
  let regexp = null
  let start = -1
  for (const [i, line] of lines.entries()) {
    if (regexp === null) {
      const r = REGION.find((reg) => isMarker(line, reg, name, false))
      if (r) [regexp, start] = [r, i + 1]
    } else if (isMarker(line, regexp, name, true)) {
      return lines.slice(start, i).filter((l) => !regexp.test(l.trim()))
    }
  }
  return null
}

// The page parsed as VitePress parses it: markdown-it (the major version
// VitePress 1.6 bundles) with VitePress's snippet rule, so code blocks, lists,
// quotes and imports are told apart by a CommonMark parser, not by guesses.
const md = new MarkdownIt({ html: true })
// VitePress 1.6.4's snippet rule (node/chunk-*.js), ported as is, minus rendering.
md.block.ruler.before('fence', 'snippet', (state, startLine, endLine, silent) => {
  const pos = state.bMarks[startLine] + state.tShift[startLine]
  const max = state.eMarks[startLine]
  if (state.sCount[startLine] - state.blkIndent >= 4) return false
  for (let i = 0; i < 3; ++i) if (state.src.charCodeAt(pos + i) !== 60 || pos + i >= max) return false
  if (silent) return true
  state.line = startLine + 1
  const token = state.push('snippet', 'code', 0)
  token.content = state.src.slice(pos + 3, state.skipSpacesBack(max, pos)).trim()
  token.map = [startLine, startLine + 1]
  return true
})
// VitePress 1.6.4's containers, registered after the snippet rule as it does:
// a container ends the blocks inside it (a fence left open, say).
for (const name of ['tip', 'info', 'warning', 'danger', 'details', 'v-pre', 'raw', 'code-group']) md.use(container, name)
// VitePress 1.6.4's `rawPathRegexp`.
const RAW_PATH = /^(.+?(?:(?:\.([a-z0-9]+))?))(?:(#[\w-]+))?(?: ?(?:{(\d+(?:[,-]\d+)*)? ?(\S+)? ?(\S+)?}))? ?(?:\[(.+)\])?$/

// The tokens of a page and, by line index: the lines of code blocks (`code`)
// and the snippet imports (`imports`: { prefix, file, raw, region, lang, label },
// `prefix` being what precedes `<<<` on its line: list indentation, `> `, a
// list marker; `continuation` the same with list markers turned to spaces).
// Front matter is masked first (its lines kept, emptied), as VitePress drops it.
export function parse(text, page, root) {
  const source = text.split('\n')
  const front = /^---\n[\s\S]*?\n---(?:\n|$)/.exec(text)
  if (front) text = text.replace(front[0], front[0].replace(/[^\n]/g, ''))
  const tokens = md.parse(text, {})
  const code = new Set()
  const imports = new Map()
  for (const t of tokens) {
    if ((t.type === 'fence' || t.type === 'code_block') && t.map)
      for (let i = t.map[0]; i < t.map[1]; i++) code.add(i)
    if (t.type === 'snippet') {
      const line = source[t.map[0]]
      const [, raw = '', , region = '', , lang = '', , label = ''] = RAW_PATH.exec(t.content) ?? []
      const file = raw.startsWith('@') ? join(root, raw.slice(1).trim()) : resolve(dirname(page), raw)
      imports.set(t.map[0], {
        prefix: line.slice(0, line.indexOf('<<<')),
        continuation: line.slice(0, line.indexOf('<<<')).replace(/[-*+]|\d+[.)]/g, (m) => ' '.repeat(m.length)),
        file,
        raw,
        region: region.slice(1) || null,
        lang: lang || null,
        label: label || null,
      })
    }
  }
  return { tokens, code, imports }
}

// Common leading whitespace removed, as VitePress does for a region.
export function dedent(lines) {
  const indents = lines.filter((l) => l.trim()).map((l) => /^\s*/.exec(l)[0].length)
  const cut = indents.length ? Math.min(...indents) : 0
  return lines.map((l) => l.slice(cut))
}
