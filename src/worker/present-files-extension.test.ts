import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { presentFilesExtension } from './present-files-extension'

function setup() {
  const tools: Array<Record<string, unknown>> = []
  const handlers = new Map<string, Array<(event?: unknown) => void>>()
  let active: string[] = ['read', 'bash', 'edit', 'write']
  const pi = {
    registerTool: (tool: Record<string, unknown>) => { tools.push(tool) },
    on: (name: string, handler: (event?: unknown) => void) => {
      const list = handlers.get(name) ?? []
      list.push(handler)
      handlers.set(name, list)
    },
    getActiveTools: () => [...active],
    setActiveTools: (next: string[]) => { active = next },
  }
  const factory = (presentFilesExtension as unknown as { factory: (api: typeof pi) => void }).factory
  factory(pi)
  for (const handler of handlers.get('session_start') ?? []) handler()
  const tool = tools[0] as {
    name: string
    description: string
    promptGuidelines: string[]
    execute: (id: string, params: unknown, signal: undefined, update: undefined, ctx: { cwd: string }) => Promise<{ content: Array<{ text: string }>; details: { files: Array<{ path: string; missing?: boolean; description?: string }> }; isError?: boolean }>
  }
  return { tool, active, handlers }
}

describe('presentFilesExtension', () => {
  it('registers a direct present tool with deliverable-only guidance', () => {
    const { tool, active } = setup()
    expect(tool.name).toBe('present')
    expect(tool.promptGuidelines.join(' ')).toMatch(/Never include intermediate scripts/)
    expect(active).toContain('present')
  })

  it('injects a dedicated system prompt section telling the model to call present for final deliverables', () => {
    const { handlers } = setup()
    const sections: Record<string, string> = {}
    for (const handler of handlers.get('before_agent_start') ?? []) {
      handler({ systemPromptOptions: { sections } })
    }
    expect(sections.present_deliverables).toContain('MUST call the `present` tool')
    expect(sections.present_deliverables).toContain('Never call `present` for intermediate scripts')
  })

  it('resolves relative and ~ paths and marks missing files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pi-present-'))
    try {
      writeFileSync(join(dir, '自我介绍.docx'), 'doc')
      const { tool } = setup()
      const result = await tool.execute('call-1', {
        files: [
          { path: '自我介绍.docx', description: '最终文档' },
          { path: 'missing.pdf' },
        ],
      }, undefined, undefined, { cwd: dir })
      expect(result.details.files).toEqual([
        { path: join(dir, '自我介绍.docx'), description: '最终文档' },
        { path: join(dir, 'missing.pdf'), missing: true },
      ])
      expect(result.content[0].text).toContain('Presented 2 deliverable file(s)')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects an empty presentation', async () => {
    const { tool } = setup()
    const result = await tool.execute('call-2', { files: [] }, undefined, undefined, { cwd: '/' })
    expect(result.isError).toBe(true)
  })
})
