import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import { join, sep } from 'node:path'
import test from 'node:test'
import { prepareScriptedHome, resolveSdkPackages, root } from '../../e2e/helpers/scripted-agent.ts'

const sdk = join('@earendil-works', 'pi-coding-agent')
const core = join('@earendil-works', 'pi-agent-core')
const marker = '.pi-e2e-home-owner'
const config = join('.config', 'pi-desktop-humanities')

function temporaryHome(t) {
  const home = fs.mkdtempSync(join(os.tmpdir(), 'pi-e2e-helper-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  return home
}

test('scripted-agent copies import-only SDK packages and the nearest nested dependencies into fresh private runtimes', t => {
  const home = temporaryHome(t)
  const { packages, destinationModules, configDir } = prepareScriptedHome(home)
  const sourceModules = join(root, 'node_modules')
  const pointer = join(configDir, 'sdk', 'current.json')
  const { active, userDir } = JSON.parse(fs.readFileSync(pointer, 'utf8'))
  assert.equal(configDir, join(home, config))
  assert.equal(active, 'user')
  assert.match(userDir, /^runtime-[a-f0-9-]{36}$/)
  assert.equal(destinationModules, join(configDir, 'runtime', userDir, 'lib', 'node_modules'))
  for (const name of [sdk, core, join(sdk, 'node_modules', 'chalk'), join(sdk, 'node_modules', 'lru-cache')]) {
    assert.equal(packages.get(name), join(sourceModules, name))
  }
  for (const [relative, source] of packages) {
    const destination = join(destinationModules, relative)
    assert.ok(source.startsWith(sourceModules + sep))
    assert.equal(fs.realpathSync(destination), destination)
    assert.ok(destination.startsWith(configDir + sep))
    const manifest = join(destination, 'package.json')
    assert.ok(fs.lstatSync(manifest).isFile())
    assert.equal(fs.statSync(manifest).nlink, 1)
    assert.deepEqual(fs.readFileSync(manifest), fs.readFileSync(join(source, 'package.json')))
  }
  for (const name of [sdk, core]) {
    const dir = join(destinationModules, name)
    const entry = JSON.parse(fs.readFileSync(join(dir, 'package.json'), 'utf8')).exports['.'].import
    assert.equal(fs.realpathSync(join(dir, entry)), join(dir, entry))
    assert.equal(fs.lstatSync(join(dir, entry)).nlink, 1)
  }
  t.diagnostic(`Verified ${packages.size} package destinations, including ${sdk}, ${core} and nested chalk/lru-cache`)
  const next = prepareScriptedHome(home)
  assert.notEqual(next.destinationModules, destinationModules)
  assert.notEqual(JSON.parse(fs.readFileSync(pointer, 'utf8')).userDir, userDir)
  fs.writeFileSync(join(home, marker), 'wrong owner')
  assert.throws(() => prepareScriptedHome(home), /ownership marker/)
  assert.equal(fs.readdirSync(join(configDir, 'runtime')).length, 2)
})

test('scripted-agent keeps lookup paths distinct and never resolves dependencies outside the checkout', t => {
  const home = temporaryHome(t)
  const modules = join(home, 'node_modules')
  function pkg(name, dependencies = {}) {
    const dir = join(modules, name)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies }))
    return dir
  }
  pkg(sdk, { alpha: '1', beta: '1' })
  const shared = pkg('shared')
  for (const name of ['alpha', 'beta']) {
    const nested = join(pkg(name, { shared: '1' }), 'node_modules')
    fs.mkdirSync(nested)
    fs.symlinkSync(shared, join(nested, 'shared'), 'junction')
  }
  const locations = resolveSdkPackages(modules)
  assert.equal(locations.get(join('alpha', 'node_modules', 'shared')), shared)
  assert.equal(locations.get(join('beta', 'node_modules', 'shared')), shared)
  assert.equal(locations.has('shared'), false)
  fs.symlinkSync(home, join(modules, 'escaped'), 'junction')
  pkg(sdk, { escaped: '1' })
  assert.throws(() => resolveSdkPackages(modules), /escaped locked test node_modules/)
  pkg(sdk, { missing: '1' })
  assert.throws(() => resolveSdkPackages(modules), /Required SDK dependency missing/)
})

function assertHomeRejected(home, profile = home) {
  const key = process.platform === 'win32' ? 'USERPROFILE' : 'HOME'
  const previous = process.env[key]
  try {
    process.env[key] = profile
    assert.equal(os.homedir(), profile)
    assert.throws(() => prepareScriptedHome(home), /dedicated scripted-agent home/)
  } finally {
    if (previous === undefined) delete process.env[key]
    else process.env[key] = previous
  }
}

test('scripted-agent refuses the canonical target of a HOME alias before claiming it', t => {
  const home = temporaryHome(t)
  const alias = join(temporaryHome(t), 'profile')
  fs.symlinkSync(home, alias, process.platform === 'win32' ? 'junction' : 'dir')
  fs.writeFileSync(join(home, 'keep'), 'untouched')
  assertHomeRejected(home, alias)
  assert.deepEqual(fs.readdirSync(home), ['keep'])
  assert.equal(fs.readFileSync(join(alias, 'keep'), 'utf8'), 'untouched')
})

test('scripted-agent refuses real HOME, non-private paths, symlinks and unclaimed userData before writing', t => {
  const home = temporaryHome(t)
  assertHomeRejected(home)
  assert.throws(() => prepareScriptedHome(os.tmpdir()), /dedicated scripted-agent home/)
  assert.throws(() => prepareScriptedHome(join(home, 'pi-e2e-nested')), /dedicated scripted-agent home/)
  if (process.getuid) {
    fs.chmodSync(home, 0o755)
    assert.throws(() => prepareScriptedHome(home), /private, owned directory/)
    fs.chmodSync(home, 0o700)
  }
  assert.deepEqual(fs.readdirSync(home), [])
  const other = temporaryHome(t)
  fs.symlinkSync(other, join(home, '.config'), 'junction')
  assert.throws(() => prepareScriptedHome(home), /symlink/)
  assert.deepEqual(fs.readdirSync(home), ['.config'])
  assert.deepEqual(fs.readdirSync(other), [])
  fs.unlinkSync(join(home, '.config'))
  fs.mkdirSync(join(home, config), { recursive: true })
  assert.throws(() => prepareScriptedHome(home), /ownership marker/)
  assert.equal(fs.existsSync(join(home, marker)), false)
  assert.deepEqual(fs.readdirSync(join(home, config)), [])
  fs.symlinkSync(other, join(home, config, 'runtime'), 'junction')
  assert.throws(() => prepareScriptedHome(home), /symlink/)
  assert.deepEqual(fs.readdirSync(other), [])
})
