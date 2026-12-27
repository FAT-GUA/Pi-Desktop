import { act, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useUIStore } from '@renderer/stores/ui-store'
import { ReplyPlaceholder } from './reply-placeholder'

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key}(${Object.values(values).join(',')})` : key,
  }),
}))

describe('ReplyPlaceholder', () => {
  beforeEach(() => {
    useUIStore.setState({
      agentTurnBootstrapping: true,
      pendingTurnStage: 'starting',
      historySessionFile: null,
      retryingSessions: {},
    })
  })

  // The stage row sits on the same activity row as real thinking/tool rows, followed by the
  // original three skeleton bars marking where the reply will land.
  it('renders the activity row with the pixel wave and three skeleton bars', () => {
    const { container } = render(<ReplyPlaceholder startedAt={Date.now()} labelSeed="opt-asst-1" />)
    const placeholder = container.querySelector('.reply-placeholder')
    expect(placeholder).not.toBeNull()
    expect(placeholder?.querySelector('[data-pi-slot="timeline-thinking"]')).not.toBeNull()
    // Same height-carrying row element the real thinking and tool rows use.
    expect(placeholder?.querySelectorAll('.timeline-activity-row')).toHaveLength(1)
    expect(placeholder?.querySelector('.pixel-wave')).not.toBeNull()
    expect(placeholder?.querySelectorAll('.pixel-wave > i')).toHaveLength(9)
    const skeleton = placeholder?.querySelector('.reply-placeholder-skeleton')
    expect(skeleton).not.toBeNull()
    expect(skeleton?.querySelectorAll('span')).toHaveLength(3)
    expect(skeleton).toHaveAttribute('aria-hidden', 'true')
  })

  // A first message waits on session + worker creation before the model starts; say so.
  it('names the current wait stage instead of a generic thinking label', () => {
    render(<ReplyPlaceholder startedAt={Date.now()} labelSeed="opt-asst-1" />)
    expect(screen.getByText('timeline:pendingStage.starting')).toBeInTheDocument()

    act(() => useUIStore.getState().setPendingTurnStage('sending'))
    expect(screen.getByText('timeline:pendingStage.sending')).toBeInTheDocument()
  })

  it('falls back to the live thinking label once bootstrapping ends', () => {
    render(<ReplyPlaceholder startedAt={Date.now()} labelSeed="opt-asst-1" />)
    act(() => useUIStore.setState({ agentTurnBootstrapping: false }))
    expect(screen.queryByText(/pendingStage/)).not.toBeInTheDocument()
    expect(screen.getByText(/timeline:thinkingLive\./)).toBeInTheDocument()
  })

  it('shows the retry attempt while the model request is being retried', () => {
    useUIStore.setState({
      historySessionFile: '/tmp/proj/s.jsonl',
      retryingSessions: {
        '/tmp/proj/s.jsonl': {
          attempt: 2,
          maxAttempts: 5,
          errorMessage: 'Request timed out.',
          startedAt: Date.now(),
          delayMs: 1000,
        },
      },
    })
    render(<ReplyPlaceholder startedAt={Date.now()} labelSeed="opt-asst-1" />)
    expect(screen.getByText('timeline:pendingStage.retrying(2,5)')).toBeInTheDocument()
  })

  it('shows the wait time after two seconds', () => {
    vi.useFakeTimers()
    try {
      render(<ReplyPlaceholder startedAt={Date.now()} labelSeed="opt-asst-1" />)
      act(() => {
        vi.advanceTimersByTime(3200)
      })
      expect(screen.getByText('timeline:pendingStage.elapsed(timeline:pendingStage.starting,3)')).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })
})
