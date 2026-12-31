import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { PiModelDefinition, PiModelsConfig, PiProviderConfig } from './pi-models-json'

/**
 * Runs in the preview utility process (never on the main thread) so a slow provider
 * cannot stall the UI. One small chat completion through the SDK's own ModelRuntime
 * checks the exact path a real turn takes: baseUrl, api override, headers, auth.
 */
export type ModelConnectivityRequest = {
  providerKey: string
  provider: PiProviderConfig
  model: PiModelDefinition
  /** Absolute agent dir so built-in auth.json/env credentials still resolve. */
  agentDir: string
  timeoutMs?: number
}

export type ModelConnectivityResult = {
  ok: boolean
  latencyMs?: number
  status?: number
  responseText?: string
  error?: string
}

type SdkRuntimeLike = {
  getError?: () => string | undefined
  getModel?: (providerId: string, modelId: string) => unknown
  getProviderAuthStatus?: (providerId: string) => { configured?: boolean } | undefined
  completeSimple?: (
    model: unknown,
    context: { messages: Array<{ role: 'user'; content: string; timestamp: number }> },
    options: Record<string, unknown>,
  ) => Promise<{
    stopReason?: string
    errorMessage?: string
    content?: Array<{ type?: string; text?: string }>
  }>
}

type SdkLike = {
  ModelRuntime?: {
    create: (options: Record<string, unknown>) => Promise<SdkRuntimeLike>
  }
}

const DEFAULT_TIMEOUT_MS = 20_000

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function redact(message: string, provider: PiProviderConfig): string {
  let out = message
  const key = provider.apiKey
  if (key && !key.startsWith('$') && !key.startsWith('!')) out = out.replaceAll(key, '[REDACTED]')
  return out
}

export async function testModelConnectivity(
  sdkModule: unknown,
  req: ModelConnectivityRequest,
): Promise<ModelConnectivityResult> {
  const sdk = sdkModule as SdkLike
  const providerKey = req.providerKey.trim()
  const modelId = req.model?.id?.trim()
  if (!providerKey) return { ok: false, error: 'providerKey is required' }
  if (!modelId) return { ok: false, error: 'Model ID is required' }
  if (!sdk.ModelRuntime?.create) return { ok: false, error: 'SDK_UNSUPPORTED' }

  const timeoutMs = Math.max(1_000, Math.min(req.timeoutMs ?? DEFAULT_TIMEOUT_MS, 60_000))
  const dir = mkdtempSync(join(tmpdir(), 'pi-model-test-'))
  const modelsPath = join(dir, 'models.json')
  const authPath = req.agentDir && existsSync(join(req.agentDir, 'auth.json'))
    ? join(req.agentDir, 'auth.json')
    : join(dir, 'auth.json')
  try {
    const config: PiModelsConfig = {
      providers: {
        [providerKey]: {
          ...req.provider,
          models: [{ ...req.model, id: modelId }],
        },
      },
    }
    writeFileSync(modelsPath, JSON.stringify(config, null, 2), 'utf8')

    const runtime = await sdk.ModelRuntime.create({
      authPath,
      modelsPath,
      allowModelNetwork: false,
      refreshOnCreate: false,
    })
    const loadError = runtime.getError?.()
    if (loadError) return { ok: false, error: String(loadError) }

    const model = runtime.getModel?.(providerKey, modelId)
    if (!model) return { ok: false, error: `Model not found: ${providerKey}/${modelId}` }

    const auth = runtime.getProviderAuthStatus?.(providerKey)
    if (auth && auth.configured === false) {
      return { ok: false, error: `No API key found for "${providerKey}"` }
    }
    if (!runtime.completeSimple) return { ok: false, error: 'SDK_UNSUPPORTED' }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    const startedAt = Date.now()
    let status: number | undefined
    try {
      const message = await runtime.completeSimple(
        model,
        { messages: [{ role: 'user', content: 'Reply with OK only.', timestamp: Date.now() }] },
        {
          maxTokens: 16,
          timeoutMs,
          maxRetries: 0,
          cacheRetention: 'none',
          signal: controller.signal,
          onResponse: (response: { status?: number }) => {
            if (typeof response?.status === 'number') status = response.status
          },
        },
      )
      const latencyMs = Date.now() - startedAt
      const failed = message?.stopReason === 'error' || message?.stopReason === 'aborted'
      if (failed || controller.signal.aborted) {
        return {
          ok: false,
          latencyMs,
          ...(status !== undefined ? { status } : {}),
          error: redact(
            message?.errorMessage || (controller.signal.aborted ? 'Test timed out' : 'Model returned an error'),
            req.provider,
          ),
        }
      }
      const text = Array.isArray(message?.content)
        ? message.content
            .filter((block) => block?.type === 'text' && typeof block.text === 'string')
            .map((block) => block.text as string)
            .join('')
            .slice(0, 200)
        : ''
      return {
        ok: true,
        latencyMs,
        ...(status !== undefined ? { status } : {}),
        ...(text ? { responseText: text } : {}),
      }
    } finally {
      clearTimeout(timer)
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, error: redact(message, req.provider) }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export function buildModelConnectivityProbe(
  config: PiModelsConfig,
  providerKey: string,
  modelId: string,
): { provider: PiProviderConfig; model: PiModelDefinition } | { error: string } {
  const provider = config.providers?.[providerKey]
  if (!asRecord(provider)) return { error: `Provider not found: ${providerKey}` }
  const model = (provider.models || []).find((entry) => entry?.id === modelId)
  if (!model) return { error: `Model not found: ${providerKey}/${modelId}` }
  return { provider, model }
}
