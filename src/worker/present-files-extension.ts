import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, resolve } from 'node:path'
import { Type } from 'typebox'
import type { InlineExtension } from '@earendil-works/pi-coding-agent'

const presentFilesSchema = Type.Object({
  files: Type.Array(
    Type.Object({
      path: Type.String({ description: 'Final deliverable file path (absolute, workspace-relative, or ~/...)' }),
      description: Type.Optional(Type.String({ description: 'Short optional description shown under the file name' })),
    }),
    { minItems: 1, description: 'Final deliverable files the user should open; never intermediate scripts or downloaded raw assets.' },
  ),
})

type PresentFileInput = { path?: unknown; description?: unknown }

function normalizePresentPath(raw: string, cwd: string): string {
  let value = raw.trim()
  if (value.startsWith('~/') || value.startsWith('~\\')) value = resolve(homedir(), value.slice(2))
  return isAbsolute(value) ? value : resolve(cwd, value)
}

/**
 * Built-in `present` tool mirroring DeepSeek Harness deliverables: the model explicitly declares
 * the turn's final deliverable files, so the per-turn file cards show only what the user asked to
 * receive (a docx, report, image export) and never intermediate scripts, raw downloads, or temp
 * files touched while working.
 */
export const presentFilesExtension: InlineExtension = {
  name: 'pi-desktop-present-files',
  builtin: true,
  hidden: true,
  factory: (pi) => {
    // Custom tools are not auto-activated when `defaultTools` is set; keep `present` available.
    const activate = () => {
      const active = pi.getActiveTools()
      if (!active.includes('present')) pi.setActiveTools([...active, 'present'])
    }
    pi.on?.('session_start', () => {
      activate()
    })
    pi.on?.('before_agent_start', (event) => {
      const sections = (event as { systemPromptOptions?: { sections?: Record<string, string> } })
        ?.systemPromptOptions?.sections
      if (!sections) return
      sections.present_deliverables =
        'When you have created or updated a final deliverable file the user asked to receive (Word/PDF/PPT/spreadsheet documents, generated images, archives, reports, or similar outputs created via bash or file tools), you MUST call the `present` tool once with those paths before your final reply. Do not merely mention the path in text. Example: after creating `/path/报告.docx`, call `present` with `{"files":[{"path":"/path/报告.docx"}]}`. '
        + 'Only include final deliverables requested by the user. Never call `present` for intermediate scripts (e.g. Python/Bash helpers), downloaded raw images/materials, temporary files, edited source code, or files you merely read.'
    })
    pi.registerTool({
      name: 'present',
      label: 'Present files',
      description:
        'Declare existing files as final deliverables for the user. Hosts may show presented files only after your turn ends, so call it once the files are final. If the user needs to review files earlier, such as before a tool call that waits for their answer, link them in your message instead. Use it when the user needs a separate file, especially Office documents, spreadsheets, and slide decks; prefer your final response when that suffices. The user opens the current files; their contents are not copied.',
      promptSnippet: 'Declare final deliverable files for the user to open',
      promptGuidelines: [
        'When a task produces final files the user should open (Word/PDF/PPT/spreadsheet documents, generated images, archives, reports), you MUST call `present` once with their paths before your final reply. Do not merely mention the path in text.',
        'Only include final deliverables requested by the user. Never include intermediate scripts (e.g. Python/Bash helpers), downloaded raw images/materials, temporary files, edited source code, or files you merely read.',
        'The files array should list usually the 1-2 most important deliverables, at most 4 per call. Paths may be absolute, relative to the current working directory, or `~/...`. Each file may include a short description.',
      ],
      parameters: presentFilesSchema,
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        const rawFiles = Array.isArray((params as { files?: unknown })?.files)
          ? ((params as { files?: PresentFileInput[] }).files ?? [])
          : []
        const files: Array<{ path: string; description?: string; missing?: boolean }> = []
        const seen = new Set<string>()
        for (const entry of rawFiles) {
          if (!entry || typeof entry.path !== 'string') continue
          const raw = entry.path.trim()
          if (!raw) continue
          const path = normalizePresentPath(raw, ctx.cwd || process.cwd())
          if (seen.has(path)) continue
          seen.add(path)
          let missing = false
          try {
            missing = !existsSync(path) || !statSync(path).isFile()
          } catch {
            missing = true
          }
          files.push({
            path,
            ...(typeof entry.description === 'string' && entry.description.trim()
              ? { description: entry.description.trim() }
              : {}),
            ...(missing ? { missing: true } : {}),
          })
        }
        if (files.length === 0) {
          return {
            content: [{ type: 'text', text: 'No deliverable files were presented.' }],
            details: { files: [] },
            isError: true,
          }
        }
        const lines = files.map((file) => `- ${file.path}${file.missing ? ' (missing)' : ''}${file.description ? ` — ${file.description}` : ''}`)
        return {
          content: [{ type: 'text', text: `Presented ${files.length} deliverable file(s):\n${lines.join('\n')}` }],
          details: { files },
        }
      },
    })
  },
}
