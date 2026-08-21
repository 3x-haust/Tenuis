import type { ThreeXhaustDesktopApi } from '../shared/types'

declare global {
  interface Window {
    threeXhaustDesktop: ThreeXhaustDesktopApi
  }
}
