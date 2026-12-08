import type { KawanApi } from '../../electron/preload'
import type { TreeNode } from '../../electron/preload'

declare global {
  interface Window {
    kawan: KawanApi
  }
}

export const api = window.kawan
export type { TreeNode }
