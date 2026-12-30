import { buildSessionContextPreview } from '@shared/session-context-preview'
import { errorMessage } from '@shared/error-message'
import type { SkillCatalogResponse } from '@shared/skill-catalog'
import { projectModelCatalog } from '@shared/model-auth-projection'
import type { WorkerCommandRow, WorkerIncomingMessage } from '../worker-port-types.js'
import type { WorkerReply } from '../worker-handler-types.js'
import {
  st,
  isSessionBusy,
  applyPendingAdapterCatalog,
  applyLatestModelFromRegistry,
  currentSessionModelKey,
} from '../worker-runtime.js'
import { prepareAdapterCatalog } from '../../extension-compat/adapter-loader.js'
import {
  applySkillOverrideChanges,
  getLiveWorkerSkillCatalog,
  skillDeleteTarget,
  transferSkill,
  writeSkillDescription,
} from '../worker-skill-resources.js'

// Reloads read models.json, so overlapping saves must not overlap refresh(): serialize them and
// coalesce requests that arrive mid-refresh into one follow-up pass. Only the final pass applies
// the model snapshot so an older save can never overwrite a newer one.
let queuedFullRefresh = false
let queuedProviders = new Set<string>()
let modelReloadDrain: Promise<void> | null = null

function reloadModelRuntime(providers?: readonly string[]): Promise<void> {
  if (!providers) {
    queuedFullRefresh = true
  } else {
    for (const providerId of providers) queuedProviders.add(providerId)
  }
  if (!modelReloadDrain) {
    modelReloadDrain = (async () => {
      while (queuedFullRefresh || queuedProviders.size > 0) {
        const full = queuedFullRefresh
        const scoped = [...queuedProviders]
        queuedFullRefresh = false
        queuedProviders = new Set()
        const runtime = st.modelRuntime
        if (!runtime) throw new Error('MODEL_RUNTIME_NOT_READY')
        try {
          // Saving models.json must reload local definitions only. A networked refresh would
          // wait on every provider's remote catalog before the settings save can resolve.
          await runtime.refresh({
            allowNetwork: false,
            ...(!full && scoped.length > 0 ? { providers: scoped } : {}),
          })
        } catch (error) {
          // A newer save arrived while this refresh failed; retry with the latest config so the
          // last write still wins. Only report the error when no newer reload is outstanding.
          if (queuedFullRefresh || queuedProviders.size > 0) continue
          throw error
        }
        if (queuedFullRefresh || queuedProviders.size > 0) continue
        st.modelRefreshPending = st.session != null
        if (st.session && !isSessionBusy() && applyLatestModelFromRegistry()) {
          st.modelRefreshPending = false
        }
      }
    })().finally(() => {
      modelReloadDrain = null
    })
  }
  return modelReloadDrain
}

export async function handleReloadmodels(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
  try {
    if (!st.modelRuntime) {
      reply({ type: 'error', error: 'MODEL_RUNTIME_NOT_READY' })
      return
    }
    const providers = Array.isArray(msg.providers)
      ? msg.providers.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      : undefined
    await reloadModelRuntime(providers)
    reply({ type: 'reloadModels-done', ok: true })
  } catch (e: unknown) {
    reply({ type: 'error', error: `reloadModels failed: ${errorMessage(e)}` })
  }
  return
}

