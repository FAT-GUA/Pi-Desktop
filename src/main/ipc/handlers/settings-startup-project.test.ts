import { beforeEach, describe, expect, it, vi } from 'vitest'
import { workspacePathKey } from '@shared/workspace-path'
import { registerSettingsHandlers } from './settings'

const mocks = vi.hoisted(() => ({
  config: new Map<string, unknown>(),
  get: vi.fn(),
  stat: vi.fn(),
  visibility: vi.fn(),
  awaitVm: vi.fn(),
}))
vi.mock('../registry', () => ({
  registerHandler: (name: string, handler: () => Promise<unknown>) => {
    if (name === 'ipc:settings.get') mocks.get.mockImplementation(handler)
  },
  registerHandlerWithSchema: vi.fn(),
}))
vi.mock('node:fs/promises', () => ({ stat: mocks.stat, default: { stat: mocks.stat } }))
vi.mock('../../config-store', () => ({ configStore: { get: (key: string) => mocks.config.get(key) } }))
vi.mock('../../session-project-visibility', () => ({ sessionProjectVisibility: mocks.visibility }))
vi.mock('../../sandbox-workspaces', () => ({ isSandboxWorkspacePath: (path: string) => path.includes('sandbox-workspaces/') }))
vi.mock('../../wsl/runtime-config', () => ({ getAgentRuntimeConfig: () => mocks.config.get('agentRuntime') }))
vi.mock('../../wsl/wsl-env', () => ({ awaitWslVm: mocks.awaitVm }))
vi.mock('../../session-archive', () => ({}))
vi.mock('../../window', () => ({}))
vi.mock('../../worker-manager', () => ({}))
vi.mock('../../sdk-manager', () => ({}))
vi.mock('../../session-preview-process', () => ({}))
vi.mock('../../remote/tap', () => ({}))
vi.mock('../../ui-language', () => ({}))
vi.mock('../../../extension-compat/adapter-loader', () => ({}))
vi.mock('electron', () => ({}))

async function startupProject() {
  return (await mocks.get({ key: 'currentProject', refresh: true })).settings.currentProject
}

describe('settings.get startup currentProject', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.config.set('autoOpenLastProject', true)
    mocks.config.set('currentProject', '/repo')
    mocks.config.set('agentRuntime', { mode: 'host', distro: null })
    mocks.stat.mockResolvedValue({ isDirectory: () => true })
    mocks.visibility.mockReturnValue({ allArchivedWorkspaceKeys: new Set() })
    registerSettingsHandlers()
  })

  it('does not scan on a regular read or when restoration is disabled', async () => {
    expect(await mocks.get({ key: 'currentProject' })).toEqual({ settings: { currentProject: '/repo' } })
    mocks.config.set('autoOpenLastProject', false)
    expect(await startupProject()).toBeNull()
    expect(mocks.stat).not.toHaveBeenCalled()
    expect(mocks.visibility).not.toHaveBeenCalled()
  })

  it.each([null, 42, ' ', 'relative', '/bad\0path', '/app/sandbox-workspaces/temp'])('rejects invalid or temporary paths: %s', async (path) => {
    mocks.config.set('currentProject', path)
    expect(await startupProject()).toBeNull()
    expect(mocks.stat).not.toHaveBeenCalled()
  })

  it('requires an existing directory even without archives', async () => {
    mocks.stat.mockRejectedValueOnce(new Error('ENOENT')).mockResolvedValueOnce({ isDirectory: () => false })
    expect(await startupProject()).toBeNull()
    expect(await startupProject()).toBeNull()
    expect(mocks.visibility).not.toHaveBeenCalled()
    expect(await startupProject()).toBe('/repo')
  })

  it('rejects an all-archived project', async () => {
    mocks.visibility.mockReturnValue({ allArchivedWorkspaceKeys: new Set([workspacePathKey('/repo')]) })
    expect(await startupProject()).toBeNull()
  })

  it.each(['/home/u/repo', '\\\\wsl.localhost\\Debian\\home\\u\\repo'])('checks WSL directories in the host view and archive headers in the native view: %s', async (path) => {
    mocks.config.set('agentRuntime', { mode: 'wsl', distro: 'Debian' })
    mocks.config.set('currentProject', path)
    const host = '\\\\wsl.localhost\\Debian\\home\\u\\repo'
    expect(await startupProject()).toBe(host)
    expect(mocks.awaitVm).toHaveBeenCalledBefore(mocks.stat)
    expect(mocks.stat).toHaveBeenCalledWith(host)
    mocks.visibility.mockReturnValue({ allArchivedWorkspaceKeys: new Set([workspacePathKey('/home/u/repo')]) })
    expect(await startupProject()).toBeNull()
  })
})
