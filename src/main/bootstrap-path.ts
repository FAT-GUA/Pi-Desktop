import { app } from 'electron'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { shellEnvSync } from 'shell-env'
import { mergeLoginShellEnvironment } from './login-shell-environment'
import { ensureBundledNodeShim } from './node-shim'

// Give this fork its own app name and Electron userData directory so it never
// shares settings, caches or single-instance locks with the upstream Pi Desktop.
app.setName('Pi')
const isolatedUserData = join(app.getPath('appData'), 'pi-desktop-humanities')
mkdirSync(isolatedUserData, { recursive: true })
app.setPath('userData', isolatedUserData)

if (process.platform === 'darwin') {
  try {
    const mergedEnvironment = mergeLoginShellEnvironment({
      launchEnvironment: { ...process.env },
      loginShellEnvironment: shellEnvSync(),
      pathDelimiter: ':',
    })

    for (const [variableName, variableValue] of Object.entries(mergedEnvironment)) {
      if (typeof variableValue === 'string') process.env[variableName] = variableValue
    }
  } catch {
    console.warn('[bootstrap] Unable to load the macOS login shell environment')
  }
}

// Extensions (e.g. pi-subagents) spawn `node` for async runs. Run this after the macOS login-shell
// PATH merge so a system Node found only in the login shell is not shadowed by the bundled shim.
try {
  ensureBundledNodeShim({ baseDir: isolatedUserData })
} catch (error) {
  console.warn('[bootstrap] Unable to install bundled node shim:', error)
}
