import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import { History, Eye, FileCode } from '@renderer/components/icons'
import { cn } from '@renderer/lib/utils'
import { ipcClient } from '@renderer/lib/ipc-client'
import MarkdownView from '@renderer/features/timeline/markdown-view'
import { useSettingsDirtySlice } from '@renderer/features/settings/use-settings-dirty-slice'
import { useSettingsPageActiveRef } from './settings-shell'
import { useEscapeClose } from '@renderer/hooks/use-escape-close'

type Revision = { id: string; at: number; label: string; hash: string }

function RevisionMenu({ revisions, onRestore }: { revisions: Revision[]; onRestore: (id: string) => void }) {
  const { t, i18n } = useTranslation()
  const [open, setOpen] = useState(false)
  useEscapeClose(open, () => setOpen(false))
  const formatRevisionLabel = (label: string) =>
    label === '保存前'
      ? t('settings:prompts.revisionBeforeSave')
      : label === '回退前'
        ? t('settings:prompts.revisionBeforeRestore')
        : label
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1 rounded-md border border-border/50 px-2 py-1 text-xs hover:bg-muted"
      >
        <History className="h-3 w-3" strokeWidth={2} />
        {t('settings:prompts.revision', { count: revisions.length })}
      </button>
      {open && (
        <>
          <button type="button" className="fixed inset-0 z-10" aria-label={t('common:close')} onClick={() => setOpen(false)} />
          <div className="absolute right-0 top-full z-20 mt-1 max-h-48 w-56 overflow-y-auto rounded-lg border border-border bg-background p-1 shadow-lg">
            {revisions.map((r) => (
              <button
                key={r.id}
                type="button"
                className="flex w-full flex-col rounded px-2 py-1.5 text-left text-2xs hover:bg-muted"
                onClick={() => {
                  setOpen(false)
                  onRestore(r.id)
                }}
              >
                <span className="font-medium">{formatRevisionLabel(r.label)}</span>
                <span className="text-muted-foreground">
                  {new Date(r.at).toLocaleString(i18n.language)} · {r.hash}
                </span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

export function MarkdownResourceEditor({
  path,
  title,
  onSaved,
  readOnly = false,
  active = true,
}: {
  path: string | null
  title: string
  onSaved?: () => void
  readOnly?: boolean
  active?: boolean
}) {
  const { t } = useTranslation()
  const [content, setContent] = useState('')
  const [loadedPath, setLoadedPath] = useState<string | null>(null)
  const [revisions, setRevisions] = useState<Revision[]>([])
  const [tab, setTab] = useState<'edit' | 'preview' | 'split'>(readOnly ? 'preview' : 'split')
  const [saving, setSaving] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const [savedContent, setSavedContent] = useState('')
  const dirty = content !== savedContent
  const activeRef = useSettingsPageActiveRef(active)

  useSettingsDirtySlice({
    id: 'prompts-editor',
    retainWhileClean: saving || restoring,
    setSaving,
    label: t('settings:prompts.title'),
    isDirty: () => dirty && !restoring && !readOnly && !!loadedPath,
    commit: async () => {
      if (!loadedPath || readOnly || !dirty) return
      const res = await ipcClient.invoke('resource.write', { path: loadedPath, content })
      if (!res?.ok) throw new Error(res?.error || t('common:saveFailed'))
      setRevisions(res.revisions || [])
      setSavedContent(content)
      if (activeRef.current) onSaved?.()
    },
    discard: () => {
      if (!loadedPath) return
      setContent(savedContent)
    },
  })

  useEffect(() => {
    if (!path || !activeRef.current) return
    let cancelled = false
    void ipcClient.invoke('resource.read', { path }).then((res) => {
      if (cancelled || !activeRef.current) return
      if (res?.error) {
        toast.error(res.error)
        return
      }
      const text = res.content || ''
      setContent(text)
      setSavedContent(text)
      setLoadedPath(res.path || path)
      setRevisions(res.revisions || [])
    }).catch((error) => {
      if (!cancelled && activeRef.current) toast.error(String(error))
    })
    return () => { cancelled = true }
  }, [path])

  const restore = async (revisionId: string) => {
    if (!loadedPath || readOnly || saving || restoring) return
    setRestoring(true)
    try {
      const res = await ipcClient.invoke('resource.restore', { path: loadedPath, revisionId })
      if (!res?.ok) throw new Error(res?.error || t('settings:prompts.restoreFailed'))
      const restored = res.content || ''
      setContent((latest) => latest === content ? restored : latest)
      setRevisions(res.revisions || [])
      setSavedContent(restored)
      if (!activeRef.current) return
      toast.success(t('settings:prompts.restored'))
      onSaved?.()
    } catch (error) {
      if (activeRef.current) toast.error(error instanceof Error ? error.message : t('settings:prompts.restoreFailed'))
    } finally {
      setRestoring(false)
    }
  }

  if (!active) return null
  if (!path) {
    return (
      <div className="flex h-full min-h-[280px] items-center justify-center rounded-lg border border-dashed border-border/60 bg-muted/15 text-sm text-muted-foreground">
        {t('settings:prompts.selectLeftToEdit')}
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-[420px] flex-col overflow-hidden rounded-lg border border-border/60 bg-card/30">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/50 px-3 py-2">
        <div className="min-w-0">
          <div className="truncate text-base font-medium">{title}</div>
          <div className="truncate font-mono text-2xs text-muted-foreground">{loadedPath}</div>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <div className="flex rounded-md border border-border/50 p-0.5 text-2xs">
            {(readOnly ? (['preview'] as const) : (['edit', 'split', 'preview'] as const)).map((tabName) => (
              <button
                key={tabName}
                type="button"
                onClick={() => setTab(tabName)}
                className={cn(
                  'rounded px-2 py-0.5',
                  tab === tabName ? 'bg-primary/15 text-primary' : 'text-muted-foreground hover:bg-muted',
                )}
              >
                {tabName === 'edit' ? t('settings:prompts.tabEdit') : tabName === 'preview' ? t('settings:prompts.tabPreview') : t('settings:prompts.tabSplit')}
              </button>
            ))}
          </div>
          {!readOnly && !saving && !restoring && revisions.length > 0 && (
            <RevisionMenu revisions={revisions} onRestore={(id) => void restore(id)} />
          )}
          {!readOnly && dirty && (
            <span className="text-2xs text-amber-600 dark:text-amber-400">{t('settings:prompts.unsavedHint')}</span>
          )}
        </div>
      </div>

      <div
        className={cn(
          'grid min-h-0 flex-1',
          tab === 'split' ? 'grid-cols-2' : 'grid-cols-1',
        )}
      >
        {!readOnly && (tab === 'edit' || tab === 'split') && (
          <div className="flex min-h-0 flex-col border-r border-border/40">
            <div className="flex items-center gap-1 border-b border-border/30 px-2 py-1 text-2xs text-muted-foreground">
              <FileCode className="h-3 w-3" strokeWidth={2} /> {t('settings:prompts.markdownSource')}
            </div>
            <textarea
              readOnly={readOnly || !loadedPath}
              className="min-h-0 flex-1 resize-none bg-transparent p-3 font-mono text-sm leading-relaxed text-foreground outline-none"
              value={content}
              spellCheck={false}
              onChange={(e) => {
                if (readOnly) return
                setContent(e.target.value)
              }}
            />
          </div>
        )}
        {(tab === 'preview' || tab === 'split') && (
          <div className="flex min-h-0 flex-col overflow-hidden">
            <div className="flex items-center gap-1 border-b border-border/30 px-2 py-1 text-2xs text-muted-foreground">
              <Eye className="h-3 w-3" strokeWidth={2} /> {t('settings:prompts.preview')}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 text-lg leading-relaxed">
              <MarkdownView>{content || t('settings:prompts.emptyContent')}</MarkdownView>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}