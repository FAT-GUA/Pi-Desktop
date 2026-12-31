import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'

const root = process.cwd()
const read = (rel) => readFileSync(join(root, rel), 'utf8')
const css = read('src/renderer/src/styles/globals.css')

describe('non-session UI motion coverage', () => {
  it('animates the terminal drawer grid rows and disables it while resizing', () => {
    assert.match(css, /grid-template-rows 220ms/)
    assert.match(css, /html\[data-terminal-resizing\] \.shell-three-col/)
    assert.match(read('src/renderer/src/features/terminal/terminal-drawer.tsx'), /dataset\.terminalResizing = 'true'/)
  })

  it('animates right-dock panel switches, launchpad, and tabs', () => {
    const dock = read('src/renderer/src/features/shell/right-dock.tsx')
    assert.match(dock, /key=\{topItem\.id\} className="ui-enter h-full min-h-0"/)
    assert.match(dock, /dock-tab-in relative flex shrink-0 items-center/)
    assert.match(read('src/renderer/src/features/shell/right-dock-launchpad.tsx'), /popover-motion flex max-h-full/)
  })

  it('reuses AnimatedCollapse for SDK provider cards, context segments, and build progress', () => {
    assert.match(read('src/renderer/src/features/settings/models-sdk-provider-section.tsx'), /<AnimatedCollapse open=\{!!openProviders\[providerId\]\} className="settings-flush">/)
    assert.match(read('src/renderer/src/features/context/context-panel.tsx'), /<AnimatedCollapse open=\{open\}>/)
    assert.match(read('src/renderer/src/features/run/run-panel.tsx'), /<AnimatedCollapse key=\{sessionKey\} open=\{!!liveToolCard\}>/)
    assert.match(read('src/renderer/src/features/settings/usage-request-drawer.tsx'), /usage-drawer-panel/)
  })

  it('gives menus, popovers, header and status bar enter/exit motion', () => {
    assert.match(read('src/renderer/src/features/shell/shell-popover.tsx'), /shell-popover popover-motion/)
    assert.match(read('src/renderer/src/features/workspace/context-menu-shared.ts'), /popover-motion electron-no-drag fixed/)
    assert.match(read('src/renderer/src/components/app/main-chat-header.tsx'), /<AnimatedCollapse open=\{ui\.shellChatHeaderVisible\}/)
    assert.match(read('src/renderer/src/features/shell/status-bar.tsx'), /<AnimatedCollapse open=\{statusBarVisible\}/)
  })
})

describe('thinking label animation composition', () => {
  it('keeps the live shimmer running together with the label swap', () => {
    const css = readFileSync(join(process.cwd(), 'src/renderer/src/styles/globals.css'), 'utf8')
    assert.match(css, /\.thinking-label-swap\.thinking-shimmer-ltr\s*\{[\s\S]*?thinking-label-swap 160ms[\s\S]*?thinking-shimmer-ltr 2\.2s ease-in-out infinite/)
  })
})

describe('input typography and activity row motion', () => {
  it('does not route fullwidth punctuation through the Latin-looking Pi CJK Punct face', () => {
    const css = readFileSync(join(process.cwd(), 'src/renderer/src/styles/globals.css'), 'utf8')
    assert.doesNotMatch(css, /Pi CJK Punct/)
    assert.match(css, /Noto Sans CJK SC/)
  })

  it('animates newly appearing activity rows and shell output', () => {
    const css = readFileSync(join(process.cwd(), 'src/renderer/src/styles/globals.css'), 'utf8')
    assert.match(css, /timeline-activity-enter/)
    assert.match(read('src/renderer/src/features/timeline/thinking-chain-block.tsx'), /isLive && 'timeline-activity-enter'/)
    assert.match(read('src/renderer/src/features/timeline/tool-call-row.tsx'), /item\.toolPhase === 'start' && 'timeline-tool-row-enter'/)
    assert.match(read('src/renderer/src/features/timeline/timeline-shell-row.tsx'), /<AnimatedCollapse open=/)
  })
})

describe('motion regression guards', () => {
  it('scopes interpolate-size so the composer height:auto measurement can shrink', () => {
    const css = readFileSync(join(process.cwd(), 'src/renderer/src/styles/globals.css'), 'utf8')
    assert.doesNotMatch(css, /(^|\n)\s*html\s*\{\s*[^}]*interpolate-size:/)
    assert.match(css, /\.ui-height-anim\s*\{[^}]*interpolate-size:\s*allow-keywords/)
  })

  it('does not animate every timeline message row on history load', () => {
    const css = readFileSync(join(process.cwd(), 'src/renderer/src/styles/globals.css'), 'utf8')
    assert.doesNotMatch(css, /\.timeline-message-row\s*\{\s*animation:/)
    assert.doesNotMatch(css, /@keyframes timeline-row-in/)
  })

  it('cleans up terminal resize transitions after drag and on unmount', () => {
    const terminal = read('src/renderer/src/features/terminal/terminal-drawer.tsx')
    assert.match(terminal, /delete document\.documentElement\.dataset\.terminalResizing/)
    assert.match(terminal, /dataset\.terminalResizing \}, \[\]\)/)
  })

  it('keeps settings card wrappers free of card row padding and borders', () => {
    const css = readFileSync(join(process.cwd(), 'src/renderer/src/styles/globals.css'), 'utf8')
    assert.match(css, /\.settings-card > \.ui-collapse \{ padding: 0; border-top: 0; \}/)
    assert.match(read('src/renderer/src/features/settings/models-sdk-provider-section.tsx'), /className="settings-flush"/)
  })

  it('suppresses inactive terminal panes from focus while faded out', () => {
    const terminal = read('src/renderer/src/features/terminal/terminal-drawer.tsx')
    assert.match(terminal, /active \? \{\} : \{ inert: '' \}/)
  })
})
