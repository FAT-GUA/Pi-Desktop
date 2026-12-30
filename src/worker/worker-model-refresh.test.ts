import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSession } from '@earendil-works/pi-coding-agent'
import { handleReloadmodels } from './handlers/worker-handlers-catalog'
import { handlePrompt } from './handlers/worker-handlers-turn'
import { st, type WorkerModelRuntime } from './worker-runtime'

type FakeModel = {
  provider: string
  id: string
  baseUrl: string
  api: string
}

const originalState = { ...st }

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function installRuntime(initialModels: FakeModel[]) {
  let models = initialModels
  const refresh = vi.fn(async () => ({ providers: [] }))
  const runtime = {
    getModel: vi.fn((provider: string, id: string) =>
      models.find((model) => model.provider === provider && model.id === id),
    ),
    getModels: vi.fn(() => models),
    getAvailable: vi.fn(async () => models),
    refresh,
  } as unknown as WorkerModelRuntime
  st.modelRuntime = runtime
  return {
    runtime,
    refresh,
    setModels(next: FakeModel[]) {
      models = next
    },
  }
}

function installSession(initialModel: FakeModel) {
  const history = [{ role: 'user', content: 'existing history' }]
  const state = { model: initialModel, messages: history }
  const promptModels: FakeModel[] = []
  const prompt = vi.fn(async () => {
    promptModels.push(state.model as FakeModel)
  })
  const session = {
    sessionId: 's1',
    sessionFile: '/sessions/s1.jsonl',
    isStreaming: false,
    thinkingLevel: 'high',
    messages: history,
    agent: { state },
    get model() {
      return state.model
    },
    prompt,
    clearQueue: vi.fn(),
    abort: vi.fn(async () => {}),
    sessionManager: { getLeafId: () => 'leaf-1' },
  }
  st.session = session as unknown as AgentSession
  return { session, state, history, prompt, promptModels }
}

beforeEach(() => {
  Object.assign(st, originalState)
  st.currentCwd = '/workspace'
  st.currentSessionId = 's1'
})

afterEach(() => {
  Object.assign(st, originalState)
})

