import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDirtySettingsSlices } from './settings-dirty-registry'
import { SettingsPage } from './settings-page'

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  write: vi.fn(),
  translation: { t: (key: string) => key, i18n: { language: 'en' } },
  unsubscribe: vi.fn(),
  read: vi.fn(),
}))

vi.mock('react-i18next', () => ({ useTranslation: () => mocks.translation }))
vi.mock('@renderer/lib/ipc-client', () => ({ ipcClient: { invoke: mocks.invoke }, onAppEvent: () => mocks.unsubscribe }))
vi.mock('@renderer/lib/settings-navigation', () => ({ consumePendingSettingsPage: () => null }))
vi.mock('@renderer/lib/right-panel-runtime', () => ({ invalidateRightPanelCatalog: vi.fn() }))
vi.mock('@renderer/lib/composer-run-display', () => ({ refreshComposerRunDisplay: vi.fn() }))
vi.mock('@renderer/lib/available-models-cache', () => ({ ensureAvailableModels: async () => [], subscribeAvailableModels: () => () => {}, peekAvailableModels: vi.fn().mockReturnValue([]) }))
vi.mock('@renderer/stores/ui-store', () => ({
  useUIStore: Object.assign(() => null, { getState: () => ({ setTheme: vi.fn(), applyRightPanelRuntime: vi.fn() }) }),
}))
vi.mock('./settings-draft', () => ({
  loadSettingsDraftFromDisk: async () => ({ theme: 'light' }),
  draftSignature: JSON.stringify,
  previewDraftUi: vi.fn(),
}))
vi.mock('./settings-general-appearance', async () => ({
  GeneralSettings: () => null,
  PiSettings: (await import('./pi-settings-panel')).PiSettingsPanel,
}))
vi.mock('./pi-settings-sdk-section', () => ({ PiSettingsSdkSection: () => null }))
vi.mock('./pi-settings-env-auth-rows', () => ({ PiSettingsEnvAuthRows: () => null }))
vi.mock('./session-workers-section', () => ({ SessionWorkersSection: () => null }))
vi.mock('@renderer/features/cli/cli-actions', () => ({ PROVIDER_AUTH_CHANGED_EVENT: 'auth-change' }))
vi.mock('@renderer/features/timeline/markdown-view', () => ({ default: () => null }))
vi.mock('@renderer/features/extension-ui/extension-config-subpage', () => ({}))
vi.mock('./models-settings-panel', () => ({ ModelsSettingsPanel: () => null }))
vi.mock('./right-panels-settings', () => ({}))
vi.mock('./archive-settings-panel', () => ({}))
vi.mock('./mcp-settings-panel', () => ({}))
vi.mock('./mobile-settings-panel', () => ({}))
vi.mock('./usage-settings-panel', () => ({ UsageSettingsPanel: () => null }))
vi.mock('./ssh-settings-page', () => ({}))
vi.mock('./settings-extensions-panel', () => ({}))
vi.mock('./settings-adapters-panel', () => ({}))

const skill = { name: 'review', key: 'review', enabled: true, description: 'original', editable: true, path: '/review' }
const prompt = { category: 'prompt_template', id: 'first', name: 'First', path: '/first', description: '' }
const home = () => fireEvent.click(screen.getByText('settings:nav.general'))
const search = (value: string) => fireEvent.change(screen.getByRole('searchbox'), { target: { value } })
const save = () => screen.getByText('common:save')
const dirty = () => getDirtySettingsSlices().map((s) => s.id)
const change = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.read.mockReset()
  mocks.write.mockResolvedValue({ ok: true })
  let transport = 'auto'
  let alias = ''
  mocks.invoke.mockImplementation(async (method: string, params) => {
    const response = mocks.read(method)
    if (response) return response
    switch (method) {
      case 'pi.settings.get': return { settings: { transport } }
      case 'skills.list': return { skills: [{ ...skill, alias }] }
      case 'settings.get': return { settings: { skillPresentation: { review: { alias } } } }
      case 'prompts.list': return { prompts: [prompt, { ...prompt, id: 'second', name: 'Second', path: '/second' }] }
      case 'resource.read': return { content: 'original', revisions: [{ id: 'rev', at: 1, label: 'revision', hash: 'hash' }] }
      case 'settings.set':
      case 'skills.applyOverrides':
      case 'skills.description.write':
      case 'pi.settings.set':
      case 'resource.write': {
        const result = await mocks.write(method, params)
        if (result.ok && method === 'pi.settings.set') transport = params.patch.transport
        if (result.ok && method === 'settings.set') alias = params.value.review.alias
        return result
      }
      default: return {}
    }
  })
})

