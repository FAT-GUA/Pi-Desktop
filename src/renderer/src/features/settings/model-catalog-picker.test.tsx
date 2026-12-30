import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ModelCatalogPicker } from './model-catalog-picker'

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key}(${Object.values(values).join(',')})` : key,
  }),
}))

describe('ModelCatalogPicker', () => {
  it('windows large remote model lists and reveals the next page on demand', () => {
    const ids = Array.from({ length: 205 }, (_, i) => `model-${String(i).padStart(3, '0')}`)
    const { container } = render(
      <ModelCatalogPicker ids={ids} localIds={new Set()} onAdd={vi.fn()} />,
    )
    expect(container.querySelectorAll('ul > li')).toHaveLength(80)
    expect(screen.getByText('205/205')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'models.showMore(125)' }))
    expect(container.querySelectorAll('ul > li')).toHaveLength(160)

    fireEvent.click(screen.getByRole('button', { name: 'models.showMore(45)' }))
    expect(container.querySelectorAll('ul > li')).toHaveLength(205)
    expect(screen.queryByRole('button', { name: /models\.showMore/ })).toBeNull()
  })
})
