import { registerHandler } from '../registry'
import { getAddedProviderModels, getDisabledModels, getDisabledProviders, getRemovedProviderModels, setModelVisibility } from '../../model-visibility'

export function registerModelVisibilityHandlers(): void {
  registerHandler('ipc:model.visibility.get', async () => ({
    disabledProviders: getDisabledProviders(),
    disabledModels: getDisabledModels(),
    addedProviderModels: getAddedProviderModels(),
    removedProviderModels: getRemovedProviderModels(),
  }))

  registerHandler('ipc:model.visibility.set', async (req) => {
    const providers = Array.isArray(req?.disabledProviders) ? req.disabledProviders : getDisabledProviders()
    const models = Array.isArray(req?.disabledModels) ? req.disabledModels : getDisabledModels()
    const added = req?.addedProviderModels && typeof req.addedProviderModels === 'object' ? req.addedProviderModels : undefined
    const removed = req?.removedProviderModels && typeof req.removedProviderModels === 'object' ? req.removedProviderModels : undefined
    return setModelVisibility(providers, models, added, removed)
  })
}
