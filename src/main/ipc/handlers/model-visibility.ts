import { registerHandler } from '../registry'
import { getDisabledModels, getDisabledProviders, setModelVisibility } from '../../model-visibility'

export function registerModelVisibilityHandlers(): void {
  registerHandler('ipc:model.visibility.get', async () => ({
    disabledProviders: getDisabledProviders(),
    disabledModels: getDisabledModels(),
  }))

  registerHandler('ipc:model.visibility.set', async (req) => {
    const providers = Array.isArray(req?.disabledProviders) ? req.disabledProviders : getDisabledProviders()
    const models = Array.isArray(req?.disabledModels) ? req.disabledModels : getDisabledModels()
    return setModelVisibility(providers, models)
  })
}
