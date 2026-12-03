export interface PreviewInput {
  url: string
  html: string
}

export interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

export interface ViewLayout {
  preview: Bounds
  devtools: Bounds | null
  dragging: boolean
}

export interface PreviewStatus {
  phase: 'idle' | 'loading' | 'ready' | 'stopped' | 'error'
  url: string
  title: string
  elapsedMs: number
  networkErrors: number
  scriptErrors: number
  message: string
}

export type Result<T = undefined> = { ok: true; value: T } | { ok: false; error: string }
export type Command = 'preview' | 'open' | 'save' | 'focus-url' | 'toggle-devtools'

export interface PreviewBridge {
  preview(input: PreviewInput): Promise<Result<string>>
  stop(): void
  setLayout(layout: ViewLayout): void
  setDirty(dirty: boolean): void
  setDevTools(open: boolean): Promise<Result>
  openFile(): Promise<Result<{ name: string; html: string } | null>>
  saveFile(input: { name: string; html: string }): Promise<Result<string | null>>
  onStatus(callback: (status: PreviewStatus) => void): () => void
  onCommand(callback: (command: Command) => void): () => void
  onDevToolsChanged(callback: (open: boolean) => void): () => void
}

export const channels = {
  preview: 'preview:load',
  stop: 'preview:stop',
  layout: 'preview:layout',
  dirty: 'document:dirty',
  devtools: 'preview:devtools',
  devtoolsChanged: 'preview:devtools-changed',
  openFile: 'document:open',
  saveFile: 'document:save',
  status: 'preview:status',
  command: 'workspace:command'
} as const

export const MAX_HTML_BYTES = 10 * 1024 * 1024
