import type { PreviewBridge } from '../shared/contracts'

declare global {
  interface Window { htmlPreview: PreviewBridge }
}
