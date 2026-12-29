import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppUpdateAvailableInfo } from '@shared/app-update'

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  translate: vi.fn((key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
  ),
  progressListener: null as ((payload: unknown) => void) | null,
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mocks.translate }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}))

vi.mock('@renderer/lib/ipc-client', () => ({
  ipcClient: { invoke: mocks.invoke },
  onAppUpdateDownloadProgress: vi.fn((cb: (payload: unknown) => void) => {
    mocks.progressListener = cb
    return () => {}
  }),
}))

import { AppUpdateDialog } from './app-update-dialog'

const rpmUrl =
  'https://github.com/FAT-GUA/Pi-Desktop/releases/download/v0.5.8/Pi-Desktop-0.5.8-x86_64.rpm'

const rpmInfo: AppUpdateAvailableInfo = {
  currentVersion: '0.5.7',
  latestVersion: '0.5.8',
  releaseUrl: 'https://github.com/FAT-GUA/Pi-Desktop/releases/tag/v0.5.8',
  releaseNotes: 'Fixes',
  downloadUrl: rpmUrl,
  downloadName: 'Pi-Desktop-0.5.8-x86_64.rpm',
  assets: [
    {
      name: 'Pi-Desktop-0.5.8-x86_64.rpm',
      url: rpmUrl,
      size: 42,
      kind: 'rpm',
    },
  ],
}

beforeEach(() => {
  mocks.invoke.mockReset()
  mocks.invoke.mockResolvedValue({ ok: true })
  mocks.translate.mockClear()
  mocks.progressListener = null
})

describe('AppUpdateDialog Linux rpm download', () => {
  it('should_send_rpm_download_url_and_file_name_to_app_downloadUpdate', async () => {
    render(<AppUpdateDialog info={rpmInfo} onDismiss={vi.fn()} />)

    fireEvent.click(screen.getByRole('button', { name: 'update:updateNow' }))

    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith('app.downloadUpdate', {
        url: rpmUrl,
        fileName: 'Pi-Desktop-0.5.8-x86_64.rpm',
      }),
    )
  })

  it('should_show_installing_label_during_rpm_install_phase', async () => {
    render(<AppUpdateDialog info={rpmInfo} onDismiss={vi.fn()} />)

    act(() => {
      mocks.progressListener?.({
        phase: 'installing',
        receivedBytes: 100,
        totalBytes: 100,
        percent: 100,
        fileName: 'Pi-Desktop-0.5.8-x86_64.rpm',
      })
    })

    expect(screen.getByText('update:installing')).toBeInTheDocument()
    expect(mocks.translate).toHaveBeenCalledWith('update:installing')
  })
})
