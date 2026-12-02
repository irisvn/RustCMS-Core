// After `vitepress build` and markdown.mjs: every link of the kit for AI
// agents (`{{ docs }}page.html#anchor` in crates/rustcms-cli/templates/agents)
// reaches a page of this build and, with an anchor, one of its headings.
// The kit and the guide change apart: this job checks both every time.
//
//   node scripts/check-kit.mjs [built site, default DOCS_OUT or .vitepress/dist] [kit templates]
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

const here = new URL('..', import.meta.url).pathname
const out = resolve(here, process.argv[2] ?? process.env.DOCS_OUT ?? '.vitepress/dist')
const kit = resolve(here, process.argv[3] ?? '../../crates/rustcms-cli/templates/agents')

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) yield* files(path)
    else yield path
  }
}

const errors = []
let count = 0
for (const file of files(kit)) {
  const text = readFileSync(file, 'utf8')
  for (const [, raw] of text.matchAll(/\{\{\s*docs\s*\}\}([^\s)`>]*)/g)) {
    const target = raw.replace(/[.,;:]+$/, '') // the sentence's punctuation
    if (target.includes('<')) continue // a pattern (`md/<page>.md`), not a link
    count++
    const [path, fragment] = target.split('#')
    const page = join(out, path === '' ? 'index.html' : path)
    const where = relative(kit, file)
    if (!existsSync(page)) {
      errors.push(`${where}: ${target} reaches no page`)
    } else if (fragment) {
      const ids = new Set([...readFileSync(page, 'utf8').matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]))
      if (!ids.has(fragment)) errors.push(`${where}: ${target} reaches no heading`)
    }
  }
}
if (errors.length) {
  console.error(`Kit links:\n  ${errors.join('\n  ')}`)
  process.exit(1)
}
console.log(`${count} kit link(s) checked`)
