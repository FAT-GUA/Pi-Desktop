import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  getVersion: vi.fn(() => '0.4.20'),
  fetch: vi.fn(),
}))

vi.mock('electron', () => ({
  app: { getVersion: electron.getVersion },
  net: { fetch: electron.fetch },
}))

vi.mock('electron-log', () => ({
  default: { warn: vi.fn() },
}))

vi.mock('./operation-events', () => ({
  emitOperationEvent: vi.fn(),
}))

vi.mock('./config-store', () => ({
  configStore: { get: vi.fn(() => undefined) },
}))

import {
  checkGitHubReleaseUpdate,
  classifyAssetName,
  detectLinuxInstallFormat,
  pickDownloadAsset,
} from './github-release-check'

describe('classifyAssetName Linux packages', () => {
  it('should_classify_rpm_assets_regardless_of_case_and_arch_spelling', () => {
    expect(classifyAssetName('Pi-Desktop-0.5.8-x86_64.rpm')).toBe('rpm')
    expect(classifyAssetName('Pi-Desktop-0.5.8-amd64.rpm')).toBe('rpm')
    expect(classifyAssetName('Pi-Desktop-0.5.8-aarch64.rpm')).toBe('rpm')
    expect(classifyAssetName('Pi-Desktop-0.5.8-x86_64.RPM')).toBe('rpm')
  })

  it('should_keep_classifying_deb_and_appimage_assets', () => {
    expect(classifyAssetName('pi.Desktop-0.5.8-amd64.deb')).toBe('deb')
    expect(classifyAssetName('pi.Desktop-0.5.8-x86_64.AppImage')).toBe('appimage')
  })
})

describe('pickDownloadAsset architecture (#97)', () => {
  const asset = (name: string) => ({
    name,
    url: `https://example.test/${name}`,
    size: 1,
    kind: classifyAssetName(name),
  })
  // v0.5.8 release assets in GitHub's alphabetical order: arm64 dmg sorts before x64.
  const release = [
    'pi.Desktop-0.5.8-amd64.deb',
    'pi.Desktop-0.5.8-arm64.dmg',
    'pi.Desktop-0.5.8-arm64.dmg.blockmap',
    'pi.Desktop-0.5.8-arm64.zip',
    'pi.Desktop-0.5.8-x64.dmg',
    'pi.Desktop-0.5.8-x64.zip',
    'pi.Desktop-0.5.8-x86_64.AppImage',
    'pi.Desktop-Portable-0.5.8-x64.exe',
    'pi.Desktop-Setup-0.5.8-x64.exe',
  ].map(asset)

  it('should_pick_x64_dmg_on_intel_mac', () => {
    expect(pickDownloadAsset(release, 'darwin', 'x64')?.name).toBe('pi.Desktop-0.5.8-x64.dmg')
  })

  it('should_pick_arm64_dmg_on_apple_silicon', () => {
    expect(pickDownloadAsset(release, 'darwin', 'arm64')?.name).toBe('pi.Desktop-0.5.8-arm64.dmg')
  })

  it('should_keep_windows_and_linux_x64_choices', () => {
    expect(pickDownloadAsset(release, 'win32', 'x64')?.name).toBe('pi.Desktop-Setup-0.5.8-x64.exe')
    expect(pickDownloadAsset(release, 'linux', 'x64', 'appimage')?.name).toBe(
      'pi.Desktop-0.5.8-x86_64.AppImage',
    )
    expect(pickDownloadAsset(release, 'linux', 'x64', 'rpm')?.name).toBe(
      'pi.Desktop-0.5.8-x86_64.AppImage',
    )
  })

  it('should_accept_assets_without_architecture_label', () => {
    expect(pickDownloadAsset([asset('pi.Desktop-0.5.8.dmg')], 'darwin', 'x64')?.name).toBe(
      'pi.Desktop-0.5.8.dmg',
    )
  })

  it('should_not_offer_an_installer_for_another_architecture', () => {
    expect(pickDownloadAsset([asset('pi.Desktop-0.5.8-arm64.dmg')], 'darwin', 'x64')).toBeNull()
  })

  it('should_pick_the_installed_linux_package_format_first', () => {
    const linuxAssets = [
      asset('Pi-Desktop-0.5.8-x86_64.rpm'),
      asset('Pi-Desktop-0.5.8-amd64.deb'),
      asset('Pi-Desktop-0.5.8-x86_64.AppImage'),
    ]
    expect(pickDownloadAsset(linuxAssets, 'linux', 'x64', 'rpm')?.kind).toBe('rpm')
    expect(pickDownloadAsset(linuxAssets, 'linux', 'x64', 'deb')?.kind).toBe('deb')
    expect(pickDownloadAsset(linuxAssets, 'linux', 'x64', 'appimage')?.kind).toBe('appimage')
    // Unknown/unspecified install format keeps the AppImage-first fallback.
    expect(pickDownloadAsset(linuxAssets, 'linux', 'x64', null)?.kind).toBe('appimage')
  })

  it('should_pick_rpm_on_linux_when_only_rpm_is_published', () => {
    const linuxAssets = [
      asset('Pi-Desktop-0.5.8-x86_64.rpm'),
      asset('Pi-Desktop-0.5.8-amd64.rpm'),
    ]
    expect(pickDownloadAsset(linuxAssets, 'linux', 'x64')?.name).toBe(
      'Pi-Desktop-0.5.8-x86_64.rpm',
    )
    expect(pickDownloadAsset([asset('Pi-Desktop-0.5.8-amd64.rpm')], 'linux', 'x64')?.kind).toBe(
      'rpm',
    )
  })

  it('should_pick_aarch64_rpm_on_linux_arm64_without_offering_x86_64_rpm', () => {
    const arm64Assets = [
      asset('Pi-Desktop-0.5.8-x86_64.rpm'),
      asset('Pi-Desktop-0.5.8-aarch64.rpm'),
    ]
    expect(pickDownloadAsset(arm64Assets, 'linux', 'arm64')?.name).toBe(
      'Pi-Desktop-0.5.8-aarch64.rpm',
    )
    expect(pickDownloadAsset([asset('Pi-Desktop-0.5.8-x86_64.rpm')], 'linux', 'arm64')).toBeNull()
  })

  it('should_not_offer_rpm_on_windows_or_macos', () => {
    const rpmOnly = [asset('Pi-Desktop-0.5.8-x86_64.rpm')]
    expect(pickDownloadAsset(rpmOnly, 'win32', 'x64')).toBeNull()
    expect(pickDownloadAsset(rpmOnly, 'darwin', 'x64')).toBeNull()
  })
})

