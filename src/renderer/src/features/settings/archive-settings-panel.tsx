import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Archive, ChevronRight, Folder, RotateCcw, Search, Trash2 } from '@renderer/components/icons'
import { ipcClient } from '@renderer/lib/ipc-client'
import { SettingsPageHeader } from '@renderer/features/settings/settings-shell'
import { SettingsSection } from '@renderer/features/settings/settings-page-shared'
import { ConfirmDialog } from '@renderer/features/settings/confirm-dialog'
import { loadArchivedState, scanAutoArchive } from '@renderer/lib/session-archive'
import {
  SESSION_AUTO_ARCHIVE_DAYS,
  normalizeSessionAutoArchiveDays,
  type ArchivedSessionEntry,
  type SessionAutoArchiveDays,
} from '@shared/session-archive'

function formatDate(ms: number | undefined, locale: string): string {
  if (!ms || !Number.isFinite(ms)) return '—'
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms))
  } catch {
    return new Date(ms).toLocaleString()
  }
}

function basename(path: string): string {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path
}

export function ArchiveSettingsPanel() {
  const { t, i18n } = useTranslation()
  const [days, setDays] = useState<SessionAutoArchiveDays>(0)
  const [entries, setEntries] = useState<ArchivedSessionEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [visibleLimit, setVisibleLimit] = useState(60)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [expandedProjects, setExpandedProjects] = useState<Set<string>>(() => new Set())
  const [deleteTargets, setDeleteTargets] = useState<string[] | null>(null)

  const loadEntries = useCallback(async () => {
    setLoading(true)
    try {
      const res = await ipcClient.invoke('session.archived.list', {}) as { entries?: ArchivedSessionEntry[] }
      setEntries(Array.isArray(res?.entries) ? res.entries : [])
    } catch {
      setEntries([])
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void ipcClient.invoke('settings.get', { key: 'sessionAutoArchiveDays' }).then((res) => {
      setDays(normalizeSessionAutoArchiveDays(res?.settings?.sessionAutoArchiveDays))
    }).catch(() => {})
    void loadEntries()
  }, [loadEntries])

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return entries
    return entries.filter((entry) =>
      `${entry.title} ${entry.sessionFile} ${entry.workspacePath} ${entry.sessionId}`.toLowerCase().includes(needle),
    )
  }, [entries, query])

  const searchActive = query.trim().length > 0

  const groups = useMemo(() => {
    const map = new Map<string, { key: string; label: string; path: string; entries: ArchivedSessionEntry[]; latest: number }>()
    for (const entry of visible) {
      const path = entry.workspacePath || ''
      const key = path || '__unknown__'
      const label = path ? basename(path) : t('settings:archive.unknownProject')
      let g = map.get(key)
      if (!g) {
        g = { key, label, path, entries: [], latest: 0 }
        map.set(key, g)
      }
      g.entries.push(entry)
      g.latest = Math.max(g.latest, entry.archivedAt || 0)
    }
    return [...map.values()].sort((a, b) => b.latest - a.latest)
  }, [visible, t])

  const toggleProject = (key: string) => {
    setExpandedProjects((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const toggle = (file: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(file)) next.delete(file)
      else next.add(file)
      return next
    })
  }

  const allVisibleSelected = visible.length > 0 && visible.every((entry) => selected.has(entry.sessionFile))
  const toggleAll = () => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (allVisibleSelected) for (const entry of visible) next.delete(entry.sessionFile)
      else for (const entry of visible) next.add(entry.sessionFile)
      return next
    })
  }

  const runScanNow = useCallback(async () => {
    if (days > 0) await scanAutoArchive().catch(() => 0)
    await loadArchivedState()
    await loadEntries()
    window.dispatchEvent(new CustomEvent('pi-desktop:sidebar-reload'))
  }, [days, loadEntries])

  const changeDays = async (value: SessionAutoArchiveDays) => {
    setDays(value)
    try {
      const res = await ipcClient.invoke('settings.set', { key: 'sessionAutoArchiveDays', value })
      if (!res?.key) {
        toast.error(t('settings:archive.saveFailed'))
        return
      }
      toast.success(t('settings:archive.saved'))
      // Apply the new threshold right away: scan, then refresh the archived list + sidebar.
      if (value > 0) await scanAutoArchive().catch(() => 0)
      await loadArchivedState()
      await loadEntries()
      window.dispatchEvent(new CustomEvent('pi-desktop:sidebar-reload'))
    } catch {
      toast.error(t('settings:archive.saveFailed'))
    }
  }

  const restore = async (files: string[]) => {
    if (files.length === 0) return
    const res = await ipcClient
      .invoke('session.restoreBatch', { sessionFiles: files })
      .catch(() => null)
    const restored = res?.ok ? (res.restored?.length ?? 0) : 0
    setSelected(new Set())
    await loadArchivedState()
    await loadEntries()
    window.dispatchEvent(new CustomEvent('pi-desktop:sidebar-reload'))
    if (restored === files.length) toast.success(t('settings:archive.restored', { count: restored }))
    else toast.error(t('settings:archive.restoreFailed'))
  }

  const runDelete = async (files: string[]) => {
    if (files.length === 0) return
    setDeleteTargets(null)
    try {
      const res = await ipcClient.invoke('session.archived.delete', { sessionFiles: files }) as {
        ok?: boolean
        deleted?: string[]
        failed?: Array<{ sessionFile: string; error: string }>
      }
      setSelected(new Set())
      await loadArchivedState()
      await loadEntries()
      if (res?.failed?.length) toast.error(t('settings:archive.deleteFailed'))
      else toast.success(t('settings:archive.deleted', { count: res?.deleted?.length ?? files.length }))
    } catch {
      toast.error(t('settings:archive.deleteFailed'))
    }
  }

  const selectedFiles = [...selected].filter((file) => visible.some((entry) => entry.sessionFile === file))

  return (
    <>
      <SettingsPageHeader
        title={t('settings:archive.title')}
        description={t('settings:archive.description')}
      />

      <SettingsSection
        title={t('settings:archive.autoTitle')}
        description={t('settings:archive.autoDescription')}
      >
        <div className="settings-row flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[13px] font-medium text-foreground">{t('settings:archive.autoLabel')}</div>
            <div className="mt-0.5 text-[12px] text-muted-foreground">{t('settings:archive.autoHint')}</div>
          </div>
          <select
            aria-label={t('settings:archive.autoLabel')}
            value={days}
            onChange={(e) => void changeDays(normalizeSessionAutoArchiveDays(Number(e.target.value)))}
            className="rounded-md border border-border bg-background px-2 py-1.5 text-[12px] text-foreground"
          >
            <option value={0}>{t('settings:archive.autoOff')}</option>
            {SESSION_AUTO_ARCHIVE_DAYS.map((d) => (
              <option key={d} value={d}>{t('settings:archive.autoDays', { days: d })}</option>
            ))}
          </select>
        </div>
      </SettingsSection>

      <SettingsSection
        title={t('settings:archive.listTitle', { count: entries.length })}
        description={t('settings:archive.listDescription')}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="workbench-button inline-flex items-center gap-1.5"
              disabled={selectedFiles.length === 0}
              onClick={() => void restore(selectedFiles)}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              {t('settings:archive.restoreSelected', { count: selectedFiles.length })}
            </button>
            <button
              type="button"
              className="workbench-button inline-flex items-center gap-1.5 text-destructive"
              disabled={selectedFiles.length === 0}
              onClick={() => setDeleteTargets(selectedFiles)}
            >
              <Trash2 className="h-3.5 w-3.5" />
              {t('settings:archive.deleteSelected', { count: selectedFiles.length })}
            </button>
          </div>
        }
      >
        <div className="flex flex-wrap items-center gap-2 border-b border-border/50 px-3 py-2">
          <div className="relative min-w-[200px] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('settings:archive.searchPlaceholder')}
              aria-label={t('settings:archive.searchPlaceholder')}
              className="w-full rounded-md border border-border bg-background py-1.5 pl-8 pr-2 text-[12px] text-foreground outline-none focus:border-primary/60"
            />
          </div>
          <button type="button" className="workbench-button" onClick={() => void runScanNow()}>
            {t('settings:archive.refresh')}
          </button>
        </div>

        {loading ? (
          <div className="px-3 py-6 text-center text-[12px] text-muted-foreground">{t('settings:archive.loading')}</div>
        ) : visible.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-3 py-8 text-center text-[12px] text-muted-foreground">
            <Archive className="h-6 w-6 opacity-50" />
            <span>{query.trim() ? t('settings:archive.noSearchResults') : t('settings:archive.empty')}</span>
          </div>
        ) : (
          <>
            <label className="flex cursor-pointer items-center gap-2 border-b border-border/40 px-3 py-2 text-[12px] text-muted-foreground">
              <input
                type="checkbox"
                checked={allVisibleSelected}
                onChange={toggleAll}
                aria-label={t('settings:archive.selectAll')}
              />
              {t('settings:archive.selectAll')}
            </label>
            <ul className="divide-y divide-border/40">
              {groups.slice(0, visibleLimit).map((group) => {
                const open = searchActive || expandedProjects.has(group.key)
                const groupAllSelected = group.entries.length > 0 && group.entries.every((e) => selected.has(e.sessionFile))
                const groupChecked = groupAllSelected
                const groupIndeterminate = !groupAllSelected && group.entries.some((e) => selected.has(e.sessionFile))
                return (
                  <li key={group.key} data-archive-project={group.key}>
                    <div className="flex items-center gap-2 px-3 py-2.5 hover:bg-[var(--bg-hover)]">
                      <input
                        type="checkbox"
                        checked={groupChecked}
                        ref={(el) => { if (el) el.indeterminate = groupIndeterminate }}
                        onChange={() => {
                          setSelected((prev) => {
                            const next = new Set(prev)
                            if (groupAllSelected) for (const e of group.entries) next.delete(e.sessionFile)
                            else for (const e of group.entries) next.add(e.sessionFile)
                            return next
                          })
                        }}
                        aria-label={t('settings:archive.selectProject', { name: group.label })}
                      />
                      <button
                        type="button"
                        onClick={() => toggleProject(group.key)}
                        aria-expanded={open}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      >
                        <ChevronRight
                          className={`h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform ${open ? 'rotate-90' : ''}`}
                          strokeWidth={2}
                        />
                        <Folder className="h-3.5 w-3.5 shrink-0 text-foreground-secondary" strokeWidth={1.8} />
                        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground" title={group.path || group.label}>
                          {group.label}
                        </span>
                        <span className="shrink-0 rounded-full bg-muted/70 px-2 py-0.5 text-[11px] tabular-nums text-foreground-secondary">
                          {group.entries.length}
                        </span>
                      </button>
                    </div>
                    {open ? (
                      <ul className="divide-y divide-border/30 border-t border-border/30 bg-[var(--bg-1)]/25">
                        {group.entries.map((entry) => (
                          <li key={entry.sessionFile} className="flex items-start gap-3 py-2 pl-10 pr-3">
                            <input
                              type="checkbox"
                              className="mt-1"
                              checked={selected.has(entry.sessionFile)}
                              onChange={() => toggle(entry.sessionFile)}
                              aria-label={t('settings:archive.selectSession', { title: entry.title })}
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="truncate text-[12.5px] font-medium text-foreground">{entry.title || basename(entry.sessionFile)}</span>
                                {entry.autoArchived ? (
                                  <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{t('settings:archive.autoBadge')}</span>
                                ) : null}
                                {!entry.exists ? (
                                  <span className="rounded bg-destructive/10 px-1.5 py-0.5 text-[10px] text-destructive">{t('settings:archive.missingBadge')}</span>
                                ) : null}
                              </div>
                              <div className="mt-1 truncate text-[11px] text-muted-foreground" title={entry.sessionFile}>
                                {entry.sessionFile}
                              </div>
                              <div className="mt-1 text-[11px] text-muted-foreground">
                                {t('settings:archive.archivedAt', { date: formatDate(entry.archivedAt, i18n.language) })}
                                {entry.messageCount ? ` · ${t('settings:archive.messages', { count: entry.messageCount })}` : ''}
                              </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                className="workbench-button inline-flex items-center gap-1"
                                onClick={() => void restore([entry.sessionFile])}
                              >
                                <RotateCcw className="h-3.5 w-3.5" />
                                {t('settings:archive.restore')}
                              </button>
                              <button
                                type="button"
                                className="workbench-button inline-flex items-center gap-1 text-destructive"
                                onClick={() => setDeleteTargets([entry.sessionFile])}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                                {t('settings:archive.delete')}
                              </button>
                            </div>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </li>
                )
              })}
            </ul>
            {groups.length > visibleLimit ? (
              <div className="flex justify-center border-t border-border/40 px-3 py-2">
                <button type="button" className="workbench-button" onClick={() => setVisibleLimit((n) => n + 120)}>
                  {t('settings:archive.showMore', { count: groups.length - visibleLimit })}
                </button>
              </div>
            ) : null}
          </>
        )}
      </SettingsSection>

      <ConfirmDialog
        open={!!deleteTargets}
        title={t('settings:archive.deleteConfirmTitle')}
        message={t('settings:archive.deleteConfirmMessage', { count: deleteTargets?.length ?? 0 })}
        destructive
        confirmLabel={t('settings:archive.delete')}
        onCancel={() => setDeleteTargets(null)}
        onConfirm={() => { if (deleteTargets) void runDelete(deleteTargets) }}
      />
    </>
  )
}
