// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { useState } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { compactModelsDevResponse } from '@shared/models-dev-catalog'
import { useUpstreamModelCatalogStore } from './upstream-model-catalog'
import { ModelsProviderCard } from './models-provider-card'
import { ipcClient } from '@renderer/lib/ipc-client'
import { ModelEntryEditor, ModelNumberBaselineContext, type LocalModelEntry } from './model-entry-editor'
import type { PiModelsConfigPayload } from '@shared/ipc-contract'

vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>()
  return {
    ...actual,
    useTranslation: () => ({ t: (k: string, opts?: Record<string, unknown>) => (opts?.name ? `${k}:${opts.name}` : k) }),
  }
})

vi.mock('@renderer/lib/ipc-client', () => ({
  ipcClient: { invoke: vi.fn().mockResolvedValue(null) },
}))

const SNAP = compactModelsDevResponse({
  anthropic: {
    id: 'anthropic',
    name: 'Anthropic',
    api: 'https://api.anthropic.com',
    models: {
      'claude-sonnet-4-5': {
        id: 'claude-sonnet-4-5',
        name: 'Claude Sonnet 4.5',
        release_date: '2025-09-29',
        reasoning: true,
        reasoning_options: [{ type: 'effort', values: ['low', 'medium', 'high'] }],
        modalities: { input: ['text', 'image'], output: ['text'] },
        limit: { context: 200000, output: 64000 },
        cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 },
      },
    },
  },
})

