import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createProviderCredentialChecker, filterModelsByProviderCredentials } from './provider-credentials'

let agentDir: string

function checker(config: { providers?: Record<string, { apiKey?: string }> } | null, env: NodeJS.ProcessEnv = {}) {
  return createProviderCredentialChecker({
    config,
    authPath: join(agentDir, 'auth.json'),
    env,
  })
}

beforeEach(() => {
  agentDir = mkdtempSync(join(tmpdir(), 'pi-provider-credentials-'))
})

afterEach(() => {
  rmSync(agentDir, { recursive: true, force: true })
})

describe('provider credential resolution', () => {
  it('recognizes an SDK API key stored in auth.json for OpenRouter', () => {
    writeFileSync(join(agentDir, 'auth.json'), JSON.stringify({
      openrouter: { type: 'api_key', key: 'test-synthetic-openrouter-key' },
    }))
    const isConfigured = checker({ providers: {} }, {})
    expect(isConfigured('openrouter')).toBe(true)
    expect(isConfigured('openai')).toBe(false)
    expect(filterModelsByProviderCredentials([
      { provider: 'openrouter', id: 'openai/gpt-5' },
      { provider: 'openai', id: 'gpt-4o' },
    ], isConfigured)).toEqual([{ provider: 'openrouter', id: 'openai/gpt-5' }])
  })

  it('accepts env, models.json and model auth projections but rejects empty values', () => {
    writeFileSync(join(agentDir, 'auth.json'), JSON.stringify({
      empty: { type: 'api_key', key: '   ' },
      unset: { type: 'api_key', key: '$MISSING_TEST_KEY' },
    }))
    const isConfigured = checker({
      providers: {
        custom: { apiKey: 'test-local-key' },
        envRef: { apiKey: '$TEST_PROVIDER_KEY' },
        missingRef: { apiKey: '$MISSING_TEST_KEY' },
      },
    }, { OPENROUTER_API_KEY: 'test-env-key', TEST_PROVIDER_KEY: 'test-ref-key' })
    expect(isConfigured('custom')).toBe(true)
    expect(isConfigured('envRef')).toBe(true)
    expect(isConfigured('openrouter')).toBe(true)
    expect(isConfigured('missingRef')).toBe(false)
    expect(isConfigured('empty')).toBe(false)
    expect(isConfigured('unset')).toBe(false)
    expect(isConfigured('anthropic', { auth: { configured: true } })).toBe(true)
    expect(isConfigured('')).toBe(false)
  })

  it('recognizes a stored OAuth access token as a usable provider credential', () => {
    writeFileSync(join(agentDir, 'auth.json'), JSON.stringify({
      anthropic: { type: 'oauth', access: 'test-oauth-access' },
    }))
    const isConfigured = checker({ providers: {} }, {})
    expect(isConfigured('anthropic')).toBe(true)
    expect(isConfigured('openai')).toBe(false)
  })
})
