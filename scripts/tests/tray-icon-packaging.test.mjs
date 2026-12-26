import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()

describe('Windows tray icon packaging contract', () => {
  it('generates the icon before every package path and ships the runtime ICO location', () => {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    const builder = readFileSync(join(root, 'electron-builder.yml'), 'utf8')
    const exporterPath = join(root, 'scripts', 'export-app-icon.mjs')

    assert.ok(existsSync(join(root, 'resources', 'icon.png')), 'icon source PNG must be committed')
    assert.ok(existsSync(join(root, 'resources', 'icon.svg')), 'icon source SVG must be committed')
    assert.ok(existsSync(exporterPath), 'icon exporter script must be committed')

    const exporter = readFileSync(exporterPath, 'utf8')
    assert.match(
      exporter,
      /const\s+outIco\s*=\s*join\(outDir,\s*['"]icon\.ico['"]\)/,
      'exporter must target build/icon.ico',
    )
    assert.match(
      exporter,
      /writeFile\(outIco,\s*pngToIco\(entries\)\)/,
      'exporter must write the generated ICO bytes',
    )
    assert.match(
      exporter,
      /ICO_SIZES\s*=\s*\[[^\]]*\b256\b[^\]]*\b128\b[^\]]*\b64\b[^\]]*\b48\b[^\]]*\b32\b[^\]]*\b16\b/,
      'exporter must embed the 256/128/64/48/32/16 ICO sizes',
    )
    assert.match(
      pkg.scripts['icon:export'],
      /node scripts\/export-app-icon\.mjs/,
      'icon:export must run the exporter',
    )
    assert.match(pkg.scripts.package, /icon:export\s*&&/, 'generic package must generate app icons first')
    assert.match(pkg.scripts['package:win'], /icon:export\s*&&/, 'Windows package must generate app icons first')
    assert.match(builder, /from:\s*build\/icon\.ico[\s\S]*to:\s*resources\/build\/icon\.ico/)
  })

  it('ships a 1024 RGBA icon with transparent corners and dark antialiased edges', async () => {
    const sharp = (await import('sharp')).default
    const { data, info } = await sharp(join(root, 'resources', 'icon.png')).ensureAlpha().raw().toBuffer({ resolveWithObject: true })

    assert.equal(info.width, 1024)
    assert.equal(info.height, 1024)
    assert.equal(info.channels, 4)

    for (const [x, y] of [[0, 0], [1023, 0], [0, 1023], [1023, 1023]]) {
      assert.equal(data[(y * info.width + x) * 4 + 3], 0, `corner (${x},${y}) must be transparent`)
    }

    let semiTransparent = 0
    let maxEdgeChannel = 0
    for (let i = 0; i < data.length; i += 4) {
      const alpha = data[i + 3]
      if (alpha === 0) {
        assert.deepEqual([data[i], data[i + 1], data[i + 2]], [0, 0, 0], 'transparent pixels must not carry white rgb')
      } else if (alpha < 255) {
        semiTransparent++
        maxEdgeChannel = Math.max(maxEdgeChannel, data[i], data[i + 1], data[i + 2])
      }
    }
    assert.ok(semiTransparent > 0, 'rounded corners must keep antialiased alpha')
    assert.ok(maxEdgeChannel < 16, `semi-transparent edges must be dark, got rgb ${maxEdgeChannel}`)
  })

  it('keeps both icon SVG copies identical and embedding the current transparent PNG', async () => {
    const sharp = (await import('sharp')).default
    const resourceSvg = readFileSync(join(root, 'resources', 'icon.svg'), 'utf8')
    const rendererSvg = readFileSync(join(root, 'src', 'renderer', 'public', 'icon.svg'), 'utf8')
    const png = readFileSync(join(root, 'resources', 'icon.png'))

    assert.equal(resourceSvg, rendererSvg)
    assert.ok(resourceSvg.includes(`data:image/png;base64,${png.toString('base64')}`))

    const { data, info } = await sharp(Buffer.from(resourceSvg)).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    assert.equal(data[3], 0, 'rendered SVG corner must be transparent')
    assert.equal(info.width, 1024)
  })
})
