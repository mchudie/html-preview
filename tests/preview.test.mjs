import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { _electron as electron } from 'playwright'

const root = resolve(import.meta.dirname, '..')
const variant = process.env.HTML_PREVIEW_TEST_VARIANT === 'packaged' ? 'packaged' : 'source'

async function eventually(check, message, timeout = process.env.CI ? 20000 : 10000) {
  const deadline = Date.now() + timeout
  let value
  while (Date.now() < deadline) {
    value = await check()
    if (value) return value
    await new Promise((done) => setTimeout(done, 80))
  }
  assert.fail(`${message}; last result: ${JSON.stringify(value)}`)
}

test('Electron workspace and real-origin preview', { timeout: process.env.CI ? 240000 : 120000 }, async (t) => {
  await mkdir(join(root, 'artifacts'), { recursive: true })
  const reports = join(root, 'artifacts', 'reports')
  await mkdir(reports, { recursive: true })
  const profile = await mkdtemp(join(root, 'artifacts', 'test-profile-'))
  const requests = []
  const server = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    requests.push({ url: request.url, method: request.method, body, cookie: request.headers.cookie })
    if (request.url === '/style.css') {
      response.writeHead(200, { 'Content-Type': 'text/css' })
      response.end('h1 { color: rgb(12, 100, 72); }')
    } else if (request.url === '/module.js') {
      response.writeHead(200, { 'Content-Type': 'text/javascript' })
      response.end("import { value } from './chunk.js'; window.moduleResult = value;")
    } else if (request.url === '/chunk.js') {
      response.writeHead(200, { 'Content-Type': 'text/javascript' })
      response.end("export const value = 'module loaded';")
    } else if (request.url === '/redirect.js') {
      response.writeHead(302, { Location: '/nested/entry.js' }); response.end()
    } else if (request.url === '/nested/entry.js') {
      response.writeHead(200, { 'Content-Type': 'text/javascript' })
      response.end("import { value } from './chunk.js'; window.redirectResult = value;")
    } else if (request.url === '/nested/chunk.js') {
      response.writeHead(200, { 'Content-Type': 'text/javascript' })
      response.end("export const value = 'redirect resolved';")
    } else if (request.url === '/sw.js') {
      response.writeHead(200, { 'Content-Type': 'text/javascript' })
      response.end("self.addEventListener('install', () => self.skipWaiting()); self.addEventListener('activate', e => e.waitUntil(self.clients.claim())); self.addEventListener('fetch', e => { if (e.request.mode === 'navigate') e.respondWith(new Response('<h1>Stale worker</h1>', { headers: { 'Content-Type': 'text/html' } })); });")
    } else if (request.url === '/missing.js') {
      response.writeHead(404, { 'Content-Type': 'text/javascript' }); response.end('')
    } else if (request.url === '/slow.js') {
      response.writeHead(200, { 'Content-Type': 'text/javascript' })
      response.flushHeaders()
    } else if (request.url === '/next') {
      response.writeHead(200, { 'Content-Type': 'text/html' }); response.end('<h1>Network navigation</h1>')
    } else {
      response.writeHead(200, { 'Content-Type': 'text/plain' })
      response.end(`network:${request.method}:${body}`)
    }
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  const origin = `http://127.0.0.1:${server.address().port}`
  const env = { ...process.env, HTML_PREVIEW_USER_DATA: profile }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  let application
  let shell
  let runtimeLog
  let child
  const logOutput = (data) => { if (runtimeLog && !runtimeLog.writableEnded) runtimeLog.write(data) }
  t.after(async () => {
    try {
      if (application) {
        if (shell && !shell.isClosed()) {
          await shell.screenshot({ path: join(reports, `${variant}-workspace.png`), timeout: 5000 }).catch(() => {})
        }
        const state = await application.evaluate(({ BrowserWindow }) => ({
          platform: process.platform, arch: process.arch, versions: process.versions,
          windows: BrowserWindow.getAllWindows().map(window => ({
            bounds: window.getContentBounds(),
            views: window.contentView.children.filter(view => view.webContents).map(view => ({
              url: view.webContents.getURL(), bounds: view.getBounds(), visible: view.getVisible()
            }))
          }))
        })).catch(() => null)
        if (state) await writeFile(join(reports, `${variant}-state.json`), JSON.stringify(state, null, 2))
        await application.evaluate(({ app }) => app.exit(0)).catch(() => {})
        await application.close().catch(() => {})
        child?.stdout?.off('data', logOutput)
        child?.stderr?.off('data', logOutput)
      }
    } finally {
      if (runtimeLog) await new Promise(done => runtimeLog.end(done))
      server.closeAllConnections()
      await new Promise((done) => server.close(done))
    }
  })
  const executablePath = process.env.HTML_PREVIEW_EXECUTABLE
  application = await electron.launch({ executablePath, args: executablePath ? [] : [root], cwd: root, env, timeout: process.env.CI ? 45000 : 20000 })
  runtimeLog = createWriteStream(join(reports, `${variant}-electron.log`))
  child = application.process()
  child.stdout?.on('data', logOutput)
  child.stderr?.on('data', logOutput)
  // WebContentsView targets can be discovered before the BrowserWindow target.
  // Identify the trusted workspace by its URL instead of relying on event order.
  shell = await eventually(() => application.windows().find(page =>
    page.url().startsWith('file:') && page.url().endsWith('/renderer/index.html')
  ), 'workspace window was not found', 45000)
  const shellErrors = []
  shell.on('pageerror', (error) => shellErrors.push(error.message))
  const pageValue = (expression) => application.evaluate(async ({ webContents }, source) => {
    const target = webContents.getAllWebContents().find((wc) => /^https?:/.test(wc.getURL()))
    return target ? target.executeJavaScript(source) : null
  }, expression)
  const preview = async (url, html) => {
    const result = await shell.evaluate((input) => window.htmlPreview.preview(input), { url, html })
    assert.equal(result.ok, true, JSON.stringify(result))
  }

  {
    await shell.waitForSelector('.cm-editor')
    // macOS may constrain this request to the hosted display's work area.
    // Verify the DOM agrees with the actual native size, not the requested size.
    await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 850))
    await eventually(async () => {
      const native = await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getContentSize())
      const dom = await shell.evaluate(() => [innerWidth, innerHeight])
      return native[0] >= 900 && native[1] >= 500 && native.every((size, i) => Math.abs(size - dom[i]) <= 1)
    }, 'workspace size did not settle')
    await t.test('bundled example renders at a real HTTPS origin without server HTML', async () => {
      await eventually(() => pageValue('document.querySelector("h1")?.textContent === "Hello, HTML."'), 'example did not render')
      assert.equal(await pageValue('location.origin'), 'https://example.com')
      assert.equal(await pageValue('typeof window.htmlPreview'), 'undefined')
      assert.equal(await pageValue('typeof require'), 'undefined')
      await pageValue('document.querySelector("#hello").click()')
      assert.match(await pageValue('document.querySelector("#result").textContent'), /JavaScript/)
    })

    await t.test('HTML replacement, online CSS/modules, same-URL fetch, POST, and iframe', async () => {
      const url = `${origin}/original?x=1#section`
      await preview(url, `<!doctype html><html><head><link rel="stylesheet" href="/style.css"></head><body>
        <h1 id="section">Custom HTML</h1><script type="module" src="/module.js"></script>
        <script>document.cookie = 'preview_cookie=yes; path=/';</script></body></html>`)
      await eventually(() => pageValue('window.moduleResult === "module loaded"'), 'external module did not load')
      assert.equal(await pageValue('location.href'), url)
      assert.equal(await pageValue('location.origin'), origin)
      assert.equal(await pageValue('getComputedStyle(document.querySelector("h1")).color'), 'rgb(12, 100, 72)')
      assert.equal(requests.filter((r) => r.url.startsWith('/original')).length, 0, 'main HTML must not be requested from the server')
      assert.equal(await pageValue('fetch(location.href).then(r => r.text())'), 'network:GET:')
      assert.equal(await pageValue("fetch('/echo', { method: 'POST', body: 'payload=123' }).then(r => r.text())"), 'network:POST:payload=123')
      assert.match(requests.find((r) => r.url === '/echo').cookie ?? '', /preview_cookie=yes/)
      await pageValue(`new Promise(resolve => { const f = document.createElement('iframe'); f.src = location.href; f.onload = () => resolve(true); document.body.append(f); })`)
      assert.match(await pageValue('document.querySelector("iframe").contentDocument.body.textContent'), /network:GET:/)
    })

    await t.test('re-preview replaces edited HTML at the same URL and on fragment changes', async () => {
      await preview(`${origin}/original?x=1#section`, '<h1>Second revision</h1>')
      await eventually(() => pageValue('document.querySelector("h1")?.textContent === "Second revision"'), 'same-URL HTML was not replaced')
      await preview(`${origin}/original?x=1#another`, '<h1>Third revision</h1>')
      await eventually(() => pageValue('document.querySelector("h1")?.textContent === "Third revision"'), 'fragment navigation reused old HTML')
    })

    await t.test('invalid inputs leave the current preview intact', async () => {
      for (const input of [ { url: 'file:///C:/test.html', html: '<h1>x</h1>' }, { url: 'invalid', html: '<h1>x</h1>' }, { url: origin, html: '   ' } ]) {
        const result = await shell.evaluate((value) => window.htmlPreview.preview(value), input)
        assert.equal(result.ok, false)
      }
      assert.equal(await pageValue('document.querySelector("h1").textContent'), 'Third revision')
    })

    await t.test('redirected modules use the final URL for relative imports', async () => {
      await preview(`${origin}/redirect-test`, '<h1>Redirect test</h1><script type="module" src="/redirect.js"></script>')
      try {
        await eventually(() => pageValue('window.redirectResult === "redirect resolved"'), 'redirect lost the module base URL')
      } catch (error) {
        t.diagnostic(JSON.stringify({ requests: requests.map(r => r.url), status: await shell.locator('#issue-count').getAttribute('title'), value: await pageValue('window.redirectResult') }))
        throw error
      }
    })

    await t.test('an earlier service worker cannot replace newly edited HTML', async () => {
      await preview(`${origin}/worker-test`, '<h1>Before worker</h1>')
      await eventually(() => pageValue('document.querySelector("h1")?.textContent === "Before worker"'), 'worker fixture did not load')
      await pageValue("navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready).then(() => true)")
      await eventually(() => pageValue('Boolean(navigator.serviceWorker.controller)'), 'service worker did not activate')
      await preview(`${origin}/worker-test`, '<h1>After worker</h1>')
      await eventually(() => pageValue('document.querySelector("h1")?.textContent === "After worker"'), 'old service worker intercepted new HTML')
    })

    await t.test('embedded DevTools and both splitters resize native views', async () => {
      await shell.locator('#toggle-devtools').click()
      await eventually(() => application.evaluate(({ webContents }) => webContents.getAllWebContents().some((wc) => wc.getURL().startsWith('devtools://'))), 'DevTools did not open')
      const bounds = () => application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.filter((v) => v.webContents).map((v) => ({ url: v.webContents.getURL(), bounds: v.getBounds(), visible: v.getVisible() })))
      await eventually(async () => {
        const view = (await bounds()).find(v => v.url.startsWith('devtools://'))
        const host = await shell.locator('#devtools-host').boundingBox()
        return view?.visible && host && Math.abs(view.bounds.height - host.height) <= 1
      }, 'DevTools layout did not reach the native view')
      const initial = await bounds()
      const inspector = initial.find((v) => v.url.startsWith('devtools://'))
      assert.ok(inspector?.visible)
      const splitter = await shell.locator('#devtools-splitter').boundingBox()
      const minimum = Number(await shell.locator('#devtools-splitter').getAttribute('aria-valuemin'))
      const maximum = Number(await shell.locator('#devtools-splitter').getAttribute('aria-valuemax'))
      const grow = maximum - inspector.bounds.height
      const shrink = inspector.bounds.height - minimum
      const delta = grow >= shrink ? Math.min(65, grow) : -Math.min(65, shrink)
      assert.ok(Math.abs(delta) >= 20, 'desktop must allow a meaningful resize')
      await shell.evaluate(() => {
        window.__testPointerLog = []
        for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'lostpointercapture', 'blur', 'focus']) {
          window.addEventListener(type, event => {
            window.__testPointerLog.push({ type, pointerId: event.pointerId, target: event.target.id, x: event.clientX, y: event.clientY, buttons: event.buttons })
            if (window.__testPointerLog.length > 80) window.__testPointerLog.shift()
          }, true)
        }
      })
      await shell.bringToFront()
      await shell.mouse.move(splitter.x + splitter.width / 2, splitter.y + 3)
      await shell.mouse.down()
      await eventually(async () => (await bounds()).filter(v => v.url.startsWith(origin) || v.url.startsWith('devtools://')).every(v => !v.visible), 'native views were not hidden during resize')
      await shell.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
      await shell.mouse.move(splitter.x + splitter.width / 2, splitter.y + 3 - delta, { steps: 8 })
      await shell.mouse.up()
      try {
        await eventually(async () => {
          const view = (await bounds()).find(v => v.url.startsWith('devtools://'))
          return view.visible && Math.abs(view.bounds.height - (inspector.bounds.height + delta)) <= 5
        }, 'inspector height did not change or drag did not finish')
      } catch (error) {
        t.diagnostic(JSON.stringify({ inspector, splitter, delta, after: await bounds(), dragging: await shell.locator('body').getAttribute('class'), style: await shell.locator('#workspace').getAttribute('style'), input: await shell.evaluate(() => window.__testPointerLog) }))
        throw error
      }
      const vertical = await shell.locator('#vertical-splitter').boundingBox()
      const beforeX = (await bounds()).find((v) => v.url.startsWith(origin)).bounds.x
      await shell.mouse.move(vertical.x + 3, vertical.y + 80)
      await shell.mouse.down()
      await eventually(async () => (await bounds()).filter(v => v.url.startsWith(origin) || v.url.startsWith('devtools://')).every(v => !v.visible), 'native views were not hidden during resize')
      // Reproduce the native-view capture loss even on platforms that retain it.
      await shell.evaluate(() => {
        const down = window.__testPointerLog.findLast(event => event.type === 'pointerdown')
        const splitter = document.querySelector('#vertical-splitter')
        if (down && splitter.hasPointerCapture(down.pointerId)) splitter.releasePointerCapture(down.pointerId)
      })
      await shell.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
      await shell.mouse.move(vertical.x - 75, vertical.y + 80, { steps: 8 })
      await shell.mouse.up()
      await eventually(async () => {
        const view = (await bounds()).find(v => v.url.startsWith(origin))
        return view.visible && view.bounds.x < beforeX - 45
      }, 'preview width did not change or drag did not finish after capture loss')
      await shell.locator('#toggle-devtools').click()
      await eventually(async () => !(await bounds()).find((v) => v.url.startsWith('devtools://')).visible, 'inspector did not collapse')
      await shell.locator('#toggle-devtools').click()
      await eventually(async () => (await bounds()).find((v) => v.url.startsWith('devtools://')).visible, 'inspector did not reopen')
    })

    await t.test('script and network failures are visible outside DevTools', async () => {
      await preview(`${origin}/errors`, '<h1>Errors</h1><script src="/missing.js"></script><script>throw new Error("fixture failure")</script>')
      await eventually(async () => /网络 [1-9]/.test(await shell.locator('#issue-count').innerText()), 'network failure counter did not update')
      await eventually(async () => /控制台 [1-9]/.test(await shell.locator('#issue-count').innerText()), 'console error counter did not update')
    })

    await t.test('stopping a pending resource is reported as stopped', async () => {
      await preview(`${origin}/slow-page`, '<h1>Loading</h1><script src="/slow.js"></script>')
      await eventually(() => requests.some(r => r.url === '/slow.js'), 'slow fixture did not start')
      await shell.evaluate(() => window.htmlPreview.stop())
      await eventually(async () => (await shell.locator('#load-badge b').textContent()) === '已停止', 'stopped load was reported as successful')
    })

    await t.test('opening and saving UTF-8 HTML round-trips the editor content', async () => {
      const savePath = join(root, 'artifacts', 'round-trip.html')
      await application.evaluate(({ dialog }, path) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: path })
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
        dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false })
      }, savePath)
      await shell.locator('#save-file').click()
      await eventually(async () => (await shell.locator('#file-name').textContent()) === 'round-trip.html', 'file was not saved')
      assert.match(await readFile(savePath, 'utf8'), /Hello, HTML/)
      await shell.locator('#open-file').click()
      await shell.waitForFunction(() => document.activeElement?.classList.contains('cm-content'))
      assert.equal(await shell.locator('#dirty-indicator').isVisible(), false)
      const crlf = '<!doctype html>\r\n<h1>中文 & café</h1>\r\n<p>CRLF 文件</p>\r\n'
      await writeFile(savePath, crlf, 'utf8')
      await shell.locator('#open-file').click()
      await eventually(async () => (await shell.locator('.cm-content').innerText()).includes('CRLF 文件'), 'CRLF file was not opened')
      assert.equal(await shell.locator('#dirty-indicator').isVisible(), false, 'opening CRLF must not mark the file modified')
      await shell.locator('.cm-content').click()
      await shell.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End')
      await shell.keyboard.insertText('<!-- edited -->')
      await eventually(() => shell.locator('#dirty-indicator').isVisible(), 'edited file is not marked modified')
      await shell.locator('#save-file').click()
      await eventually(async () => !(await shell.locator('#dirty-indicator').isVisible()), 'file did not save')
      assert.equal(await readFile(savePath, 'utf8'), crlf + '<!-- edited -->')
    })

    assert.deepEqual(shellErrors, [], 'workspace renderer errors')
  }
})
