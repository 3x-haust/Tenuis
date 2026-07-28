import type { TenuisApi } from '../shared/types'

declare global {
  interface Window {
    tenuis: TenuisApi
  }
}
