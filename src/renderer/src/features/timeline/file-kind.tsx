import { File, FileArchive, FileCode, FileImage, FileJson, FileSpreadsheet, FileText } from '@renderer/components/icons'

/**
 * Local file references in an answer — `D:\作业\报告.docx` in backticks, or written in the prose —
 * become file links (icon + file name, full path on hover) with the usual open / reveal / copy menu.
 * This module only classifies paths; `markdown-file-path.tsx` renders them.
 */

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'ico', 'tif', 'tiff', 'heic'])
const CODE_EXT = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'jsonl', 'css', 'scss', 'less', 'html', 'vue', 'svelte', 'py', 'go',
  'rs', 'java', 'kt', 'swift', 'c', 'h', 'cpp', 'hpp', 'cs', 'rb', 'php', 'sol', 'sh', 'sql',
  'yml', 'yaml', 'toml', 'xml', 'ini', 'lock', 'gradle', 'r', 'lua', 'dart', 'ipynb',
])
const TEXT_EXT = new Set(['md', 'mdx', 'txt', 'log', 'csv', 'tsv', 'tex', 'rst'])
/** Opened with the system's default app: the in-app Files panel cannot show these. */
const DOCUMENT_EXT = new Set([
  'doc', 'docx', 'ppt', 'pptx', 'xls', 'xlsx', 'pdf', 'odt', 'ods', 'odp', 'rtf', 'epub', 'zip', '7z', 'rar', 'tar',
  'gz', 'mp3', 'wav', 'flac', 'm4a', 'mp4', 'mov', 'mkv', 'avi', 'webm', 'psd', 'rpm', 'deb',
])
/** System executable/script suffixes that appear as ordinary command names in prose (`node.exe`, `node.cmd`, `run.bat`). */
const EXECUTABLE_EXT = new Set(['exe', 'msi', 'apk', 'com', 'scr', 'cmd', 'bat', 'ps1', 'vbs', 'lnk', 'url', 'reg', 'dll', 'so', 'dylib'])
const SHEET_EXT = new Set(['xls', 'xlsx', 'ods', 'csv', 'tsv'])
const ARCHIVE_EXT = new Set(['zip', '7z', 'rar', 'tar', 'gz'])
/** A bare file name (no folder) only counts as a path with one of these extensions. */
const BARE_NAME_EXT = new Set([...CODE_EXT, ...TEXT_EXT, ...DOCUMENT_EXT, ...IMAGE_EXT])
/** Extensionless project files worth linking when an explicit directory context exists. */
const KNOWN_BARE_FILES = new Set(['Makefile', 'Dockerfile', 'LICENSE', 'README', 'CHANGELOG'])

