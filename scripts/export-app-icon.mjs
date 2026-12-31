/**
 * 从受跟踪的 resources/icon.png（1024×1024 RGBA）导出 build/icon.png (1024) 与 build/icon.ico (16/32/48/64/128/256)
 * 供打包与运行时图标。资源本身是用户提供的成品图，这里只做尺寸重采样，不改色、不裁切。
 * 需要: npm i -D sharp
 * 运行: node scripts/export-app-icon.mjs
 */
import { mkdir, readFile, writeFile } from 'fs/promises'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pngPath = join(root, 'resources', 'icon.png')
const outDir = join(root, 'build')
const outPng = join(outDir, 'icon.png')
const outIco = join(outDir, 'icon.ico')
const outIconsDir = join(outDir, 'icons')

// Windows 图标资源常用尺寸；每个条目都内嵌一张 PNG（Vista+ 与 Electron 均可解析）
const ICO_SIZES = [256, 128, 64, 48, 32, 16]
// Linux hicolor 图标主题标准尺寸（index.theme 最大到 512；1024 不在主题索引里，桌面环境不会显示）
const LINUX_ICON_SIZES = [16, 24, 32, 48, 64, 128, 256, 512]

function pngToIco(entries) {
  const count = entries.length
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0) // Reserved
  header.writeUInt16LE(1, 2) // Type: icon
  header.writeUInt16LE(count, 4) // Count

  const directory = Buffer.alloc(16 * count)
  let offset = 6 + 16 * count
  entries.forEach(({ size, png }, index) => {
    const base = index * 16
    directory.writeUInt8(size >= 256 ? 0 : size, base + 0) // Width: 0 表示 256
    directory.writeUInt8(size >= 256 ? 0 : size, base + 1) // Height: 0 表示 256
    directory.writeUInt8(0, base + 2) // Colors
    directory.writeUInt8(0, base + 3) // Reserved
    directory.writeUInt16LE(1, base + 4) // Planes
    directory.writeUInt16LE(32, base + 6) // Bit count
    directory.writeUInt32LE(png.length, base + 8) // Bytes in res
    directory.writeUInt32LE(offset, base + 12) // Offset
    offset += png.length
  })

  return Buffer.concat([header, directory, ...entries.map((entry) => entry.png)])
}

async function main() {
  let sharp
  try {
    sharp = (await import('sharp')).default
  } catch {
    console.error('请先安装: npm i -D sharp')
    process.exit(1)
  }
  const source = await readFile(pngPath)
  await mkdir(outDir, { recursive: true })

  await sharp(source).resize(1024, 1024, { fit: 'fill', kernel: 'lanczos3' }).png().toFile(outPng)
  console.log('Wrote', outPng)

  const entries = []
  for (const size of ICO_SIZES) {
    const png = await sharp(source).resize(size, size, { fit: 'fill', kernel: 'lanczos3' }).png().toBuffer()
    entries.push({ size, png })
  }
  await writeFile(outIco, pngToIco(entries))
  console.log('Wrote', outIco, `(${ICO_SIZES.join('/')} per-icon PNG entries)`)

  await mkdir(outIconsDir, { recursive: true })
  for (const size of LINUX_ICON_SIZES) {
    const target = join(outIconsDir, `${size}x${size}.png`)
    await sharp(source).resize(size, size, { fit: 'fill', kernel: 'lanczos3' }).png().toFile(target)
  }
  console.log('Wrote', outIconsDir, `(${LINUX_ICON_SIZES.join('/')} hicolor PNG icons)`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
