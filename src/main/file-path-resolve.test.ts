import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveExistingFilePath } from './file-path-resolve'

let base = ''
let folder = ''

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'pi-resolve-'))
  folder = join(base, 'AI工作区', 'AI会话', '匿名评审3 (副本)')
  mkdirSync(folder, { recursive: true })
})

afterEach(() => {
  rmSync(base, { recursive: true, force: true })
})

describe('resolveExistingFilePath', () => {
  it.each(['形象照_微侧身_主推.jpg', '肖像.png', '报告.docx', '报告.pdf', '数据.csv', '结果.parquet'])(
    'resolves an existing external file with CJK, spaces and parentheses: %s',
    async (name) => {
      const file = join(folder, name)
      writeFileSync(file, name.endsWith('.png') ? Buffer.from([0x89, 0x50, 0x4e, 0x47]) : Buffer.from([0xff, 0xd8, 0xff, 0xe0]))
      await expect(resolveExistingFilePath(file, '/project')).resolves.toEqual({
        exists: true,
        path: file,
        exact: true,
        fuzzy: false,
      })
    },
  )

  it('resolves a percent-encoded local path only when the decoded file exists', async () => {
    const file = join(folder, '形象照_微侧身_主推.jpg')
    writeFileSync(file, Buffer.from([0xff, 0xd8, 0xff, 0xe0]))
    await expect(resolveExistingFilePath(encodeURI(file), '/project')).resolves.toEqual({
      exists: true,
      path: file,
      exact: true,
      fuzzy: false,
    })
  })

  it('does not resolve a missing or malformed path', async () => {
    await expect(resolveExistingFilePath(join(folder, '不存在.jpg'), '/project'))
      .resolves.toEqual({ exists: false, path: null, exact: false, fuzzy: false })
    await expect(resolveExistingFilePath(`${folder}/bad\u0000name.jpg`, '/project'))
      .resolves.toEqual({ exists: false, path: null, exact: false, fuzzy: false })
  })

  it('still resolves ellipsis-abbreviated generated paths in the same folder', async () => {
    const file = join(folder, '形象照_微侧身_主推.jpg')
    writeFileSync(file, Buffer.from([0xff, 0xd8, 0xff, 0xe0]))
    await expect(resolveExistingFilePath(join(folder, '形象照_微侧身_主推...jpg'), '/project')).resolves.toEqual({
      exists: true,
      path: file,
      exact: false,
      fuzzy: true,
    })
  })

  it('resolves a bare relative filename in the tool cwd root instead of the workspace', async () => {
    const project = join(base, 'project')
    mkdirSync(project, { recursive: true })
    const file = join(folder, '形象照_微侧身_主推.jpg')
    writeFileSync(file, Buffer.from([0xff, 0xd8, 0xff, 0xe0]))
    await expect(resolveExistingFilePath('形象照_微侧身_主推.jpg', project, [folder])).resolves.toEqual({
      exists: true,
      path: file,
      exact: true,
      fuzzy: false,
    })
  })

  it('resolves a relative path with CJK, spaces and parentheses from the candidate root', async () => {
    const project = join(base, 'project')
    mkdirSync(project, { recursive: true })
    const file = join(folder, '形象照_微侧身_主推.jpg')
    writeFileSync(file, Buffer.from([0xff, 0xd8, 0xff, 0xe0]))
    await expect(resolveExistingFilePath('AI工作区/AI会话/匿名评审3 (副本)/形象照_微侧身_主推.jpg', project, base))
      .resolves.toEqual({ exists: true, path: file, exact: true, fuzzy: false })
  })

  it('prefers the explicit candidate root over the workspace when both contain the file', async () => {
    const project = join(base, 'project')
    mkdirSync(project, { recursive: true })
    const cwdFile = join(folder, '形象照.jpg')
    const projectFile = join(project, '形象照.jpg')
    writeFileSync(cwdFile, Buffer.from([0xff, 0xd8, 0xff, 0xe0]))
    writeFileSync(projectFile, Buffer.from([0xff, 0xd8, 0xff, 0xe0]))
    await expect(resolveExistingFilePath('形象照.jpg', project, [folder])).resolves.toEqual({
      exists: true,
      path: cwdFile,
      exact: true,
      fuzzy: false,
    })
  })

  it('resolves percent-encoded and ellipsis relative paths against the candidate root', async () => {
    const project = join(base, 'project')
    mkdirSync(project, { recursive: true })
    const file = join(folder, '形象照_微侧身_主推.jpg')
    writeFileSync(file, Buffer.from([0xff, 0xd8, 0xff, 0xe0]))
    await expect(resolveExistingFilePath(encodeURI('AI会话/匿名评审3 (副本)/形象照_微侧身_主推.jpg'), project, join(base, 'AI工作区')))
      .resolves.toEqual({ exists: true, path: file, exact: true, fuzzy: false })
    await expect(resolveExistingFilePath('AI会话/匿名评审3 (副本)/形象照_微侧身_主推...jpg', project, join(base, 'AI工作区')))
      .resolves.toEqual({ exists: true, path: file, exact: false, fuzzy: true })
  })

  it('reports a relative path missing from every candidate root without inventing a project path', async () => {
    const project = join(base, 'project')
    mkdirSync(project, { recursive: true })
    await expect(resolveExistingFilePath('不存在.jpg', project, [folder]))
      .resolves.toEqual({ exists: false, path: null, exact: false, fuzzy: false })
  })

  it('does not fuzzy-match a bare prose token like node to an unrelated node-* file', async () => {
    const project = join(base, 'project')
    mkdirSync(join(project, 'src', 'main'), { recursive: true })
    writeFileSync(join(project, 'src', 'main', 'node-shim.test.ts'), '')
    await expect(resolveExistingFilePath('node', project)).resolves.toEqual({ exists: false, path: null, exact: false, fuzzy: false })
    await expect(resolveExistingFilePath('node-shim.test.ts', project)).resolves.toEqual({ exists: false, path: null, exact: false, fuzzy: false })
    // An exact root file still resolves; only unrelated subdirectory fuzzy matches are rejected.
    writeFileSync(join(project, 'node-shim.test.ts'), '')
    await expect(resolveExistingFilePath('node-shim.test.ts', project)).resolves.toEqual({
      exists: true,
      path: join(project, 'node-shim.test.ts'),
      exact: true,
      fuzzy: false,
    })
  })

  it('does not reinterpret a missing absolute path as a same-named workspace file', async () => {
    const project = join(base, 'project')
    mkdirSync(project, { recursive: true })
    writeFileSync(join(project, '形象照_微侧身_主推.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe0]))
    await expect(resolveExistingFilePath(join(base, 'missing-dir', '形象照_微侧身_主推.jpg'), project))
      .resolves.toEqual({ exists: false, path: null, exact: false, fuzzy: false })
    await expect(resolveExistingFilePath(join(folder, '不存在.jpg'), project))
      .resolves.toEqual({ exists: false, path: null, exact: false, fuzzy: false })
  })
})
