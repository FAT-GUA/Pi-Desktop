let pendingOpenSettingsPage: string | null = null

export function consumePendingSettingsPage(): string | null {
  const next = pendingOpenSettingsPage
  pendingOpenSettingsPage = null
  return next
}

export function openSettingsToPage(page: string): void {
  pendingOpenSettingsPage = page
  window.dispatchEvent(new CustomEvent('pi-desktop:open-settings-page', { detail: { page } }))
}
