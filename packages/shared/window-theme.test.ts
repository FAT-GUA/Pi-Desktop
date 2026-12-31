import { describe, expect, it } from 'vitest'
import { systemDarkFromRendererArgv, systemDarkRendererArgument } from './window-theme'

describe('window theme renderer argument', () => {
  it('round-trips the startup system dark preference', () => {
    expect(systemDarkFromRendererArgv(['electron', systemDarkRendererArgument(true)])).toBe(true)
    expect(systemDarkFromRendererArgv(['electron', systemDarkRendererArgument(false)])).toBe(false)
  })

  it('returns undefined when the argument is absent or malformed', () => {
    expect(systemDarkFromRendererArgv(['electron'])).toBeUndefined()
    expect(systemDarkFromRendererArgv(['electron', '--pi-system-dark=maybe'])).toBeUndefined()
  })
})
