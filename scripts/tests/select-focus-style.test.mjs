import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import test from 'node:test'

const root = process.cwd()
const read = (path) => readFileSync(join(root, path), 'utf8').replace(/\r\n/g, '\n')
const css = read('src/renderer/src/styles/globals.css')
const controls = read('src/renderer/src/features/settings/settings-controls.ts')

function ruleBody(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return [...css.matchAll(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`, 'g'))]
    .map((match) => match[1])
    .join('\n')
}

function collectTsx(dir) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectTsx(full))
    else if (entry.name.endsWith('.tsx')) out.push(full)
  }
  return out
}

function openingTag(source, start) {
  let depth = 0
  let quote = null
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i]
    if (quote) {
      if (ch === quote) quote = null
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === '{') {
      depth += 1
    } else if (ch === '}') {
      depth -= 1
    } else if (ch === '>' && depth === 0) {
      return source.slice(start, i + 1)
    }
  }
  throw new Error('unterminated <select> opening tag')
}

test('select focus rules remove rings and preserve rest-state borders', () => {
  const generic = ruleBody('select:focus,\nselect:focus-visible')
  assert.match(generic, /outline:\s*none/)
  assert.match(generic, /box-shadow:\s*none/)

  const settingsSelect = ruleBody(
    'select.settings-input:focus:not(:hover),\nselect.settings-input:focus-visible:not(:hover)',
  )
  assert.match(settingsSelect, /border-color:\s*var\(--composer-shell-border\)/)
  assert.match(settingsSelect, /outline:\s*none/)
  assert.match(settingsSelect, /box-shadow:\s*none/)
  assert.doesNotMatch(settingsSelect, /composer-shell-border-focus/)
  assert.doesNotMatch(
    css,
    /(?:^|\n)\s*select\.settings-input:focus(?:-visible)?\s*[,{]/,
    'select rest-border focus rules must exclude :hover so they cannot win over hover emphasis',
  )

  const bindingSelect = ruleBody('select.model-binding-level:focus,\nselect.model-binding-level:focus-visible')
  assert.doesNotMatch(bindingSelect, /border-color:/, 'transparent select keeps its rest/hover border behavior')
  assert.match(bindingSelect, /outline:\s*none/)
  assert.match(bindingSelect, /box-shadow:\s*none/)

  // Text inputs keep the composer focus emphasis; select overrides must come after it.
  const textFieldFocus = ruleBody('.settings-input:focus,\n.settings-input:focus-visible')
  assert.match(textFieldFocus, /border-color:\s*var\(--composer-shell-border-focus\)/)
  assert.match(textFieldFocus, /box-shadow:\s*0 0 0 1px/)
  assert.ok(
    css.indexOf('select.settings-input:focus:not(:hover),') > css.indexOf('.settings-input:focus,'),
    'select override must follow .settings-input:focus to win the cascade',
  )
})

test('select hover border emphasis survives retained focus', () => {
  const settingsSelectHover = ruleBody('select.settings-input:hover:not(:disabled)')
  assert.match(
    settingsSelectHover,
    /border-color:\s*var\(--composer-shell-border-hover\)/,
    'hovered select must show the same hover border as text inputs regardless of focus',
  )
  assert.match(settingsSelectHover, /outline:\s*none/)
  assert.match(settingsSelectHover, /box-shadow:\s*none/)
  assert.ok(
    css.indexOf('select.settings-input:hover:not(:disabled)') >
      css.indexOf('select.settings-input:focus:not(:hover),'),
    'select hover rule must follow the select focus rule to win when focus is retained',
  )
  assert.doesNotMatch(
    css,
    /select[^{}]*:hover:not\(:focus\)/,
    'select hover rules must not exclude retained focus',
  )
  assert.doesNotMatch(
    css,
    /select\.settings-input:hover:not\(:disabled\)[^{]*:focus/,
    'select hover emphasis must not require focus',
  )
  // Text inputs keep the focus emphasis instead of switching to hover while focused; the
  // generic hover rule is narrowed away from selects so it cannot compete with select rules.
  assert.match(
    css,
    /\.settings-input:hover:not\(:focus\):not\(select\)\s*\{\s*border-color:\s*var\(--composer-shell-border-hover\);\s*\}/,
  )
  assert.match(
    css,
    /\.model-binding-level:hover\s*\{[^}]*border-color:\s*var\(--border-base\)/,
    'borderless model binding select keeps its own unaffected hover rule',
  )
  assert.doesNotMatch(css, /\.model-binding-level:hover:not\(:focus\)/)
})

test('all renderer selects avoid focus-only border and ring utilities', () => {
  assert.match(controls, /export const selectCls\s*=\s*'settings-input\b/)
  const files = collectTsx(join(root, 'src/renderer/src'))
  const offenders = []
  let selectCount = 0
  for (const file of files) {
    const source = readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
    for (const match of source.matchAll(/<select\b/g)) {
      selectCount += 1
      const tag = openingTag(source, match.index)
      const classMatch = tag.match(/className=(?:"([^"]*)"|\{([^}]*)\})/s)
      const classValue = (classMatch?.[1] ?? classMatch?.[2] ?? '').replace(/\s+/g, ' ')
      if (/focus(?:-visible)?:(?:border|ring)\b|focus-visible:outline(?!-none)\b/.test(classValue)) {
        const line = source.slice(0, match.index).split('\n').length
        offenders.push(`${relative(root, file)}:${line}: ${classValue}`)
      }
    }
  }
  assert.ok(selectCount > 0, 'expected renderer <select> controls')
  assert.deepEqual(offenders, [], `selects with focus border/ring utilities: ${offenders.join('; ')}`)
})
