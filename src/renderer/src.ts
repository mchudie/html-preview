import { basicSetup } from 'codemirror'
import { html } from '@codemirror/lang-html'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { indentWithTab } from '@codemirror/commands'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { openSearchPanel } from '@codemirror/search'
import { tags } from '@lezer/highlight'
import { createIcons, CodeXml, FolderOpen, Save, Play, Globe, Square, X, Search, WrapText, PanelTop, Terminal, ChevronUp } from 'lucide'
import type { PreviewStatus } from '../shared/contracts'
import { sampleHtml } from './sample'
import './styles.css'

const $ = <T extends HTMLElement>(selector: string): T => document.querySelector<T>(selector)!
const api = window.htmlPreview
createIcons({ icons: { CodeXml, FolderOpen, Save, Play, Globe, Square, X, Search, WrapText, PanelTop, Terminal, ChevronUp }, attrs: { 'stroke-width': 1.7 } })

const urlInput = $<HTMLInputElement>('#url-input')
const workspace = $('#workspace')
const previewHost = $('#preview-host')
const devtoolsHost = $('#devtools-host')
const verticalSplitter = $('#vertical-splitter')
const devtoolsSplitter = $('#devtools-splitter')
const wrap = new Compartment()
let wrapping = true
let fileName = '示例.html'
let savedHtml = sampleHtml
let lineEnding = '\n'
let lastPreviewHtml = ''
let lastPreviewUrl = ''
let devtoolsOpen = false
let dragging = false
let split = 46
let devtoolsHeight = 260
let pendingLayout = 0
let currentStatus: PreviewStatus | undefined
let previousDirty = false
let fileOperation = false

try {
  const stored = JSON.parse(localStorage.getItem('layout') ?? '{}')
  if (Number.isFinite(stored.split)) split = Math.min(70, Math.max(25, stored.split))
  if (Number.isFinite(stored.devtoolsHeight)) devtoolsHeight = Math.min(600, Math.max(160, stored.devtoolsHeight))
} catch { /* A bad layout preference should never stop the editor. */ }

const editorTheme = EditorView.theme({
  '&': { height: '100%', color: '#c7ced9', backgroundColor: '#171b22' },
  '.cm-scroller': { fontFamily: '"Cascadia Code", "SFMono-Regular", Consolas, monospace', fontSize: '13px', lineHeight: '1.7' },
  '.cm-content': { padding: '16px 0', caretColor: '#a7d9bc' },
  '.cm-line': { padding: '0 16px 0 8px' },
  '.cm-gutters': { backgroundColor: '#171b22', color: '#566171', border: 'none', minWidth: '44px' },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 8px 0 14px' },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: '#1e242d' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': { backgroundColor: '#344d4c !important' },
  '.cm-cursor': { borderLeftColor: '#a7d9bc' },
  '.cm-foldPlaceholder': { backgroundColor: '#26312e', border: 'none', color: '#94bfa5' },
  '.cm-panels': { backgroundColor: '#20262f', color: '#c7ced9' },
  '.cm-search': { padding: '8px', fontFamily: 'inherit' },
  '.cm-textfield': { background: '#171b22', color: '#e5e9ef', border: '1px solid #3a4452', borderRadius: '4px' },
  '.cm-button': { background: '#313b47', color: '#e5e9ef', border: '1px solid #485464', borderRadius: '4px' },
  '.cm-tooltip': { backgroundColor: '#252c36', border: '1px solid #414c5a' },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': { background: '#3b544a' }
}, { dark: true })

const colors = HighlightStyle.define([
  { tag: tags.tagName, color: '#e0a18f' },
  { tag: tags.attributeName, color: '#d0bd83' },
  { tag: tags.attributeValue, color: '#a3cba9' },
  { tag: tags.string, color: '#a3cba9' },
  { tag: tags.keyword, color: '#b9a8d9' },
  { tag: tags.comment, color: '#657385' },
  { tag: tags.number, color: '#d5b28e' },
  { tag: tags.propertyName, color: '#9abfd2' },
  { tag: tags.angleBracket, color: '#84919e' },
  { tag: tags.definition(tags.variableName), color: '#b8cad7' }
])

const editor = new EditorView({
  parent: $('#editor'),
  state: EditorState.create({ doc: sampleHtml, extensions: [
    basicSetup, html(), editorTheme, syntaxHighlighting(colors), keymap.of([indentWithTab]),
    wrap.of(EditorView.lineWrapping), EditorView.contentAttributes.of({ 'aria-label': 'HTML 源码', spellcheck: 'false' }),
    EditorView.updateListener.of((update) => {
      if (update.docChanged || update.selectionSet) updateEditorStatus()
      if (update.docChanged) updateDirty()
    })
  ] })
})

function updateEditorStatus(): void {
  const cursor = editor.state.selection.main.head
  const line = editor.state.doc.lineAt(cursor)
  $('#cursor-position').textContent = `行 ${line.number}，列 ${cursor - line.from + 1}`
  $('#document-size').textContent = `${editor.state.doc.lines} 行`
}

