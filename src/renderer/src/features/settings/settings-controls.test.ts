import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { btnCompact, btnDanger, btnOutline, btnPrimary } from './settings-controls'

const globalsCss = readFileSync(
  resolve(process.cwd(), 'src/renderer/src/styles/globals.css'),
  'utf8',
)
const tailwindConfigSource = readFileSync(resolve(process.cwd(), 'tailwind.config.ts'), 'utf8')
const piPackagesSource = readFileSync(
  resolve(process.cwd(), 'src/renderer/src/features/settings/pi-packages-section.tsx'),
  'utf8',
)
const mcpPanelSource = readFileSync(
  resolve(process.cwd(), 'src/renderer/src/features/settings/mcp-settings-panel.tsx'),
  'utf8',
)
const sshHostCardSource = readFileSync(
  resolve(process.cwd(), 'src/renderer/src/features/ssh/ssh-host-card.tsx'),
  'utf8',
)

describe('settings primary button hover contract', () => {
  it('marks btnPrimary with settings-btn-primary and drops the invalid opacity utility', () => {
    const classes = btnPrimary.split(/\s+/)
    expect(classes).toContain('settings-btn-primary')
    expect(classes).toContain('bg-primary')
    expect(classes).toContain('text-primary-foreground')
    expect(classes).toContain('disabled:pointer-events-none')
    expect(classes).toContain('disabled:opacity-40')
    expect(btnPrimary).not.toContain('hover:opacity-92')
  })

  it('keeps non-primary settings chips on the shared settings-chip styling', () => {
    for (const cls of [btnCompact, btnOutline, btnDanger]) {
      expect(cls.split(/\s+/)).toContain('settings-chip')
      expect(cls).not.toContain('settings-btn-primary')
    }
    expect(globalsCss).toMatch(/\.settings-chip:hover\s*\{\s*background-color:\s*var\(--bg-hover\);/)
  })

  it('matches the composer send hover background, shadow, transition, and active scale', () => {
    const transition = globalsCss.match(/\.settings-chip\.settings-btn-primary\s*\{([^}]*)\}/)
    expect(transition?.[1]).toMatch(/background-color var\(--motion-fast\) ease/)
    expect(transition?.[1]).toMatch(/box-shadow var\(--motion-fast\) ease/)
    expect(transition?.[1]).toMatch(/transform var\(--motion-fast\) ease/)
    expect(transition?.[1]).toMatch(/opacity var\(--motion-fast\) ease/)

    const hover = globalsCss.match(
      /\.settings-chip\.settings-btn-primary:not\(:disabled\):hover\s*\{([^}]*)\}/,
    )
    expect(hover?.[1]).toMatch(/background-color:\s*hsl\(var\(--primary\)\s*\/\s*0\.9\)/)
    expect(hover?.[1]).toMatch(
      /box-shadow:\s*0 2px 8px color-mix\(in srgb, var\(--foreground\) 12%, transparent\)/,
    )
    expect(hover?.[0]).not.toContain('--bg-hover')

    const active = globalsCss.match(
      /\.settings-chip\.settings-btn-primary:not\(:disabled\):active\s*\{([^}]*)\}/,
    )
    expect(active?.[1]).toMatch(/transform:\s*scale\(0\.96\)/)
  })
})

describe('compact danger button hover contract', () => {
  it('forces destructive hover over btnCompact neutral hover on delete chips', () => {
    for (const source of [piPackagesSource, mcpPanelSource, sshHostCardSource]) {
      expect(source).toContain('hover:!bg-destructive/10 hover:!text-destructive')
    }
  })
})

describe('chrome icon dark hover specificity contract', () => {
  it('lowers the dark chrome icon hover selector so hover utilities can win', () => {
    expect(globalsCss).toMatch(
      /:where\(\.dark\) \.chrome-icon-btn:hover\s*\{\s*background-color:\s*var\(--bg-hover\);/,
    )
    expect(globalsCss).not.toMatch(/^\s*\.dark \.chrome-icon-btn:hover/m)
  })
})

describe('tailwind opacity scale contract', () => {
  it('declares the 8/12/16 opacity steps used by color alpha modifiers', () => {
    const opacityBlock = tailwindConfigSource.match(/opacity:\s*\{([^}]*)\}/)
    expect(opacityBlock?.[1]).toMatch(/8:\s*'0\.08'/)
    expect(opacityBlock?.[1]).toMatch(/12:\s*'0\.12'/)
    expect(opacityBlock?.[1]).toMatch(/16:\s*'0\.16'/)
  })
})
