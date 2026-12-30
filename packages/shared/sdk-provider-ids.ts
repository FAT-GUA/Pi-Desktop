/**
 * Provider IDs shipped by the active Pi SDK (or registered by the app as bundled SDK
 * providers such as DeepSeek OAuth / Google AI Plan). They always belong to the unified
 * SDK provider area and merge their built-in model directory with local models.json entries.
 */
export const KNOWN_SDK_BUILTIN_PROVIDER_IDS = new Set([
  'amazon-bedrock',
  'ant-ling',
  'anthropic',
  'azure',
  'baseten',
  'cerebras',
  'cloudflare-ai-gateway',
  'cloudflare-workers-ai',
  'deepseek',
  'deepseek-oauth',
  'fireworks',
  'github-copilot',
  'google',
  'google-ai-plan',
  'google-ai-ultra',
  'google-vertex',
  'groq',
  'huggingface',
  'kimi-coding',
  'meta',
  'minimax',
  'minimax-cn',
  'mistral',
  'moonshotai',
  'moonshotai-cn',
  'nvidia',
  'openai',
  'openai-codex',
  'opencode',
  'opencode-go',
  'openrouter',
  'qwen-token-plan',
  'qwen-token-plan-cn',
  'qwen-token-plan-individual',
  'qwen-token-plan-individual-cn',
  'radius',
  'together',
  'typesafe',
  'vercel-ai-gateway',
  'xai',
  'xiaomi',
  'xiaomi-token-plan-ams',
  'xiaomi-token-plan-cn',
  'xiaomi-token-plan-sgp',
  'zai',
  'zai-coding-cn',
])

/**
 * API-key vendor presets managed through models.json because the SDK ships no native
 * provider for them (Ollama). The UI still presents them in the SDK provider area.
 */
export const SDK_AREA_PRESET_PROVIDER_IDS = new Set(['ollama'])

export function isBuiltInSdkProviderId(
  providerId: string,
  runtimeSdkProviderIds?: Iterable<string>,
): boolean {
  const normalized = providerId.trim().toLowerCase()
  if (!normalized) return false
  if (KNOWN_SDK_BUILTIN_PROVIDER_IDS.has(normalized)) return true
  if (runtimeSdkProviderIds) {
    for (const id of runtimeSdkProviderIds) {
      if (id.toLowerCase() === normalized) return true
    }
  }
  return false
}

/** Whether the provider belongs to the SDK built-in area (including bundled API-key presets). */
export function isSdkManagedProviderId(
  providerId: string,
  runtimeSdkProviderIds?: Iterable<string>,
): boolean {
  if (isBuiltInSdkProviderId(providerId, runtimeSdkProviderIds)) return true
  return SDK_AREA_PRESET_PROVIDER_IDS.has(providerId.trim().toLowerCase())
}
