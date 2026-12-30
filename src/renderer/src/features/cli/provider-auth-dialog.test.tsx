import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ProviderAuthDialog } from './provider-auth-dialog'

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
  notifyProviderAuthChanged: vi.fn(),
}))
const translate = (key: string) => key

vi.mock('@renderer/lib/ipc-client', () => ({
  ipcClient: { invoke: (method: string, request?: unknown) => mocks.invoke(method, request) },
}))
vi.mock('sonner', () => ({ toast: mocks.toast }))
vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>()
  return { ...actual, useTranslation: () => ({ t: translate }) }
})
vi.mock('./cli-actions', () => ({ notifyProviderAuthChanged: mocks.notifyProviderAuthChanged }))

const PROVIDER = {
  id: 'demo',
  name: 'Demo',
  apiKey: null,
  oauth: 'OAuth',
  configured: false,
  source: null,
}

function mockInvoke(handlers: Record<string, (request?: unknown) => unknown>) {
  mocks.invoke.mockImplementation(async (method: string, request?: unknown) => {
    const handler = handlers[method]
    if (handler) return handler(request)
    if (method === 'auth.providers') return { ok: true, providers: [PROVIDER] }
    if (method === 'auth.login') return { ok: true, loginId: 'login-1' }
    if (method === 'auth.next') return { ok: true, step: { kind: 'done', ok: true } }
    return { ok: true }
  })
}

function nextCalls() {
  return mocks.invoke.mock.calls.filter(([method]) => method === 'auth.next')
}

beforeEach(() => {
  mocks.invoke.mockReset()
  mocks.toast.success.mockClear()
  mocks.toast.error.mockClear()
  mocks.notifyProviderAuthChanged.mockClear()
  mockInvoke({})
})

afterEach(() => {
  cleanup()
})

