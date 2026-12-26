import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { Seg } from './settings-page-shared'

describe('Seg', () => {
  it('skips disabled options on Tab, activates with Space, and respects group disabling', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    const options = [
      { id: 'auto', label: 'Auto' },
      { id: 'project', label: 'Project', disabled: true, title: 'No project' },
      { id: 'global', label: 'Global', disabled: false },
    ]
    const view = render(<Seg label="Scope" value="auto" options={options} onChange={onChange} />)
    expect(screen.getByRole('group', { name: 'Scope' })).toHaveClass('settings-seg')
    const project = screen.getByRole('button', { name: 'Project' })
    expect(project).toBeDisabled()
    expect(project).toHaveAttribute('title', 'No project')
    await user.click(project)
    expect(onChange).not.toHaveBeenCalled()
    await user.tab()
    expect(screen.getByRole('button', { name: 'Auto', pressed: true })).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('button', { name: 'Global', pressed: false })).toHaveFocus()
    await user.keyboard(' ')
    expect(onChange).toHaveBeenCalledExactlyOnceWith('global')

    view.rerender(<Seg disabled label="Scope" value="global" options={options} onChange={onChange} />)
    expect(screen.getByRole('button', { name: 'Global', pressed: true })).toBeDisabled()
    for (const button of screen.getAllByRole('button')) expect(button).toBeDisabled()
  })
})
