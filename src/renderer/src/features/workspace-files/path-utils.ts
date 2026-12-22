export function joinWorkspacePath(root: string, rel: string): string {
  const sep = root.includes('\\') ? '\\' : '/'
  const r = root.replace(/[/\\]+$/, '')
  const p = rel.replace(/^[/\\]+/, '').split('/').join(sep)
  return `${r}${sep}${p}`
}

export function isAbsoluteFsPath(input: string): boolean {
  const p = input.replace(/\\/g, '/')
  return p.startsWith('/') || /^[a-zA-Z]:\//.test(p)
}

/** Collapse `.` / `..` segments while preserving drive, UNC and POSIX roots. */
export function normalizeFsPath(input: string): string {
  const slashes = input.replace(/\\/g, '/')
  let prefix = ''
  let rest = slashes
  if (/^[a-zA-Z]:\//.test(slashes)) {
    prefix = slashes.slice(0, 2)
    rest = slashes.slice(2)
  } else if (slashes.startsWith('//')) {
    const m = slashes.match(/^\/\/[^/]+\/[^/]*/)
    if (m) {
      prefix = m[0]
      rest = slashes.slice(prefix.length)
    } else {
      prefix = '//'
      rest = slashes.slice(2)
    }
  } else if (slashes.startsWith('/')) {
    prefix = '/'
    rest = slashes.slice(1)
  }
  const segments: string[] = []
  for (const seg of rest.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (segments.length > 0 && segments[segments.length - 1] !== '..') segments.pop()
      else if (!prefix) segments.push('..')
      continue
    }
    segments.push(seg)
  }
  if (prefix === '/') return '/' + segments.join('/')
  if (prefix === '//') return '//' + segments.join('/')
  if (prefix.endsWith('/')) return prefix + segments.join('/')
  if (prefix) return prefix + '/' + segments.join('/')
  return segments.join('/')
}

/** Resolve a relative (possibly `..`-escaping) path against a workspace root. */
export function resolveFsPathAgainstRoot(path: string, root: string): string | null {
  const raw = path.replace(/\\/g, '/').trim()
  if (!raw) return null
  if (isAbsoluteFsPath(raw)) return normalizeFsPath(raw)
  if (raw.startsWith('~')) return null
  const normalizedRoot = normalizeFsPath(root)
  if (!normalizedRoot) return null
  return normalizeFsPath(normalizedRoot.replace(/\/+$/, '') + '/' + raw)
}

export function dirnameFsPath(path: string): string {
  const normalized = normalizeFsPath(path)
  const idx = normalized.lastIndexOf('/')
  if (idx < 0) return ''
  if (idx === 0) return '/'
  return normalized.slice(0, idx)
}
