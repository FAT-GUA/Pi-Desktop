import log from 'electron-log'

export type OperationEvent = {
  operation: string
  status: 'start' | 'ok' | 'error' | 'timeout'
  durationMs?: number
  detail?: string
}

export function emitOperationEvent(event: OperationEvent): void {
  const line = `[op] ${event.operation} ${event.status}${event.durationMs != null ? ` ${event.durationMs}ms` : ''}${event.detail ? ` ${event.detail}` : ''}`
  if (event.status === 'error' || event.status === 'timeout') {
    log.warn(line)
  } else {
    log.info(line)
  }
}
