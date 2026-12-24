import { configStore } from './config-store'

export const modelVisibilityKey = (provider: string, modelId: string): string => `${provider}\u0000${modelId}`

export function getDisabledProviders(): string[] {
  const list = configStore.get('disabledProviders')
  return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []
}

export function getDisabledModels(): string[] {
  const list = configStore.get('disabledModels')
  return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []
}

export function getAddedProviderModels(): Record<string, string[]> {
  const raw = configStore.get('addedProviderModels')
  if (!raw || typeof raw !== 'object') return {}
  const out: Record<string, string[]> = {}
  for (const [pid, list] of Object.entries(raw)) {
    if (Array.isArray(list)) out[pid] = list.filter((x): x is string => typeof x === 'string')
  }
  return out
}

export function setAddedProviderModels(map: Record<string, string[]>): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const [pid, list] of Object.entries(map || {})) {
    if (!pid || !Array.isArray(list)) continue
    out[pid] = [...new Set(list.map(String).filter(Boolean))]
  }
  configStore.set('addedProviderModels', out)
  return out
}

export function isProviderDisabled(provider: string): boolean {
  return !!provider && getDisabledProviders().includes(provider)
}

export function isModelDisabled(provider: string, modelId: string): boolean {
  return !!provider && !!modelId && getDisabledModels().includes(modelVisibilityKey(provider, modelId))
}

export function getRemovedProviderModels(): Record<string, string[]> {
  const raw = configStore.get('removedProviderModels')
  if (!raw || typeof raw !== 'object') return {}
  const out: Record<string, string[]> = {}
  for (const [pid, list] of Object.entries(raw)) {
    if (Array.isArray(list)) out[pid] = list.filter((x): x is string => typeof x === 'string')
  }
  return out
}

export function setRemovedProviderModels(map: Record<string, string[]>): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const [pid, list] of Object.entries(map || {})) {
    if (!pid || !Array.isArray(list)) continue
    const ids = [...new Set(list.map(String).filter(Boolean))]
    if (ids.length) out[pid] = ids
  }
  configStore.set('removedProviderModels', out)
  return out
}

export function setModelVisibility(disabledProviders: string[], disabledModels: string[], addedProviderModels?: Record<string, string[]>, removedProviderModels?: Record<string, string[]>): {
  disabledProviders: string[]
  disabledModels: string[]
  addedProviderModels: Record<string, string[]>
  removedProviderModels: Record<string, string[]>
} {
  const providers = [...new Set(disabledProviders.map(String).filter(Boolean))]
  const models = [...new Set(disabledModels.map(String).filter(Boolean))]
  configStore.set('disabledProviders', providers)
  configStore.set('disabledModels', models)
  const added = addedProviderModels ? setAddedProviderModels(addedProviderModels) : getAddedProviderModels()
  const removed = removedProviderModels ? setRemovedProviderModels(removedProviderModels) : getRemovedProviderModels()
  return { disabledProviders: providers, disabledModels: models, addedProviderModels: added, removedProviderModels: removed }
}


export function filterSettingsModels<T extends { provider?: string; id?: string }>(models: readonly T[]): T[] {
  const removed = getRemovedProviderModels()
  const removedSets = new Map<string, Set<string>>(Object.entries(removed).map(([p, ids]) => [p, new Set(ids)]))
  return models.filter((m) => {
    const provider = String(m.provider || '')
    const id = String(m.id || '')
    return !(provider && id && removedSets.get(provider)?.has(id))
  })
}

export function filterVisibleModelsWithoutAddedWhitelist<T extends { provider?: string; id?: string }>(models: readonly T[]): T[] {
  const providers = new Set(getDisabledProviders())
  const disabledModels = new Set(getDisabledModels())
  const removedSets = new Map<string, Set<string>>(Object.entries(getRemovedProviderModels()).map(([p, ids]) => [p, new Set(ids)]))
  return models.filter((m) => {
    const provider = String(m.provider || '')
    const id = String(m.id || '')
    if (provider && providers.has(provider)) return false
    if (provider && id && disabledModels.has(modelVisibilityKey(provider, id))) return false
    if (provider && id && removedSets.get(provider)?.has(id)) return false
    return true
  })
}

export function filterVisibleModels<T extends { provider?: string; id?: string }>(models: readonly T[]): T[] {
  const providers = new Set(getDisabledProviders())
  const disabledModels = new Set(getDisabledModels())
  const removedSets = new Map<string, Set<string>>(Object.entries(getRemovedProviderModels()).map(([p, ids]) => [p, new Set(ids)]))
  return models.filter((m) => {
    const provider = String(m.provider || '')
    const id = String(m.id || '')
    if (provider && providers.has(provider)) return false
    if (provider && id && disabledModels.has(modelVisibilityKey(provider, id))) return false
    if (provider && id && removedSets.get(provider)?.has(id)) return false
    return true
  })
}
