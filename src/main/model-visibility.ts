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

export function isProviderDisabled(provider: string): boolean {
  return !!provider && getDisabledProviders().includes(provider)
}

export function isModelDisabled(provider: string, modelId: string): boolean {
  return !!provider && !!modelId && getDisabledModels().includes(modelVisibilityKey(provider, modelId))
}

export function setModelVisibility(disabledProviders: string[], disabledModels: string[]): {
  disabledProviders: string[]
  disabledModels: string[]
} {
  const providers = [...new Set(disabledProviders.map(String).filter(Boolean))]
  const models = [...new Set(disabledModels.map(String).filter(Boolean))]
  configStore.set('disabledProviders', providers)
  configStore.set('disabledModels', models)
  return { disabledProviders: providers, disabledModels: models }
}

export function filterVisibleModels<T extends { provider?: string; id?: string }>(models: readonly T[]): T[] {
  const providers = new Set(getDisabledProviders())
  const disabledModels = new Set(getDisabledModels())
  return models.filter((m) => {
    const provider = String(m.provider || '')
    const id = String(m.id || '')
    if (provider && providers.has(provider)) return false
    if (provider && id && disabledModels.has(modelVisibilityKey(provider, id))) return false
    return true
  })
}
