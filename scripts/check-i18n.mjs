/**
 * Guards the translation tables: every locale must define the same keys as
 * English, keep the same {placeholders}, and cover every key used via t().
 * Uses only Node built-ins so it can run without installing dependencies.
 */
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const lines = readFileSync(path.join(root, 'src/i18n/translations.ts'), 'utf8').split(/\r?\n/)
const headerRe = /^export const (\w+)(?::[^=]+)? = \{$/
const entryRe = /^  ([A-Za-z0-9_]+): ('(?:[^'\\]|\\.)*'),?$/

const problems = []
const dictionaries = new Map()
for (let i = 0; i < lines.length; i++) {
  const header = headerRe.exec(lines[i])
  if (!header) continue
  const entries = new Map()
  const seen = new Set()
  let end = i + 1
  while (end < lines.length && lines[end] !== '}') end++
  for (let j = i + 1; j < end; j++) {
    const match = entryRe.exec(lines[j])
    if (!match) {
      if (lines[j].trim()) problems.push(`Unrecognized line in ${header[1]}: ${lines[j]}`)
      continue
    }
    const [, key, literal] = match
    if (seen.has(key)) problems.push(`Duplicate key ${header[1]}.${key}`)
    seen.add(key)
    entries.set(key, literal.slice(1, -1).replace(/\\'/g, "'").replace(/\\\\/g, '\\'))
  }
  dictionaries.set(header[1], entries)
  i = end
}

const en = dictionaries.get('en')
if (!en) {
  console.error('No English dictionary found')
  process.exit(1)
}
const keys = [...en.keys()]
const placeholders = (value) => [...value.matchAll(/\{[^}]+\}/g)].map((match) => match[0]).sort().join(' ')

for (const [lang, entries] of dictionaries) {
  if (lang === 'en') continue
  for (const key of keys) {
    if (!entries.has(key)) {
      problems.push(`${lang}: missing key ${key}`)
      continue
    }
    const expected = placeholders(en.get(key))
    const actual = placeholders(entries.get(key))
    if (expected !== actual) problems.push(`${lang}.${key}: placeholders ${actual || '(none)'} != ${expected || '(none)'}`)
  }
  for (const key of entries.keys()) {
    if (!en.has(key)) problems.push(`${lang}: key ${key} is not defined in English`)
  }
}

const sources = []
const walk = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'i18n') continue
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(file)
    else if (/\.tsx?$/.test(entry.name)) sources.push(file)
  }
}
walk(path.join(root, 'src'))
for (const file of sources) {
  const text = readFileSync(file, 'utf8')
  for (const match of text.matchAll(/\bt\(\s*(['"])([^'"]+)\1/g)) {
    if (!en.has(match[2])) problems.push(`${path.relative(root, file)}: t('${match[2]}') has no translation key`)
  }
}

if (problems.length) {
  console.error(`i18n check failed with ${problems.length} problem(s):`)
  for (const problem of problems) console.error(`  - ${problem}`)
  process.exit(1)
}
console.log(`i18n OK: ${keys.length} keys across ${dictionaries.size} languages`)
