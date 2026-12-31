// Pi Info Reader - reads pi configuration for Settings display

import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'
import { resolveActiveSdk } from './sdk-loader'
import { resolveActiveAgentDir } from './agent-dir'

export interface PiInfo {
  sdkVersion: string
  agentDir: string
  sessionDir: string
  authStatus: 'configured' | 'partial' | 'none'
  authProviders: { provider: string; type: 'api_key' | 'oauth' | 'subscription'; configured: boolean }[]
  currentModel?: string
  settingsFile: string
  modelsFile: string
}

export function readPiInfo(): PiInfo {
  const agentDir = resolveActiveAgentDir()
  const info: PiInfo = {
    sdkVersion: '',
    agentDir,
    sessionDir: join(agentDir, 'sessions'),
    authStatus: 'none',
    authProviders: [],
    settingsFile: join(agentDir, 'settings.json'),
    modelsFile: join(agentDir, 'models.json'),
  }

  // SDK version（内置或全局，取决于 current.json active）
  try {
    info.sdkVersion = resolveActiveSdk(app.getPath('userData')).version
  } catch (e) { void e }

  // Auth status
  try {
    const authPath = join(agentDir, 'auth.json')
    if (existsSync(authPath)) {
      const auth = JSON.parse(readFileSync(authPath, 'utf-8'))
      info.authProviders = Object.entries(auth as Record<string, Record<string, unknown>>).map(([provider, cred]) => {
        const t = cred.type
        const typeStr =
          t === 'api_key' || t === 'oauth' || t === 'subscription'
            ? t
            : cred.apiKey
              ? 'api_key'
              : cred.oauth
                ? 'oauth'
                : 'subscription'
        return {
          provider,
          type: typeStr,
          configured: !!(cred.apiKey || cred.oauth || cred.subscription),
        }
      })
      const configuredCount = info.authProviders.filter(p => p.configured).length
      info.authStatus = configuredCount > 0 ? 'configured' : 'none'
    }
  } catch (e) { void e }

  // Check env vars
  const envProviders = [
    { env: 'ANTHROPIC_API_KEY', provider: 'anthropic' },
    { env: 'OPENAI_API_KEY', provider: 'openai' },
    { env: 'GOOGLE_API_KEY', provider: 'google' },
    { env: 'DEEPSEEK_API_KEY', provider: 'deepseek' },
    { env: 'GROQ_API_KEY', provider: 'groq' },
  ]
  for (const { env, provider } of envProviders) {
    if (process.env[env]) {
      if (!info.authProviders.find(p => p.provider === provider)) {
        info.authProviders.push({ provider, type: 'api_key', configured: true })
        info.authStatus = 'configured'
      }
    }
  }

  return info
}
