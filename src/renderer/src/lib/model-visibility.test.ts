import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ipcClient } from './ipc-client'
import { modelKey, useModelVisibility } from './model-visibility'

vi.mock('./ipc-client', () => ({ ipcClient: { invoke: vi.fn() } }))

const invoke = vi.mocked(ipcClient.invoke)
const state = useModelVisibility.getState
const initial = {
  disabledProviders: ['a', 'b'],
  disabledModels: [modelKey('a', '1'), modelKey('a', '2')],
  addedProviderModels: { a: ['1', '2'], b: ['3'] },
  removedProviderModels: { b: ['1', '2'], c: ['3'] },
}

beforeEach(() => {
  useModelVisibility.setState(useModelVisibility.getInitialState())
  invoke.mockReset().mockImplementation(async (method, req) => method === 'model.visibility.get' ? initial : req)
})

describe('model visibility drafts', () => {
  it('compares sets, including duplicates, reordered maps and absent vs empty lists', async () => {
    await state().load()
    const draft = state()
    draft.setProviderEnabled('a', true)
    draft.setModelEnabled('a', '1', true)
    draft.removeModelFromAdded('a', '1')
    draft.restoreRemovedModel('b', '1')
    expect(state().isDirty()).toBe(true)
    draft.setProviderEnabled('a', false)
    draft.setModelEnabled('a', '1', false)
    draft.addModelToAdded('a', '1')
    draft.deleteModel('b', '1')
    draft.addModelToAdded('d', '4')
    draft.removeModelFromAdded('d', '4')
    draft.deleteModel('d', '4')
    draft.restoreRemovedModel('d', '4')
    expect(state().isDirty()).toBe(false)
    useModelVisibility.setState({ addedProviderModels: { b: ['3', '3'], a: ['2', '1'] } })
    expect(state().isDirty()).toBe(false)
    draft.setAddedModels('a', ['2', '3'])
    expect(state().isDirty()).toBe(true)
    draft.discard()
    expect(state()).toMatchObject(initial)
    expect(invoke.mock.calls).toEqual([['model.visibility.get']])
  })

  it('batch-ensures models added by Add All in one edit', async () => {
    await state().load()
    state().deleteModel('a', '1')
    expect(state().disabledModels).toEqual([modelKey('a', '2')])
    expect(state().removedProviderModels.a).toEqual(['1'])
    state().ensureModelsAdded('a', ['1'])
    expect(state().disabledModels).toEqual([modelKey('a', '2')])
    expect(state().removedProviderModels.a).toEqual([])
    state().ensureModelsAdded('b', ['1', '2'])
    expect(state().removedProviderModels.b).toEqual([])
    expect(state().removedProviderModels.c).toEqual(['3'])
  })

  it('clears every visibility list entry for a deleted provider', async () => {
    await state().load()
    state().deleteProvider('a')
    expect(state().disabledProviders).toEqual(['b'])
    expect(state().disabledModels).toEqual([])
    expect(state().addedProviderModels).toEqual({ b: ['3'] })
    expect(state().removedProviderModels).toEqual({ b: ['1', '2'], c: ['3'] })
  })

  it('replays only submitted edits for an early save while retaining newer edits and unseen disk data', async () => {
    let resolve!: (value: typeof initial) => void
    invoke.mockReturnValueOnce(new Promise((done) => { resolve = done }))
    const loading = state().load()
    expect(state().isDirty()).toBe(false)
    state().setProviderEnabled('c', false)
    state().restoreRemovedModel('b', '1')
    const saving = state().captureSave()()
    state().setModelEnabled('a', '1', true)
    expect(invoke).toHaveBeenCalledTimes(1)
    resolve(initial)
    await Promise.all([loading, saving])
    const saved = { ...initial, disabledProviders: ['a', 'b', 'c'], removedProviderModels: { b: ['2'], c: ['3'] } }
    expect(invoke.mock.calls[1]).toEqual(['model.visibility.set', saved])
    expect(state().disabledModels).toEqual([modelKey('a', '2')])
    expect(state().isDirty()).toBe(true)
    state().discard()
    expect(state()).toMatchObject(saved)
    expect(invoke).toHaveBeenCalledTimes(2)
  })

  it('does not overwrite cached edits when a refresh resolves late, or replay discarded edits', async () => {
    await state().load()
    const loading = state().load()
    state().deleteModel('b', '5')
    await loading
    expect(state().removedProviderModels.b).toEqual(['1', '2', '5'])
    expect(state().isDirty()).toBe(true)
    state().discard()
    const nextLoad = state().load()
    state().setAddedModels('a', ['x'])
    state().discard()
    await nextLoad
    expect(state()).toMatchObject(initial)
    expect(state().isDirty()).toBe(false)
    expect(invoke.mock.calls.every(([method]) => method === 'model.visibility.get')).toBe(true)
  })

  it('retains edits through invalid or failed reads and retries before the first write', async () => {
    invoke.mockResolvedValueOnce({ ok: false }).mockRejectedValueOnce(new Error('unavailable'))
    await expect(state().load()).rejects.toThrow()
    expect(state().loaded).toBe(false)
    state().setProviderEnabled('c', false)
    await expect(state().captureSave()()).rejects.toThrow()
    expect(state().isDirty()).toBe(true)
    expect(invoke).toHaveBeenCalledTimes(2)
    await state().captureSave()()
    expect(invoke.mock.calls.at(-1)).toEqual(['model.visibility.set', { ...initial, disabledProviders: ['a', 'b', 'c'] }])
    expect(state().isDirty()).toBe(false)
  })
})
