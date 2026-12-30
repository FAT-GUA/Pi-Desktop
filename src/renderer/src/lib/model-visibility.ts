import { create } from 'zustand'
import { ipcClient } from '@renderer/lib/ipc-client'

export const modelKey = (provider: string, modelId: string): string => `${provider}\u0000${modelId}`

type ModelLists = Record<string, string[]>
type Visibility = {
  disabledProviders: string[]
  disabledModels: string[]
  addedProviderModels: ModelLists
  removedProviderModels: ModelLists
}
type Edit = (draft: Visibility) => Partial<Visibility>
type VisibilityState = Visibility & {
  loaded: boolean
  baseline: Visibility | null
  pending: Edit[]
  load: () => Promise<void>
  isDirty: () => boolean
  captureSave: () => () => Promise<void>
  discard: () => void
  setProviderEnabled: (provider: string, enabled: boolean) => void
  setModelEnabled: (provider: string, modelId: string, enabled: boolean) => void
  setAddedModels: (provider: string, ids: string[]) => void
  addModelToAdded: (provider: string, modelId: string) => void
  removeModelFromAdded: (provider: string, modelId: string) => void
  deleteModel: (provider: string, modelId: string) => void
  restoreRemovedModel: (provider: string, modelId: string) => void
  ensureModelsAdded: (provider: string, ids: string[]) => void
  deleteProvider: (provider: string) => void
}

function sameIds(a: string[], b: string[]): boolean {
  const ids = new Set(a)
  return ids.size === new Set(b).size && b.every((id) => ids.has(id))
}

function sameLists(a: ModelLists, b: ModelLists): boolean {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((pid) => sameIds(a[pid] ?? [], b[pid] ?? []))
}

function sameVisibility(a: Visibility, b: Visibility): boolean {
  return sameIds(a.disabledProviders, b.disabledProviders) && sameIds(a.disabledModels, b.disabledModels)
    && sameLists(a.addedProviderModels, b.addedProviderModels) && sameLists(a.removedProviderModels, b.removedProviderModels)
}

function readVisibility(value: Partial<Visibility> & { ok?: boolean }): Visibility {
  const ids = (list: unknown): list is string[] => Array.isArray(list) && list.every((id) => typeof id === 'string')
  const lists = (map: ModelLists | undefined) => map === undefined ||
    (map && typeof map === 'object' && !Array.isArray(map) && Object.values(map).every(ids))
  if (!value || value.ok === false || !ids(value.disabledProviders) || !ids(value.disabledModels)
    || !lists(value.addedProviderModels) || !lists(value.removedProviderModels)) throw new Error('INVALID_VISIBILITY')
  return {
    disabledProviders: value.disabledProviders,
    disabledModels: value.disabledModels,
    addedProviderModels: value.addedProviderModels ?? {}, removedProviderModels: value.removedProviderModels ?? {},
  }
}

function replay(base: Visibility, edits: Edit[]): Visibility {
  return edits.reduce((draft, edit) => ({ ...draft, ...edit(draft) }), base)
}

const empty: Visibility = { disabledProviders: [], disabledModels: [], addedProviderModels: {}, removedProviderModels: {} }
const toggle = (ids: string[], id: string, add: boolean) => add ? [...new Set([...ids, id])] : ids.filter((item) => item !== id)

