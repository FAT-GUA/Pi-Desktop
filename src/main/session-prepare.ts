import { basename, dirname, join } from 'node:path'
import { readSessionMetaFromFile } from './session-file-meta'
import { resolveSessionListTitle } from './session-display-names'
import { sessionPreviewText } from '@shared/session-preview-text'
import { sessionFilesEqual } from '@shared/session-file-key'
import type { SessionOnDiskRow } from './ipc/sdk-session'

type ListSessions = (workspaceId: string) => Promise<SessionOnDiskRow[]>

type PreparedSession = {
  sessionId: string
  sessionFile: string
  cwd: string | null
  title: string
}

type DerivedChildSessionLocator = {
  parentSessionFile: string
  runId: string
  childNumber: number
}

function parseDerivedChildSessionLocator(
  candidateSessionFile: string,
): DerivedChildSessionLocator | null {
  if (basename(candidateSessionFile) !== 'session.jsonl') return null

  const childDirectory = dirname(candidateSessionFile)
  const childDirectoryName = basename(childDirectory)
  const childIndexMatch = /^run-(\d+)$/.exec(childDirectoryName)
  if (!childIndexMatch) return null

  const runDirectory = dirname(childDirectory)
  const runId = basename(runDirectory)
  if (!/^[A-Za-z0-9._-]+$/.test(runId)) return null

  const parentSessionDirectory = dirname(runDirectory)
  const parentSessionFile = join(
    dirname(parentSessionDirectory),
    `${basename(parentSessionDirectory)}.jsonl`,
  )

  return {
    parentSessionFile,
    runId,
    childNumber: Number(childIndexMatch[1]) + 1,
  }
}

function sessionModifiedAt(session: SessionOnDiskRow): number {
  return session.modified?.getTime() ?? 0
}

function rowListTitle(row: SessionOnDiskRow): string {
  const preview = sessionPreviewText(row.firstMessage || '')
  return resolveSessionListTitle(row.path, preview.slice(0, 60), row.name)
}

async function resolvePreparedTitle(
  sessionFile: string,
  cwd: string | null,
  listSessions: ListSessions,
  knownRow?: SessionOnDiskRow,
): Promise<string> {
  let row = knownRow
  if (!row && cwd) {
    try {
      row = (await listSessions(cwd)).find((candidate) => sessionFilesEqual(candidate.path, sessionFile))
    } catch {
      /* metadata still resolves from display name overlay below */
    }
  }
  return row ? rowListTitle(row) : resolveSessionListTitle(sessionFile, '')
}

/** Resolve either a direct child JSONL or a fork-context session represented by an adapter candidate path. */
export async function resolvePreparedSessionFile(
  candidateSessionFile: string,
  listSessions: ListSessions,
): Promise<PreparedSession | null> {
  const directMeta = await readSessionMetaFromFile(candidateSessionFile)
  if (directMeta) {
    return {
      sessionId: directMeta.sessionId,
      sessionFile: candidateSessionFile,
      cwd: directMeta.cwd,
      title: await resolvePreparedTitle(candidateSessionFile, directMeta.cwd, listSessions),
    }
  }

  const locator = parseDerivedChildSessionLocator(candidateSessionFile)
  if (!locator) return null

  const parentMeta = await readSessionMetaFromFile(locator.parentSessionFile)
  if (!parentMeta?.cwd) return null

  const expectedNameSuffix = `-${locator.runId}-${locator.childNumber}`
  const matchingSessions = (await listSessions(parentMeta.cwd))
    .filter((session) => session.name?.endsWith(expectedNameSuffix))
    .sort((left, right) => sessionModifiedAt(right) - sessionModifiedAt(left))
  const matchedSession = matchingSessions[0]
  if (!matchedSession?.id || !matchedSession.path) return null

  const cwd = matchedSession.cwd || parentMeta.cwd
  return {
    sessionId: matchedSession.id,
    sessionFile: matchedSession.path,
    cwd,
    title: await resolvePreparedTitle(matchedSession.path, cwd, listSessions, matchedSession),
  }
}