export async function handleGetmodels(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
        try {
          const all = st.modelRuntime
            ? await st.modelRuntime.getAvailable()
            : []
          const allowlist = msg.explicitModels
          const models = allowlist
            ? all.filter((model: { provider?: string; id?: string }) =>
                Boolean(model.provider && model.id && allowlist[model.provider]?.includes(model.id)))
            : all
          reply({
            type: 'getModels-done',
            models: models.map((m: { id: string; name?: string; provider: string; api?: string; baseUrl?: string; contextWindow?: number; maxOutput?: number; reasoning?: boolean; input?: string[]; cost?: unknown; thinkingLevelMap?: Record<string, string | null> }) => ({
              id: m.id,
              name: m.name || m.id,
              provider: m.provider,
              ...(m.api ? { api: m.api } : {}),
              ...(m.baseUrl ? { baseUrl: m.baseUrl } : {}),
              contextWindow: m.contextWindow || 0,
              maxOutput: m.maxOutput || 0,
              ...(typeof m.reasoning === 'boolean' ? { reasoning: m.reasoning } : {}),
              ...(Array.isArray(m.input) ? { input: m.input.map(String) } : {}),
              ...(m.cost ? { cost: m.cost } : {}),
              ...(m.thinkingLevelMap ? { thinkingLevelMap: m.thinkingLevelMap } : {}),
              available: true,
            })),
          })
        } catch (e: unknown) {
          reply({ type: 'error', error: `getModels failed: ${errorMessage(e)}` })
        }
        return
}


/** Classifier models (Jev, Clef, llama.cpp…) for the model routing page, with credential state. */
export async function handleGetclassifiermodels(_msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
  try {
    const runtime = st.modelRuntime as unknown as {
      getModelsOfType?: (type: 'classifier') => readonly { id: string; name?: string; provider: string }[]
      getAvailableOfType?: (type: 'classifier') => Promise<readonly { id: string; provider: string }[]>
    } | null
    const all = runtime?.getModelsOfType?.('classifier') ?? []
    const available = new Set((await runtime?.getAvailableOfType?.('classifier').catch(() => []) ?? []).map((m) => `${m.provider}/${m.id}`))
    reply({
      type: 'getClassifierModels-done',
      models: all.map((m) => ({ id: m.id, name: m.name || m.id, provider: m.provider, available: available.has(`${m.provider}/${m.id}`) })),
    })
  } catch (e: unknown) {
    reply({ type: 'error', error: `getClassifierModels failed: ${errorMessage(e)}` })
  }
}

export async function handleGetmodelsettingssnapshot(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
  try {
    if (!st.modelRuntime) {
      reply({ type: 'error', error: 'MODEL_RUNTIME_NOT_READY' })
      return
    }
    const models = await st.modelRuntime.getModels()
    reply({
      type: 'getModelSettingsSnapshot-done',
      models: await projectModelCatalog(st.modelRuntime, models),
    })
  } catch (e: unknown) {
    reply({ type: 'error', error: `getModelSettingsSnapshot failed: ${errorMessage(e)}` })
  }
}


export async function handleGetcommands(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
        // Authoritative command list from the live AgentSession (per docs/tui-replacement-and-adapters.md §2.2)
        const commands: WorkerCommandRow[] = []
        const withSlash = (n: string) => n.startsWith('/') ? n : `/${n}`
        if (st.session) {
          try {
            for (const cmd of st.session.extensionRunner.getRegisteredCommands()) {
              commands.push({
                id: cmd.invocationName,
                name: withSlash(cmd.invocationName),
                description: cmd.description || '',
                category: 'extension',
                source: cmd.sourceInfo,
              })
            }
          } catch (e) { console.error('[Worker] getRegisteredCommands failed:', e) }
          try {
            for (const tpl of st.session.promptTemplates) {
              commands.push({
                id: tpl.name,
                name: withSlash(tpl.name),
                description: tpl.description || '',
                category: 'prompt',
                source: tpl.sourceInfo,
              })
            }
          } catch (e) { console.error('[Worker] promptTemplates failed:', e) }
          try {
            type SkillRow = { name?: string; description?: string; path?: string; filePath?: string; skillPath?: string; source?: string; sourceInfo?: { source?: string } }
            const skills = (st.session.resourceLoader as { getSkills?: () => { skills?: SkillRow[] } }).getSkills?.()
            for (const sk of skills?.skills || []) {
              const sname = sk.name?.startsWith('skill:') ? sk.name : `skill:${sk.name}`
              commands.push({
                id: String(sk.name ?? ''),
                name: withSlash(sname),
                description: sk.description || '',
                category: 'skill',
                source: sk.sourceInfo,
              })
            }
          } catch (e) { console.error('[Worker] getSkills failed:', e) }
        }
        reply({ type: 'getCommands-done', commands, hasSession: !!st.session })
        return
}