describe('same-session model reload', () => {
  const badModel: FakeModel = {
    provider: 'fake-provider',
    id: 'chat-model',
    baseUrl: 'https://bad.invalid/A',
    api: 'openai-completions',
  }
  const fixedModel: FakeModel = {
    provider: 'fake-provider',
    id: 'chat-model',
    baseUrl: 'https://good.invalid/B',
    api: 'openai-completions',
  }
  const nextModel: FakeModel = {
    provider: 'fake-provider',
    id: 'chat-model',
    baseUrl: 'https://good.invalid/C',
    api: 'openai-completions',
  }

  it('recovers the same session after an old URL fails and applies each later URL edit', async () => {
    const { runtime, setModels } = installRuntime([badModel])
    const { state, history, prompt, promptModels } = installSession(badModel)
    prompt.mockImplementation(async () => {
      promptModels.push(state.model as FakeModel)
      if ((state.model as FakeModel).baseUrl === badModel.baseUrl) {
        throw new Error('connect ECONNREFUSED https://bad.invalid/A')
      }
    })
    const replies: Array<Record<string, unknown>> = []

    await handlePrompt({ type: 'prompt', text: 'first' }, (reply) => replies.push(reply as Record<string, unknown>))
    await st.activeTurnPromise
    expect(promptModels.map((model) => model.baseUrl)).toEqual([badModel.baseUrl])

    setModels([fixedModel])
    const reloadReply = vi.fn()
    await handleReloadmodels({ type: 'reloadModels' }, reloadReply)
    expect(reloadReply).toHaveBeenCalledWith({ type: 'reloadModels-done', ok: true })
    expect(runtime.refresh).toHaveBeenCalledOnce()
    expect(runtime.refresh).toHaveBeenCalledWith({ allowNetwork: false })
    expect(state.model).toBe(fixedModel)
    expect(st.modelRefreshPending).toBe(false)

    await handlePrompt({ type: 'prompt', text: 'second' }, () => {})
    await st.activeTurnPromise
    expect(promptModels.map((model) => model.baseUrl)).toEqual([badModel.baseUrl, fixedModel.baseUrl])
    expect(promptModels[1]).toBe(fixedModel)

    setModels([nextModel])
    await handleReloadmodels({ type: 'reloadModels' }, vi.fn())
    await handlePrompt({ type: 'prompt', text: 'third' }, () => {})
    await st.activeTurnPromise
    expect(promptModels.map((model) => model.baseUrl)).toEqual([
      badModel.baseUrl,
      fixedModel.baseUrl,
      nextModel.baseUrl,
    ])
    expect(promptModels[2]).toBe(nextModel)
    expect(state.messages).toBe(history)
    expect(history).toHaveLength(1)
    expect(st.session?.thinkingLevel).toBe('high')
  })

  it('leaves a running turn on the old model object and applies the reload before the next turn', async () => {
    const { setModels } = installRuntime([fixedModel])
    const firstTurn = deferred<void>()
    const { state, promptModels, prompt } = installSession(fixedModel)
    const replies: Array<Record<string, unknown>> = []
    prompt.mockImplementationOnce(async () => {
      promptModels.push(state.model as FakeModel)
      await firstTurn.promise
    })

    await handlePrompt({ type: 'prompt', text: 'turn one' }, (reply) => replies.push(reply as Record<string, unknown>))
    expect(st.agentTurnActive).toBe(true)
    expect(promptModels).toEqual([fixedModel])

    setModels([nextModel])
    const reloadReply = vi.fn()
    await handleReloadmodels({ type: 'reloadModels' }, reloadReply)

    expect(reloadReply).toHaveBeenCalledWith({ type: 'reloadModels-done', ok: true })
    expect(state.model).toBe(fixedModel)
    expect(st.modelRefreshPending).toBe(true)

    firstTurn.resolve(undefined)
    await st.activeTurnPromise

    await handlePrompt({ type: 'prompt', text: 'turn two' }, () => {})
    await st.activeTurnPromise

    expect(promptModels).toEqual([fixedModel, nextModel])
    expect(state.model).toBe(nextModel)
    expect(st.modelRefreshPending).toBe(false)
  })

  it('keeps the old object and never guesses a fallback when the model is removed from config', async () => {
    const { setModels } = installRuntime([fixedModel])
    const { state, promptModels, prompt } = installSession(fixedModel)
    setModels([])

    await handleReloadmodels({ type: 'reloadModels' }, vi.fn())
    expect(state.model).toBe(fixedModel)
    expect(st.modelRefreshPending).toBe(true)

    await handlePrompt({ type: 'prompt', text: 'still old' }, () => {})
    await st.activeTurnPromise

    expect(prompt).toHaveBeenCalledOnce()
    expect(promptModels).toEqual([fixedModel])
    expect(state.model).toBe(fixedModel)
  })

  it('coalesces concurrent reloads and never lets an older refresh overwrite the latest model', async () => {
    const { runtime, setModels } = installRuntime([badModel])
    const { state } = installSession(badModel)
    const firstRefresh = deferred<{ providers: unknown[] }>()
    const refresh = vi.fn(() => {
      if (refresh.mock.calls.length === 1) return firstRefresh.promise
      return Promise.resolve({ providers: [] })
    })
    ;(runtime as unknown as { refresh: typeof refresh }).refresh = refresh

    setModels([fixedModel])
    const firstReply = vi.fn()
    const firstReload = handleReloadmodels({ type: 'reloadModels' }, firstReply)
    expect(refresh).toHaveBeenCalledOnce()

    setModels([nextModel])
    const secondReply = vi.fn()
    const secondReload = handleReloadmodels({ type: 'reloadModels' }, secondReply)
    expect(refresh).toHaveBeenCalledOnce()

    firstRefresh.resolve({ providers: [] })
    await Promise.all([firstReload, secondReload])

    expect(refresh).toHaveBeenCalledTimes(2)
    expect(state.model).toBe(nextModel)
    expect(firstReply).toHaveBeenCalledWith({ type: 'reloadModels-done', ok: true })
    expect(secondReply).toHaveBeenCalledWith({ type: 'reloadModels-done', ok: true })
  })

  it('retries with the latest config when an in-flight refresh fails after a newer save arrives', async () => {
    const { runtime, setModels } = installRuntime([badModel])
    const { state } = installSession(badModel)
    const firstRefresh = deferred<{ providers: unknown[] }>()
    const refresh = vi.fn(() => {
      if (refresh.mock.calls.length === 1) return firstRefresh.promise
      return Promise.resolve({ providers: [] })
    })
    ;(runtime as unknown as { refresh: typeof refresh }).refresh = refresh

    setModels([fixedModel])
    const firstReply = vi.fn()
    const firstReload = handleReloadmodels({ type: 'reloadModels' }, firstReply)

    setModels([nextModel])
    const secondReply = vi.fn()
    const secondReload = handleReloadmodels({ type: 'reloadModels' }, secondReply)

    firstRefresh.reject(new Error('transient refresh failure'))
    await Promise.all([firstReload, secondReload])

    expect(refresh).toHaveBeenCalledTimes(2)
    expect(state.model).toBe(nextModel)
    expect(st.modelRefreshPending).toBe(false)
    expect(firstReply).toHaveBeenCalledWith({ type: 'reloadModels-done', ok: true })
    expect(secondReply).toHaveBeenCalledWith({ type: 'reloadModels-done', ok: true })
  })

  it('reports a real refresh failure and still applies a later reload', async () => {
    const { runtime, setModels } = installRuntime([badModel])
    const { state } = installSession(badModel)
    const refresh = vi.fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValue({ providers: [] })
    ;(runtime as unknown as { refresh: typeof refresh }).refresh = refresh

    const failedReply = vi.fn()
    await handleReloadmodels({ type: 'reloadModels' }, failedReply)
    expect(failedReply).toHaveBeenCalledWith({ type: 'error', error: 'reloadModels failed: boom' })
    expect(state.model).toBe(badModel)

    setModels([fixedModel])
    const okReply = vi.fn()
    await handleReloadmodels({ type: 'reloadModels' }, okReply)
    expect(okReply).toHaveBeenCalledWith({ type: 'reloadModels-done', ok: true })
    expect(state.model).toBe(fixedModel)
  })
})
