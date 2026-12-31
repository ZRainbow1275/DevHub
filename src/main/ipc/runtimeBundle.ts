import type { AIAliasManager } from '../services/AIAliasManager'
import type { AITaskTracker } from '../services/AITaskTracker'
import type { PortScanner } from '../services/PortScanner'
import type { ScannerCache } from '../services/ScannerCache'
import type { SystemProcessScanner } from '../services/SystemProcessScanner'
import type { WindowManager } from '../services/WindowManager'
import type { MetricsCollector } from '../services/observability/MetricsCollector'
import type { SystemMetricsCollector } from '../services/monitor/SystemMetricsCollector'

export interface SharedMonitorRuntime {
  aiTaskTracker?: AITaskTracker
  aliasManager?: AIAliasManager
  canStartSupplementalMetrics?: () => boolean
  metricsCollector?: MetricsCollector
  systemMetricsCollector?: Pick<SystemMetricsCollector, 'sample' | 'getLast' | 'getLastUpdatedAt'>
  portScanner?: PortScanner
  processScanner?: SystemProcessScanner
  scannerCache?: ScannerCache
  windowManager?: WindowManager
}
