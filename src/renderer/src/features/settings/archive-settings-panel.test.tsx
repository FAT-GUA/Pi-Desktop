import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SESSION_AUTO_ARCHIVE_DAYS, type ArchivedSessionEntry } from '@shared/session-archive'
import { refreshAfterArchivePolicySave } from '@renderer/lib/session-archive'
import { useUIStore } from '@renderer/stores/ui-store'
import { ArchiveSettingsPanel } from './archive-settings-panel'
import { btnDanger, btnOutline, selectCls } from './settings-controls'

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  setPinned: vi.fn(),
  setDays: vi.fn(),
  draft: { sessionAutoArchiveDays: 0, sessionAutoArchivePinned: false },
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => values ? `${key}:${JSON.stringify(values)}` : key,
    i18n: { language: 'en' },
  }),
}))
vi.mock('@renderer/lib/ipc-client', () => ({ ipcClient: { invoke: mocks.invoke } }))
vi.mock('@renderer/features/settings/settings-draft-context', () => ({
  useSettingsDraft: () => ({
    draft: mocks.draft,
    setSessionAutoArchiveDays: mocks.setDays,
    setSessionAutoArchivePinned: mocks.setPinned,
  }),
}))
vi.mock('@renderer/features/settings/settings-shell', () => ({ SettingsPageHeader: () => null }))
vi.mock('@renderer/lib/blank-session-transition', () => ({ enterBlankSession: vi.fn() }))
vi.mock('@renderer/lib/session-history', () => ({ invalidateSessionHistoryCache: vi.fn() }))
vi.mock('@renderer/components/icons', () => {
  const Icon = () => null
  return { Archive: () => <svg data-testid="archive-icon" />, ChevronRight: Icon, Folder: Icon, RotateCcw: Icon, Search: Icon, Trash2: Icon }
})
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

beforeEach(() => {
  useUIStore.setState({ archivedSessions: [], archivedSessionMeta: {}, pinnedSessions: [], pinnedSessionMeta: {}, historySessionFile: null })
  mocks.draft.sessionAutoArchiveDays = 0
  mocks.draft.sessionAutoArchivePinned = false
  mocks.setDays.mockReset().mockImplementation((days: number) => {
    mocks.draft.sessionAutoArchiveDays = days
  })
  mocks.setPinned.mockReset()
  mocks.invoke.mockReset()
  mocks.setPinned.mockImplementation((value: boolean) => {
    mocks.draft.sessionAutoArchivePinned = value
  })
  mocks.invoke.mockImplementation((method: string) => {
    if (method === 'settings.get') return Promise.resolve({ settings: { sessionAutoArchiveDays: 0, sessionAutoArchivePinned: false } })
    if (method === 'session.archived.list') return Promise.resolve({ entries: [] })
    return Promise.resolve({})
  })
})

describe('ArchiveSettingsPanel pinned-session setting', () => {
  it('does not show the pinned-session switch while auto-archive is off', async () => {
    render(<ArchiveSettingsPanel />)
    const empty = (await screen.findByText('settings:archive.empty')).closest('.settings-empty')
    expect(empty).toHaveClass('rounded-lg', 'border', 'border-dashed')
    expect(empty).toContainElement(screen.getByTestId('archive-icon'))
    expect(mocks.invoke.mock.calls).toEqual([['session.archived.list', {}]])
    expect(screen.queryByRole('switch')).not.toBeInTheDocument()
  })

  it('preserves an existing true draft when disk settings say false', async () => {
    mocks.draft.sessionAutoArchiveDays = 7
    mocks.draft.sessionAutoArchivePinned = true
    render(<ArchiveSettingsPanel />)
    const toggle = await screen.findByRole('switch')
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    expect(mocks.setPinned).not.toHaveBeenCalled()
    expect(mocks.draft.sessionAutoArchivePinned).toBe(true)
  })

  it('labels the shared policy rows and only drafts changes to days and pins', async () => {
    const { rerender } = render(<ArchiveSettingsPanel />)
    await screen.findByText('settings:archive.empty')
    const auto = { name: 'settings:archive.autoLabel' }
    const pinned = { name: 'settings:archive.pinnedLabel' }
    const days = within(screen.getByRole('group', auto)).getByRole('combobox', auto)
    expect(days).toHaveClass(selectCls)
    expect(Array.from((days as HTMLSelectElement).options, (option) => option.value))
      .toEqual([0, ...SESSION_AUTO_ARCHIVE_DAYS].map(String))
    fireEvent.change(days, { target: { value: '7' } })
    rerender(<ArchiveSettingsPanel />)
    const toggle = within(screen.getByRole('group', pinned)).getByRole('switch', pinned)
    expect(toggle).not.toBeChecked()
    fireEvent.click(toggle)
    expect(mocks.setPinned).toHaveBeenCalledWith(true)
    rerender(<ArchiveSettingsPanel />)
    expect(toggle).toBeChecked()
    fireEvent.change(days, { target: { value: '0' } })
    rerender(<ArchiveSettingsPanel />)
    expect(screen.queryByRole('group', pinned)).not.toBeInTheDocument()
    expect(mocks.draft.sessionAutoArchivePinned).toBe(true)
    expect(mocks.invoke.mock.calls).toEqual([['session.archived.list', {}]])
  })
})

