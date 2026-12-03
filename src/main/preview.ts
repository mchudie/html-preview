import { randomUUID } from 'node:crypto'
import { session, WebContentsView, type BrowserWindow } from 'electron'
import { channels, MAX_HTML_BYTES, type PreviewInput, type PreviewStatus, type ViewLayout } from '../shared/contracts'

export function normalizeInput(input: PreviewInput): PreviewInput {
  if (!input || typeof input.url !== 'string' || typeof input.html !== 'string') {
    throw new Error('请输入网址和 HTML 内容。')
  }
  let url: URL
  try { url = new URL(input.url.trim()) } catch { throw new Error('请输入完整的网址，例如 https://example.com/page。') }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('预览网址需要以 http:// 或 https:// 开头。')
  if (url.username || url.password) throw new Error('网址中不能包含用户名或密码。')
  if (!input.html.trim()) throw new Error('请先输入 HTML 内容。')
  if (Buffer.byteLength(input.html, 'utf8') > MAX_HTML_BYTES) throw new Error('HTML 文件超过 10 MB，请缩小后再预览。')
  return { url: url.href, html: input.html }
}

function documentUrl(value: string): string {
  const url = new URL(value)
  url.hash = ''
  return url.href
}

export class PreviewController {
  readonly view: WebContentsView
  private readonly previewSession = session.fromPartition(`preview-${randomUUID()}`, { cache: false })
  private devToolsView?: WebContentsView
  private devToolsOpen = false
  private layout?: ViewLayout
  private input?: PreviewInput
  private pendingDocument?: string
  private generation = 0
  private startedAt = 0
  private disposed = false
  private preparing = false
  private armedProtocol?: string
  private statusTimer?: ReturnType<typeof setTimeout>
  private status: PreviewStatus = {
    phase: 'idle', url: '', title: '', elapsedMs: 0, networkErrors: 0, scriptErrors: 0, message: ''
  }

