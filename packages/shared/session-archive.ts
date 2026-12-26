/** Session archiving: manual archive/restore plus optional auto-archive after inactivity. */

export const SESSION_AUTO_ARCHIVE_DAYS = [7, 14, 30] as const
export type SessionAutoArchiveDays = 0 | (typeof SESSION_AUTO_ARCHIVE_DAYS)[number]
export const DEFAULT_SESSION_AUTO_ARCHIVE_PINNED = false

export interface ArchivedSessionMeta {
  sessionFile: string
  sessionId: string
  workspacePath: string
  title: string
  kind: 'project' | 'sandbox'
  archivedAt: number
  updatedAt?: number
  messageCount?: number
  autoArchived?: boolean
}

export interface ArchivedSessionEntry extends ArchivedSessionMeta {
  exists: boolean
  size?: number
  modifiedAt?: number
}

export function normalizeSessionAutoArchiveDays(value: unknown): SessionAutoArchiveDays {
  return value === 7 || value === 14 || value === 30 ? value : 0
}