describe('ProviderAuthDialog login pump', () => {
  it('retries a transient auth.next rejection and completes the login', async () => {
    let attempts = 0
    mockInvoke({
      'auth.next': () => {
        attempts++
        if (attempts === 1) throw new Error('IPC temporarily unavailable')
        return { ok: true, step: { kind: 'done', ok: true } }
      },
    })
    const onClose = vi.fn()
    render(<ProviderAuthDialog providerId="demo" authType="oauth" onClose={onClose} />)

    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith('composer:cli.auth.loggedIn'), {
      timeout: 1500,
    })
    expect(attempts).toBe(2)
    expect(mocks.invoke).not.toHaveBeenCalledWith('auth.cancel', expect.anything())
    expect(onClose).toHaveBeenCalled()
  })

  it('retries when auth.next returns no step and continues when a step arrives', async () => {
    let attempts = 0
    mockInvoke({
      'auth.next': () => {
        attempts++
        if (attempts === 1) return { ok: true }
        return { ok: true, step: { kind: 'done', ok: true } }
      },
    })
    render(<ProviderAuthDialog providerId="demo" authType="oauth" onClose={vi.fn()} />)

    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith('composer:cli.auth.loggedIn'), {
      timeout: 1500,
    })
    expect(attempts).toBe(2)
  })

  it('closes the flow, reports an error and releases the login after repeated auth.next rejections', async () => {
    mockInvoke({
      'auth.next': () => {
        throw new Error('IPC down')
      },
    })
    const onClose = vi.fn()
    render(<ProviderAuthDialog providerId="demo" authType="oauth" onClose={onClose} />)

    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledTimes(1), { timeout: 2000 })
    expect(nextCalls()).toHaveLength(3)
    expect(mocks.toast.error).toHaveBeenCalledWith('composer:cli.auth.loginFailed', {
      description: 'IPC down',
    })
    expect(mocks.invoke).toHaveBeenCalledWith('auth.cancel', { loginId: 'login-1' })
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByText('IPC down')).toBeInTheDocument()

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350))
    })
    expect(nextCalls()).toHaveLength(3)
  })

  it('treats an explicit auth.next failure response as terminal without retrying', async () => {
    mockInvoke({
      'auth.next': () => ({ ok: false, error: 'unknown login' }),
    })
    const onClose = vi.fn()
    render(<ProviderAuthDialog providerId="demo" authType="oauth" onClose={onClose} />)

    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith('composer:cli.auth.loginFailed', {
        description: 'unknown login',
      }),
    )
    expect(nextCalls()).toHaveLength(1)
    expect(mocks.invoke).toHaveBeenCalledWith('auth.cancel', { loginId: 'login-1' })
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByText('unknown login')).toBeInTheDocument()
  })

  it('notifies immediately after submitting an API key even while the catalog refresh is still pending', async () => {
    let nextCall = 0
    let resolveNext: (() => void) | undefined
    let responded = false
    mockInvoke({
      'auth.providers': () => ({
        ok: true,
        providers: [{ id: 'demo', name: 'Demo', apiKey: 'API key', oauth: null, configured: false, source: null }],
      }),
      'auth.next': () => {
        nextCall++
        if (nextCall === 1) {
          return {
            ok: true,
            step: {
              kind: 'prompt',
              promptId: 'prompt-1',
              prompt: { type: 'secret', message: 'API Key', placeholder: 'sk-...' },
            },
          }
        }
        return new Promise((resolve) => {
          const finish = () => resolve({ ok: true, step: { kind: 'done', ok: true } })
          if (responded) finish()
          else resolveNext = finish
        })
      },
      'auth.respond': () => {
        responded = true
        resolveNext?.()
        return { ok: true }
      },
      'model.refreshCatalog': () => new Promise(() => {}),
    })
    const onClose = vi.fn()
    render(<ProviderAuthDialog providerId="demo" authType="api_key" onClose={onClose} />)

    const input = await screen.findByPlaceholderText('sk-...')
    fireEvent.change(input, { target: { value: 'sk-fixture' } })
    fireEvent.click(screen.getByRole('button', { name: 'composer:cli.auth.submit' }))

    await waitFor(() =>
      expect(mocks.toast.success).toHaveBeenCalledWith('composer:cli.auth.loggedIn'),
    )
    expect(mocks.invoke).toHaveBeenCalledWith('auth.respond', {
      loginId: 'login-1',
      promptId: 'prompt-1',
      value: 'sk-fixture',
    })
    expect(mocks.notifyProviderAuthChanged).toHaveBeenCalledTimes(1)
    expect(mocks.invoke).toHaveBeenCalledWith('model.refreshCatalog', { provider: 'demo' })
    expect(onClose).toHaveBeenCalled()
  })

  it('keeps cancelled logins closing without an error toast', async () => {
    mockInvoke({
      'auth.next': () => ({ ok: true, step: { kind: 'done', ok: false, error: 'cancelled' } }),
    })
    const onClose = vi.fn()
    render(<ProviderAuthDialog providerId="demo" authType="oauth" onClose={onClose} />)

    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(mocks.toast.error).not.toHaveBeenCalled()
    expect(mocks.toast.success).not.toHaveBeenCalled()
    expect(mocks.invoke).not.toHaveBeenCalledWith('auth.cancel', expect.anything())
  })

  it('cancels the main-process login on unmount and ignores a late auth.next reply', async () => {
    let resolveNext: ((value: unknown) => void) | undefined
    mockInvoke({
      'auth.next': () =>
        new Promise((resolve) => {
          resolveNext = resolve
        }),
    })
    const onClose = vi.fn()
    const { unmount } = render(<ProviderAuthDialog providerId="demo" authType="oauth" onClose={onClose} />)

    await waitFor(() => expect(resolveNext).toBeTypeOf('function'))
    expect(mocks.invoke).toHaveBeenCalledWith('auth.next', { loginId: 'login-1' })

    unmount()
    expect(mocks.invoke).toHaveBeenCalledWith('auth.cancel', { loginId: 'login-1' })

    await act(async () => {
      resolveNext?.({ ok: true, step: { kind: 'done', ok: true } })
      await Promise.resolve()
    })
    expect(mocks.toast.success).not.toHaveBeenCalled()
    expect(mocks.toast.error).not.toHaveBeenCalled()
    expect(nextCalls()).toHaveLength(1)
    expect(onClose).not.toHaveBeenCalled()
  })
})