afterEach(() => { vi.restoreAllMocks() })

async function edit(page: string) {
  render(<SettingsPage />)
  fireEvent.click(await screen.findByText(`settings:nav.${page}`))
  if (page === 'pi') {
    fireEvent.click(await screen.findByText('settings:pi.tabs.request'))
    change(screen.getByDisplayValue('settings:pi.transportAuto'), 'sse')
  } else if (page === 'skills') {
    fireEvent.click(await screen.findByText('review'))
    change(screen.getByPlaceholderText('review'), 'edited')
  } else {
    fireEvent.click(await screen.findByText('First'))
    change(await screen.findByDisplayValue('original'), 'edited')
  }
  await waitFor(() => expect(save()).toBeEnabled())
}

function pendingWrite() {
  let finish!: (result: { ok: boolean }) => void
  mocks.write.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
  return async (ok: boolean) => act(async () => finish({ ok }))
}

describe.each(['pi', 'skills', 'prompts'])('%s settings draft', (page) => {
  const id = page === 'prompts' ? 'prompts-editor' : page
  const edited = page === 'pi' ? 'SSE' : 'edited'

  it('retains edits across navigation, search redirects and empty results, then releases on discard', async () => {
    await edit(page)
    if (page === 'prompts') fireEvent.click(screen.getByText('settings:prompts.revision'))
    home()
    expect(screen.queryByDisplayValue(edited)).not.toBeInTheDocument()
    expect(dirty()).toEqual([id])
    if (page === 'prompts') expect(fireEvent.keyDown(window, { key: 'Escape' })).toBe(true)
    if (page === 'pi') expect(mocks.unsubscribe).toHaveBeenCalled()
    fireEvent.click(screen.getByText(`settings:nav.${page}`))
    expect(screen.getByDisplayValue(edited)).toBeInTheDocument()
    search('general')
    expect(screen.getByText('settings:nav.general').closest('button')).toHaveAttribute('aria-current', 'page')
    expect(dirty()).toEqual([id])
    search('no-match-xyz')
    expect(screen.getByText('settings:noSearchResults')).toBeInTheDocument()
    expect(dirty()).toEqual([id])
    fireEvent.click(screen.getByText('common:discard'))
    await waitFor(() => expect(save()).toBeDisabled())
    search('')
    fireEvent.click(screen.getByText(`settings:nav.${page}`))
    expect(screen.queryByDisplayValue(edited)).not.toBeInTheDocument()
    expect(dirty()).toEqual([])
    const method = page === 'pi' ? 'pi.settings.get' : `${page}.list`
    expect(mocks.read.mock.calls.filter(([name]) => name === method)).toHaveLength(2)
  })

  it('keeps a failed save retryable after leaving during IPC', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await edit(page)
    const finish = pendingWrite()
    fireEvent.click(save())
    search('no-match-xyz')
    await finish(false)
    expect(save()).toBeEnabled()
    expect(dirty()).toEqual([id])
    fireEvent.click(save())
    await waitFor(() => expect(save()).toBeDisabled())
    expect(mocks.write.mock.calls[1]).toEqual(mocks.write.mock.calls[0])
    expect(dirty()).toEqual([])
  })

  it('keeps newer input dirty even if it matches the pre-save value while hidden', async () => {
    await edit(page)
    const finish = pendingWrite()
    fireEvent.click(save())
    const original = page === 'pi' ? 'auto' : page === 'skills' ? '' : 'original'
    change(screen.getByDisplayValue(edited), original)
    home()
    await finish(true)
    expect(dirty()).toEqual([id])
    fireEvent.click(screen.getByText(`settings:nav.${page}`))
    const field = page === 'skills' ? screen.getByPlaceholderText('review')
      : screen.getByDisplayValue(page === 'pi' ? 'settings:pi.transportAuto' : original)
    expect(field).toHaveValue(original)
    change(field, page === 'pi' ? 'sse' : edited)
    await waitFor(() => expect(save()).toBeDisabled())
    expect(dirty()).toEqual([])
  })
})