export async function handleGetsessioncontextpreview(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
        try {
          reply({
            type: 'getSessionContextPreview-done',
            preview: buildSessionContextPreview({
              sessionId: st.currentSessionId,
              sessionFile: st.session?.sessionFile || String(msg.sessionFile || ''),
              messages: st.session?.messages,
              contextUsage: st.session?.getContextUsage(),
            }),
          })
        } catch (e: unknown) {
          reply({ type: 'error', error: `getSessionContextPreview failed: ${errorMessage(e)}` })
        }
        return
}


export async function handleGetskillslist(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
  try {
    const live = getLiveWorkerSkillCatalog()
    const catalog: SkillCatalogResponse = {
      ...live,
      candidates: live.candidates.map(({ nativeFilePath: _nativeFilePath, ...candidate }) => candidate),
    }
    reply({ type: 'getSkillsList-done', catalog })
  } catch (e: unknown) {
    reply({ type: 'error', error: `getSkillsList failed: ${errorMessage(e)}` })
  }
}

export async function handleApplyskilloverrides(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
  try {
    const changes = Array.isArray(msg.changes) ? msg.changes : []
    const count = applySkillOverrideChanges(
      changes.map((change: unknown) => {
        const row = change as { key?: unknown; enabled?: unknown }
        return { key: String(row.key || ''), enabled: row.enabled !== false }
      }),
    )
    reply({ type: 'applySkillOverrides-done', ok: true, count })
  } catch (e: unknown) {
    reply({ type: 'error', error: `applySkillOverrides failed: ${errorMessage(e)}` })
  }
}

export async function handleWriteskilldescription(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
  try {
    const description = writeSkillDescription(String(msg.key || ''), String(msg.description || ''))
    reply({ type: 'writeSkillDescription-done', ok: true, description })
  } catch (e: unknown) {
    reply({ type: 'error', error: `writeSkillDescription failed: ${errorMessage(e)}` })
  }
}

export async function handleSkilldeletetarget(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
  try {
    reply({ type: 'skillDeleteTarget-done', ...skillDeleteTarget(String(msg.key || '')) })
  } catch (e: unknown) {
    reply({ type: 'error', error: errorMessage(e) })
  }
}

export async function handleTransferskill(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
  try {
    const target = msg.target === 'project' ? 'project' : 'user'
    const mode = msg.mode === 'move' ? 'move' : 'copy'
    reply({ type: 'transferSkill-done', ...transferSkill(String(msg.key || ''), target, mode) })
  } catch (e: unknown) {
    reply({ type: 'error', error: `transferSkill failed: ${errorMessage(e)}` })
  }
}


export async function handleGetprompttemplateslist(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
        try {
          const prompts: Array<Record<string, unknown>> = []
          if (st.session) {
            for (const tpl of st.session.promptTemplates || []) {
              prompts.push({
                name: tpl.name,
                description: tpl.description || '',
                path: (tpl as { path?: string; filePath?: string }).path || (tpl as { path?: string; filePath?: string }).filePath,
                source: (tpl as { sourceInfo?: { source?: string } }).sourceInfo?.source,
              })
            }
          }
          reply({ type: 'getPromptTemplatesList-done', prompts })
        } catch (e: unknown) {
          reply({ type: 'error', error: `getPromptTemplatesList failed: ${errorMessage(e)}` })
        }
        return
}


