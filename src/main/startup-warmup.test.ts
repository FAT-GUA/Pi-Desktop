import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { workspacePathKey } from '@shared/workspace-path'

const data = vi.hoisted(() => ({
  dir: '', config: new Map<string, unknown>(),
  handlers: new Map<string, (req: Record<string, unknown>) => Promise<{ settings: { recentProjects: string[] }; allArchivedWorkspaceKeys?: string[] }>>(),
  count: { stat: 0, open: 0, read: 0 },
  listSessions: vi.fn(async (_project: string) => []),
}))
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>()
  const counted = {
    ...fs,
    statSync(path: string) { if (path.endsWith('.jsonl')) data.count.stat++; return fs.statSync(path) },
    openSync(path: string, flags: string) { if (path.endsWith('.jsonl')) data.count.open++; return fs.openSync(path, flags) },
    readSync(...args: Parameters<typeof fs.readSync>) { data.count.read++; return fs.readSync(...args) },
  }
  return { ...counted, default: counted }
})
vi.mock('./agent-dir', () => ({ resolveActiveAgentDir: () => data.dir }))
vi.mock('./config-store', () => ({ configStore: {
  get: (key: string) => data.config.get(key), set: (key: string, value: unknown) => data.config.set(key, value),
} }))
vi.mock('./wsl/runtime-config', () => ({ getAgentRuntimeConfig: () => ({ mode: 'host' }) }))
vi.mock('./extension-probe-cache', () => ({ prewarmExtensionProbe: vi.fn() }))
vi.mock('./session-preview-process', () => ({ sessionPreviewProcess: {
  warm: async () => {}, listSessions: data.listSessions, invalidateListSessions: async () => {},
} }))
vi.mock('./sandbox-workspaces', () => ({ isSandboxWorkspacePath: () => false }))
vi.mock('./session-display-names', () => ({ resolveSessionListTitle: () => 'Title' }))
vi.mock('./ipc/registry', () => ({
  registerHandler: (key: string, fn: never) => data.handlers.set(key, fn), registerHandlerWithSchema: vi.fn(),
}))
vi.mock('electron', () => ({}))
vi.mock('./window', () => ({}))
vi.mock('../extension-compat/adapter-loader', () => ({}))
vi.mock('./sdk-manager', () => ({}))
vi.mock('./worker-manager', () => ({ workerManager: { listSessionRuntime: () => [] } }))
vi.mock('./remote/tap', () => ({}))
vi.mock('./ui-language', () => ({}))

beforeEach(async () => {
  vi.resetModules()
  data.config.clear()
  data.listSessions.mockClear()
  data.dir = mkdtempSync(join(tmpdir(), 'pi-warmup-'))
  const { registerSettingsHandlers } = await import('./ipc/handlers/settings')
  registerSettingsHandlers()
})
afterEach(() => {
  rmSync(data.dir, { recursive: true, force: true })
})

it.each([false, true])('respects autoOpenLastProject (%s) before the renderer clears the previous path', async (enabled) => {
  const { runStartupWarmup } = await import('./startup-warmup')
  const { prewarmExtensionProbe } = await import('./extension-probe-cache')
  data.config.set('currentProject', data.dir)
  data.config.set('autoOpenLastProject', enabled)
  runStartupWarmup()
  await vi.dynamicImportSettled()
  expect(prewarmExtensionProbe).toHaveBeenCalledWith(enabled ? data.dir : process.cwd())
})

function addProject(name: string, count: number) {
  const project = join(data.dir, name)
  const dir = join(data.dir, 'sessions', name)
  mkdirSync(project, { recursive: true })
  mkdirSync(dir, { recursive: true })
  const files = Array.from({ length: count }, (_, i) => join(dir, `${i}.jsonl`))
  for (const file of files) writeFileSync(file, JSON.stringify({ type: 'session', cwd: project }) + '\n')
  return { project, files }
}

it.each([false, true])('shares discovery between sidebar, warmup and automatic scan (archives: %s)', async (archived) => {
  const { runStartupWarmup } = await import('./startup-warmup')
  const { scanAutoArchive } = await import('./session-archive')
  const get = data.handlers.get('ipc:settings.get')!
  const large = process.env.PI_TEST_WARMUP_BENCH === '1'
  const projects = large ? 50 : 4
  const filesPerProject = large ? 100 : 5
  const rows = Array.from({ length: projects }, (_, i) => addProject(`project${i}`, filesPerProject))
  data.config.set('sessionAutoArchiveDays', 7)
  data.config.set('archivedSessions', archived ? rows[0].files : [])
  data.count = { stat: 0, open: 0, read: 0 }
  const start = performance.now()
  const first = await get({ key: 'recentProjects' })
  const cold = { ...data.count, ms: performance.now() - start }
  data.count = { stat: 0, open: 0, read: 0 }
  const warmStart = performance.now()
  runStartupWarmup()
  await vi.dynamicImportSettled()
  await scanAutoArchive()
  const warm = { ...data.count, ms: performance.now() - warmStart }
  if (large) console.log({ archived, cold, warm })
  expect(first.settings.recentProjects).toHaveLength(projects - Number(archived))
  expect(data.listSessions).toHaveBeenCalledTimes(projects)
  expect(cold.stat).toBe(projects * filesPerProject * (archived ? 2 : 1))
  expect(cold.open).toBe(projects + (archived ? projects * filesPerProject : 0))
  expect(cold.read).toBe(cold.open)
  expect(warm).toMatchObject({ stat: 0, open: 0, read: 0 })
})

it('reports all-archived workspace keys, updates after restore and discovers new sessions on explicit refresh', async () => {
  const get = data.handlers.get('ipc:settings.get')!
  const { project, files } = addProject('archived', 1)
  data.config.set('archivedSessions', files)
  const first = await get({ key: 'recentProjects' })
  expect(first.settings.recentProjects).toEqual([])
  expect(first.allArchivedWorkspaceKeys).toEqual([workspacePathKey(project)])
  const { restoreSessionsBatch } = await import('./session-archive')
  restoreSessionsBatch(files)
  expect((await get({ key: 'recentProjects' })).settings.recentProjects).toEqual([project])
  const next = addProject('new', 1)
  const fresh = await get({ key: 'recentProjects', refresh: true })
  expect(fresh.settings.recentProjects).toContain(next.project)
  expect(fresh.allArchivedWorkspaceKeys).toEqual([])
  const manual = addProject('manual', 1)
  data.config.set('sessionAutoArchiveDays', 7)
  const { scanAutoArchive } = await import('./session-archive')
  await scanAutoArchive({ refresh: true })
  expect(data.listSessions).toHaveBeenCalledWith(manual.project)
})
