type Credentials = Record<string, Record<string, unknown>>
export type ModelAuthSnapshot = { raw: string; entries: Credentials; signature: string }

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted((value as Record<string, unknown>)[key])]))
}

export function parseModelAuthSnapshot(response: { ok?: boolean; exists?: boolean; raw?: string }): ModelAuthSnapshot {
  if (response?.ok !== true || typeof response.raw !== 'string') throw new Error('AUTH_READ_FAILED')
  const { raw } = response
  // Only a confirmed missing file is an empty store. Never propagate JSON.parse's input excerpt.
  if (response.exists === false && raw === '') return { raw, entries: {}, signature: '' }
  try {
    const entries = JSON.parse(raw)
    if (entries && typeof entries === 'object' && !Array.isArray(entries)
      && Object.values(entries).every((v) => v && typeof v === 'object' && !Array.isArray(v))) {
      return { raw, entries, signature: JSON.stringify(sorted(entries)) }
    }
  } catch { /* Report an opaque error below. */ }
  throw new Error('INVALID_AUTH_SNAPSHOT')
}

export function withApiKeys(snapshot: ModelAuthSnapshot, changes: Record<string, string>): ModelAuthSnapshot {
  const entries = { ...snapshot.entries }
  for (const [pid, value] of Object.entries(changes)) {
    const key = value.trim()
    if (!key) delete entries[pid]
    else entries[pid] = { ...entries[pid], type: 'api_key', key }
  }
  return { raw: JSON.stringify(entries, null, 2), entries, signature: JSON.stringify(sorted(entries)) }
}
