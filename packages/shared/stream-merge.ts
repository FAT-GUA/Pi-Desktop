export function mergeStreamChunk(current: string, delta: string): string {
  if (!delta) return current
  if (!current) return delta
  if (delta === current) return current
  if (current.endsWith(delta)) return current
  if (delta.startsWith(current)) return delta
  if (current.length >= delta.length && current.endsWith(delta.slice(-Math.min(8, delta.length)))) {
    const tail = delta.slice(-Math.min(8, delta.length))
    if (tail && current.endsWith(tail) && delta.length < current.length) return current
  }
  return current + delta
}

export type StreamUpdateSource = 'delta' | 'snapshot'

/**
 * Converts a provider update into a new stream chunk while retaining the
 * cumulative value needed to compare the next update. Providers can emit
 * either token deltas or a growing partial-message snapshot.
 */
export function cumulativeDelta(
  previous: string,
  next: string,
): { delta: string; reset: boolean } {
  if (next === previous) return { delta: '', reset: false }
  if (next.startsWith(previous)) return { delta: next.slice(previous.length), reset: false }
  return { delta: next, reset: true }
}

export function takeStreamUpdate(
  previous: string,
  update: string,
  source: StreamUpdateSource,
): { chunk: string; cumulative: string; reset?: boolean } {
  if (!update) return { chunk: '', cumulative: previous }

  if (source === 'delta') {
    // Some providers emit cumulative snapshots through `*_delta` events. Appending
    // them blindly repeats the whole reasoning block on every event; detect a
    // snapshot-shaped delta and only take the newly appended suffix.
    if (previous && update === previous && update.length > 1) {
      return { chunk: '', cumulative: previous }
    }
    if (previous && update.length > previous.length && update.startsWith(previous)) {
      return { chunk: update.slice(previous.length), cumulative: update }
    }
    if (previous && previous.startsWith(update) && update.length > 1) {
      return { chunk: '', cumulative: previous }
    }
    return {
      chunk: update,
      cumulative: previous + update,
    }
  }

  const next = cumulativeDelta(previous, update)
  return { chunk: next.delta, cumulative: update, ...(next.reset ? { reset: true } : {}) }
}
