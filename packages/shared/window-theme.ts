/** Renderer argument carrying the system dark-mode preference resolved before page load. */
export const SYSTEM_DARK_RENDERER_ARGUMENT_PREFIX = '--pi-system-dark='

export function systemDarkRendererArgument(prefersDark: boolean): string {
  return `${SYSTEM_DARK_RENDERER_ARGUMENT_PREFIX}${prefersDark ? '1' : '0'}`
}

export function systemDarkFromRendererArgv(argv: readonly string[]): boolean | undefined {
  const arg = argv.find((item) => item.startsWith(SYSTEM_DARK_RENDERER_ARGUMENT_PREFIX))
  if (!arg) return undefined
  const value = arg.slice(SYSTEM_DARK_RENDERER_ARGUMENT_PREFIX.length)
  if (value === '1') return true
  if (value === '0') return false
  return undefined
}
