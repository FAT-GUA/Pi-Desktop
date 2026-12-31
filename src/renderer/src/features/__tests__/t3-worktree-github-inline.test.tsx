// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createSidebarShiftGuard } from '@renderer/lib/sidebar-shift-guard'
import { useExtensionUIStore } from '@renderer/stores/extension-ui-store'
import { useUIStore } from '@renderer/stores/ui-store'
import { ComposerInlineQuestionnaire } from '../extension-ui/composer-inline-questionnaire'

const invokeMock = vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({}))
vi.mock('@renderer/lib/ipc-client', () => ({
  ipcClient: { invoke: (...args: unknown[]) => invokeMock(...args) },
  onGitWorkspaceChanged: () => () => {},
}))

vi.mock('@renderer/lib/activate-workspace', () => ({
  activateWorkspace: vi.fn(async () => {}),
}))

vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>()
  return {
    ...actual,
    useTranslation: () => ({
      t: (k: string) => k,
    }),
  }
})

afterEach(() => {
  cleanup()
  invokeMock.mockReset()
  useExtensionUIStore.getState().clearAllDialogs()
  useExtensionUIStore.getState().setInlineHostMounted(false)
  useUIStore.setState({ currentWorkspace: null, historySessionFile: null, composerPrefill: null })
})

describe('Phase 1: Sidebar shift guard', () => {
  it('drops pointer presses on sidebar rows that shifted non-interactively within 500ms', () => {
    const container = document.createElement('div')
    const row = document.createElement('button')
    row.className = 'sidebar-session-row'
    let top = 40
    row.getBoundingClientRect = () => ({ top, bottom: top + 32, left: 0, right: 200, width: 200, height: 32, x: 0, y: top, toJSON: () => ({}) })
    container.appendChild(row)
    document.body.appendChild(container)

    const guard = createSidebarShiftGuard(container)
    // Simulate a background session arrival pushing this row down by 32px with no user input
    top = 72
    guard.update()

    const pd = new MouseEvent('pointerdown', { bubbles: true, cancelable: true })
    row.dispatchEvent(pd)
    expect(pd.defaultPrevented).toBe(true)

    guard.dispose()
    container.remove()
  })
})

describe('Phase 3: ComposerInlineQuestionnaire', () => {
  it('renders inline above composer, collapses/expands, and submits single-select answer', async () => {
    useExtensionUIStore.getState().enqueuePending({
      id: 'ask-inline-1',
      method: 'ask_user_question',
      questions: [
        {
          header: 'Scope',
          question: 'Which phase should we run?',
          options: [
            { label: 'All phases', description: 'Phase 1 + 2 + 3' },
            { label: 'Phase 1 only' },
          ],
        },
      ],
    })

    render(<ComposerInlineQuestionnaire />)
    expect(useExtensionUIStore.getState().inlineHostMounted).toBe(true)
    expect(screen.getByText('Which phase should we run?')).toBeInTheDocument()

    // Collapse to compact single line
    fireEvent.click(screen.getByText('common:github.inlineQuestionCollapse'))
    expect(screen.queryByText('All phases')).not.toBeInTheDocument()

    // Expand back and pick option
    fireEvent.click(screen.getByText('common:github.inlineQuestionExpand'))
    fireEvent.click(await screen.findByText('All phases'))

    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith(
        'extension.respondUI',
        expect.objectContaining({
          id: 'ask-inline-1',
          result: expect.objectContaining({ cancelled: false }),
        }),
      )
    })
  })
})
