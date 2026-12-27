import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as realSdk from '@earendil-works/pi-coding-agent'

vi.mock('../extension-compat/adapter-loader', () => ({
  prepareAdapterCatalog: vi.fn(async () => {}),
  installAdapterCatalog: vi.fn(),
}))
vi.mock('./worker-transport', () => ({ sendToMain: vi.fn() }))
vi.mock('./desktop-widget-host', () => ({
  createDesktopWidgetHost: () => ({ dispose: vi.fn(), reconstructFromBranch: vi.fn() }),
}))
vi.mock('./desktop-status-bar-host', () => ({
  createDesktopStatusBarHost: () => ({ dispose: vi.fn(), reconstructFromBranch: vi.fn() }),
}))

import { st, workerExtensionFactories } from './worker-runtime'

const originalState = { ...st }
const tempDirs: string[] = []

beforeEach(() => {
  Object.assign(st, originalState)
})

afterEach(() => {
  Object.assign(st, originalState)
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('worker DeepSeek OAuth provider extension', () => {
  it('is included in the worker extension list and registers on the real ModelRuntime', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'pi-deepseek-worker-cwd-'))
    const agentDir = mkdtempSync(join(tmpdir(), 'pi-deepseek-worker-agent-'))
    tempDirs.push(cwd, agentDir)
    const sdkEntryPath = resolve(process.cwd(), 'node_modules/@earendil-works/pi-coding-agent/dist/index.js')
    st.activeSdkPath = sdkEntryPath

    const factories = workerExtensionFactories({}, [])
    const extension = factories.find(
      (entry) => typeof entry === 'object' && entry !== null && 'name' in entry && entry.name === 'pi-desktop-deepseek-oauth',
    )
    expect(extension).toBeTruthy()

    const services = await realSdk.createAgentSessionServices({
      cwd,
      agentDir,
      resourceLoaderOptions: {
        extensionFactories: [extension!],
        noExtensions: true,
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
      },
    })
    expect(services.modelRuntime.getRegisteredNativeProvider('deepseek-oauth')?.name).toBe('DeepSeek OAuth')
    expect(services.modelRuntime.getModels('deepseek-oauth').map((model) => model.id).sort()).toEqual([
      'deepseek-flash',
      'deepseek-v4-pro',
    ])
  }, 30_000)
})