describe('Model autocomplete & two-tier entry editor', () => {
  beforeEach(() => {
    useUpstreamModelCatalogStore.setState({
      snapshot: SNAP,
      loading: false,
      error: null,
      attempted: true,
    })
  })

  afterEach(() => {
    cleanup()
  })

  it('shows live models.dev suggestions with specs and fills missing specs on existing models', () => {
    const onAddModel = vi.fn()
    const onUpdateModel = vi.fn()
    const config: PiModelsConfigPayload = {
      providers: {
        relay: {
          name: 'My Relay',
          baseUrl: 'https://relay.example/v1',
          api: 'anthropic-messages',
          models: [{ id: 'claude-sonnet-4-5' }],
        },
      },
    }

    render(
      <ModelsProviderCard
        pid="relay"
        cardIndex={0}
        config={config}
        open
        onToggleOpen={vi.fn()}
        fetching={false}
        remoteIds={['proxy/claude-sonnet-4-5']}
        apiKeyVisible={false}
        onToggleApiKeyVisible={vi.fn()}
        expandedLocalModel={{}}
        onToggleLocalModel={vi.fn()}
        onApplyPreset={vi.fn()}
        onUpdateProvider={vi.fn()}
        onFetchRemote={vi.fn()}
        onManualAdd={vi.fn()}
        onRemoveProvider={vi.fn()}
        onAddModel={onAddModel}
        onAddAllNew={vi.fn()}
        onUpdateModel={onUpdateModel}
        onRemoveModel={vi.fn()}
      />,
    )

    // Autocomplete search shows enriched remote suggestion and clicking adds it
    const input = screen.getByTestId('model-autocomplete-input-relay')
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'sonnet' } })
    const list = screen.getByTestId('model-autocomplete-list-relay')
    expect(list).toHaveTextContent('proxy/claude-sonnet-4-5')
    expect(list).toHaveTextContent('200K')

    fireEvent.click(within(list).getByText('proxy/claude-sonnet-4-5'))
    expect(onAddModel).toHaveBeenCalledWith('proxy/claude-sonnet-4-5')

    // One-click fill missing specs populates context/output/pricing for bare existing entry
    fireEvent.click(screen.getByTestId('fill-missing-specs-relay'))
    expect(onUpdateModel).toHaveBeenCalledWith(
      'claude-sonnet-4-5',
      expect.objectContaining({
        name: 'Claude Sonnet 4.5',
        contextWindow: 200000,
        maxTokens: 64000,
        reasoning: true,
        cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
      }),
    )
  })

  it('does not auto-fetch the upstream catalog when a provider card opens or its search input is focused', () => {
    useUpstreamModelCatalogStore.setState({ snapshot: null, loading: false, error: null, attempted: false })
    vi.mocked(ipcClient.invoke).mockClear()
    render(
      <ModelsProviderCard
        pid="relay"
        cardIndex={0}
        config={{ providers: { relay: { baseUrl: 'https://relay.example/v1', models: [] } } }}
        open
        onToggleOpen={vi.fn()}
        fetching={false}
        remoteIds={[]}
        apiKeyVisible={false}
        onToggleApiKeyVisible={vi.fn()}
        expandedLocalModel={{}}
        onToggleLocalModel={vi.fn()}
        onApplyPreset={vi.fn()}
        onUpdateProvider={vi.fn()}
        onFetchRemote={vi.fn()}
        onManualAdd={vi.fn()}
        onRemoveProvider={vi.fn()}
        onAddModel={vi.fn()}
        onAddAllNew={vi.fn()}
        onUpdateModel={vi.fn()}
        onRemoveModel={vi.fn()}
      />,
    )
    const input = screen.getByTestId('model-autocomplete-input-relay')
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'sonnet' } })
    expect(ipcClient.invoke).not.toHaveBeenCalledWith('pi.models.catalog', expect.anything())
  })

  function renderNumberEditor() {
    let draft: LocalModelEntry = { id: 'test', contextWindow: 128000, maxTokens: 42 }
    function Editor() {
      const [model, setModel] = useState(draft)
      return (
        <ModelEntryEditor
          model={model}
          expanded
          onToggleExpand={vi.fn()}
          onRemove={vi.fn()}
          onChange={(patch) => {
            draft = { ...draft, ...patch }
            setModel(draft)
          }}
        />
      )
    }
    render(<Editor />)
    return () => draft
  }

  it.each([
    ['{Home}-', '-64'],
    ['{ArrowLeft}-', '6-4'],
  ])('retracts the live token limit before save when inserting %s', async (keys, invalid) => {
    const user = userEvent.setup()
    const draft = renderNumberEditor()
    const input = screen.getByLabelText<HTMLInputElement>('maxTokens')
    await user.click(input)
    input.select()
    await user.keyboard('64')
    expect(draft().maxTokens).toBe(64)
    await user.keyboard(keys)
    expect(input).toHaveValue(invalid)
    expect(draft().maxTokens).toBe(42)
    await user.tab()
    expect(input).toHaveValue('42')
    expect(draft().maxTokens).toBe(42)
  })

  it('uses the first change as the edit start without a focus event', () => {
    const draft = renderNumberEditor()
    const input = screen.getByLabelText('maxTokens')
    fireEvent.change(input, { target: { value: '64' } })
    fireEvent.change(input, { target: { value: '-64' } })
    expect(draft().maxTokens).toBe(42)
  })

  it('rebases a focused field on save readback and external value changes', () => {
    let baseline = {}
    let model: LocalModelEntry = { id: 'test', maxTokens: 42 }
    const editor = () => (
      <ModelNumberBaselineContext.Provider value={baseline}>
        <ModelEntryEditor
          model={model}
          expanded
          onToggleExpand={vi.fn()}
          onRemove={vi.fn()}
          onChange={(patch) => {
            model = { ...model, ...patch }
            view.rerender(editor())
          }}
        />
      </ModelNumberBaselineContext.Provider>
    )
    const view = render(editor())
    const input = screen.getByLabelText('maxTokens')
    input.focus()
    const change = (value: string) => fireEvent.change(input, { target: { value } })
    change('64')
    expect(model.maxTokens).toBe(64)
    baseline = {}
    view.rerender(editor())
    change('65')
    change('65e')
    expect(model.maxTokens).toBe(64)
    model = { ...model, maxTokens: 80 }
    view.rerender(editor())
    expect(input).toHaveFocus()
    expect(input).toHaveValue('80')
    change('90')
    change('-90')
    expect(model.maxTokens).toBe(80)
  })

  it('rolls back an invalid suffix before save or blur, without undoing other fields', () => {
    const draft = renderNumberEditor()
    const input = screen.getByLabelText('contextWindow')
    input.focus()
    fireEvent.change(input, { target: { value: '1' } })
    expect(draft().contextWindow).toBe(1)
    fireEvent.change(screen.getByLabelText('maxTokens'), { target: { value: '' } })
    fireEvent.change(input, { target: { value: '1e' } })
    expect(input).toHaveValue('1e')
    expect(draft().contextWindow).toBe(128000)
    expect(draft().maxTokens).toBeUndefined()
    fireEvent.blur(input)
    expect(input).toHaveValue('128000')
    expect(draft().contextWindow).toBe(128000)
  })

  it('continues partial prices and drops auto-filled zero prices on invalid first entry', () => {
    const draft = renderNumberEditor()
    fireEvent.click(screen.getByTestId('model-advanced-toggle-test'))
    const input = screen.getByLabelText('cost.input')
    for (const value of ['0', '0.', '0.25', '0.25e']) {
      fireEvent.change(input, { target: { value } })
      expect(input).toHaveValue(value)
      if (value === '0.') expect(draft().cost).toBeUndefined()
      if (value === '0.25') expect(draft().cost?.input).toBe(0.25)
    }
    expect(draft().cost).toBeUndefined()
    fireEvent.change(input, { target: { value: '0.25e2' } })
    expect(draft().cost?.input).toBe(25)
    fireEvent.change(input, { target: { value: '0.25e' } })
    expect(draft().cost).toBeUndefined()
    fireEvent.change(input, { target: { value: '0.25e2' } })
    fireEvent.blur(input)
    expect(input).toHaveValue('25')
  })

  it('starts a new edit after blur and retracts a fractional token limit', () => {
    const draft = renderNumberEditor()
    const input = screen.getByLabelText('maxTokens')
    fireEvent.change(input, { target: { value: '64' } })
    fireEvent.blur(input)
    fireEvent.change(input, { target: { value: '6' } })
    fireEvent.change(input, { target: { value: '6.5' } })
    fireEvent.blur(input)
    expect(input).toHaveValue('64')
    expect(draft().maxTokens).toBe(64)
  })

  it('drops partial input when switching to a different model with the same limits', () => {
    const editor = (id: string) => <ModelEntryEditor model={{ id, maxTokens: 42 }} expanded
      onToggleExpand={vi.fn()} onChange={vi.fn()} onRemove={vi.fn()} />
    const view = render(editor('one'))
    fireEvent.change(screen.getByLabelText('maxTokens'), { target: { value: '-' } })
    expect(screen.getByLabelText('maxTokens')).toHaveValue('-')
    view.rerender(editor('two'))
    expect(screen.getByLabelText('maxTokens')).toHaveValue('42')
  })

  it('tests connectivity from the expanded model editor and shows latency/status', async () => {
    vi.mocked(ipcClient.invoke).mockResolvedValueOnce({
      ok: true,
      latencyMs: 123,
      status: 200,
      responseText: 'OK',
    })
    render(
      <ModelEntryEditor
        providerKey="relay"
        model={{ id: 'claude-sonnet-4-5' }}
        expanded
        onToggleExpand={vi.fn()}
        onChange={vi.fn()}
        onRemove={vi.fn()}
      />,
    )

    fireEvent.click(screen.getByTestId('model-test-btn-claude-sonnet-4-5'))

    expect(await screen.findByText(/models\.testConnected/)).toBeInTheDocument()
    expect(screen.getByText(/123ms/)).toBeInTheDocument()
    expect(screen.getByText(/HTTP 200/)).toBeInTheDocument()
    expect(ipcClient.invoke).toHaveBeenCalledWith('pi.models.test', {
      providerKey: 'relay',
      modelId: 'claude-sonnet-4-5',
    })
  })

  it('keeps core fields concise while preserving all advanced settings inside collapsible drawer', () => {
    render(
      <ModelEntryEditor
        model={{
          id: 'claude-sonnet-4-5',
          name: 'Claude Sonnet 4.5',
          reasoning: true,
          contextWindow: 200000,
          maxTokens: 64000,
          input: ['text', 'image'],
          cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
        }}
        expanded
        matchedSpec={SNAP.models[0]}
        onToggleExpand={vi.fn()}
        onChange={vi.fn()}
        onApplySpec={vi.fn()}
        onRemove={vi.fn()}
      />,
    )

    // Core fields visible right away
    expect(screen.getByLabelText('contextWindow')).toBeInTheDocument()
    expect(screen.getByLabelText('maxTokens')).toBeInTheDocument()

    // Advanced fields folded by default
    expect(screen.queryByLabelText('cost.input')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('samplingParams.temperature')).not.toBeInTheDocument()

    // Expanding advanced drawer reveals pricing, cache, thinking map, sampling & compat untouched
    fireEvent.click(screen.getByTestId('model-advanced-toggle-claude-sonnet-4-5'))
    expect(screen.getByLabelText('cost.input')).toBeInTheDocument()
    expect(screen.getByLabelText('promptCache.short')).toBeInTheDocument()
    expect(screen.getByLabelText('samplingParams.temperature')).toBeInTheDocument()
    expect(screen.getByLabelText('compat.supportsDeveloperRole')).toBeInTheDocument()
  })
})
