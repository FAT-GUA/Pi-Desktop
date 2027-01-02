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

describe('activity row state changes stay in place', () => {
  it('does not fade out/remount the thinking label or tool status icon when live states end', () => {
    const css = readFileSync(join(process.cwd(), 'src/renderer/src/styles/globals.css'), 'utf8')
    assert.doesNotMatch(css, /\.thinking-label-swap\b/)
    assert.doesNotMatch(css, /\.tool-status-icon-in\b/)
    assert.doesNotMatch(css, /\.timeline-activity-enter\b/)
    assert.doesNotMatch(css, /\.timeline-tool-row-enter\b/)
    const think = read('src/renderer/src/features/timeline/thinking-chain-block.tsx')
    assert.doesNotMatch(think, /key=\{isLive \? 'live' : 'done'\}/)
    assert.doesNotMatch(think, /timeline-activity-enter/)
    const row = read('src/renderer/src/features/timeline/tool-call-row.tsx')
    assert.doesNotMatch(row, /tool-status-icon-in/)
    assert.doesNotMatch(row, /timeline-tool-row-enter/)
  })
})

describe('input typography and activity row motion', () => {
  it('routes CJK punctuation through Pi CJK Punct using full-width CJK glyphs', () => {
    const css = readFileSync(join(process.cwd(), 'src/renderer/src/styles/globals.css'), 'utf8')
    const face = css.match(/@font-face\s*\{[\s\S]*?font-family:\s*'Pi CJK Punct';[\s\S]*?\}/)?.[0] ?? ''
    assert.ok(face)
    assert.match(face, /Noto Sans CJK SC/)
    assert.doesNotMatch(face, /Microsoft YaHei UI/)
  })

  it('keeps activity rows and shell output layout-stable while states change', () => {
    const think = read('src/renderer/src/features/timeline/thinking-chain-block.tsx')
    assert.match(think, /whitespace-nowrap/)
    const row = read('src/renderer/src/features/timeline/tool-call-row.tsx')
    assert.match(row, /className=\{cn\('tool-call-row'/)
    assert.match(read('src/renderer/src/features/timeline/timeline-shell-row.tsx'), /<AnimatedCollapse open=/)
  })
})

describe('motion regression guards', () => {
  it('renders output-file cards for legacy leading blocks cut off from their user message', () => {
    const timeline = read('src/renderer/src/features/timeline/timeline.tsx')
    assert.match(timeline, /<TurnOutputFilesBlock blocks=\{leading\} \/>/)
  })

  it('does not slide the whole conversation on session switch', () => {
    const timeline = read('src/renderer/src/features/timeline/timeline.tsx')
    assert.doesNotMatch(timeline, /data-pi-slot="timeline-viewport"[^>]*ui-enter/)
    assert.doesNotMatch(timeline, /className="ui-enter relative flex min-h-0/)
  })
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

describe('live activity row reveal', () => {
  it('animates new live activity rows from zero height without popping the transcript', () => {
    const css = readFileSync(join(process.cwd(), 'src/renderer/src/styles/globals.css'), 'utf8')
    assert.match(css, /@keyframes timeline-activity-reveal\s*\{[\s\S]*?height: 0;[\s\S]*?height: auto;/)
    assert.match(css, /\.timeline-turn-group\[data-live='true'\] \.timeline-activity-item\s*\{[\s\S]*?interpolate-size: allow-keywords/)
    assert.match(css, /\.timeline-turn-group\[data-live='true'\] \.timeline-activity-item\s*\{[\s\S]*?timeline-activity-reveal 320ms/)
    assert.match(read('src/renderer/src/features/timeline/timeline.tsx'), /data-live=\{isLiveTurn \? 'true' : 'false'\}/)
  })
})

describe('entrance animation utilities', () => {
  it('animate-in always resolves to a defined keyframes name through a modifier', () => {
    const css = readFileSync(join(process.cwd(), 'src/renderer/src/styles/globals.css'), 'utf8')
    const base = css.match(/\.animate-in\s*\{([^}]*)\}/)?.[1] ?? ''
    assert.doesNotMatch(base, /animation-name|animation:/)
    assert.match(base, /animation-duration/)
    for (const name of ['fade-in', 'slide-in-from-bottom-1']) {
      assert.match(css, new RegExp(`\\.animate-in\\.${name.replace(/-/g, '\\-')}\\s*\\{[^}]*animation-name:\\s*${name}`))
      assert.match(css, new RegExp(`@keyframes ${name}\\s*\\{`))
    }
  })

  it('reduced motion disables every entrance and looping effect at once', () => {
    const css = readFileSync(join(process.cwd(), 'src/renderer/src/styles/globals.css'), 'utf8')
    // The global rule is the one that lists `.animate-in`; later media blocks are scoped overrides.
    const block = css.slice(css.lastIndexOf('@media (prefers-reduced-motion: reduce)', css.lastIndexOf('.animate-in')))
    for (const selector of ['.animate-in', '.ui-enter', '.timeline-activity-label--live', '.dock-tab-in', '.popover-motion']) {
      assert.ok(block.includes(selector), `${selector} missing from the global reduced-motion rule`)
    }
  })
})
