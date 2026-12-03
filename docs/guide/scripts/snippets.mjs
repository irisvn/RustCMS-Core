// Markdown structure shared by check-snippets.mjs and markdown.mjs: code
// fences, indented code, snippet imports (`<<< @/path#region{lang} [label]`)
// and the region's code as VitePress shows it.
import { dirname, join, resolve } from 'node:path'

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

const indentOf = (line) => /^[ \t]*/.exec(line)[0].replace(/\t/g, '    ').length

// Walks a page line by line and says, for each line, whether it is code (in a
// fence, a fence's own line, or indented code) and the indentation a block
// starting there would have inside its list item.
//   const walk = lines(); for (const line of text.split('\n')) { const { code, base } = walk(line) }
export function lines() {
  let fence = null // { char, length }
  let list = 0 // content column of the list item the text is in (0: none)
  let blank = true
  let paragraph = false // indented code cannot interrupt a paragraph
  return (line) => {
    const m = /^([ \t]*(?:>[ \t]?)*)(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      if (m && m[2][0] === fence.char && m[2].length >= fence.length && !m[3].trim()) fence = null
      return { code: true, base: list }
    }
    if (!line.trim()) {
      blank = true
      paragraph = false
      return { code: false, base: list }
    }
    // Inside a quote, indentation counts after the `>` markers.
    const quote = /^[ \t]*(?:>[ \t]?)+/.exec(line)
    const indent = quote ? indentOf(line.slice(quote[0].length)) : indentOf(line)
    const item = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+|$)/.exec(line)
    if (item && indent - list < 4) {
      // The item's content column: after the marker and its spaces (one when
      // five or more follow, which start indented code).
      const spaces = indentOf(item[3])
      list = indentOf(item[1]) + item[2].length + (spaces >= 5 || !spaces ? 1 : spaces)
      blank = false
      const f = /^(`{3,}|~{3,})(.*)$/.exec(line.slice(item[0].length))
      if (f && !(f[1][0] === '`' && f[2].includes('`'))) {
        fence = { char: f[1][0], length: f[1].length }
        paragraph = false
        return { code: true, base: list }
      }
      paragraph = true
      return { code: false, base: list, item: true }
    }
    // Text back at the margin after a blank line ends the list.
    if (list && blank && indent < list) list = 0
    blank = false
    if (!paragraph && indent - (quote ? 0 : list) >= 4) return { code: true, base: list } // indented code
    if (m && !(m[2][0] === '`' && m[3].includes('`'))) {
      fence = { char: m[2][0], length: m[2].length }
      paragraph = false
      return { code: true, base: list }
    }
    paragraph = !/^[ \t]*(#{1,6}[ \t]|<<<)/.test(line)
    return { code: false, base: list }
  }
}

// The import on a line that is not code, or null: { indent, file, raw, region, lang, label }.
export function parseImport(line, page, root) {
  const m = /^([ \t]*)<<<[ \t]*([^\s[]+)[ \t]*(?:\[(.*)\])?[ \t]*$/.exec(line)
  if (!m) return null
  const [, raw, region, braces] = /^([^#{]+)(?:#([\w*-]+))?(?:\{([^}]*)\})?/.exec(m[2]) ?? []
  if (!raw) return null
  const file = raw.startsWith('@') ? join(root, raw.slice(1)) : resolve(dirname(page), raw)
  const lang = braces?.split(/\s+/).find((w) => /^[a-z][\w+-]*$/i.test(w)) ?? null
  return { indent: m[1], file, raw, region, lang, label: m[3] ?? null }
}

// Common leading whitespace removed, as VitePress does for a region.
export function dedent(lines) {
  const indents = lines.filter((l) => l.trim()).map((l) => /^\s*/.exec(l)[0].length)
  const cut = indents.length ? Math.min(...indents) : 0
  return lines.map((l) => l.slice(cut))
}
