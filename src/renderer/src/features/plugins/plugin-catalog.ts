import { resolveAdapterText, type AdapterJson } from '@extension-compat/adapter-schema'

export interface InstalledExtensionItem {
  id: string
  name?: string
  packageName?: string
  adapterId?: string
  registeredTools?: string[]
}

function extractSourcePackageName(source: string): string {
  const s = source.trim()
  if (s.startsWith('npm:')) {
    const body = s.slice(4)
    if (body.startsWith('@')) {
      const secondAt = body.indexOf('@', 1)
      return secondAt > 0 ? body.slice(0, secondAt) : body
    }
    const at = body.indexOf('@')
    return at > 0 ? body.slice(0, at) : body
  }
  if (s.startsWith('git:')) {
    const clean = s.slice(4).replace(/\.git$/i, '').replace(/#.*$/, '')
    const segs = clean.split('/').filter(Boolean)
    return segs[segs.length - 1] || clean
  }
  return s
}

function normalizePluginKey(raw: string): string {
  // A scoped npm package is not interchangeable with another owner's package.
  return raw.trim().toLowerCase()
}

export function isAdaptedPluginInstalled(
  adapter: AdapterJson,
  extensions: readonly InstalledExtensionItem[],
): boolean {
  const sourcePkg = adapter.install?.source ? extractSourcePackageName(adapter.install.source) : ''
  const candidateIdentities = new Set(
    [adapter.id, ...(adapter.match?.names ?? []), sourcePkg]
      .filter(Boolean)
      .map((name) => normalizePluginKey(name)),
  )

  for (const ext of extensions) {
    if (ext.adapterId) {
      if (ext.adapterId === adapter.id) return true
      continue
    }
    const identity = ext.packageName || ext.name
    if (identity && candidateIdentities.has(normalizePluginKey(identity))) return true
  }
  return false
}

export function hasConfigPage(adapter: AdapterJson): boolean {
  const c = adapter.config
  if (!c) return false
  return Boolean(c.customRenderer || (c.sections && c.sections.length > 0) || c.configFile || c.piSettingsKey)
}

export function deriveCapabilities(adapter: AdapterJson, t: (key: string) => string): string[] {
  const caps: string[] = []
  if (adapter.interact) caps.push(t('settings:extensions.capInteract'))
  if (adapter.statusBar) caps.push(t('settings:extensions.capStatusBar'))
  if (adapter.widget) caps.push(t('settings:extensions.capWidget'))
  if (adapter.sidePanel) caps.push(t('settings:extensions.capSidePanel'))
  if (hasConfigPage(adapter)) caps.push(t('settings:extensions.capConfig'))
  if (adapter.toolCard) caps.push(t('settings:extensions.capToolCard'))
  return caps
}
