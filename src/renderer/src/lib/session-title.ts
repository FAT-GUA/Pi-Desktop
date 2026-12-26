/** Human-readable session title helpers shared by sidebar drawers and backfills. */

export function sessionFileStem(sessionFile: string | null | undefined): string {
  if (!sessionFile) return ''
  return (
    sessionFile
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .pop()
      ?.replace(/\.jsonl$/i, '') ?? ''
  )
}

/**
 * True when a stored title is missing or is really a session id / file name fallback
 * (the legacy pinned metadata bug).
 */
export function isPlaceholderSessionTitle(
  title: string | null | undefined,
  sessionId?: string | null,
  sessionFile?: string | null,
): boolean {
  const value = title?.trim() ?? ''
  if (!value) return true
  const stem = sessionFileStem(sessionFile)
  if (/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value)) return true
  if (stem && (value === stem || value === `${stem}.jsonl` || value === sessionFile)) return true
  const id = sessionId?.trim() ?? ''
  if (id && (value === id || value === id.slice(0, 8))) return true
  // Legacy snapshots can lack the ID but carry a timestamp_UUID.jsonl path.
  const fileId = stem.match(/(?:^|_)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i)?.[1]
  return !!fileId && (value === fileId || value === fileId.slice(0, 8))
}

// A list/prepare can confirm a numeric or hash-like name that happens to
// match the stem. An actual ID prefix still needs independent evidence
// (an explicit display name or message), not a legacy snapshot.
export function pickSessionTitle(
  [listTitle, ...content]: Array<string | null | undefined>,
  options: {
    sessionId?: string | null
    sessionFile?: string | null
    fallback: string
  },
): string {
  const title = listTitle?.trim()
  if (title && !isPlaceholderSessionTitle(title, options.sessionId, options.sessionFile)) return title
  if (title && title === sessionFileStem(options.sessionFile) && /^(?:\d+|[a-f\d]{8,})$/i.test(title)
    && !isPlaceholderSessionTitle(title, options.sessionId)) return title
  return content.find((value) => value?.trim())?.trim() || options.fallback
}
