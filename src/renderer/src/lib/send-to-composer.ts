import { getAttachmentKind } from '@renderer/features/composer/attachments'
import { useUIStore } from '@renderer/stores/ui-store'

export interface ComposerFile {
  path: string
  name: string
}

/** Hand content to the composer as editable text and/or attachment chips. */
export function sendToComposer(payload: { text?: string; files?: ComposerFile[] }): void {
  window.dispatchEvent(
    new CustomEvent('pi-desktop:composer-attach-files', {
      detail: {
        text: payload.text,
        files: (payload.files ?? []).map((f) => ({ ...f, kind: getAttachmentKind(f.name) })),
      },
    }),
  )
}
