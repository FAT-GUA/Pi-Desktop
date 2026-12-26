import { errorMessage } from '@shared/error-message'
import type { SdkKind, SdkSelection } from './sdk-loader'
import { mainLabel } from '@shared/main-labels'
import { getMainUiLanguage } from '@shared/main-language'

export type ConfirmedSdkSelection = {
  kind: SdkKind
  version: string
  fallbackReason?: string
}

type SelectionTransactionInput = {
  target: SdkKind
  targetVersion?: string
  rollbackTarget: SdkSelection
  restartWorker: (target: SdkKind) => Promise<void>
  verifySelection: (target: SdkKind) => Promise<ConfirmedSdkSelection>
  commitSelection?: () => void
  rollbackSelection: (target: SdkSelection) => Promise<void>
}

function mismatchError(expected: string, actual: string): Error {
  return new Error(mainLabel(getMainUiLanguage(), 'sdk.kindMismatch', { expected: String(expected), actual: String(actual) }))
}

async function verifyTarget(input: SelectionTransactionInput): Promise<ConfirmedSdkSelection> {
  await input.restartWorker(input.target)
  const active = await input.verifySelection(input.target)
  if (active.kind !== input.target) throw mismatchError(input.target, active.kind)
  if (input.targetVersion && active.version !== input.targetVersion) throw mismatchError(input.targetVersion, active.version)
  return active
}

async function rollbackTarget(input: SelectionTransactionInput): Promise<void> {
  await input.rollbackSelection(input.rollbackTarget)
  await input.restartWorker(input.rollbackTarget.kind)
  // No runtime existed before the first install, so there is no old module to import.
  if (input.targetVersion && input.rollbackTarget.kind === 'builtin') return
  const active = await input.verifySelection(input.rollbackTarget.kind)
  if (active.kind !== input.rollbackTarget.kind) throw mismatchError(input.rollbackTarget.kind, active.kind)
}

export async function confirmSdkSelection(
  input: SelectionTransactionInput,
): Promise<ConfirmedSdkSelection> {
  try {
    const active = await verifyTarget(input)
    input.commitSelection?.()
    return active
  } catch (targetError) {
    try {
      await rollbackTarget(input)
    } catch (rollbackError) {
      throw new Error(
        `目标失败: ${errorMessage(targetError)}；回滚失败: ${errorMessage(rollbackError)}`,
      )
    }
    if (input.targetVersion && input.rollbackTarget.kind === 'builtin') throw targetError
    throw new Error(mainLabel(getMainUiLanguage(), 'sdk.rolledBack', { reason: errorMessage(targetError), kind: input.rollbackTarget.kind }))
  }
}