export const useModelVisibility = create<VisibilityState>((set, get) => {
  let loading: Promise<void> | null = null
  // The cards can be interactive before the disk read completes. Replay intent, not
  // the optimistic lists, so unrelated entries from disk are never lost.
  const edit = (change: Edit) => set((draft) => ({
    ...change(draft),
    pending: draft.loaded ? draft.pending : [...draft.pending, change],
  }))
  return {
    ...empty,
    loaded: false,
    baseline: null,
    pending: [],
    load: () => {
      if (loading) return loading
      if (get().loaded && get().isDirty()) return Promise.resolve()
      set({ loaded: false })
      loading = ipcClient.invoke('model.visibility.get').then((response) => {
        const baseline = readVisibility(response)
        set({ ...replay(baseline, get().pending), baseline, loaded: true, pending: [] })
      }).finally(() => { loading = null })
      return loading
    },
    isDirty: () => {
      const state = get()
      return state.baseline ? !sameVisibility(state.baseline, state) : state.pending.length > 0
    },
    captureSave: () => {
      const submitted = get()
      return async () => {
        if (!submitted.loaded && !get().loaded) await submitted.load()
        const baseline = get().baseline
        if (!baseline) throw new Error('VISIBILITY_NOT_LOADED')
        const snapshot = submitted.loaded ? readVisibility(submitted) : replay(baseline, submitted.pending)
        if (sameVisibility(baseline, snapshot)) return
        const saved = readVisibility(await ipcClient.invoke('model.visibility.set', snapshot))
        if (!sameVisibility(saved, snapshot)) throw new Error('VISIBILITY_NOT_SAVED')
        set({ baseline: saved })
      }
    },
    discard: () => set({ ...(get().baseline ?? empty), pending: [] }),
    setProviderEnabled: (provider, enabled) => edit((draft) => ({
      disabledProviders: toggle(draft.disabledProviders, provider, !enabled),
    })),
    setModelEnabled: (provider, modelId, enabled) => edit((draft) => ({
      disabledModels: toggle(draft.disabledModels, modelKey(provider, modelId), !enabled),
    })),
    setAddedModels: (provider, ids) => {
      const list = [...new Set(ids.filter(Boolean))]
      edit((draft) => ({ addedProviderModels: { ...draft.addedProviderModels, [provider]: list } }))
    },
    addModelToAdded: (provider, modelId) => edit(({ addedProviderModels: map }) => ({
      addedProviderModels: { ...map, [provider]: toggle(map[provider] ?? [], modelId, true) },
    })),
    removeModelFromAdded: (provider, modelId) => edit(({ addedProviderModels: map }) => ({
      addedProviderModels: { ...map, [provider]: toggle(map[provider] ?? [], modelId, false) },
    })),
    deleteModel: (provider, modelId) => edit(({ removedProviderModels: map, disabledModels }) => ({
      removedProviderModels: { ...map, [provider]: toggle(map[provider] ?? [], modelId, true) },
      disabledModels: toggle(disabledModels, modelKey(provider, modelId), false),
    })),
    restoreRemovedModel: (provider, modelId) => edit(({ removedProviderModels: map }) => ({
      removedProviderModels: { ...map, [provider]: toggle(map[provider] ?? [], modelId, false) },
    })),
    ensureModelsAdded: (provider, ids) => edit((draft) => {
      const unique = [...new Set(ids.filter(Boolean))]
      if (!unique.length) return {}
      const removed = new Set(draft.removedProviderModels[provider] ?? [])
      const disabled = new Set(draft.disabledModels)
      let changed = false
      for (const id of unique) {
        if (removed.delete(id)) changed = true
        if (disabled.delete(modelKey(provider, id))) changed = true
      }
      if (!changed) return {}
      return {
        removedProviderModels: { ...draft.removedProviderModels, [provider]: [...removed] },
        disabledModels: [...disabled],
      }
    }),
    deleteProvider: (provider) => edit((draft) => {
      const without = (map: ModelLists) => {
        const next = { ...map }
        delete next[provider]
        return next
      }
      return {
        disabledProviders: draft.disabledProviders.filter((id) => id !== provider),
        disabledModels: draft.disabledModels.filter((id) => !id.startsWith(`${provider}\u0000`)),
        addedProviderModels: without(draft.addedProviderModels),
        removedProviderModels: without(draft.removedProviderModels),
      }
    }),
  }
})

export function useIsProviderEnabled(provider: string): boolean {
  return useModelVisibility((s) => !s.disabledProviders.includes(provider))
}

export function useIsModelEnabled(provider: string, modelId: string): boolean {
  return useModelVisibility((s) => !s.disabledModels.includes(modelKey(provider, modelId)))
}
