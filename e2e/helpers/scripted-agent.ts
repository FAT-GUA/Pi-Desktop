import type { ElectronApplication, Page } from '@playwright/test'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'

const require = createRequire(import.meta.url)
const sdkPackageName = '@earendil-works/pi-coding-agent'
const homeMarkerName = '.pi-e2e-home-owner'

function isWithin(parent: string, child: string): boolean {
  const relative = path.relative(parent, child)
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

function assertNoSymlinkPath(candidate: string): void {
  const absolute = path.resolve(candidate)
  let current = path.parse(absolute).root
  for (const part of absolute.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part)
    let stat: fs.Stats
    try { stat = fs.lstatSync(current) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    if (stat.isSymbolicLink()) throw new Error(`Scripted-agent path contains a symlink: ${current}`)
  }
}

function checkedTempRoot(): string {
  const tempRoot = path.resolve(os.tmpdir())
  assertNoSymlinkPath(tempRoot)
  const stat = fs.lstatSync(tempRoot)
  const uid = process.getuid?.()
  const privateRoot = stat.uid === uid && (stat.mode & 0o077) === 0
  const stickyRoot = (stat.uid === 0 || stat.uid === uid) && (stat.mode & 0o1000) !== 0
  if (!stat.isDirectory() || fs.realpathSync(tempRoot) !== tempRoot || (uid !== undefined && !privateRoot && !stickyRoot)) {
    throw new Error(`Unsafe scripted-agent temporary parent: ${tempRoot}`)
  }
  return tempRoot
}

function validateHome(home: string, claim: boolean) {
  const tempRoot = checkedTempRoot()
  const profile = os.homedir()
  // path.relative respects Windows case folding. Fail closed if the profile cannot be resolved.
  if (home !== path.resolve(home) || path.dirname(home) !== tempRoot || !path.basename(home).startsWith('pi-e2e-') ||
    !profile || path.relative(home, profile) === '' || path.relative(fs.realpathSync.native(home), fs.realpathSync.native(profile)) === '') {
    throw new Error(`Expected a dedicated scripted-agent home directly inside os.tmpdir(): ${home}`)
  }
  const stat = fs.lstatSync(home)
  const uid = process.getuid?.()
  if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(home) !== home ||
    (uid !== undefined && (stat.uid !== uid || (stat.mode & 0o777) !== 0o700))) {
    throw new Error(`Scripted-agent home must be a private, owned directory: ${home}`)
  }
  const configDir = path.join(home, '.config', 'pi-desktop-humanities')
  const agentDir = path.join(home, '.pi', 'agent')
  const project = path.join(home, 'code', 'demo')
  const marker = path.join(home, homeMarkerName)
  // Check every write path, including dangling links, before even claiming the home.
  for (const file of [marker, path.join(configDir, 'runtime'), path.join(configDir, 'sdk', 'current.json'),
    path.join(configDir, 'pi-desktop.json'), path.join(agentDir, 'models.json'), path.join(agentDir, 'settings.json'),
    path.join(project, 'README.md'), path.join(home, 'Downloads')]) {
    assertNoSymlinkPath(file)
    const existing = fs.lstatSync(file, { throwIfNoEntry: false })
    if (existing?.isFile() && existing.nlink !== 1) throw new Error(`Unexpected scripted-agent hardlink: ${file}`)
  }
  const expected = `${uid ?? 'unknown'}:${home}`
  if (claim && !fs.existsSync(marker) && !fs.existsSync(configDir)) {
    fs.writeFileSync(marker, expected, { flag: 'wx', mode: 0o600 })
  }
  const owner = fs.lstatSync(marker, { throwIfNoEntry: false })
  if (!owner?.isFile() || owner.nlink !== 1 || (uid !== undefined && (owner.uid !== uid || (owner.mode & 0o777) !== 0o600)) ||
    fs.readFileSync(marker, 'utf8') !== expected) {
    throw new Error(`Invalid scripted-agent home ownership marker: ${marker}`)
  }
  return { home, configDir, agentDir, project }
}

function checkedSource(sourceModules: string, source: string): string {
  const real = fs.realpathSync(source)
  if (!isWithin(sourceModules, real)) throw new Error(`SDK source escaped locked test node_modules: ${source}`)
  return real
}

