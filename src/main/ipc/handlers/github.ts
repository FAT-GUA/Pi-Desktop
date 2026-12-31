import { z } from 'zod'
import { registerHandlerWithSchema } from '../registry'
import { authorizeProjectCwd } from '../../trusted-workspace'
import { readBranchPullRequest } from '../../github-status'

const branchPrSchema = z.object({
  cwd: z.string().optional(),
  branch: z.string().min(1).max(250),
  force: z.boolean().optional(),
})

export function registerGitHubHandlers(): void {
  registerHandlerWithSchema('ipc:github.branchPr', branchPrSchema, async (req) => {
    const cwd = authorizeProjectCwd(req.cwd)
    if (!cwd.ok) return { ok: false, pr: null, errorCode: 'not-git', error: cwd.error }
    return readBranchPullRequest(cwd.cwd, req.branch, req.force)
  })
}
