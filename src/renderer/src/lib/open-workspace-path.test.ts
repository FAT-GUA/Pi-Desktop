import { describe, expect, it, vi } from 'vitest'
import { resolveWorkspaceFilePath } from './open-workspace-path'

vi.mock('@renderer/stores/ui-store', () => ({ useUIStore: {} }))
vi.mock('@renderer/lib/open-in-system', () => ({ openLocalFileInSystem: vi.fn() }))

describe('resolveWorkspaceFilePath', () => {
  it('keeps relative paths on the native Windows workspace drive', () => {
    expect(resolveWorkspaceFilePath('.\\src\\File.ts', 'C:\\Work\\Project\\')).toBe('C:/Work/Project/src/File.ts')
  })

  it('matches Windows roots case-insensitively and preserves absolute drive paths', () => {
    expect(resolveWorkspaceFilePath('c:/work/project/README.md', 'C:\\Work\\Project')).toBe('C:/Work/Project/README.md')
    expect(resolveWorkspaceFilePath('D:\\Docs\\File.md', 'C:/Work')).toBe('D:/Docs/File.md')
  })

  it('resolves relative and same-distro UNC paths in the WSL filesystem', () => {
    const root = '//wsl.localhost/Ubuntu/home/me/project'
    expect(resolveWorkspaceFilePath('src/File.ts', root)).toBe('/home/me/project/src/File.ts')
    expect(resolveWorkspaceFilePath('\\\\wsl$\\Ubuntu\\home\\me\\project\\README.md', root)).toBe('/home/me/project/README.md')
    expect(resolveWorkspaceFilePath('//wsl.localhost/Debian/home/me/project/README.md', root)).toBeNull()
  })

  it('maps Windows drive paths to their mount in a WSL workspace', () => {
    expect(resolveWorkspaceFilePath('C:\\Work\\File.ts', '//wsl.localhost/Ubuntu/mnt/c/Work')).toBe('/mnt/c/Work/File.ts')
  })

  it('keeps Linux paths case-sensitive and rejects parent traversal', () => {
    expect(resolveWorkspaceFilePath('./src/File.ts', '/home/me/project')).toBe('/home/me/project/src/File.ts')
    expect(resolveWorkspaceFilePath('/home/me/Project/File.ts', '/home/me/project')).toBe('/home/me/Project/File.ts')
    expect(resolveWorkspaceFilePath('../File.ts', '/home/me/project')).toBeNull()
  })
})