  constructor(private readonly window: BrowserWindow) {
    this.previewSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    this.previewSession.setPermissionCheckHandler(() => false)
    this.previewSession.on('will-download', (event) => {
      event.preventDefault()
      this.status.message = '预览中的文件下载已阻止。'
      this.publish()
    })
    this.view = new WebContentsView({ webPreferences: {
      session: this.previewSession, nodeIntegration: false, contextIsolation: true, sandbox: true,
      webSecurity: true, navigateOnDragDrop: false, backgroundThrottling: false
    } })
    this.view.setBackgroundColor('#ffffff')
    this.view.setVisible(false)
    this.window.contentView.addChildView(this.view)
    const contents = this.view.webContents
    contents.setWindowOpenHandler(() => {
      this.status.message = '页面尝试打开新窗口；首版请在当前预览中操作。'
      this.publish()
      return { action: 'deny' }
    })
    contents.on('will-navigate', (event, url) => {
      if (!/^https?:\/\//i.test(url)) event.preventDefault()
    })
    contents.on('will-frame-navigate', (event) => {
      if (!/^(https?:|about:blank|about:srcdoc)/i.test(event.url)) event.preventDefault()
    })
    contents.on('will-attach-webview', (event) => event.preventDefault())

    // webRequest supplies the frame/resource identity which protocol.handle's Request lacks.
    // Arm a single replacement only for a main-frame GET; fetches and iframes at the
    // exact same URL must still reach the network.
    this.previewSession.webRequest.onBeforeRequest((details, callback) => {
      if (details.webContentsId === contents.id && details.resourceType === 'mainFrame') {
        this.pendingDocument = this.input && details.method === 'GET' &&
          documentUrl(details.url) === documentUrl(this.input.url) ? documentUrl(details.url) : undefined
      }
      callback({})
    })
    this.previewSession.webRequest.onErrorOccurred((details) => {
      if (details.webContentsId !== contents.id || details.error === 'net::ERR_ABORTED') return
      // DevTools asks the cache for the synthetic document's source. There is
      // deliberately no cached server response; this isn't a failed page asset.
      if (details.error === 'net::ERR_CACHE_MISS' && details.resourceType === 'other') return
      this.status.networkErrors++
      this.status.message = `${details.error} · ${details.resourceType} · ${new URL(details.url).hostname}`
      this.publish()
    })
    this.previewSession.webRequest.onCompleted((details) => {
      if (details.webContentsId !== contents.id || details.statusCode < 400) return
      this.status.networkErrors++
      this.status.message = `HTTP ${details.statusCode} · ${new URL(details.url).hostname}`
      this.publish()
    })
    contents.on('console-message', (details) => {
      if (details.level !== 'error') return
      this.status.scriptErrors++
      this.status.message = details.message.slice(0, 300)
      this.publish()
    })
    contents.on('did-start-loading', () => {
      if (this.preparing) return
      this.startedAt = performance.now()
      this.status.phase = 'loading'
      this.publish()
    })
    contents.on('did-navigate', (_event, url) => {
      if (this.preparing) return
      this.status.url = url
      this.publish()
    })
    contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (isMainFrame) { this.status.url = url; this.publish() }
    })
    contents.on('page-title-updated', (_event, title) => {
      if (this.preparing) return
      this.status.title = title
      this.publish()
    })
    contents.on('did-stop-loading', () => {
      if (this.preparing) return
      if (this.status.phase === 'loading') this.status.phase = 'ready'
      this.status.elapsedMs = Math.round(performance.now() - this.startedAt)
      this.publish()
    })
    contents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
      if (!isMainFrame || code === -3) return
      this.status.phase = 'error'
      this.status.message = `页面加载失败：${description} (${code})`
      this.publish()
    })
    contents.on('render-process-gone', (_event, details) => {
      this.status.phase = 'error'
      this.status.message = `预览进程已退出（${details.reason}），请重新预览。`
      this.publish()
    })
    contents.on('devtools-closed', () => {
      this.devToolsOpen = false
      this.applyLayout()
      if (!this.disposed) this.window.webContents.send(channels.devtoolsChanged, false)
    })
  }

  private publish(): void {
    if (this.disposed || this.statusTimer) return
    this.statusTimer = setTimeout(() => {
      this.statusTimer = undefined
      if (!this.window.isDestroyed()) this.window.webContents.send(channels.status, this.status)
    }, 60)
  }

  load(rawInput: PreviewInput): string {
    const input = normalizeInput(rawInput)
    this.disarmProtocol()
    this.preparing = true
    this.view.webContents.stop()
    this.input = input
    this.pendingDocument = undefined
    const generation = ++this.generation
    this.startedAt = performance.now()
    this.status = { phase: 'loading', url: input.url, title: '', elapsedMs: 0, networkErrors: 0, scriptErrors: 0, message: '' }
    this.publish()
    this.applyLayout()
    // Start a fresh document even for the same URL or a fragment-only edit. Also
    // remove service workers so an old page cannot serve its cached main HTML.
    void (async () => {
      await this.view.webContents.loadURL('about:blank')
      if (this.disposed || generation !== this.generation) return
      await this.previewSession.clearStorageData({ storages: ['serviceworkers', 'cachestorage'] })
      if (this.disposed || generation !== this.generation) return
      this.armProtocol(input)
      this.preparing = false
      await this.view.webContents.loadURL(input.url, { extraHeaders: 'Cache-Control: no-cache\n' })
    })().catch((error: Error) => {
      if (this.disposed || generation !== this.generation || error.message.includes('ERR_ABORTED')) return
      this.disarmProtocol()
      this.preparing = false
      this.status.phase = 'error'
      this.status.message = error.message.slice(0, 300)
      this.publish()
    })
    return input.url
  }

  stop(): void {
    this.generation++
    this.disarmProtocol()
    this.preparing = false
    this.pendingDocument = undefined
    this.view.webContents.stop()
    this.status.phase = 'stopped'
    this.status.message = '已停止加载。'
    this.publish()
  }

  private armProtocol(input: PreviewInput): void {
    const scheme = new URL(input.url).protocol.slice(0, -1)
    this.armedProtocol = scheme
    this.previewSession.protocol.handle(scheme, (request) => {
      if (request.method === 'GET' && this.pendingDocument === documentUrl(request.url)) {
        // Remove the override before Chromium creates the document's resource
        // loaders. CSS, scripts, redirects, cookies, streams, and fetch then use
        // the native network stack directly, without a main-process proxy.
        this.disarmProtocol()
        return new Response(input.html, {
          headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }
        })
      }
      return this.previewSession.fetch(request, { bypassCustomProtocolHandlers: true })
    })
  }

  private disarmProtocol(): void {
    if (this.armedProtocol) this.previewSession.protocol.unhandle(this.armedProtocol)
    this.armedProtocol = undefined
    this.pendingDocument = undefined
  }

  setLayout(layout: ViewLayout): void {
    this.layout = layout
    this.applyLayout()
  }

  private applyLayout(): void {
    if (!this.layout || this.disposed) return
    const [width, height] = this.window.getContentSize()
    const apply = (view: WebContentsView, bounds: ViewLayout['preview'], visible: boolean): void => {
      const x = Math.min(width, Math.max(0, Math.round(bounds.x)))
      const y = Math.min(height, Math.max(0, Math.round(bounds.y)))
      view.setBounds({ x, y, width: Math.max(0, Math.min(width - x, Math.round(bounds.width))), height: Math.max(0, Math.min(height - y, Math.round(bounds.height))) })
      view.setVisible(visible && !this.layout!.dragging && bounds.width > 0 && bounds.height > 0)
    }
    apply(this.view, this.layout.preview, Boolean(this.input))
    if (this.devToolsView) apply(this.devToolsView, this.layout.devtools ?? { x: 0, y: 0, width: 0, height: 0 }, this.devToolsOpen && Boolean(this.layout.devtools))
  }

  setDevTools(open: boolean): void {
    if (open) {
      if (!this.devToolsView || this.devToolsView.webContents.isDestroyed()) {
        this.devToolsView = new WebContentsView({ webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true } })
        this.devToolsView.setVisible(false)
        this.window.contentView.addChildView(this.devToolsView)
        this.view.webContents.setDevToolsWebContents(this.devToolsView.webContents)
      }
      if (!this.view.webContents.isDevToolsOpened()) this.view.webContents.openDevTools({ mode: 'detach', activate: false })
    }
    // Keep the inspector alive while collapsed, retaining its logs and selected tab.
    this.devToolsOpen = open
    this.applyLayout()
  }

  dispose(): void {
    this.disposed = true
    clearTimeout(this.statusTimer)
    this.disarmProtocol()
    this.previewSession.webRequest.onBeforeRequest(null)
    this.previewSession.webRequest.onErrorOccurred(null)
    this.previewSession.webRequest.onCompleted(null)
    if (this.devToolsView && !this.devToolsView.webContents.isDestroyed()) this.devToolsView.webContents.close()
    if (!this.view.webContents.isDestroyed()) this.view.webContents.close()
  }
}
