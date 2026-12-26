import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import zh from '../../locales/zh/settings.json'
import type { SdkStatus } from './pi-settings-shared'

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  events: [] as Array<(event: { type: string }) => void>,
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn(), message: vi.fn() },
}))

function translate(key: string, values?: Record<string, unknown>): string {
  const path = key.replace(/^settings:/, '').split('.')
  let node: unknown = { pi: zh.pi, common: { cancel: '取消', confirm: '确认' } }
  for (const part of path) node = (node as Record<string, unknown> | undefined)?.[part]
  let text = typeof node === 'string' ? node : key
  for (const [name, value] of Object.entries(values ?? {})) {
    text = text.replaceAll(`{{${name}}}`, String(value))
  }
  return text
}

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: translate, i18n: { language: 'zh' } }),
}))
vi.mock('sonner', () => ({ toast: mocks.toast }))
vi.mock('@renderer/lib/ipc-client', () => ({
  ipcClient: { invoke: (...args: unknown[]) => mocks.invoke(...args) },
  onAppEvent: (listener: (event: { type: string }) => void) => {
    mocks.events.push(listener)
    return () => {
      const index = mocks.events.indexOf(listener)
      if (index >= 0) mocks.events.splice(index, 1)
    }
  },
}))
vi.mock('@renderer/lib/composer-run-display', () => ({ refreshComposerRunDisplay: vi.fn(async () => {}) }))
vi.mock('@renderer/lib/available-models-cache', () => ({ ensureAvailableModels: async () => [] }))
vi.mock('@renderer/stores/ui-store', () => ({
  useUIStore: (selector: (state: { currentWorkspace: null }) => unknown) => selector({ currentWorkspace: null }),
}))
vi.mock('./settings-draft-context', () => ({ useSettingsDraft: () => ({ draft: undefined }) }))
vi.mock('@renderer/features/cli/cli-actions', () => ({ PROVIDER_AUTH_CHANGED_EVENT: 'auth-change' }))
vi.mock('./pi-settings-env-auth-rows', () => ({ PiSettingsEnvAuthRows: () => null }))
vi.mock('./session-workers-section', () => ({ SessionWorkersSection: () => null }))

import { PiSettingsPanel } from './pi-settings-panel'

let status: SdkStatus

function installedStatus(): SdkStatus {
  return {
    active: { kind: 'builtin', version: '' },
    runtimeVersion: null,
    userVersion: null,
    npmAvailable: true,
    npm: { installed: true, version: '12.2.3', managed: true },
    runtimeManaged: false,
  }
}

function missingNpmStatus(): SdkStatus {
  return {
    active: { kind: 'builtin', version: '' },
    runtimeVersion: null,
    userVersion: null,
    npmAvailable: false,
    npm: { installed: false, version: null, managed: false },
    runtimeManaged: false,
  }
}

beforeEach(() => {
  status = missingNpmStatus()
  mocks.invoke.mockReset()
  mocks.events = []
  mocks.toast.success.mockReset()
  mocks.toast.error.mockReset()
  mocks.invoke.mockImplementation(async (method: string) => {
    switch (method) {
      case 'pi.getInfo':
        return { sdkVersion: '1.0.0', agentDir: '', authStatus: 'none', authProviders: [] }
      case 'pi.settings.get':
        return { settings: {} }
      case 'sdk.status':
        return structuredClone(status)
      case 'sdk.listAvailable':
        return { versions: ['0.9.0', '1.0.0'], latest: '1.0.0' }
      case 'sdk.installNpm':
        status = installedStatus()
        return { ok: true, npm: status.npm }
      case 'sdk.upgradeNpm':
        status = { ...installedStatus(), npm: { installed: true, version: '13.0.0', managed: true } }
        return { ok: true, upgraded: true, npm: status.npm }
      case 'sdk.uninstallNpm':
        status = missingNpmStatus()
        return { ok: true, removed: true, npm: status.npm }
      case 'sdk.uninstallRuntime':
        status = { ...installedStatus(), active: { kind: 'builtin', version: '' } }
        return { ok: true, removed: true, active: status.active }
      default:
        return {}
    }
  })
})

