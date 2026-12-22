import { describe, expect, it } from 'vitest'
import {
  CORE_RIGHT_PANEL_CATALOG,
  defaultCoreRightPanelPrefs,
  firstEnabledPanel,
  normalizeRightPanelPrefs,
} from './right-panels'

describe('defaultCoreRightPanelPrefs', () => {
  it('enables files, run, context and tree by default', () => {
    const prefs = defaultCoreRightPanelPrefs()
    expect(prefs.files).toBe(true)
    expect(prefs.run).toBe(true)
    expect(prefs.context).toBe(true)
    expect(prefs.tree).toBe(true)
  })
})

describe('CORE_RIGHT_PANEL_CATALOG', () => {
  it('keeps only run, context, tree and files', () => {
    expect(CORE_RIGHT_PANEL_CATALOG.map((item) => item.id)).toEqual(['run', 'context', 'tree', 'files'])
    expect(CORE_RIGHT_PANEL_CATALOG.find((item) => item.id === 'tree')?.icon).toBe('ListTree')
  })
})

describe('normalizeRightPanelPrefs', () => {
  it('falls back to files+run when all panels disabled', () => {
    const prefs = normalizeRightPanelPrefs(
      { review: false, run: false, context: false, tree: false, files: false, browser: false, worktrees: false, github: false },
      CORE_RIGHT_PANEL_CATALOG,
    )
    expect(prefs.files).toBe(true)
    expect(prefs.run).toBe(true)
  })

  it('firstEnabledPanel prefers enabled core panels', () => {
    const prefs = defaultCoreRightPanelPrefs()
    expect(firstEnabledPanel(prefs, CORE_RIGHT_PANEL_CATALOG)).toBe('run')
  })
})