// Inspect manifests, not package entry points: the SDK uses import-only exports.
function findDependency(sourceModules: string, from: string, name: string): string | undefined {
  if (!/^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(name)) throw new Error(`Invalid SDK dependency name: ${name}`)
  for (let dir = from; ; dir = path.dirname(dir)) {
    const top = dir === sourceModules
    if (top || path.basename(dir) !== 'node_modules') {
      const candidate = path.join(top ? dir : path.join(dir, 'node_modules'), name)
      if (fs.lstatSync(candidate, { throwIfNoEntry: false })) {
        checkedSource(sourceModules, candidate)
        if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate
      }
    }
    if (top) return undefined
  }
}

/** Preserve the lookup location, even when two package paths point to the same source. */
export function resolveSdkPackages(sourceModules: string): Map<string, string> {
  assertNoSymlinkPath(sourceModules)
  if (fs.realpathSync(sourceModules) !== sourceModules) throw new Error(`Expected canonical node_modules: ${sourceModules}`)
  const packages = new Map<string, string>()
  const pending = [path.join(sourceModules, sdkPackageName)]
  while (pending.length) {
    const location = pending.pop()!
    const relative = path.relative(sourceModules, location)
    if (packages.has(relative)) continue
    const source = checkedSource(sourceModules, location)
    const manifestPath = checkedSource(sourceModules, path.join(source, 'package.json'))
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      dependencies?: Record<string, string>
      optionalDependencies?: Record<string, string>
      peerDependencies?: Record<string, string>
    }
    packages.set(relative, source)
    const dependencies = { ...manifest.dependencies, ...manifest.optionalDependencies, ...manifest.peerDependencies }
    for (const [name, version] of Object.entries(dependencies)) {
      const dependency = findDependency(sourceModules, location, name)
      if (dependency) pending.push(dependency)
      else if (manifest.dependencies?.[name] && !manifest.optionalDependencies?.[name]) {
        throw new Error(`Required SDK dependency ${name}@${version} is unavailable from ${source}`)
      }
    }
  }
  return packages
}

/** Copy the locked SDK dependency closure into the test-owned runtime without links to the checkout. */
function installTestSdk(configDir: string) {
  const sourceModules = path.join(root, 'node_modules')
  const packages = resolveSdkPackages(sourceModules)
  const runtimeId = `runtime-${randomUUID()}`
  const runtimeRoot = path.join(configDir, 'runtime', runtimeId)
  const destinationModules = path.join(runtimeRoot, 'lib', 'node_modules')
  assertNoSymlinkPath(runtimeRoot)
  fs.mkdirSync(path.dirname(runtimeRoot), { recursive: true, mode: 0o700 })
  fs.mkdirSync(runtimeRoot, { mode: 0o700 })
  for (const [relative, source] of packages) {
    const destination = path.join(destinationModules, relative)
    if (!isWithin(destinationModules, destination)) throw new Error(`Invalid SDK staging destination: ${destination}`)
    assertNoSymlinkPath(destination)
    fs.mkdirSync(destination, { recursive: true, mode: 0o700 })
    if (!isWithin(configDir, fs.realpathSync(destination))) throw new Error(`SDK staging destination escaped test userData: ${destination}`)
    fs.cpSync(source, destination, {
      recursive: true, dereference: true,
      filter(child) {
        // Nested packages are copied at their own lookup locations by the closure walk.
        if (child === path.join(source, 'node_modules')) return false
        if (fs.lstatSync(child).isSymbolicLink()) checkedSource(sourceModules, child)
        return true
      },
    })
  }
  const pointer = path.join(configDir, 'sdk', 'current.json')
  assertNoSymlinkPath(pointer)
  fs.mkdirSync(path.dirname(pointer), { recursive: true, mode: 0o700 })
  if (!isWithin(configDir, fs.realpathSync(path.dirname(pointer)))) throw new Error(`SDK pointer escaped test userData: ${pointer}`)
  fs.writeFileSync(pointer, JSON.stringify({ active: 'user', userDir: runtimeId }), { mode: 0o600 })
  return { destinationModules, packages }
}

export function prepareScriptedHome(requestedHome?: string) {
  const paths = validateHome(requestedHome ?? fs.mkdtempSync(path.join(checkedTempRoot(), 'pi-e2e-agent-')), true)
  const { home, configDir } = paths
  assertNoSymlinkPath(configDir)
  fs.mkdirSync(configDir, { recursive: true, mode: 0o700 })
  if (!isWithin(home, fs.realpathSync(configDir))) throw new Error(`Scripted-agent config path escaped test home: ${configDir}`)
  return { ...paths, ...installTestSdk(configDir) }
}

export const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const mainEntry = path.join(root, 'out/main/index.js')

