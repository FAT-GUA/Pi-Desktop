import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { WorkspaceFilesPanel } from './workspace-files-panel'
import { useUIStore } from '@renderer/stores/ui-store'

vi.mock('./file-tree', () => ({ FileTree: () => <div data-testid="file-tree" /> }))
vi.mock('@renderer/lib/ipc-client', () => ({ ipcClient: { invoke: vi.fn().mockResolvedValue({ ok: true, entries: [] }) } }))
afterEach(cleanup)

it('renders the tree-only file panel without preview tabs or expansion controls', () => {
  useUIStore.setState({ currentWorkspace: '/fixture', activePanel: 'files' })
  render(<WorkspaceFilesPanel />)
  const search = screen.getByRole('searchbox')
  expect(search).toHaveClass('app-search-field')
  expect(search.parentElement).toHaveClass('app-search-box', 'files-search')
  expect(search.parentElement?.querySelector('.app-search-icon')).toBeTruthy()
  expect(screen.getByTestId('file-tree')).toBeInTheDocument()
  expect(screen.queryByRole('tab')).toBeNull()
  expect(screen.queryByTitle(/Expand preview|展开预览/)).toBeNull()
  expect(screen.queryByText(/在系统中打开|Open in system/)).toBeNull()
})
