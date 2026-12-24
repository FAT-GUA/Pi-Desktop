import { registerDialogHandlers } from './ipc/handlers/dialog'
import { registerWorkspaceFsHandlers } from './ipc/handlers/workspace-fs'
import { registerWorkspaceHandlers } from './ipc/handlers/workspace'
import { registerSessionHandlers } from './ipc/handlers/session'
import { registerSessionArchiveHandlers } from './ipc/handlers/session-archive'
import { registerPromptHandlers } from './ipc/handlers/prompt'
import { registerSettingsHandlers } from './ipc/handlers/settings'
import { registerWindowControlHandlers } from './ipc/handlers/window-controls'
import { registerTerminalHandlers } from './ipc/handlers/terminal'
import { registerUsageHandlers } from './ipc/handlers/usage'
import { registerGitBranchHandlers } from './ipc/handlers/git-branches'
import { registerGitHubHandlers } from './ipc/handlers/github'
import { registerBackgroundHandlers } from './ipc/handlers/background'
import { registerThemeLibraryHandlers } from './ipc/handlers/theme-library'
import { registerModelRuntimeHandlers } from './ipc/handlers/model-runtime'
import { registerModelVisibilityHandlers } from './ipc/handlers/model-visibility'
import { registerExtensionHandlers } from './ipc/handlers/extensions'
import { registerExtensionUiHandlers } from './ipc/handlers/extension-ui'
import { registerAdapterPanelHandlers } from './ipc/handlers/adapter-panels'
import { registerSkillsResourceHandlers } from './ipc/handlers/skills-resources'
import { registerReviewHandlers } from './ipc/handlers/review'
import { registerCommandsSlashHandlers } from './ipc/handlers/commands-slash'
import { registerPiSdkHandlers } from './ipc/handlers/pi-sdk'
import { registerWslHandlers } from './ipc/handlers/wsl'
import { registerSshHandlers } from './ipc/handlers/ssh'
import { registerDesktopChromeHandlers } from './ipc/handlers/desktop-chrome'
import { registerMcpHandlers } from './ipc/handlers/mcp'
import { registerRemoteHandlers } from './ipc/handlers/remote'
import { registerLinkHandlers } from './ipc/handlers/links'
import { registerSessionCliHandlers } from './ipc/handlers/session-cli'
import { registerProviderAuthHandlers } from './ipc/handlers/provider-auth'
import { registerPackageHandlers } from './ipc/handlers/packages'

export { registerHandler, sendEvent } from './ipc/registry'

export function registerAllHandlers(): void {
  registerDialogHandlers()
  registerWorkspaceFsHandlers()
  registerWorkspaceHandlers()
  registerSessionHandlers()
  registerSessionArchiveHandlers()
  registerPromptHandlers()
  registerSettingsHandlers()
  registerWindowControlHandlers()
  registerTerminalHandlers()
  registerUsageHandlers()
  registerGitBranchHandlers()
  registerGitHubHandlers()
  registerBackgroundHandlers()
  registerThemeLibraryHandlers()
  registerExtensionUiHandlers()
  registerModelRuntimeHandlers()
  registerModelVisibilityHandlers()
  registerExtensionHandlers()
  registerAdapterPanelHandlers()
  registerSkillsResourceHandlers()
  registerReviewHandlers()
  registerCommandsSlashHandlers()
  registerPiSdkHandlers()
  registerMcpHandlers()
  registerWslHandlers()
  registerSshHandlers()
  registerDesktopChromeHandlers()
  registerRemoteHandlers()
  registerLinkHandlers()
  registerSessionCliHandlers()
  registerProviderAuthHandlers()
  registerPackageHandlers()
}
