import { registerHandler } from '../registry'
import { readGitWorkspaceSnapshot } from '../../git-workspace'
import { authorizeProjectCwd, getTrustedWorkspaceRoot } from '../../trusted-workspace'

export function registerReviewHandlers(): void {
  registerHandler('ipc:review.getDiff', async (req) => {
    let cwd: string
    if (typeof req.cwd === 'string' && req.cwd.trim()) {
      const auth = authorizeProjectCwd(req.cwd)
      if (!auth.ok) {
        return {
          diff: {
            raw: '',
            stagedRaw: '',
            status: '',
            scope: req.scope,
            isRepo: false,
            message: auth.error,
          },
        }
      }
      cwd = auth.cwd
    } else {
      cwd = getTrustedWorkspaceRoot() || process.cwd()
    }
    if (req.scope === 'git') {
      const snap = await readGitWorkspaceSnapshot(cwd)
      return {
        diff: {
          raw: snap.raw,
          stagedRaw: snap.stagedRaw,
          status: snap.status,
          scope: 'git',
          branch: snap.branch,
          log: snap.log,
          isRepo: snap.isRepo,
          message: snap.message,
        },
      }
    }
    return { diff: { raw: '', status: '', scope: req.scope, isRepo: true } }
  })

}