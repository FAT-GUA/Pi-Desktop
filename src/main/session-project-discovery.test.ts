import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, beforeEach } from 'vitest'
import { clearSessionProjectDiscoveryCache, discoverProjectsInAgentDir } from './session-project-discovery'

describe('discoverSessionProjects', () => {
  beforeEach(() => clearSessionProjectDiscoveryCache())
  it('discovers existing project folders from pi session headers', () => {
    const home = mkdtempSync(join(tmpdir(), 'pi-discover-'))
    const project = join(home, 'my-project')
    mkdirSync(project, { recursive: true })
    const agentDir = join(home, '.pi', 'agent')
    const sessionDir = join(agentDir, 'sessions', '--home-test-my-project--')
    mkdirSync(sessionDir, { recursive: true })
    writeFileSync(
      join(sessionDir, '2026-01-01T00-00-00-000Z_test.jsonl'),
      JSON.stringify({ type: 'session', version: 3, id: 'test', timestamp: '2026-01-01T00:00:00.000Z', cwd: project }) + '\n',
    )
    expect(discoverProjectsInAgentDir(agentDir, true)).toEqual([project])
  })
})
