import { describe, expect, it } from 'vitest'
import { extractMentionedDirectories } from './markdown-inline-paths'

describe('extractMentionedDirectories', () => {
  it('extracts a backticked output directory mentioned before a bare file name', () => {
    const text = '交付目录 `/tmp/AI工作区/形象照/微侧身/`\n\n| 文件 | 说明 |\n| --- | --- |\n| 形象照_微侧身_主推.jpg | 主推 |'
    expect(extractMentionedDirectories(text)).toEqual(['/tmp/AI工作区/形象照/微侧身'])
  })

  it('supports spaces, parentheses, CJK and Windows paths', () => {
    expect(extractMentionedDirectories('输出：`/home/zty/AI工作区/AI会话/匿名评审3 (副本)/`'))
      .toEqual(['/home/zty/AI工作区/AI会话/匿名评审3 (副本)'])
    expect(extractMentionedDirectories('保存到 C:\\用户\\匿名评审3 (副本)\\形象照\\ 目录'))
      .toEqual(['C:\\用户\\匿名评审3 (副本)\\形象照'])
  })

  it('takes the parent directory of a mentioned file and decodes file:// URLs', () => {
    expect(extractMentionedDirectories('生成：/tmp/out/形象照_微侧身_主推.jpg')).toEqual(['/tmp/out'])
    expect(extractMentionedDirectories('[图](file:///tmp/AI%E5%B7%A5%E4%BD%9C%E5%8C%BA/%E5%BD%A2%E8%B1%A1%E7%85%A7/)'))
      .toEqual(['/tmp/AI工作区/形象照'])
    expect(extractMentionedDirectories('<file:///tmp/work/out/>')).toEqual(['/tmp/work/out'])
  })

  it('keeps relative directories after absolute ones and ignores URLs and bare file names', () => {
    expect(extractMentionedDirectories('目录 `.image-gen/` 和 https://example.com/a/b/ 和 形象照.jpg'))
      .toEqual(['.image-gen'])
    expect(extractMentionedDirectories('先看 `out/`，实际输出 `/tmp/out2/`')).toEqual(['/tmp/out2', 'out'])
  })

  it('deduplicates repeated mentions and prioritizes backticked absolute paths', () => {
    const text = '见 /tmp/work/out/file.jpg 与 `/tmp/work/out/`，再次 /tmp/work/out/'
    expect(extractMentionedDirectories(text)).toEqual(['/tmp/work/out'])
    expect(extractMentionedDirectories('nothing mentioned here')).toEqual([])
  })
})