describe('ArchiveSettingsPanel archived sessions', () => {
  const entries: ArchivedSessionEntry[] = ['First', 'Second'].map((title) => ({
    title, sessionId: title, sessionFile: `/work/${title}.jsonl`, workspacePath: '/work',
    kind: 'project', archivedAt: 1, exists: true,
  }))

  beforeEach(() => {
    mocks.invoke.mockResolvedValueOnce({ entries })
  })

  it('expands matching projects for search, distinguishes no matches and restores the default collapse', async () => {
    render(<ArchiveSettingsPanel />)
    const project = await screen.findByRole('button', { name: /work/ })
    expect(project).toHaveAttribute('aria-expanded', 'false')
    const search = screen.getByRole('searchbox')
    expect(search).toHaveClass('app-search-field')
    expect(search.closest('.app-search-box')).toBeTruthy()
    fireEvent.change(search, { target: { value: 'first.jsonl' } })
    expect(project).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('First')).toBeInTheDocument()
    expect(screen.queryByText('Second')).not.toBeInTheDocument()
    fireEvent.change(search, { target: { value: 'absent' } })
    const empty = screen.getByText('settings:archive.noSearchResults').closest('.settings-empty')
    expect(empty).toHaveClass('rounded-lg', 'border', 'border-dashed')
    expect(empty).toContainElement(screen.getByTestId('archive-icon'))
    expect(screen.queryByText('settings:archive.empty')).not.toBeInTheDocument()
    fireEvent.change(search, { target: { value: '' } })
    expect(screen.getByRole('button', { name: /work/ })).toHaveAttribute('aria-expanded', 'false')
  })

  async function selectSessions() {
    render(<ArchiveSettingsPanel />)
    fireEvent.click(await screen.findByRole('button', { name: /work/ }))
    const bulkRestore = screen.getByRole('button', { name: /archive.restoreSelected/ })
    const bulkDelete = screen.getByRole('button', { name: /archive.deleteSelected/ })
    expect(bulkRestore).toBeDisabled()
    expect(bulkDelete).toBeDisabled()
    fireEvent.click(screen.getByRole('checkbox', { name: 'settings:archive.selectAll' }))
    return { bulkRestore, bulkDelete }
  }

  it.each(['single', 'bulk'])('restores only the %s targets', async (mode) => {
    const { bulkRestore } = await selectSessions()
    const single = mode === 'single'
    const restore = single ? screen.getAllByRole('button', { name: 'settings:archive.restore' })[0] : bulkRestore
    expect(restore).toHaveClass(btnOutline)
    const sessionFiles = single ? [entries[0].sessionFile] : entries.map((entry) => entry.sessionFile)
    mocks.invoke.mockResolvedValueOnce({ ok: true, restored: sessionFiles })
    fireEvent.click(restore)
    expect(mocks.invoke).toHaveBeenCalledWith('session.restoreBatch', { sessionFiles })
    await screen.findByText('settings:archive.empty')
  })

  it.each(['single', 'bulk'])('requires confirmation before deleting the %s targets', async (mode) => {
    const { bulkDelete } = await selectSessions()
    const single = mode === 'single'
    const remove = single ? screen.getAllByRole('button', { name: 'settings:archive.delete' })[0] : bulkDelete
    expect(remove).toHaveClass(btnDanger)
    const sessionFiles = single ? [entries[0].sessionFile] : entries.map((entry) => entry.sessionFile)
    fireEvent.click(remove)
    const dialog = screen.getByRole('dialog', { name: 'settings:archive.deleteConfirmTitle' })
    expect(dialog).toHaveTextContent(`settings:archive.deleteConfirmMessage:{"count":${sessionFiles.length}}`)
    expect(mocks.invoke).not.toHaveBeenCalledWith('session.archived.delete', expect.anything())
    fireEvent.click(within(dialog).getByRole('button', { name: 'common:cancel' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(mocks.invoke).not.toHaveBeenCalledWith('session.archived.delete', expect.anything())
    fireEvent.click(remove)
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'settings:archive.delete' }))
    expect(mocks.invoke).toHaveBeenCalledWith('session.archived.delete', { sessionFiles })
    await screen.findByText('settings:archive.empty')
  })
})