export function fileExtension(path: string): string {
  const name = path.split(/[/\\]/).pop() ?? ''
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

/** Files the in-app Files panel cannot show (Office, PDF, media, archives, executables); clicking one opens/reveals via the OS. */
export function opensWithDefaultApp(path: string): boolean {
  const ext = fileExtension(path.replace(/:\d+(?::\d+)?$/, ''))
  // Images stay in the Files panel, which previews them.
  return DOCUMENT_EXT.has(ext) || EXECUTABLE_EXT.has(ext)
}

export const ABSOLUTE_ROOTS = 'Users|home|mnt|media|tmp|var|opt|Volumes|private|root|srv|data|run|nix'
const ABSOLUTE_RE = new RegExp(String.raw`^(?:[a-zA-Z]:[\\/]|\\\\[^\\/]+[\\/]|\/(?:${ABSOLUTE_ROOTS})\/|~[\\/])`)
// An extension starts with a letter (`report.docx`), so `3/2.5` or `v1.2` are not file names.
const EXTENSION_RE = /\.[a-zA-Z][a-zA-Z0-9]{0,7}$/
/** Library names and member calls that look like `name.ext`: `Node.js`, `console.log`, `mutex.lock`. */
const NOT_A_FILE_NAME_RE = /^(?:node|vue|react|next|nuxt|three|chart|d3|express|angular|ember|backbone|p5|nest|solid|alpine|moment|day|anime|socket|ext|deno|bun|knockout|handlebars|underscore|lodash)\.js$|\.(?:log|lock)$/i
/** `example.com/a.pdf`: a web address without its scheme, not a folder. */
const HOST_PREFIX_RE = /^[\w-]+(?:\.[\w-]+)*\.(?:com|org|net|io|dev|cn|ai|app|co|me|so|sh|gg|xyz|info|edu|gov)[/\\]/i
const LINE_SUFFIX_RE = /:\d+(?::\d+)?$/
// Characters that never appear in a path a model writes out (shell syntax, quotes, URLs).
const NOT_A_PATH_RE = /[\n\r\t<>"|*?`]|:\/\//

/** Known bare file names used only when an explicit directory context exists (mentioned dir / tool outputDir). */
export function isKnownBareFileName(name: string): boolean {
  const bare = name.replace(LINE_SUFFIX_RE, '')
  if (KNOWN_BARE_FILES.has(bare)) return true
  const ext = fileExtension(bare)
  return EXTENSION_RE.test(bare) && !NOT_A_FILE_NAME_RE.test(bare) && !EXECUTABLE_EXT.has(ext) && BARE_NAME_EXT.has(ext)
}

/**
 * Simplified rule for conversation file links: the token must contain a folder path
 * (`/` or `\\`) and end in a file suffix. Bare command/file names (`npm`, `node`,
 * `node.exe`, `test-file.md`) stay plain text unless a full/relative path is written.
 */
export function isAutoLinkablePath(path: string): boolean {
  const bare = path.replace(LINE_SUFFIX_RE, '').trim()
  if (!bare || /[\\/]$/.test(bare)) return false
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(bare)) return false
  if (!/[\\/]/.test(bare)) return false
  const base = bare.split(/[/\\]/).pop() ?? ''
  if (!base || base === '.' || base === '..') return false
  return EXTENSION_RE.test(base)
}

export function isAbsoluteLocalPath(path: string): boolean {
  return ABSOLUTE_RE.test(path) || /^\/[^/]/.test(path)
}

/**
 * Whether an inline-code span is a local file path: it must contain a path separator and
 * end with a file extension. Spaces/CJK/parentheses are allowed in folder paths.
 */
export function detectLocalFilePath(text: string): string | null {
  const value = text.trim()
  if (value.length < 3 || value.length > 400 || NOT_A_PATH_RE.test(value)) return null
  if (value.startsWith('-') || value.startsWith('@')) return null
  const bare = value.replace(LINE_SUFFIX_RE, '')
  if (HOST_PREFIX_RE.test(bare)) return null
  if (!isAutoLinkablePath(bare)) return null
  if (/[{}[\]=,$%^&!+'#~]/.test(bare.replace(/^~[\\/]/, ''))) return null
  return value
}

/**
 * Absolute Windows or POSIX paths written in plain prose. Folder segments may hold CJK text,
 * spaces and parentheses, but the file name must end in `.ext` and stop before CJK punctuation,
 * so "保存到 D:\作业\报告.docx（4.8 MB）" and "生成：/home/u/匿名评审3 (副本)/形象照.jpg 完成" yield just the path.
 */
export const PROSE_ABSOLUTE_PATH_RE = new RegExp(
  String.raw`(?<![\w:./\\])(?:[a-zA-Z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+[\\/]|\/(?:${ABSOLUTE_ROOTS})\/|~[\\/])(?:[^/\\\n\r\t<>"|*?\x60，。；：、！？「」『』【】（）]+[\\/])*?(?:[^/\\\s\n\r\t<>"|*?\x60，。；：、！？「」『』【】（）()]|\([^()\s/\\\n\r\t<>"|*?\x60，。；：、！？「」『』【】（）]+\))+` +
    String.raw`\.[a-zA-Z0-9][a-zA-Z0-9]{0,7}(?![a-zA-Z0-9])`,
  'gu',
)

/** Leading icon for a file link, by file type. */
export function FileLinkIcon({ path }: { path: string }) {
  const ext = fileExtension(path.replace(LINE_SUFFIX_RE, ''))
  const Icon = IMAGE_EXT.has(ext)
    ? FileImage
    : SHEET_EXT.has(ext)
      ? FileSpreadsheet
      : ARCHIVE_EXT.has(ext)
        ? FileArchive
        : ext === 'json' || ext === 'jsonl'
          ? FileJson
          : CODE_EXT.has(ext)
            ? FileCode
            : TEXT_EXT.has(ext) || DOCUMENT_EXT.has(ext)
              ? FileText
              : File
  return (
    <Icon
      data-pi-slot="file-link-icon"
      aria-hidden
      className="mr-[3px] inline-block h-[1.05em] w-[1.05em] shrink-0 align-[-0.17em] opacity-80"
    />
  )
}