export async function handleGetcontextprompts(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
        try {
          const rl = st.session?.resourceLoader
          const agentsFiles = rl?.getAgentsFiles?.()?.agentsFiles ?? []
          const systemPromptFile = rl?.getSystemPrompt?.() ?? undefined
          const appendParts = rl?.getAppendSystemPrompt?.() ?? []
          const builtSystemPreview = st.session?.systemPrompt?.slice(0, 12000) ?? ''
          reply({
            type: 'getContextPrompts-done',
            agentsFiles,
            systemPromptFile: systemPromptFile ?? null,
            appendSystemPromptParts: appendParts,
            builtSystemPreview,
            projectTrusted: st.session?.settingsManager?.isProjectTrusted?.() ?? true,
          })
        } catch (e: unknown) {
          reply({ type: 'error', error: `getContextPrompts failed: ${errorMessage(e)}` })
        }
        return
}


export async function handleGetextensioncapabilities(_msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
  const result = st.session?.resourceLoader.getExtensions()
  reply({ type: 'getExtensionCapabilities-done', extensions: (result?.extensions ?? []).map((extension) => ({ path: extension.path, source: extension.sourceInfo?.source, tools: [...extension.tools.keys()], commands: [...extension.commands.keys()] })), errors: result?.errors ?? [] })
}

export async function handleRefreshadapters(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
  const catalog = msg.catalog as import('../../extension-compat/adapter-schema').AdapterCatalog
  if (!catalog || !Array.isArray(catalog.adapters)) throw new Error('invalid adapter catalog')
  st.pendingAdapterCatalog = catalog
  applyPendingAdapterCatalog()
  reply({ type: 'refreshAdapters-done', deferred: !!st.pendingAdapterCatalog, revision: catalog.revision })
}

export async function handleReloadresources(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
        try {
          if (!st.session) throw new Error('WORKER_SESSION_NOT_READY')
          if (isSessionBusy()) throw new Error('SESSION_BUSY')
          await prepareAdapterCatalog(st.currentCwd, { refresh: true })
          await st.session.reload()
          reply({ type: 'reloadResources-done', ok: true })
        } catch (e: unknown) {
          reply({ type: 'error', error: `reloadResources failed: ${errorMessage(e)}` })
        }
        return
}


export async function handleGetcommandcompletions(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
        try {
          const items: unknown[] = []
          if (st.session) {
            const cmd = st.session.extensionRunner.getCommand(String(msg.commandName ?? ''))
            if (cmd?.getArgumentCompletions) {
              const result = await cmd.getArgumentCompletions(msg.argumentPrefix || '')
              if (Array.isArray(result)) items.push(...result)
            }
          }
          reply({ type: 'getCommandCompletions-done', items })
        } catch (e: unknown) {
          reply({ type: 'getCommandCompletions-done', items: [], error: errorMessage(e) })
        }
        return
}


export async function handleGetstate(msg: WorkerIncomingMessage, reply: WorkerReply): Promise<void> {
        reply({
          type: 'getState-done',
          state: st.session
            ? {
                sessionId: st.session.sessionId,
                sessionName: st.session.sessionName,
                model: currentSessionModelKey(),
                thinkingLevel:
                  st.session.thinkingLevel != null && String(st.session.thinkingLevel).trim()
                    ? String(st.session.thinkingLevel)
                    : undefined,
                isStreaming: st.session.isStreaming || st.agentTurnActive,
                sessionFile: st.session.sessionFile,
                leafId: st.session.sessionManager.getLeafId?.() ?? null,
                messageCount: st.session.messages.length,
                // Tool descriptions can be tens of KB (MCP); only the extensions page asks for them.
                // Status polls, history reads and model refreshes stay lightweight.
                ...(msg.includeTools === true
                  ? {
                      tools: (((st.session.agent as unknown as { _state?: { tools?: Array<{ name?: string; description?: string }> } })._state?.tools) || []).map((t) => ({
                        name: t.name,
                        description: t.description,
                      })),
                    }
                  : {}),
              }
            : null,
        })
        return
}

