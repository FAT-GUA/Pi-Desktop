import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ModelVisibilitySwitch } from './model-visibility-switch'

describe('ModelVisibilitySwitch', () => {
  it('toggles once per click, Space or Enter without expanding the provider or submitting', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    const expand = vi.fn()
    const submit = vi.fn()
    const card = (checked: boolean) => (
      <form onSubmit={submit}>
        <div role="button" tabIndex={0} onClick={expand} onKeyDown={expand}>
          <ModelVisibilitySwitch checked={checked} onChange={onChange} label="Enable provider" testId="provider-enabled-custom" />
        </div>
      </form>
    )
    const { rerender } = render(card(false))
    const toggle = screen.getByRole('switch', { name: 'Enable provider' })
    expect(toggle).toBe(screen.getByTestId('provider-enabled-custom'))
    expect(toggle).toHaveAttribute('title', 'Enable provider')
    expect(toggle).toHaveClass('w-[40px]', 'h-[22px]')
    expect(toggle).not.toBeChecked()

    await user.click(toggle)
    rerender(card(true))
    expect(toggle).toBeChecked()
    await user.keyboard(' ')
    rerender(card(false))
    await user.keyboard('{Enter}')
    expect(onChange.mock.calls).toEqual([[true], [false], [true]])
    expect(expand).not.toHaveBeenCalled()
    expect(submit).not.toHaveBeenCalled()
  })

  it('leaves the SDK provider details closed when toggled in its summary', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(
      <details>
        <summary>
          <ModelVisibilitySwitch checked onChange={onChange} label="Enable SDK provider" />
        </summary>
      </details>,
    )
    const toggle = screen.getByRole('switch')
    await user.click(toggle)
    expect(toggle.closest('details')).not.toHaveAttribute('open')
    await user.keyboard('{Enter}')
    expect(toggle.closest('details')).not.toHaveAttribute('open')
    await user.keyboard(' ')
    expect(toggle.closest('details')).not.toHaveAttribute('open')
    expect(onChange.mock.calls).toEqual([[false], [false], [false]])
  })

  it('does not toggle a disabled model', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<ModelVisibilitySwitch checked disabled onChange={onChange} label="Enable model" />)
    const toggle = screen.getByRole('switch', { name: 'Enable model' })
    expect(toggle).toBeDisabled()
    await user.click(toggle)
    expect(onChange).not.toHaveBeenCalled()
  })
})