function updateDirty(): void {
  const dirty = editor.state.doc.toString() !== savedHtml
  $('#dirty-indicator').hidden = !dirty
  if (dirty !== previousDirty) { api.setDirty(dirty); previousDirty = dirty }
  renderStatus()
}

function showNotice(message: string): void {
  $('#notice-text').textContent = message
  $('#notice').hidden = false
  scheduleLayout()
}

function dismissNotice(): void {
  $('#notice').hidden = true
  scheduleLayout()
}

async function runPreview(): Promise<void> {
  dismissNotice()
  const content = editor.state.doc.toString()
  const result = await api.preview({ url: urlInput.value, html: content })
  if (!result.ok) { showNotice(result.error); return }
  urlInput.value = result.value
  lastPreviewUrl = result.value
  lastPreviewHtml = content
  previewHost.classList.add('has-preview')
  scheduleLayout()
}

function renderStatus(): void {
  const status = currentStatus
  if (!status) return
  const stale = editor.state.doc.toString() !== lastPreviewHtml || urlInput.value.trim() !== lastPreviewUrl
  const labels = { idle: '就绪', loading: '加载中', ready: '已加载', stopped: '已停止', error: '加载失败' }
  $('#load-badge').dataset.phase = status.phase
  $('#load-badge b').textContent = labels[status.phase]
  $('#stop-preview').hidden = status.phase !== 'loading'
  $('#run-preview').classList.toggle('loading', status.phase === 'loading')
  $('#status-text').textContent = stale ? '内容已修改 · Ctrl+Enter 更新预览' : status.phase === 'ready' ? '预览已更新' : labels[status.phase]
  $('#status-detail').textContent = status.phase === 'ready' && status.elapsedMs ? `${status.elapsedMs} ms` : ''
  const errors = status.networkErrors + status.scriptErrors
  $('#issue-count').textContent = errors ? `网络 ${status.networkErrors} · 控制台 ${status.scriptErrors}` : '无异常'
  $('#issue-count').classList.toggle('has-errors', errors > 0)
  $('#issue-count').title = status.message || '展开 DevTools 查看 Console 和 Network'
  const location = $('#preview-location')
  location.textContent = status.url.replace(/^https?:\/\//, '')
  location.title = status.url
  if (status.phase === 'error') showNotice(status.message)
}

function rect(element: HTMLElement): { x: number; y: number; width: number; height: number } {
  const { x, y, width, height } = element.getBoundingClientRect()
  return { x, y, width, height }
}

function sendLayout(): void {
  pendingLayout = 0
  api.setLayout({ preview: rect(previewHost), devtools: devtoolsOpen ? rect(devtoolsHost) : null, dragging })
}

function scheduleLayout(): void {
  if (!pendingLayout) pendingLayout = requestAnimationFrame(sendLayout)
}

function applyDimensions(): void {
  const available = workspace.clientWidth
  const minPercent = 280 / Math.max(1, available) * 100
  split = Math.min(70, 100 - minPercent, Math.max(25, minPercent, split))
  const maxHeight = Math.max(160, $('#preview-pane').clientHeight - 230)
  devtoolsHeight = Math.max(160, Math.min(maxHeight, devtoolsHeight))
  workspace.style.setProperty('--editor-width', `${split}%`)
  workspace.style.setProperty('--devtools-height', `${devtoolsHeight}px`)
  verticalSplitter.setAttribute('aria-valuenow', String(Math.round(split)))
  devtoolsSplitter.setAttribute('aria-valuenow', String(Math.round(devtoolsHeight)))
  devtoolsSplitter.setAttribute('aria-valuemax', String(maxHeight))
  scheduleLayout()
}

function rememberLayout(): void {
  try { localStorage.setItem('layout', JSON.stringify({ split, devtoolsHeight })) } catch { /* Layout persistence is optional. */ }
}

async function toggleDevTools(): Promise<void> {
  const open = !devtoolsOpen
  const result = await api.setDevTools(open)
  if (!result.ok) { showNotice(result.error); return }
  setDevToolsVisible(open)
}

function setDevToolsVisible(open: boolean): void {
  devtoolsOpen = open
  devtoolsHost.hidden = !open
  devtoolsSplitter.hidden = !open
  $('#toggle-devtools').setAttribute('aria-expanded', String(open))
  $('#devtools-chevron').classList.toggle('expanded', open)
  applyDimensions()
}

function installSplitter(element: HTMLElement, axis: 'x' | 'y'): void {
  let activePointer: number | null = null
  const move = (event: PointerEvent): void => {
    if (event.pointerId !== activePointer || !(event.buttons & 1)) return
    if (axis === 'x') {
      const bounds = workspace.getBoundingClientRect()
      split = (event.clientX - bounds.x) / bounds.width * 100
    } else {
      devtoolsHeight = $('#preview-pane').getBoundingClientRect().bottom - event.clientY - 36
    }
    applyDimensions()
  }
  const finish = (event?: PointerEvent): void => {
    if (activePointer === null || (event && event.pointerId !== activePointer)) return
    const pointer = activePointer
    activePointer = null
    window.removeEventListener('pointermove', move, true)
    window.removeEventListener('pointerup', finish, true)
    window.removeEventListener('pointercancel', finish, true)
    window.removeEventListener('keydown', cancelKey, true)
    document.removeEventListener('visibilitychange', cancelHidden)
    if (element.hasPointerCapture(pointer)) element.releasePointerCapture(pointer)
    dragging = false
    document.body.classList.remove('dragging', 'dragging-x', 'dragging-y')
    scheduleLayout()
    rememberLayout()
  }
  const cancelKey = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    finish()
  }
  const cancelHidden = (): void => { if (document.hidden) finish() }
  element.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || dragging) return
    event.preventDefault()
    activePointer = event.pointerId
    element.setPointerCapture(event.pointerId)
    // Hiding a native sibling can silently drop DOM pointer capture on Linux.
    // Follow this drag at the window level so retargeted move/up events still
    // resize the pane and restore both native views when the drag ends.
    window.addEventListener('pointermove', move, true)
    window.addEventListener('pointerup', finish, true)
    window.addEventListener('pointercancel', finish, true)
    window.addEventListener('keydown', cancelKey, true)
    document.addEventListener('visibilitychange', cancelHidden)
    dragging = true
    document.body.classList.add('dragging', `dragging-${axis}`)
    // Native views sit above the DOM; hiding them exposes the shell to input.
    sendLayout()
  })
  element.addEventListener('keydown', (event) => {
    if (axis === 'x' && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
      event.preventDefault(); split += event.key === 'ArrowLeft' ? -2 : 2
    } else if (axis === 'y' && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault(); devtoolsHeight += event.key === 'ArrowUp' ? 24 : -24
    } else return
    applyDimensions(); rememberLayout()
  })
  element.addEventListener('dblclick', () => {
    if (axis === 'x') split = 46
    else devtoolsHeight = 260
    applyDimensions(); rememberLayout()
  })
}