/** One request the scripted model received. */
export type Seen = {
  system: string
  tools: string[]
  toolResults: number
  firstUser: string
  toolTexts: string[]
  /** Every message of the request, in order (role + text), to check where prompt sections land. */
  messages: { role: string; text: string }[]
  /** Model id the request was sent for. */
  model: string
  /** Characters of the request's tool definitions and of all its messages (token estimates). */
  toolChars: number
  /** Declarations may appear inside system messages when a provider can preserve the prefix. */
  canvasTools: string[]
  canvasToolChars: number
  messageChars: number
}
export type Step = { waitFor?: Promise<void>; tool?: { name: string; args: unknown }; text?: string; /** Incrementally streamed text chunks; each may wait before it is sent. */ stream?: { text: string; delayMs?: number }[]; /** Keep the response open after its text was sent, before finishing. */ holdMs?: number; /** Hold the reply this long (to observe the running state). */ delayMs?: number; /** Fail the request with this HTTP status (and `text` as the error message). */ errorStatus?: number }
/** Next step given the user's first message and the tool results so far (oldest first). */
export type Script = (firstUser: string, toolTexts: string[], lastUser: string) => Step

export function listen(server: http.Server): Promise<number> {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)))
}

const contentText = (m: { content?: unknown }) =>
  typeof m.content === 'string'
    ? m.content
    : Array.isArray(m.content)
      ? m.content.map((c: { text?: string; type?: string }) => c.text ?? (c.type === 'image_url' ? '[image]' : '')).join('\n')
      : ''