describe('detectLinuxInstallFormat', () => {
  it('detects AppImage from APPIMAGE env or executable name', () => {
    expect(
      detectLinuxInstallFormat({
        platform: 'linux',
        env: { APPIMAGE: '/home/u/Pi.AppImage' },
        execPath: '/tmp/.mount_Pi/pi-desktop-humanities',
        exists: () => false,
      }),
    ).toBe('appimage')
    expect(
      detectLinuxInstallFormat({
        platform: 'linux',
        env: {},
        execPath: '/home/u/Pi-Desktop-0.1.4-x86_64.AppImage',
        exists: () => false,
      }),
    ).toBe('appimage')
  })

  it('prefers RPM on RPM-based systems installed under /opt', () => {
    expect(
      detectLinuxInstallFormat({
        platform: 'linux',
        env: {},
        execPath: '/opt/Pi/pi-desktop-humanities',
        exists: (path) => path === '/usr/bin/dnf',
      }),
    ).toBe('rpm')
    expect(
      detectLinuxInstallFormat({
        platform: 'linux',
        env: {},
        execPath: '/opt/Pi/pi-desktop-humanities',
        exists: (path) => path === '/usr/bin/rpm',
      }),
    ).toBe('rpm')
  })

  it('detects deb on Debian systems and skips detection on non-Linux', () => {
    expect(
      detectLinuxInstallFormat({
        platform: 'linux',
        env: {},
        execPath: '/opt/Pi/pi-desktop-humanities',
        exists: (path) => path === '/var/lib/dpkg/status',
      }),
    ).toBe('deb')
    expect(detectLinuxInstallFormat({ platform: 'win32', env: {}, execPath: 'C:/Pi.exe' })).toBeNull()
  })
})