async function openFile(): Promise<void> {
  if (fileOperation) return
  fileOperation = true
  try {
    const result = await api.openFile()
    if (!result.ok) { showNotice(result.error); return }
    if (!result.value) return
    lineEnding = result.value.html.includes('\r\n') ? '\r\n' : result.value.html.includes('\r') ? '\r' : '\n'
    savedHtml = result.value.html.replace(/\r\n?/g, '\n')
    fileName = result.value.name
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: savedHtml }, selection: { anchor: 0 } })
    $('#file-name').textContent = fileName
    updateDirty()
    editor.focus()
    dismissNotice()
  } finally { fileOperation = false }
}

async function saveFile(): Promise<void> {
  if (fileOperation) return
  fileOperation = true
  const content = editor.state.doc.toString()
  try {
    const result = await api.saveFile({ name: fileName, html: content.replace(/\n/g, lineEnding) })
    if (!result.ok) { showNotice(result.error); return }
    if (!result.value) return
    savedHtml = content
    fileName = result.value
    $('#file-name').textContent = fileName
    updateDirty()
    dismissNotice()
  } finally { fileOperation = false }
}

$('#preview-form').addEventListener('submit', (event) => { event.preventDefault(); void runPreview() })
$('#open-file').addEventListener('click', () => void openFile())
$('#save-file').addEventListener('click', () => void saveFile())
$('#stop-preview').addEventListener('click', () => api.stop())
$('#dismiss-notice').addEventListener('click', dismissNotice)
$('#toggle-devtools').addEventListener('click', () => void toggleDevTools())
$('#issue-count').addEventListener('click', () => { if (!devtoolsOpen) void toggleDevTools() })
$('#find-text').addEventListener('click', () => { openSearchPanel(editor) })
$('#toggle-wrap').addEventListener('click', () => {
  wrapping = !wrapping
  editor.dispatch({ effects: wrap.reconfigure(wrapping ? EditorView.lineWrapping : []) })
  $('#toggle-wrap').classList.toggle('active', wrapping)
  $('#toggle-wrap').setAttribute('aria-pressed', String(wrapping))
})
urlInput.addEventListener('input', renderStatus)
api.onStatus((status) => { currentStatus = status; renderStatus() })
api.onDevToolsChanged(setDevToolsVisible)
api.onCommand((command) => {
  if (command === 'preview') void runPreview()
  if (command === 'open') void openFile()
  if (command === 'save') void saveFile()
  if (command === 'toggle-devtools') void toggleDevTools()
  if (command === 'focus-url') { urlInput.focus(); urlInput.select() }
})
installSplitter(verticalSplitter, 'x')
installSplitter(devtoolsSplitter, 'y')
new ResizeObserver(() => { applyDimensions() }).observe(workspace)
new ResizeObserver(scheduleLayout).observe(previewHost)
new ResizeObserver(scheduleLayout).observe(devtoolsHost)
window.addEventListener('resize', applyDimensions)
updateEditorStatus()
applyDimensions()
void runPreview()
