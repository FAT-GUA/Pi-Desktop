import { registerHandlerWithSchema } from '../registry'
import {
  sessionArchiveSchema,
  sessionArchivedDeleteSchema,
  sessionArchivedListSchema,
  sessionArchivedScanSchema,
  sessionRestoreSchema,
  sessionRestoreBatchSchema,
} from '../schemas'
import {
  archiveSession,
  deleteArchivedSessions,
  listArchivedSessions,
  restoreSession,
  restoreSessionsBatch,
  scanAutoArchive,
} from '../../session-archive'

export function registerSessionArchiveHandlers(): void {
  registerHandlerWithSchema('ipc:session.archive', sessionArchiveSchema, async (req) => ({
    ok: true,
    meta: archiveSession(req),
  }))

  registerHandlerWithSchema('ipc:session.restore', sessionRestoreSchema, async (req) => ({
    ok: true,
    restored: restoreSession(req.sessionFile),
  }))

  registerHandlerWithSchema('ipc:session.restoreBatch', sessionRestoreBatchSchema, async (req) => {
    const result = restoreSessionsBatch(req.sessionFiles)
    return { ok: true, restored: result.restored, changed: result.changed }
  })

  registerHandlerWithSchema('ipc:session.archived.list', sessionArchivedListSchema, async (req) => ({
    entries: await listArchivedSessions(req.query),
  }))

  registerHandlerWithSchema('ipc:session.archived.delete', sessionArchivedDeleteSchema, async (req) => {
    const result = await deleteArchivedSessions(req.sessionFiles)
    return { ok: result.failed.length === 0, ...result }
  })

  registerHandlerWithSchema('ipc:session.archived.scan', sessionArchivedScanSchema, async (req) => ({
    entries: await scanAutoArchive(req),
  }))
}
