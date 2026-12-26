import { expect, it, vi } from 'vitest'
import { registerMcpHandlers } from './mcp'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, () => Promise<unknown>>(),
  entry: vi.fn(() => ''),
  read: vi.fn(() => ({ servers: [] })),
}))
vi.mock('../registry', () => ({
  registerHandler: (channel: string, handler: () => Promise<unknown>) => mocks.handlers.set(channel, handler),
}))
vi.mock('electron', () => ({ app: { getPath: () => '/user-data' } }))
vi.mock('../../config-store', () => ({ configStore: { get: () => '/project' } }))
vi.mock('../../worker-manager', () => ({ workerManager: { cwd: null } }))
vi.mock('../../agent-dir', () => ({ resolveActiveAgentDir: () => '/agent' }))
vi.mock('../../wsl/runtime-config', () => ({ getAgentRuntimeConfig: () => ({ mode: 'host' }) }))
vi.mock('../../sdk-loader', () => ({
  resolveActiveSdk: () => ({ kind: 'builtin', get entryPath() { return mocks.entry() } }),
}))
vi.mock('../../mcp/mcp-config', () => ({ readMcpConfig: mocks.read }))
vi.mock('../../mcp/mcp-cli', () => ({}))
vi.mock('../../mcp/mcp-command', () => ({}))

it('keeps MCP project config untrusted without attempting a missing SDK import', async () => {
  registerMcpHandlers()
  await expect(mocks.handlers.get('ipc:mcp.config.get')!()).resolves.toMatchObject({ ok: true, projectTrusted: false })
  expect(mocks.entry).not.toHaveBeenCalled()
  expect(mocks.read).toHaveBeenCalledWith({ agentDir: '/agent', project: '/project', projectTrusted: false })
})