it('does not change prompt file under a dirty editor and releases the selection after reverting', async () => {
  await edit('prompts')
  fireEvent.click(screen.getByText('Second'))
  expect(screen.getByRole('button', { name: 'Second' })).toBeDisabled()
  change(screen.getByDisplayValue('edited'), 'original')
  await waitFor(() => expect(save()).toBeDisabled())
  expect(screen.getByRole('button', { name: 'Second' })).toBeEnabled()
})

it('keeps a local skill description without making it part of Save All', async () => {
  render(<SettingsPage />)
  fireEvent.click(await screen.findByText('settings:nav.skills'))
  fireEvent.click(await screen.findByText('review'))
  change(screen.getByLabelText('settings:skills.descriptionLabel'), 'pending')
  expect(save()).toBeDisabled()
  home()
  fireEvent.click(screen.getByText('settings:nav.skills'))
  expect(screen.getByDisplayValue('pending')).toBeInTheDocument()
})

it('retains newer skills input if the worker returns an incomplete catalog after writing', async () => {
  await edit('skills')
  const finish = pendingWrite()
  fireEvent.click(save())
  change(screen.getByPlaceholderText('review'), 'newer')
  mocks.read.mockImplementation((method) => method === 'skills.list' ? { complete: false, skills: [] } : null)
  await finish(true)
  expect(save()).toBeEnabled()
  expect(screen.getByPlaceholderText('review')).toHaveValue('newer')
})

it('does not replay an acknowledged toggle after a failed presentation write', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await edit('skills')
  fireEvent.click(screen.getByRole('switch'))
  mocks.write.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false })
  home()
  fireEvent.click(save())
  await waitFor(() => expect(save()).toBeEnabled())
  fireEvent.click(save())
  await waitFor(() => expect(save()).toBeDisabled())
  expect(mocks.write.mock.calls.map(([name]) => name)).toEqual(['skills.applyOverrides', 'settings.set', 'settings.set'])
  expect(mocks.read.mock.calls.filter(([name]) => name === 'skills.list')).toHaveLength(1)
})

it('does not let a late prompt catalog refresh remove a newer edit', async () => {
  await edit('prompts')
  let respond!: () => void
  const refresh = new Promise((resolve) => { respond = () => resolve({ prompts: [] }) })
  mocks.read.mockImplementation((method) => method === 'prompts.list' ? refresh : null)
  fireEvent.click(save())
  await waitFor(() => expect(save()).toBeDisabled())
  change(screen.getByDisplayValue('edited'), 'newer')
  await act(async () => respond())
  expect(dirty()).toEqual(['prompts-editor'])
  expect(screen.getByDisplayValue('newer')).toBeInTheDocument()
})

it('can retry a Pi readback failure while away', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await edit('pi')
  mocks.read.mockImplementation((method) => method === 'pi.settings.get' ? { settings: null, error: 'read failed' } : null)
  fireEvent.click(save())
  home()
  await waitFor(() => expect(save()).toBeEnabled())
  expect(dirty()).toEqual(['pi'])
  mocks.read.mockReset()
  fireEvent.click(save())
  await waitFor(() => expect(save()).toBeDisabled())
  expect(dirty()).toEqual([])
})

it('keeps a retry action on a destination that normally omits the footer', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await edit('prompts')
  const finish = pendingWrite()
  fireEvent.click(save())
  fireEvent.click(screen.getByText('settings:nav.usage'))
  await finish(false)
  expect(save()).toBeEnabled()
  fireEvent.click(save())
  await waitFor(() => expect(screen.queryByText('common:save')).not.toBeInTheDocument())
})