describe('checkGitHubReleaseUpdate network wiring', () => {
  let previousRepo: string | undefined

  beforeEach(() => {
    previousRepo = process.env.PI_DESKTOP_GITHUB_REPO
    delete process.env.PI_DESKTOP_GITHUB_REPO
    electron.fetch.mockReset()
    electron.getVersion.mockReturnValue('0.4.20')
  })

  afterEach(() => {
    if (previousRepo === undefined) delete process.env.PI_DESKTOP_GITHUB_REPO
    else process.env.PI_DESKTOP_GITHUB_REPO = previousRepo
  })

  it('should_request_latest_release_from_the_project_fork_by_default', async () => {
    electron.fetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          tag_name: 'v0.4.21',
          html_url: 'https://github.com/FAT-GUA/Pi-Desktop/releases/tag/v0.4.21',
          body: '## Fixes',
          assets: [
            {
              name: 'Pi Desktop-Setup-0.4.21-x64.exe',
              browser_download_url:
                'https://github.com/FAT-GUA/Pi-Desktop/releases/download/v0.4.21/Pi-Desktop-Setup-0.4.21-x64.exe',
              size: 42,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )

    const platform = process.platform
    Object.defineProperty(process, 'platform', { value: 'win32' })
    let result: Awaited<ReturnType<typeof checkGitHubReleaseUpdate>>
    try {
      result = await checkGitHubReleaseUpdate()
    } finally {
      Object.defineProperty(process, 'platform', { value: platform })
    }

    expect(electron.fetch).toHaveBeenCalledTimes(1)
    expect(electron.fetch.mock.calls[0][0]).toBe(
      'https://api.github.com/repos/FAT-GUA/Pi-Desktop/releases/latest',
    )
    expect(electron.fetch.mock.calls[0][1]).toMatchObject({
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'pi-desktop',
      },
    })
    expect(electron.fetch.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal)
    expect(result).toMatchObject({
      ok: true,
      currentVersion: '0.4.20',
      latestVersion: '0.4.21',
      hasUpdate: true,
      releaseUrl: 'https://github.com/FAT-GUA/Pi-Desktop/releases/tag/v0.4.21',
      releaseNotes: '## Fixes',
      downloadUrl:
        'https://github.com/FAT-GUA/Pi-Desktop/releases/download/v0.4.21/Pi-Desktop-Setup-0.4.21-x64.exe',
      downloadName: 'Pi Desktop-Setup-0.4.21-x64.exe',
      assets: [
        {
          name: 'Pi Desktop-Setup-0.4.21-x64.exe',
          url: 'https://github.com/FAT-GUA/Pi-Desktop/releases/download/v0.4.21/Pi-Desktop-Setup-0.4.21-x64.exe',
          size: 42,
          kind: 'setup',
        },
      ],
    })
  })

  it('should_use_the_project_fork_releases_page_as_failure_fallback', async () => {
    electron.fetch.mockResolvedValue(new Response(null, { status: 500 }))

    const result = await checkGitHubReleaseUpdate()

    expect(electron.fetch.mock.calls[0][0]).toBe(
      'https://api.github.com/repos/FAT-GUA/Pi-Desktop/releases/latest',
    )
    expect(result).toMatchObject({
      ok: false,
      hasUpdate: false,
      releaseUrl: 'https://github.com/FAT-GUA/Pi-Desktop/releases',
      downloadUrl: null,
    })
  })

  it('should_point_download_url_at_rpm_when_only_rpm_is_published_on_linux_x64', async () => {
    electron.fetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          tag_name: 'v0.4.21',
          html_url: 'https://github.com/FAT-GUA/Pi-Desktop/releases/tag/v0.4.21',
          body: '## Fixes',
          assets: [
            {
              name: 'Pi-Desktop-0.4.21-x86_64.rpm',
              browser_download_url:
                'https://github.com/FAT-GUA/Pi-Desktop/releases/download/v0.4.21/Pi-Desktop-0.4.21-x86_64.rpm',
              size: 42,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )

    const platform = process.platform
    const arch = process.arch
    Object.defineProperty(process, 'platform', { value: 'linux' })
    Object.defineProperty(process, 'arch', { value: 'x64' })
    let result: Awaited<ReturnType<typeof checkGitHubReleaseUpdate>>
    try {
      result = await checkGitHubReleaseUpdate()
    } finally {
      Object.defineProperty(process, 'platform', { value: platform })
      Object.defineProperty(process, 'arch', { value: arch })
    }

    expect(result.downloadUrl).toBe(
      'https://github.com/FAT-GUA/Pi-Desktop/releases/download/v0.4.21/Pi-Desktop-0.4.21-x86_64.rpm',
    )
    expect(result.downloadName).toBe('Pi-Desktop-0.4.21-x86_64.rpm')
    expect(result.assets[0]?.kind).toBe('rpm')
  })

  it('should_build_the_release_tag_url_from_the_project_fork_when_html_url_is_missing', async () => {
    electron.fetch.mockResolvedValue(
      new Response(JSON.stringify({ tag_name: 'v0.4.23', body: 'Fixes', assets: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    )

    const result = await checkGitHubReleaseUpdate()

    expect(result.releaseUrl).toBe('https://github.com/FAT-GUA/Pi-Desktop/releases/tag/v0.4.23')
  })

  it('should_allow_overriding_the_release_repo_with_an_environment_slug', async () => {
    process.env.PI_DESKTOP_GITHUB_REPO = 'example/custom-fork'
    electron.fetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          tag_name: 'v0.4.22',
          html_url: 'https://github.com/example/custom-fork/releases/tag/v0.4.22',
          body: 'Custom fork release',
          assets: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )

    const result = await checkGitHubReleaseUpdate()

    expect(electron.fetch.mock.calls[0][0]).toBe(
      'https://api.github.com/repos/example/custom-fork/releases/latest',
    )
    expect(result.releaseUrl).toBe('https://github.com/example/custom-fork/releases/tag/v0.4.22')
  })
})
