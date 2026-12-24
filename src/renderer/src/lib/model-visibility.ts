import { create } from 'zustand'
import { ipcClient } from '@renderer/lib/ipc-client'

export const modelKey = (provider: string, modelId: string): string => `${provider}\u0000${modelId}`

type VisibilityState = {
  loaded: boolean
  disabledProviders: string[]
  disabledModels: string[]
  addedProviderModels: Record<string, string[]>
  removedProviderModels: Record<string, string[]>
  load: () => Promise<void>
  setProviderEnabled: (provider: string, enabled: boolean) => void
  setModelEnabled: (provider: string, modelId: string, enabled: boolean) => void
  setAddedModels: (provider: string, ids: string[]) => void
  addModelToAdded: (provider: string, modelId: string) => void
  removeModelFromAdded: (provider: string, modelId: string) => void
  deleteModel: (provider: string, modelId: string) => void
  restoreRemovedModel: (provider: string, modelId: string) => void
  restoreVisibility: (snapshot: { disabledProviders: string[]; disabledModels: string[]; addedProviderModels: Record<string, string[]>; removedProviderModels?: Record<string, string[]> }) => void
}

async function persist(disabledProviders: string[], disabledModels: string[], addedProviderModels: Record<string, string[]>, removedProviderModels: Record<string, string[]> = {}): Promise<void> {
  await ipcClient.invoke('model.visibility.set', { disabledProviders, disabledModels, addedProviderModels, removedProviderModels }).catch(() => undefined)
}

export const useModelVisibility = create<VisibilityState>((set, get) => ({
  loaded: false,
  disabledProviders: [],
  disabledModels: [],
  addedProviderModels: {},
  removedProviderModels: {},
  load: async () => {
    const res = await ipcClient.invoke('model.visibility.get').catch(() => null)
    set({
      loaded: true,
      disabledProviders: Array.isArray(res?.disabledProviders) ? res.disabledProviders : [],
      disabledModels: Array.isArray(res?.disabledModels) ? res.disabledModels : [],
      addedProviderModels: res?.addedProviderModels && typeof res.addedProviderModels === 'object' ? res.addedProviderModels : {},
      removedProviderModels: res?.removedProviderModels && typeof res.removedProviderModels === 'object' ? res.removedProviderModels : {},
    })
  },
  setProviderEnabled: (provider, enabled) => {
    const current = get().disabledProviders
    const next = enabled ? current.filter((id) => id !== provider) : [...new Set([...current, provider])]
    set({ disabledProviders: next })
    void persist(next, get().disabledModels, get().addedProviderModels, get().removedProviderModels)
  },
  setModelEnabled: (provider, modelId, enabled) => {
    const key = modelKey(provider, modelId)
    const current = get().disabledModels
    const next = enabled ? current.filter((k) => k !== key) : [...new Set([...current, key])]
    set({ disabledModels: next })
    void persist(get().disabledProviders, next, get().addedProviderModels, get().removedProviderModels)
  },
  setAddedModels: (provider, ids) => {
    const map = { ...get().addedProviderModels, [provider]: [...new Set(ids.filter(Boolean))] }
    set({ addedProviderModels: map })
    void persist(get().disabledProviders, get().disabledModels, map, get().removedProviderModels)
  },
  addModelToAdded: (provider, modelId) => {
    const cur = get().addedProviderModels[provider] || []
    if (cur.includes(modelId)) return
    const map = { ...get().addedProviderModels, [provider]: [...cur, modelId] }
    set({ addedProviderModels: map })
    void persist(get().disabledProviders, get().disabledModels, map, get().removedProviderModels)
  },
  removeModelFromAdded: (provider, modelId) => {
    const cur = get().addedProviderModels[provider] || []
    const map = { ...get().addedProviderModels, [provider]: cur.filter((id) => id !== modelId) }
    set({ addedProviderModels: map })
    void persist(get().disabledProviders, get().disabledModels, map, get().removedProviderModels)
  },
  deleteModel: (provider, modelId) => {
    const cur = get().removedProviderModels[provider] || []
    const nextRemoved = { ...get().removedProviderModels, [provider]: [...new Set([...cur, modelId])] }
    const key = modelKey(provider, modelId)
    const nextDisabled = get().disabledModels.filter((k) => k !== key)
    set({ removedProviderModels: nextRemoved, disabledModels: nextDisabled })
    void persist(get().disabledProviders, nextDisabled, get().addedProviderModels, nextRemoved)
  },
  restoreRemovedModel: (provider, modelId) => {
    const cur = get().removedProviderModels[provider] || []
    if (!cur.includes(modelId)) return
    const list = cur.filter((id) => id !== modelId)
    const nextRemoved = { ...get().removedProviderModels }
    if (list.length) nextRemoved[provider] = list
    else delete nextRemoved[provider]
    set({ removedProviderModels: nextRemoved })
    void persist(get().disabledProviders, get().disabledModels, get().addedProviderModels, nextRemoved)
  },
  restoreVisibility: (snapshot) => {
    const disabledProviders = [...snapshot.disabledProviders]
    const disabledModels = [...snapshot.disabledModels]
    const addedProviderModels = Object.fromEntries(
      Object.entries(snapshot.addedProviderModels || {}).map(([k, v]) => [k, [...v]]),
    )
    const removedProviderModels = Object.fromEntries(
      Object.entries(snapshot.removedProviderModels || {}).map(([k, v]) => [k, [...v]]),
    )
    set({ disabledProviders, disabledModels, addedProviderModels, removedProviderModels })
    void persist(disabledProviders, disabledModels, addedProviderModels, removedProviderModels)
  },
}))

export function useIsProviderEnabled(provider: string): boolean {
  return useModelVisibility((s) => !s.disabledProviders.includes(provider))
}

export function useIsModelEnabled(provider: string, modelId: string): boolean {
  return useModelVisibility((s) => !s.disabledModels.includes(modelKey(provider, modelId)))
}