/** OpenAI-compatible model that follows `script` and records every request. */
export function startScriptedModel(script: Script, seen: Seen[]): http.Server {
  return http.createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    if (!req.url?.includes('/chat/completions')) {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ data: [] }))
      return
    }
    const request = JSON.parse(body || '{}')
    type Definition = { function?: { name?: string } }
    const messages: { role: string; content?: unknown; tools?: Definition[] }[] = request.messages ?? []
    const system = messages.filter((m) => m.role === 'system' || m.role === 'developer').map(contentText).join('\n')
    const firstUser = contentText(messages.find((m) => m.role === 'user') ?? {})
    const toolTexts = messages.filter((m) => m.role === 'tool').map(contentText)
    const declarations: Definition[] = request.tools ?? []
    const tools = declarations.map(t => t.function?.name ?? '')
    const canvasDefs = declarations.concat(messages.flatMap(m => m.tools ?? []))
      .filter(t => t.function?.name?.startsWith('canvas_'))
    const canvasTools = canvasDefs.map(t => t.function!.name!)
    seen.push({ system, tools, canvasTools, toolResults: toolTexts.length, firstUser, toolTexts, messages: messages.map((m) => ({ role: m.role, text: contentText(m) })), model: String(request.model ?? ''), toolChars: JSON.stringify(request.tools ?? []).length, canvasToolChars: canvasDefs.length ? JSON.stringify(canvasDefs).length : 0, messageChars: JSON.stringify(messages).length })
    const lastUser = contentText([...messages].reverse().find((m) => m.role === 'user') ?? {})
    const step = script(firstUser, toolTexts, lastUser)

    if (step.errorStatus) {
      res.writeHead(step.errorStatus, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: step.text || 'error', type: 'server_error' } }))
      return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    if (step.waitFor) await step.waitFor
    if (step.delayMs) await new Promise((r) => setTimeout(r, step.delayMs))
    const send = (delta: unknown, finish: string | null = null) =>
      res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 0, model: request.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)
    send({ role: 'assistant', content: '' })
    if (step.stream) {
      for (const chunk of step.stream) {
        if (chunk.delayMs) await new Promise((r) => setTimeout(r, chunk.delayMs))
        if (chunk.text) send({ content: chunk.text })
      }
    }
    if (step.text) send({ content: step.text })
    if (step.tool) send({ tool_calls: [{ index: 0, id: `call_${toolTexts.length + 1}`, type: 'function', function: { name: step.tool.name, arguments: JSON.stringify(step.tool.args) } }] })
    if (step.holdMs) await new Promise((r) => setTimeout(r, step.holdMs))
    send({}, step.tool ? 'tool_calls' : 'stop')
    res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 0, model: request.model, choices: [], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } })}\n\n`)
    res.write('data: [DONE]\n\n')
    res.end()
  })
}

export interface AgentApp {
  app: ElectronApplication
  win: Page
  home: string
  configDir: string
  project: string
  newSession(): Promise<void>
  openSettings(): Promise<void>
  send(message: string): Promise<void>
  close(): Promise<void>
}

/** Launch pi Desktop against the scripted model. */
export async function launchAgentApp(modelPort: number, opts: { language?: 'en' | 'zh' | 'ru'; home?: string; keepHome?: boolean; config?: Record<string, unknown>; comparisonBuild?: string } = {}): Promise<AgentApp> {
  const { home, configDir, agentDir, project } = prepareScriptedHome(opts.home)
  fs.mkdirSync(agentDir, { recursive: true })
  fs.mkdirSync(project, { recursive: true })
  // A test may have prepared the project (e.g. a git repo); never clobber its files.
  if (!fs.existsSync(path.join(project, 'README.md'))) fs.writeFileSync(path.join(project, 'README.md'), '# demo\n')
  fs.writeFileSync(path.join(agentDir, 'models.json'), JSON.stringify({
    providers: {
      mock: {
        baseUrl: `http://127.0.0.1:${modelPort}/v1`,
        api: 'openai-completions',
        apiKey: 'test-key',
        compat: { supportsDeveloperRole: false, supportsReasoningEffort: false },
        models: [
          { id: 'scripted', name: 'Scripted' },
        ].map((model) => ({ ...model, reasoning: false, input: ['text', 'image'], contextWindow: 200000, maxTokens: 8000 })),
      },
    },
  }))
  fs.writeFileSync(path.join(agentDir, 'settings.json'), JSON.stringify({ defaultProvider: 'mock', defaultModel: 'scripted', defaultThinkingLevel: 'off' }))
  fs.writeFileSync(path.join(configDir, 'pi-desktop.json'), JSON.stringify({
    language: opts.language ?? 'en',
    currentProject: project,
    recentProjects: [project],
    windowBounds: { width: 1400, height: 900 },
    rightPanelPrefs: { files: true, run: true },
    ...opts.config,
  }))

  const chromiumLang = opts.language === 'ru' ? 'ru-RU' : opts.language === 'zh' ? 'zh-CN' : 'en-US'
  const env: Record<string, string> = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: path.join(home, '.config'),
    PI_CODING_AGENT_DIR: agentDir,
    PI_E2E: '1',
    LANG: 'en_US.UTF-8',
    ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
  }
  delete env.ELECTRON_RUN_AS_NODE
  const { _electron: electron } = await import('@playwright/test')
  const app = await electron.launch({
    executablePath: require('electron') as string,
    // Keep Electron's app path anchored to the built app so preload, renderer and utility paths resolve.
    cwd: root,
    // --user-data-dir: Windows ignores XDG_CONFIG_HOME; this pins userData to the test config on every OS.
    args: [opts.comparisonBuild ? path.resolve(opts.comparisonBuild, 'out/main/index.js') : mainEntry, '--ozone-platform=x11', `--lang=${chromiumLang}`, `--user-data-dir=${configDir}`, ...(process.getuid?.() === 0 ? ['--no-sandbox'] : [])],
    env,
    timeout: 60_000,
  })
  // Electron uses the Windows Known Folder even when HOME and USERPROFILE are isolated.
  const downloads = path.join(home, 'Downloads')
  fs.mkdirSync(downloads, { recursive: true })
  await app.evaluate(({ app }, dir) => app.setPath('downloads', dir), downloads)
  const actualUserData = await app.evaluate(({ app }) => app.getPath('userData'))
  if (fs.realpathSync(actualUserData) !== fs.realpathSync(configDir)) {
    await app.close()
    throw new Error(`Electron userData escaped the scripted test config: ${actualUserData}`)
  }
  const win = await app.firstWindow({ timeout: 45_000 })
  await win.waitForFunction(() => !!(window as unknown as { __piE2E?: unknown }).__piE2E, null, { timeout: 45_000 })
  await win.waitForTimeout(2500)

  return {
    app,
    win,
    home,
    configDir,
    project,
    async newSession() {
      await win
        .locator('button[aria-label="New session"], button[aria-label="新建会话"], button[aria-label="新会话"], button[aria-label="新对话"], button[aria-label="Новая сессия"]')
        .first()
        .click()
      await win.waitForTimeout(1200)
    },
    async openSettings() {
      await win.getByRole('button', { name: /^(Settings|设置|Настройки|設定)$/ }).first().click()
    },
    async send(message: string) {
      const editor = win.locator('[contenteditable="true"]').last()
      await editor.click()
      await win.keyboard.type(message)
      await win.keyboard.press('Enter')
    },
    async close() {
      await app.close()
      validateHome(home, false)
      if (!opts.keepHome) fs.rmSync(home, { recursive: true, force: true })
    },
  }
}
