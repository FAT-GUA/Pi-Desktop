import { existsSync, readFileSync } from 'fs'
import { join } from 'path'

export function resolvePackageEntryPath(pkgRoot: string): string | null {
  try {
    const pkgJsonPath = join(pkgRoot, 'package.json')
    if (!existsSync(pkgJsonPath)) return null
    const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf-8')) as {
      main?: string
      exports?: Record<string, unknown> | string
    }
    let entry: string | undefined
    const exp = pkg.exports
    if (typeof exp === 'string') entry = exp
    else if (exp && typeof exp === 'object') {
      const dot = exp['.']
      if (typeof dot === 'string') entry = dot
      else if (dot && typeof dot === 'object' && 'import' in dot) entry = String((dot as { import?: string }).import)
    }
    entry = entry || pkg.main
    if (!entry) return null
    const abs = join(pkgRoot, entry.replace(/^\.\//, ''))
    if (existsSync(abs)) return abs
    const alt = join(pkgRoot, entry)
    return existsSync(alt) ? alt : null
  } catch {
    return null
  }
}