it('releases a description draft on explicit local discard', async () => {
  render(<SettingsPage />)
  fireEvent.click(await screen.findByText('settings:nav.skills'))
  fireEvent.click(await screen.findByText('review'))
  change(screen.getByLabelText('settings:skills.descriptionLabel'), 'pending')
  const discard = screen.getAllByText('common:discard').find((button) => !button.closest('button')?.disabled)
  expect(discard).toBeDefined()
  fireEvent.click(discard!)
  expect(screen.getByLabelText('settings:skills.descriptionLabel')).toHaveValue('original')
  expect(screen.getByText('review').closest('button')).toBeEnabled()
})

it('does not silently commit newer text while Save All is waiting for another slice', async () => {
  await edit('skills')
  fireEvent.click(screen.getByText('settings:nav.prompts'))
  fireEvent.click(await screen.findByText('First'))
  change(await screen.findByDisplayValue('original'), 'submitted')
  const finish = pendingWrite()
  fireEvent.click(save())
  change(screen.getByDisplayValue('submitted'), 'next')
  await finish(true)
  expect(mocks.write).toHaveBeenCalledWith('resource.write', { path: '/first', content: 'submitted' })
  expect(screen.getByDisplayValue('next')).toBeInTheDocument()
  expect(dirty()).toEqual(['prompts-editor'])
})

it('does not lose a Pi revert on failed readback after an acknowledged write', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await edit('pi')
  const finish = pendingWrite()
  fireEvent.click(save())
  change(screen.getByDisplayValue('SSE'), 'auto')
  home()
  mocks.read.mockImplementation((method) => method === 'pi.settings.get' ? { settings: null, error: 'read failed' } : null)
  await finish(true)
  expect(save()).toBeEnabled()
  mocks.read.mockReset()
  fireEvent.click(save())
  await waitFor(() => expect(save()).toBeDisabled())
  expect(mocks.write).toHaveBeenLastCalledWith('pi.settings.set', { patch: { transport: 'auto' } })
})

it('does not keep a skill draft for the implicit default icon', async () => {
  render(<SettingsPage />)
  fireEvent.click(await screen.findByText('settings:nav.skills'))
  fireEvent.click(await screen.findByText('review'))
  fireEvent.click(screen.getByRole('button', { name: 'settings:skills.icon.terminal' }))
  await waitFor(() => expect(save()).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: 'settings:skills.icon.wrench' }))
  await waitFor(() => expect(save()).toBeDisabled())
  expect(dirty()).toEqual([])
})

it('does not start hidden loads on Pi auth events or save completion', async () => {
  await edit('pi')
  fireEvent.click(screen.getByText('settings:nav.prompts'))
  fireEvent.click(await screen.findByText('First'))
  change(await screen.findByDisplayValue('original'), 'new prompt')
  home()
  mocks.read.mockClear()
  window.dispatchEvent(new Event('auth-change'))
  fireEvent.click(save())
  await waitFor(() => expect(save()).toBeDisabled())
  // Only the explicit Pi save readback is necessary; no catalog or SDK refreshes.
  expect(mocks.read.mock.calls.map(([name]) => name)).toEqual(['pi.settings.set', 'pi.settings.get', 'resource.write'])
})

it('does not restore a prompt revision over text entered during the restore', async () => {
  await edit('prompts')
  change(screen.getByDisplayValue('edited'), 'original')
  await waitFor(() => expect(save()).toBeDisabled())
  let respond!: () => void
  const restored = new Promise((resolve) => { respond = () => resolve({ ok: true, content: 'revision text' }) })
  mocks.read.mockImplementation((method) => method === 'resource.restore' ? restored : null)
  fireEvent.click(screen.getByText('settings:prompts.revision'))
  fireEvent.click(screen.getByText('revision'))
  change(screen.getByDisplayValue('original'), 'newer')
  home()
  await act(async () => respond())
  expect(dirty()).toEqual(['prompts-editor'])
  fireEvent.click(screen.getByText('settings:nav.prompts'))
  expect(screen.getByDisplayValue('newer')).toBeInTheDocument()
  fireEvent.click(screen.getByText('common:discard'))
  expect(await screen.findByDisplayValue('revision text')).toBeInTheDocument()
})
