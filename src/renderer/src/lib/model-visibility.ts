import { create } from 'zustand'
import { ipcClient } from '@renderer/lib/ipc-client'

export const modelKey = (provider: string, modelId: string): string => `${provider}\u0000${modelId}`

type VisibilityState = {
  loaded: boolean
  disabledProviders: string[]
  disabledModels: string[]
  load: () => Promise<void>
  setProviderEnabled: (provider: string, enabled: boolean) => void
  setModelEnabled: (provider: string, modelId: string, enabled: boolean) => void
}

async function persist(disabledProviders: string[], disabledModels: string[]): Promise<void> {
  await ipcClient.invoke('model.visibility.set', { disabledProviders, disabledModels }).catch(() => undefined)
}

export const useModelVisibility = create<VisibilityState>((set, get) => ({
  loaded: false,
  disabledProviders: [],
  disabledModels: [],
  load: async () => {
    const res = await ipcClient.invoke('model.visibility.get').catch(() => null)
    set({
      loaded: true,
      disabledProviders: Array.isArray(res?.disabledProviders) ? res.disabledProviders : [],
      disabledModels: Array.isArray(res?.disabledModels) ? res.disabledModels : [],
    })
  },
  setProviderEnabled: (provider, enabled) => {
    const current = get().disabledProviders
    const next = enabled ? current.filter((id) => id !== provider) : [...new Set([...current, provider])]
    set({ disabledProviders: next })
    void persist(next, get().disabledModels)
  },
  setModelEnabled: (provider, modelId, enabled) => {
    const key = modelKey(provider, modelId)
    const current = get().disabledModels
    const next = enabled ? current.filter((k) => k !== key) : [...new Set([...current, key])]
    set({ disabledModels: next })
    void persist(get().disabledProviders, next)
  },
}))

export function useIsProviderEnabled(provider: string): boolean {
  return useModelVisibility((s) => !s.disabledProviders.includes(provider))
}

export function useIsModelEnabled(provider: string, modelId: string): boolean {
  return useModelVisibility((s) => !s.disabledModels.includes(modelKey(provider, modelId)))
}
