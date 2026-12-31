import { powerSaveBlocker } from 'electron'
import { configStore } from './config-store'
import { workerManager } from './worker-manager'

let blockerId: number | null = null
let sessionBusy = false
let lastAllowed: boolean | null = null

/** Whether the user allows blocking sleep while a session runs (default on). */
export function sleepBlockWhileRunningEnabled(): boolean {
  return configStore.get('sleepBlockWhileRunning') !== false
}

function setBlocker(on: boolean): void {
  if (on && blockerId == null) {
    blockerId = powerSaveBlocker.start('prevent-app-suspension')
  } else if (!on && blockerId != null) {
    powerSaveBlocker.stop(blockerId)
    blockerId = null
  }
}

/** Recompute the blocker: sleep is blocked only when a session is busy AND the setting is on. */
export function syncSleepBlock(): { ok: true; blocking: boolean } {
  const allowed = sleepBlockWhileRunningEnabled()
  const shouldBlock = sessionBusy && allowed
  if (shouldBlock !== lastAllowed) {
    lastAllowed = shouldBlock
    setBlocker(shouldBlock)
  }
  return { ok: true, blocking: blockerId != null }
}

/** Called by the renderer when a session starts or stops working (or on first mount). */
export function setSessionBusy(busy: boolean): { ok: true; blocking: boolean } {
  sessionBusy = busy === true
  return syncSleepBlock()
}

/** Called when the setting changes. */
export function refreshSleepBlockSetting(): { ok: true; blocking: boolean } {
  lastAllowed = null
  return syncSleepBlock()
}

/** Drop any active blocker (used on quit). */
export function stopSleepBlock(): void {
  sessionBusy = false
  lastAllowed = null
  if (blockerId != null) {
    powerSaveBlocker.stop(blockerId)
    blockerId = null
  }
}

export function isSleepBlocking(): boolean {
  return blockerId != null
}

export function _resetSleepBlockerForTests(): void {
  sessionBusy = false
  lastAllowed = null
  blockerId = null
}

export function _sleepBlockerDepsForTests(): { workerManager: typeof workerManager } {
  return { workerManager }
}
