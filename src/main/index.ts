import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, screen, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PreviewController } from './preview'
import { channels, MAX_HTML_BYTES, type Command, type Result, type ViewLayout } from '../shared/contracts'

if (process.env.HTML_PREVIEW_USER_DATA) app.setPath('userData', process.env.HTML_PREVIEW_USER_DATA)
app.setName('HTML Preview')
nativeTheme.themeSource = 'dark'

let window: BrowserWindow | null = null
let preview: PreviewController | null = null
let dirty = false
let closing = false
const rendererFile = join(__dirname, '../renderer/index.html')
const rendererUrl = process.env.ELECTRON_RENDERER_URL

function trusted(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return Boolean(window && event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame &&
    (rendererUrl ? event.senderFrame?.url.startsWith(`${rendererUrl}/`) || event.senderFrame?.url === rendererUrl :
      event.senderFrame?.url === pathToFileURL(rendererFile).href))
}

function handle<T>(channel: string, action: (...args: any[]) => T | Promise<T>): void {
  ipcMain.handle(channel, async (event, ...args): Promise<Result<T>> => {
    if (!trusted(event)) return { ok: false, error: '无效的界面请求。' }
    try { return { ok: true, value: await action(...args) } }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : '操作失败，请重试。' } }
  })
}

async function confirmDiscard(): Promise<boolean> {
  if (!dirty || !window) return true
  const result = await dialog.showMessageBox(window, {
    type: 'question', title: '保留当前 HTML？', message: '当前 HTML 有尚未保存的更改。',
    detail: '选择返回后，可使用 Ctrl+S 保存文件。', buttons: ['返回编辑', '放弃更改'], defaultId: 0, cancelId: 0, noLink: true
  })
  return result.response === 1
}

function validLayout(value: ViewLayout): boolean {
  const validBounds = (bounds: ViewLayout['preview']): boolean => Boolean(bounds &&
    ['x', 'y', 'width', 'height'].every((key) => Number.isFinite(bounds[key as keyof typeof bounds])))
  return Boolean(value && typeof value.dragging === 'boolean' && validBounds(value.preview) &&
    (value.devtools === null || validBounds(value.devtools)))
}

function sendCommand(command: Command): void {
  if (window && !window.isDestroyed()) window.webContents.send(channels.command, command)
}

function installMenu(): void {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
    { label: '文件', submenu: [
      { label: '打开 HTML…', accelerator: 'CmdOrCtrl+O', click: () => sendCommand('open') },
      { label: '保存 HTML…', accelerator: 'CmdOrCtrl+S', click: () => sendCommand('save') },
      { type: 'separator' }, { role: 'close' }
    ] },
    { label: '编辑', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: '视图', submenu: [
      { label: '预览 HTML', accelerator: 'CmdOrCtrl+Enter', click: () => sendCommand('preview') },
      { label: '聚焦 URL', accelerator: 'CmdOrCtrl+L', click: () => sendCommand('focus-url') },
      { label: '开发者工具', accelerator: 'F12', click: () => sendCommand('toggle-devtools') },
      { type: 'separator' }, { role: 'togglefullscreen' }
    ] }
  ]))
}

function createWindow(): void {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize
  window = new BrowserWindow({
    title: 'HTML Preview', width: Math.min(1460, width - 64), height: Math.min(940, height - 64),
    minWidth: 900, minHeight: 600, show: false, backgroundColor: '#15181e', autoHideMenuBar: true,
    icon: join(__dirname, '../../resources/icon.png'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'), contextIsolation: true, sandbox: true,
      nodeIntegration: false, spellcheck: false, navigateOnDragDrop: false
    }
  })
  dirty = false
  closing = false
  preview = new PreviewController(window)
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-attach-webview', (event) => event.preventDefault())
  window.webContents.on('page-title-updated', (event) => event.preventDefault())
  window.once('ready-to-show', () => window?.show())
  window.on('close', (event) => {
    if (!dirty || closing) return
    event.preventDefault()
    void confirmDiscard().then((discard) => {
      if (discard && window) { closing = true; window.close() }
    })
  })
  window.on('closed', () => {
    preview?.dispose()
    preview = null
    window = null
  })
  const loaded = rendererUrl ? window.loadURL(rendererUrl) : window.loadFile(rendererFile)
  void loaded.catch((error) => { console.error('Could not load workspace:', error); app.quit() })
}

app.whenReady().then(() => {
  installMenu()
  handle(channels.preview, (input) => preview!.load(input))
  handle(channels.devtools, (open) => {
    if (typeof open !== 'boolean') throw new Error('无效的开发者工具状态。')
    preview!.setDevTools(open)
  })
  handle(channels.openFile, async () => {
    if (!await confirmDiscard()) return null
    const result = await dialog.showOpenDialog(window!, {
      title: '打开 HTML', properties: ['openFile'], filters: [{ name: 'HTML', extensions: ['html', 'htm'] }, { name: '所有文件', extensions: ['*'] }]
    })
    if (result.canceled || !result.filePaths[0]) return null
    const file = result.filePaths[0]
    if ((await stat(file)).size > MAX_HTML_BYTES) throw new Error('HTML 文件超过 10 MB。')
    const html = await readFile(file, 'utf8')
    return { name: basename(file), html: html.replace(/^\uFEFF/, '') }
  })
  handle(channels.saveFile, async (input: { name: string; html: string }) => {
    if (!input || typeof input.html !== 'string' || typeof input.name !== 'string') throw new Error('无效的文件内容。')
    if (Buffer.byteLength(input.html, 'utf8') > MAX_HTML_BYTES) throw new Error('HTML 文件超过 10 MB。')
    const result = await dialog.showSaveDialog(window!, {
      title: '保存 HTML', defaultPath: basename(input.name) || 'preview.html', filters: [{ name: 'HTML', extensions: ['html', 'htm'] }]
    })
    if (result.canceled || !result.filePath) return null
    await writeFile(result.filePath, input.html, 'utf8')
    return basename(result.filePath)
  })
  ipcMain.on(channels.layout, (event, value) => { if (trusted(event) && validLayout(value)) preview?.setLayout(value) })
  ipcMain.on(channels.stop, (event) => { if (trusted(event)) preview?.stop() })
  ipcMain.on(channels.dirty, (event, value) => { if (trusted(event) && typeof value === 'boolean') dirty = value })
  createWindow()
  app.on('activate', () => { if (!window) createWindow() })
})

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
