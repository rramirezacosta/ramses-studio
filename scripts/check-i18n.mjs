/**
 * Guards the translation tables: every locale must define the same keys as
 * English, keep the same {placeholders}, and cover every key used via t().
 * Uses only Node built-ins so it can run without installing dependencies.
 * Parses entries with a regex so Prettier may wrap long values onto new lines.
 */
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const source = readFileSync(path.join(root, 'src/i18n/translations.ts'), 'utf8')
const headerRe = /export const (\w+)(?::[^=]+)? = \{([\s\S]*?)\n\}/g
const entryRe = /^  ([A-Za-z0-9_]+):\s*(['"])((?:(?!\2)[^\\]|\\[\s\S])*)\2,?[ \t]*$/gm
const keyLineRe = /^  ([A-Za-z0-9_]+):/gm

const problems = []
const dictionaries = new Map()
for (const header of source.matchAll(headerRe)) {
  const [, language, body] = header
  const entries = new Map()
  const seen = new Set()
  const matchedLines = new Set()
  for (const match of body.matchAll(entryRe)) {
    const [, key, quote, literal] = match
    matchedLines.add(body.slice(0, match.index).split('\n').length)
    if (seen.has(key)) problems.push(`Duplicate key ${language}.${key}`)
    seen.add(key)
    entries.set(key, literal.replace(new RegExp(`\\\\${quote}`, 'g'), quote))
  }
  for (const line of body.matchAll(keyLineRe)) {
    const lineNumber = body.slice(0, line.index).split('\n').length
    if (!matchedLines.has(lineNumber)) problems.push(`Unrecognized line in ${language}: ${line[1]}:`)
  }
  dictionaries.set(language, entries)
}

const en = dictionaries.get('en')
if (!en) {
  console.error('No English dictionary found')
  process.exit(1)
}
const keys = [...en.keys()]
const placeholders = (value) => [...value.matchAll(/\{[^}]+\}/g)].map((match) => match[0]).sort().join(' ')

for (const [language, entries] of dictionaries) {
  if (language === 'en') continue
  for (const key of keys) {
    if (!entries.has(key)) {
      problems.push(`${language}: missing key ${key}`)
      continue
    }
    const expected = placeholders(en.get(key))
    const actual = placeholders(entries.get(key))
    if (expected !== actual) problems.push(`${language}.${key}: placeholders ${actual || '(none)'} != ${expected || '(none)'}`)
  }
  for (const key of entries.keys()) {
    if (!en.has(key)) problems.push(`${language}: key ${key} is not defined in English`)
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
