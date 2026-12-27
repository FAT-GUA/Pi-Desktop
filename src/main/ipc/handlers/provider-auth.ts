import { app } from 'electron'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { errorMessage } from '@shared/error-message'
import { workerManager } from '../../worker-manager'
import { resolveActiveAgentDir } from '../../agent-dir'
import { resolveActiveSdk } from '../../sdk-loader'
import { isWslRuntimeActive } from '../../wsl/runtime-config'
import { getActiveSdkModule } from '../sdk-session'
import {
  cancelLogin,
  createAuthRuntime,
  listProviderAuth,
  nextLoginStep,
  respondLogin,
  startLogin,
} from '../../provider-auth-flow'
import { registerHandler, registerHandlerWithSchema } from '../registry'
import { queryProviderUsage } from '../../provider-usage'
import {
  providerAuthLoginSchema,
  providerAuthLogoutSchema,
  providerAuthRespondSchema,
  providerAuthStepSchema,
} from '../schemas'

async function runtime() {
  // Under WSL the credentials live in the distro; Main would write the Windows auth.json.
  if (isWslRuntimeActive()) throw new Error('WSL_UNSUPPORTED')
  const userDataDir = app.getPath('userData')
  const sdk = await getActiveSdkModule(userDataDir)
  let sdkEntryPath: string | null = null
  try {
    const active = resolveActiveSdk(userDataDir)
    if (active.kind !== 'builtin' && active.entryPath) sdkEntryPath = active.entryPath
  } catch {
    /* Prefer the app-bundled pi-ai when the active SDK entry cannot be resolved. */
  }
  return createAuthRuntime(sdk, resolveActiveAgentDir(), sdkEntryPath)
}

/** Live workers keep their own model runtime: reload it so new credentials apply right away. */
function refreshWorkers(): void {
  if (workerManager.isRunning) void workerManager.broadcast('reloadModels').catch(() => undefined)
}

export function registerProviderAuthHandlers(): void {
  registerHandler('ipc:auth.snapshot', async () => {
    const authPath = join(resolveActiveAgentDir(), 'auth.json')
    try {
      const raw = await readFile(authPath, 'utf8')
      return { ok: true, exists: true, raw }
    } catch (e: unknown) {
      if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return { ok: true, exists: false, raw: '' }
      return { ok: false, error: errorMessage(e), raw: '' }
    }
  })
  registerHandler('ipc:auth.restoreSnapshot', async (req: { raw?: string }) => {
    const authPath = join(resolveActiveAgentDir(), 'auth.json')
    const raw = typeof req?.raw === 'string' ? req.raw : ''
    try {
      if (!raw.trim()) {
        await rm(authPath, { force: true })
      } else {
        await mkdir(dirname(authPath), { recursive: true })
        await writeFile(authPath, raw, { mode: 0o600 })
      }
      refreshWorkers()
      return { ok: true }
    } catch (e: unknown) {
      return { ok: false, error: errorMessage(e) }
    }
  })
  registerHandler('ipc:providerUsage.query', async (req: { providerId: string }) => queryProviderUsage(String(req?.providerId || '')))
  registerHandler('ipc:auth.providers', async () => {
    try {
      return { ok: true, providers: listProviderAuth(await runtime()) }
    } catch (e: unknown) {
      return { ok: false, error: errorMessage(e), providers: [] }
    }
  })

  registerHandlerWithSchema('ipc:auth.login', providerAuthLoginSchema, async (req) => {
    try {
      const loginId = startLogin(await runtime(), req.providerId, req.type, refreshWorkers)
      return { ok: true, loginId }
    } catch (e: unknown) {
      return { ok: false, error: errorMessage(e) }
    }
  })

  registerHandlerWithSchema('ipc:auth.next', providerAuthStepSchema, async (req) => ({
    ok: true,
    step: await nextLoginStep(req.loginId),
  }))

  registerHandlerWithSchema('ipc:auth.respond', providerAuthRespondSchema, async (req) => ({
    ok: respondLogin(req.loginId, req.promptId, req.value),
  }))

  registerHandlerWithSchema('ipc:auth.cancel', providerAuthStepSchema, async (req) => {
    cancelLogin(req.loginId)
    return { ok: true }
  })

  registerHandlerWithSchema('ipc:auth.logout', providerAuthLogoutSchema, async (req) => {
    try {
      await (await runtime()).logout(req.providerId)
      refreshWorkers()
      return { ok: true }
    } catch (e: unknown) {
      return { ok: false, error: errorMessage(e) }
    }
  })
}
