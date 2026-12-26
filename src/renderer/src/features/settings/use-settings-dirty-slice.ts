import { useEffect, useRef, useSyncExternalStore } from 'react'
import {
  notifySettingsDirtyChanged,
  registerSettingsDirtySlice,
  shouldRetainSettingsSlice,
  subscribeSettingsDirty,
  type SettingsDirtySlice,
} from '@renderer/features/settings/settings-dirty-registry'

export function useRetainSettingsSlice(id: string): boolean {
  return useSyncExternalStore(subscribeSettingsDirty, () => shouldRetainSettingsSlice(id))
}

/** 子页注册脏状态；ref 持有最新回调，避免频繁重注册 */
export function useSettingsDirtySlice(slice: SettingsDirtySlice): void {
  const ref = useRef(slice)
  ref.current = slice
  const dirty = slice.isDirty()
  const retained = dirty || !!slice.retainWhileClean
  const previous = useRef({ dirty, retained })

  useEffect(() => {
    return registerSettingsDirtySlice({
      id: slice.id,
      label: slice.label,
      isDirty: () => ref.current.isDirty(),
      get retainWhileClean() { return ref.current.retainWhileClean },
      setSaving: slice.setSaving,
      // Existing controllers without setSaving still read their latest callback at execution time.
      get commit() { return ref.current.setSaving ? ref.current.commit : () => ref.current.commit() },
      discard: () => ref.current.discard(),
    })
  }, [slice.id])

  useEffect(() => {
    if (previous.current.dirty === dirty && previous.current.retained === retained) return
    previous.current = { dirty, retained }
    notifySettingsDirtyChanged()
  }, [dirty, retained])
}
