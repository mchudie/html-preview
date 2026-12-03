import { _electron as electron } from 'playwright'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const svg = await readFile(join(root, 'resources/icon.svg'), 'utf8')
await mkdir(join(root, 'artifacts'), { recursive: true })
const profile = await mkdtemp(join(root, 'artifacts/icon-profile-'))
const env = { ...process.env, HTML_PREVIEW_USER_DATA: profile }
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL
const application = await electron.launch({ args: [root], cwd: root, env })

try {
  let page
  const deadline = Date.now() + 30000
  while (!page && Date.now() < deadline) {
    page = application.windows().find(candidate => candidate.url().startsWith('file:') && candidate.url().endsWith('/renderer/index.html'))
    if (!page) await new Promise(done => setTimeout(done, 80))
  }
  if (!page) throw new Error('Workspace window was not found')
  const images = await page.evaluate(async (source) => {
    const images = {}
    for (const size of [16, 32, 64, 128, 256, 512, 1024]) {
      const svg = new DOMParser().parseFromString(source, 'image/svg+xml').documentElement
      svg.setAttribute('width', String(size))
      svg.setAttribute('height', String(size))
      const image = new Image()
      image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg))
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = size
      canvas.getContext('2d').drawImage(image, 0, 0, size, size)
      images[size] = canvas.toDataURL('image/png').split(',')[1]
    }
    return images
  }, svg)
  const png = (size) => Buffer.from(images[size], 'base64')
  await writeFile(join(root, 'resources/icon.png'), png(1024))

  const ico = Buffer.alloc(22)
  ico.writeUInt16LE(1, 2)
  ico.writeUInt16LE(1, 4)
  ico.writeUInt16LE(1, 10)
  ico.writeUInt16LE(32, 12)
  ico.writeUInt32LE(png(256).length, 14)
  ico.writeUInt32LE(22, 18)
  await writeFile(join(root, 'resources/icon.ico'), Buffer.concat([ico, png(256)]))

  const chunks = Object.entries({ icp4: 16, icp5: 32, icp6: 64, ic07: 128, ic08: 256, ic09: 512, ic10: 1024 }).map(([type, size]) => {
    const data = png(size)
    const header = Buffer.alloc(8)
    header.write(type)
    header.writeUInt32BE(data.length + 8, 4)
    return Buffer.concat([header, data])
  })
  const header = Buffer.alloc(8)
  header.write('icns')
  header.writeUInt32BE(8 + chunks.reduce((size, chunk) => size + chunk.length, 0), 4)
  await writeFile(join(root, 'resources/icon.icns'), Buffer.concat([header, ...chunks]))
  console.log('Generated PNG, ICO, and ICNS from resources/icon.svg')
} finally {
  await application.close()
}