describe('ArchiveSettingsPanel draft and refresh', () => {
  it('edits only the shared draft, keeps it across remounts and reflects discard without saving or scanning', async () => {
    const { unmount } = render(<ArchiveSettingsPanel />)
    await screen.findByText('settings:archive.empty')
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '14' } })
    expect(mocks.setDays).toHaveBeenCalledWith(14)
    unmount()
    const { rerender } = render(<ArchiveSettingsPanel />)
    await screen.findByText('settings:archive.empty')
    expect(screen.getByRole('combobox')).toHaveValue('14')
    fireEvent.click(screen.getByRole('switch'))
    mocks.draft.sessionAutoArchiveDays = 0
    mocks.draft.sessionAutoArchivePinned = false
    rerender(<ArchiveSettingsPanel />)
    expect(screen.getByRole('combobox')).toHaveValue('0')
    expect(screen.queryByRole('switch')).not.toBeInTheDocument()
    expect(mocks.invoke.mock.calls).toEqual([['session.archived.list', {}], ['session.archived.list', {}]])
  })

  it.each([0, 7])('manual refresh leaves the policy to main, independent of a %i-day draft', async (days) => {
    mocks.draft.sessionAutoArchiveDays = days
    mocks.draft.sessionAutoArchivePinned = true
    render(<ArchiveSettingsPanel />)
    await screen.findByText('settings:archive.empty')
    fireEvent.click(screen.getByText('settings:archive.refresh'))
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('session.archived.list', { refresh: true }))
    expect(mocks.invoke.mock.calls.filter(([method]) => method === 'session.archived.scan')).toEqual([
      ['session.archived.scan', { refresh: true, runningSessionFiles: [] }],
    ])
    expect(mocks.invoke).not.toHaveBeenCalledWith('settings.set', expect.anything())
  })

  it('refreshes the open list and removes archived pins before notifying the sidebar, without another scan', async () => {
    const file = 'C:/work/old.jsonl'
    const pin = { sessionFile: file, sessionId: 'old', title: 'Old', kind: 'project' as const, workspacePath: 'C:/work', pinnedAt: 1 }
    const keep = { ...pin, sessionFile: '/keep.jsonl' }
    useUIStore.setState({ pinnedSessions: [file, keep.sessionFile], pinnedSessionMeta: { old: pin, keep } })
    const { unmount } = render(<ArchiveSettingsPanel />)
    await screen.findByText('settings:archive.empty')
    const entry = { ...pin, exists: true, archivedAt: 2, autoArchived: true }
    mocks.invoke.mockImplementation(async (method: string) => method === 'session.archived.list'
      ? { entries: [entry] }
      : { settings: { archivedSessions: ['c:\\work\\old.jsonl'], archivedSessionMeta: { [file]: entry } } })
    const sidebar = vi.fn(() => useUIStore.getState().pinnedSessions)
    window.addEventListener('pi-desktop:sidebar-reload', sidebar)
    try {
      await act(async () => { await refreshAfterArchivePolicySave() })
      expect(sidebar).toHaveBeenCalledOnce()
      expect(sidebar).toHaveReturnedWith([keep.sessionFile])
      expect(useUIStore.getState().pinnedSessionMeta).toEqual({ keep })
      expect(screen.getByText('work')).toBeInTheDocument()
      unmount()
      await refreshAfterArchivePolicySave()
      expect(mocks.invoke.mock.calls.filter(([method]) => method === 'session.archived.list')).toHaveLength(2)
      render(<ArchiveSettingsPanel />)
      expect(await screen.findByText('work')).toBeInTheDocument()
      expect(mocks.invoke).not.toHaveBeenCalledWith('session.archived.scan', expect.anything())
    } finally {
      window.removeEventListener('pi-desktop:sidebar-reload', sidebar)
    }
  })

  it('does not report a failed save or discard the last archive snapshot when the refresh fails', async () => {
    useUIStore.setState({ archivedSessions: ['/previous.jsonl'] })
    mocks.invoke.mockRejectedValue(new Error('failed to read'))
    await expect(refreshAfterArchivePolicySave()).resolves.toBeUndefined()
    expect(useUIStore.getState().archivedSessions).toEqual(['/previous.jsonl'])
  })
})
