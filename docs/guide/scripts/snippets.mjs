// Snippet imports (`<<< @/path#region [label]`), shared by check-snippets.mjs
// and markdown.mjs: where a line imports from, and the region's code as
// VitePress shows it.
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

// The import on a line outside code fences, or null: { file, raw, region, label }.
export function parseImport(line, page, root) {
  const m = /^\s*<<<\s*(\S+)(?:\s+\[([^\]]*)\])?/.exec(line)
  if (!m) return null
  const [, raw, region] = /^([^#{[]+)(?:#([\w*-]+))?/.exec(m[1]) ?? []
  const file = raw.startsWith('@') ? join(root, raw.slice(1)) : resolve(dirname(page), raw)
  return { file, raw, region, label: m[2] ?? null }
}

// Common leading whitespace removed, as VitePress does for a region.
export function dedent(lines) {
  const indents = lines.filter((l) => l.trim()).map((l) => /^\s*/.exec(l)[0].length)
  const cut = indents.length ? Math.min(...indents) : 0
  return lines.map((l) => l.slice(cut))
}
