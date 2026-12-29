import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import zh from '../../locales/zh/settings.json'
import { PiSettingsSdkSection } from './pi-settings-sdk-section'
import type { SdkStatus } from './pi-settings-shared'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => {
      const path = key.replace(/^settings:/, '').split('.')
      let node: unknown = zh
      for (const part of path) node = (node as Record<string, unknown> | undefined)?.[part]
      let text = typeof node === 'string' ? node : key
      for (const [name, value] of Object.entries(values ?? {})) {
        text = text.replaceAll(`{{${name}}}`, String(value))
      }
      return text
    },
    i18n: { language: 'zh' },
  }),
}))

const npmMissing: SdkStatus = {
  active: { kind: 'builtin', version: '' },
  npmAvailable: false,
  npm: { installed: false, version: null, managed: false },
  runtimeManaged: false,
}
const npmInstalled: SdkStatus = {
  active: { kind: 'builtin', version: '' },
  npmAvailable: true,
  npm: { installed: true, version: '12.2.3', managed: true },
  runtimeManaged: false,
}
const runtimeManaged: SdkStatus = {
  active: { kind: 'user', version: '1.0.0' },
  runtimeVersion: '1.0.0',
  npmAvailable: true,
  npm: { installed: true, version: '12.2.3', managed: true },
  runtimeManaged: true,
}
const legacyRuntime: SdkStatus = {
  ...runtimeManaged,
  active: { kind: 'user', version: '1.11.0' },
  runtimeVersion: '1.11.0',
}

function renderSection(overrides: Partial<Parameters<typeof PiSettingsSdkSection>[0]> = {}) {
  const props: Parameters<typeof PiSettingsSdkSection>[0] = {
    sdkStatus: npmMissing,
    registry: { versions: ['0.9.0', '1.0.0'], latest: '1.0.0' },
    selectedVersion: '1.0.0',
    setSelectedVersion: vi.fn(),
    installing: false,
    installOutput: [],
    onInstall: vi.fn(),
    onInstallNpm: vi.fn(),
    onUpgradeNpm: vi.fn(),
    onUninstallNpm: vi.fn(),
    onUninstallRuntime: vi.fn(),
    ...overrides,
  }
  return { ...render(<PiSettingsSdkSection {...props} />), props }
}

afterEach(() => cleanup())

