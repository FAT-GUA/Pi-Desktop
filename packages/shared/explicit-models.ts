/**
 * Explicit model allowlist helpers shared by Main and Worker.
 * `models.json` is the single source of truth for which models a provider exposes;
 * SDK catalog models are only used to enrich specs for these explicitly added IDs.
 */
export type ExplicitModelsConfigLike = {
  providers?: Record<string, { models?: Array<{ id?: unknown }> } | undefined>
}

export function explicitModelIdsByProvider(config: ExplicitModelsConfigLike | null | undefined): Map<string, string[]> {
  const out = new Map<string, string[]>()
  const providers = config?.providers
  if (!providers || typeof providers !== 'object' || Array.isArray(providers)) return out
  for (const [provider, entry] of Object.entries(providers)) {
    const ids: string[] = []
    const seen = new Set<string>()
    for (const model of Array.isArray(entry?.models) ? entry.models : []) {
      if (!model || typeof model.id !== 'string' || !model.id || seen.has(model.id)) continue
      seen.add(model.id)
      ids.push(model.id)
    }
    out.set(provider, ids)
  }
  return out
}

export function explicitModelAllowlist(config: ExplicitModelsConfigLike | null | undefined): Record<string, string[]> {
  return Object.fromEntries(explicitModelIdsByProvider(config))
}
