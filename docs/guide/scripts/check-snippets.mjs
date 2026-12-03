// Every snippet import (`<<< path#region`) names a file that exists and a
// region with a start and an end marker and some code between them.
// VitePress 1.6 falls back to the whole file when a region is missing.
//
//   node scripts/check-snippets.mjs [pages directory, default src]
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { findRegion, parse } from './snippets.mjs'

const root = resolve(process.argv[2] ?? new URL('../src', import.meta.url).pathname)

function* pages(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) yield* pages(path)
    else if (name.endsWith('.md')) yield path
  }
}

const errors = []
let count = 0
for (const page of pages(root)) {
  for (const [i, imp] of parse(readFileSync(page, 'utf8').replace(/\r\n/g, '\n'), page, root).imports) {
    count++
    const where = `${relative(root, page)}:${i + 1}`
    const { file, raw, region } = imp
    if (!existsSync(file) || !statSync(file).isFile()) { errors.push(`${where}: no file ${raw}`); continue }
    if (!region) { errors.push(`${where}: import a #region, not a whole file`); continue }
    const code = findRegion(readFileSync(file, 'utf8').replace(/\r\n/g, '\n').split('\n'), region)
    if (code === null) { errors.push(`${where}: no region ${region} in ${raw} (VitePress would show the whole file)`); continue }
    if (!code.some((l) => l.trim())) errors.push(`${where}: region ${region} is empty`)
  }
}
if (errors.length) {
  console.error(`Snippet imports:\n  ${errors.join('\n  ')}`)
  process.exit(1)
}
console.log(`${count} snippet import(s) checked`)
