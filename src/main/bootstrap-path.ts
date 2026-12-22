import { app } from 'electron'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import fixPath from 'fix-path'
import { shellEnvSync } from 'shell-env'
import { mergeLoginShellEnvironment } from './login-shell-environment'

// Give this fork its own app name and Electron userData directory so it never
// shares settings, caches or single-instance locks with the upstream pi Desktop.
app.setName('Pi-Desktop-Humanities')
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
} else {
  fixPath()
}