afterEach(() => cleanup())

const installNpmCalls = () => mocks.invoke.mock.calls.filter(([method]) => method === 'sdk.installNpm')
const upgradeNpmCalls = () => mocks.invoke.mock.calls.filter(([method]) => method === 'sdk.upgradeNpm')

describe('runtime settings npm/runtime actions', () => {
  it('installs npm explicitly, shows runtime install afterward, and falls back after npm uninstall', async () => {
    render(<PiSettingsPanel />)

    const installNpm = await screen.findByRole('button', { name: '安装 npm' })
    expect(screen.queryByRole('button', { name: '安装运行时' })).toBeNull()

    let release!: () => void
    mocks.invoke.mockImplementationOnce((method: string) => {
      expect(method).toBe('sdk.installNpm')
      return new Promise((resolve) => {
        release = () => {
          status = installedStatus()
          resolve({ ok: true, npm: status.npm })
        }
      })
    })
    fireEvent.click(installNpm)
    fireEvent.click(installNpm)
    await waitFor(() => expect(installNpmCalls()).toHaveLength(1))
    expect(screen.getByRole('button', { name: '安装中…' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: '安装运行时' })).toBeNull()

    await act(async () => release())
    await waitFor(() => expect(screen.getByRole('button', { name: '安装运行时' })).toBeInTheDocument())
    expect(screen.getByRole('button', { name: '卸载 npm' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '卸载 npm' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: '升级运行时' })).toBeNull()
    expect(screen.queryByRole('button', { name: '卸载运行时' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '卸载 npm' }))
    const dialog = screen.getByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '卸载 npm' }))
    await waitFor(() => expect(screen.getByRole('button', { name: '安装 npm' })).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: '安装运行时' })).toBeNull()
    expect(screen.queryByRole('button', { name: '卸载 npm' })).toBeNull()
    expect(mocks.toast.success).toHaveBeenCalled()
  })

  it('upgrades managed npm with a loading state, refreshes the version, and never installs automatically', async () => {
    status = installedStatus()
    render(<PiSettingsPanel />)

    const upgrade = await screen.findByRole('button', { name: '升级 npm' })
    expect(screen.queryByRole('button', { name: '安装 npm' })).toBeNull()
    expect(screen.getByRole('button', { name: '卸载 npm' })).toBeInTheDocument()
    let release!: () => void
    mocks.invoke.mockImplementationOnce((method: string) => {
      expect(method).toBe('sdk.upgradeNpm')
      return new Promise((resolve) => {
        release = () => {
          status = { ...installedStatus(), npm: { installed: true, version: '13.0.0', managed: true } }
          resolve({ ok: true, upgraded: true, npm: status.npm })
        }
      })
    })

    fireEvent.click(upgrade)
    fireEvent.click(upgrade)
    await waitFor(() => expect(upgradeNpmCalls()).toHaveLength(1))
    expect(screen.getByRole('button', { name: '升级中…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '卸载 npm' })).toBeDisabled()

    await act(async () => release())
    await waitFor(() => expect(screen.getByText(/npm 13\.0\.0/)).toBeInTheDocument())
    expect(screen.getByRole('button', { name: '升级 npm' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '卸载 npm' })).toBeEnabled()
    expect(mocks.toast.success).toHaveBeenCalledWith('npm 升级完成')
    expect(installNpmCalls()).toHaveLength(0)
  })

  it('keeps the installed npm state and shows an error when upgrade fails', async () => {
    status = installedStatus()
    render(<PiSettingsPanel />)

    const upgrade = await screen.findByRole('button', { name: '升级 npm' })
    mocks.invoke.mockImplementationOnce(async () => ({ ok: false, error: '升级 npm 失败: HTTP 503' }))
    fireEvent.click(upgrade)

    expect(await screen.findByRole('alert')).toHaveTextContent('升级 npm 失败: HTTP 503')
    await waitFor(() => expect(screen.getByRole('button', { name: '升级 npm' })).toBeEnabled())
    expect(screen.getByText(/npm 12\.2\.3/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '卸载 npm' })).toBeEnabled()
    expect(mocks.toast.error).toHaveBeenCalledWith('升级 npm 失败: HTTP 503')
    expect(installNpmCalls()).toHaveLength(0)
  })

  it('uninstalls a managed runtime and refreshes the active runtime state', async () => {
    status = {
      active: { kind: 'user', version: '1.0.0' },
      runtimeVersion: '1.0.0',
      userVersion: '1.0.0',
      npmAvailable: true,
      npm: { installed: true, version: '12.2.3', managed: true },
      runtimeManaged: true,
    }
    render(<PiSettingsPanel />)

    expect(await screen.findByRole('button', { name: '升级运行时' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '卸载运行时' }))
    const dialog = screen.getByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '卸载运行时' }))
    await waitFor(() => expect(screen.getByRole('button', { name: '安装运行时' })).toBeInTheDocument())
    expect(mocks.invoke).toHaveBeenCalledWith('sdk.uninstallRuntime')
    expect(screen.queryByRole('button', { name: '卸载运行时' })).toBeNull()
  })

  it('uninstalls a legacy installed runtime and returns to the uninstalled state', async () => {
    status = {
      active: { kind: 'user', version: '1.11.0' },
      runtimeVersion: '1.11.0',
      userVersion: '1.11.0',
      npmAvailable: true,
      npm: { installed: true, version: '12.2.3', managed: true },
      runtimeManaged: true,
    }
    render(<PiSettingsPanel />)

    expect(await screen.findByRole('button', { name: '升级运行时' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '卸载运行时' })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: '卸载运行时' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText(/所有 Pi 运行时版本（包括旧版本）/)).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: '卸载运行时' }))
    await waitFor(() => expect(screen.getByRole('button', { name: '安装运行时' })).toBeInTheDocument())
    expect(mocks.invoke).toHaveBeenCalledWith('sdk.uninstallRuntime')
    expect(screen.queryByRole('button', { name: '卸载运行时' })).toBeNull()
    expect(screen.queryByText('1.11.0')).toBeNull()
  })

  it('shows action errors without losing the current state', async () => {
    render(<PiSettingsPanel />)
    const installNpm = await screen.findByRole('button', { name: '安装 npm' })
    mocks.invoke.mockImplementationOnce(async () => ({ ok: false, error: '下载 npm 失败: HTTP 503' }))
    fireEvent.click(installNpm)
    expect(await screen.findByRole('alert')).toHaveTextContent('下载 npm 失败: HTTP 503')
    expect(mocks.toast.error).toHaveBeenCalledWith('下载 npm 失败: HTTP 503')
    expect(screen.getByRole('button', { name: '安装 npm' })).toBeEnabled()
  })

  it('ignores a stale earlier status response when a newer refresh completes first', async () => {
    let resolveFirst!: (value: SdkStatus) => void
    let statusCalls = 0
    mocks.invoke.mockImplementation(async (method: string) => {
      if (method === 'sdk.status') {
        statusCalls++
        if (statusCalls === 1) return new Promise<SdkStatus>((resolve) => { resolveFirst = resolve })
        return installedStatus()
      }
      if (method === 'sdk.listAvailable') return { versions: ['1.0.0'], latest: '1.0.0' }
      if (method === 'pi.getInfo') return { sdkVersion: '1.0.0', agentDir: '', authStatus: 'none', authProviders: [] }
      if (method === 'pi.settings.get') return { settings: {} }
      return {}
    })
    render(<PiSettingsPanel />)
    await waitFor(() => expect(statusCalls).toBe(1))
    act(() => {
      for (const listener of mocks.events) listener({ type: 'sdk-runtime-changed' })
    })
    await waitFor(() => expect(screen.getByRole('button', { name: '安装运行时' })).toBeInTheDocument())
    await act(async () => resolveFirst(missingNpmStatus()))
    expect(screen.getByRole('button', { name: '卸载 npm' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '安装 npm' })).toBeNull()
  })
})