describe('PiSettingsSdkSection runtime/npm states', () => {
  it('shows only install npm with an explanation when npm is missing', () => {
    const { props } = renderSection()
    const installNpm = screen.getByRole('button', { name: '安装 npm' })
    expect(installNpm).toBeInTheDocument()
    expect(installNpm).toHaveClass('settings-btn-primary')
    expect(installNpm).not.toHaveClass('hover:opacity-92')
    expect(screen.queryByRole('button', { name: '安装运行时' })).toBeNull()
    expect(screen.queryByRole('button', { name: '升级运行时' })).toBeNull()
    expect(screen.queryByRole('button', { name: '卸载运行时' })).toBeNull()
    expect(screen.queryByRole('button', { name: '卸载 npm' })).toBeNull()
    expect(screen.getByText(/请先安装 npm/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '安装 npm' }))
    expect(props.onInstallNpm).toHaveBeenCalledOnce()
  })

  it('shows upgrade npm and uninstall npm together with install runtime once managed npm is installed', () => {
    const { props } = renderSection({ sdkStatus: npmInstalled })
    expect(screen.getByRole('button', { name: '卸载 npm' })).toBeInTheDocument()
    const upgradeNpm = screen.getByRole('button', { name: '升级 npm' })
    expect(upgradeNpm).toBeEnabled()
    expect(screen.queryByRole('button', { name: '安装 npm' })).toBeNull()
    expect(screen.getByRole('button', { name: '安装运行时' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '升级运行时' })).toBeNull()
    expect(screen.queryByRole('button', { name: '卸载运行时' })).toBeNull()
    expect(screen.getByText(/npm 12.2.3/)).toBeInTheDocument()
    fireEvent.click(upgradeNpm)
    expect(props.onUpgradeNpm).toHaveBeenCalledOnce()
    const installRuntime = screen.getByRole('button', { name: '安装运行时' })
    expect(installRuntime).toHaveClass('settings-btn-primary')
    fireEvent.click(installRuntime)
    expect(props.onInstall).toHaveBeenCalledOnce()
  })

  it('shows the upgrading state and disables npm actions while upgrade is running', () => {
    const { rerender, props } = renderSection({ sdkStatus: npmInstalled, upgradingNpm: true })
    expect(screen.getByRole('button', { name: '升级中…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '卸载 npm' })).toBeDisabled()
    rerender(<PiSettingsSdkSection {...props} upgradingNpm={false} />)
    expect(screen.getByRole('button', { name: '升级 npm' })).toBeEnabled()
  })

  it('hides upgrade and uninstall and explains when npm is not app-managed', () => {
    renderSection({
      sdkStatus: { ...npmInstalled, npm: { installed: true, version: '12.2.3', managed: false } },
    })
    expect(screen.queryByRole('button', { name: '升级 npm' })).toBeNull()
    expect(screen.queryByRole('button', { name: '卸载 npm' })).toBeNull()
    expect(screen.getByText(/不是应用托管版本/)).toBeInTheDocument()
  })

  it('shows upgrade runtime and uninstall runtime for an installed managed runtime', () => {
    renderSection({ sdkStatus: runtimeManaged })
    const upgradeRuntime = screen.getByRole('button', { name: '升级运行时' })
    expect(upgradeRuntime).toBeInTheDocument()
    expect(upgradeRuntime).toHaveClass('settings-btn-primary')
    expect(screen.getByRole('button', { name: '卸载运行时' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '卸载 npm' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '安装运行时' })).toBeNull()
  })

  it('shows uninstall for a legacy installed runtime and confirms deleting all app-installed versions', () => {
    const { props } = renderSection({ sdkStatus: legacyRuntime })
    expect(screen.getByRole('button', { name: '升级运行时' })).toBeInTheDocument()
    const uninstall = screen.getByRole('button', { name: '卸载运行时' })
    expect(uninstall).toBeEnabled()
    fireEvent.click(uninstall)
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText(/所有 Pi 运行时版本（包括旧版本）/)).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: '卸载运行时' }))
    expect(props.onUninstallRuntime).toHaveBeenCalledOnce()
  })

  it('disables uninstall runtime and explains when the runtime is external', () => {
    renderSection({ sdkStatus: { ...runtimeManaged, runtimeManaged: false } })
    expect(screen.getByRole('button', { name: '卸载运行时' })).toBeDisabled()
    expect(screen.getByText(/应用无法卸载/)).toBeInTheDocument()
  })

  it('confirms before uninstalling npm or runtime', () => {
    const { props } = renderSection({ sdkStatus: runtimeManaged })
    fireEvent.click(screen.getByRole('button', { name: '卸载 npm' }))
    let dialog = screen.getByRole('dialog')
    expect(within(dialog).getByRole('heading', { name: '卸载 npm' })).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: '卸载 npm' }))
    expect(props.onUninstallNpm).toHaveBeenCalledOnce()

    fireEvent.click(screen.getByRole('button', { name: '卸载运行时' }))
    dialog = screen.getByRole('dialog')
    expect(within(dialog).getByRole('heading', { name: '卸载运行时' })).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: '卸载运行时' }))
    expect(props.onUninstallRuntime).toHaveBeenCalledOnce()
  })

  it('disables actions while busy and renders operation errors', () => {
    const { rerender, props } = renderSection({
      sdkStatus: npmMissing,
      installingNpm: true,
      actionError: '下载 npm 失败: HTTP 503',
    })
    expect(screen.getByRole('button', { name: '安装中…' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: '安装运行时' })).toBeNull()
    expect(screen.getByRole('alert')).toHaveTextContent('下载 npm 失败: HTTP 503')
    rerender(<PiSettingsSdkSection {...props} sdkStatus={npmInstalled} installingNpm={false} installing />)
    expect(screen.getByRole('button', { name: '安装中…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '卸载 npm' })).toBeDisabled()
  })

  it('keeps the WSL hint instead of app-managed npm controls in WSL mode', () => {
    renderSection({ sdkStatus: npmMissing, isWslRuntime: true })
    expect(screen.getByText(/WSL/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '安装 npm' })).toBeNull()
  })
})
