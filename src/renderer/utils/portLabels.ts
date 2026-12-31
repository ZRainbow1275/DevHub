/**
 * Common port-to-service label mapping.
 * Used by PortView and PortFocusPanel to display human-readable service names.
 */
import i18n from '../i18n'
import type { TranslationKey } from '../i18n/keys'

export const COMMON_PORT_LABEL_KEYS: Record<number, TranslationKey> = {
  // 标准协议
  20: 'monitor.port.services.20',
  21: 'monitor.port.services.21',
  22: 'monitor.port.services.22',
  23: 'monitor.port.services.23',
  25: 'monitor.port.services.25',
  53: 'monitor.port.services.53',
  67: 'monitor.port.services.67',
  68: 'monitor.port.services.68',
  69: 'monitor.port.services.69',
  80: 'monitor.port.services.80',
  110: 'monitor.port.services.110',
  119: 'monitor.port.services.119',
  123: 'monitor.port.services.123',
  135: 'monitor.port.services.135',
  137: 'monitor.port.services.137',
  138: 'monitor.port.services.138',
  139: 'monitor.port.services.139',
  143: 'monitor.port.services.143',
  161: 'monitor.port.services.161',
  162: 'monitor.port.services.162',
  389: 'monitor.port.services.389',
  443: 'monitor.port.services.443',
  445: 'monitor.port.services.445',
  465: 'monitor.port.services.465',
  514: 'monitor.port.services.514',
  587: 'monitor.port.services.587',
  636: 'monitor.port.services.636',
  993: 'monitor.port.services.993',
  995: 'monitor.port.services.995',

  // 数据库
  1433: 'monitor.port.services.1433',
  1521: 'monitor.port.services.1521',
  3306: 'monitor.port.services.3306',
  5432: 'monitor.port.services.5432',
  5672: 'monitor.port.services.5672',
  6379: 'monitor.port.services.6379',
  6380: 'monitor.port.services.6380',
  8529: 'monitor.port.services.8529',
  9042: 'monitor.port.services.9042',
  9200: 'monitor.port.services.9200',
  9300: 'monitor.port.services.9300',
  11211: 'monitor.port.services.11211',
  15672: 'monitor.port.services.15672',
  27017: 'monitor.port.services.27017',
  27018: 'monitor.port.services.27018',
  28015: 'monitor.port.services.28015',

  // 开发服务器
  3000: 'monitor.port.services.3000',
  3001: 'monitor.port.services.3001',
  4000: 'monitor.port.services.4000',
  4200: 'monitor.port.services.4200',
  4321: 'monitor.port.services.4321',
  5000: 'monitor.port.services.5000',
  5173: 'monitor.port.services.5173',
  5174: 'monitor.port.services.5174',
  8000: 'monitor.port.services.8000',
  8080: 'monitor.port.services.8080',
  8443: 'monitor.port.services.8443',
  8888: 'monitor.port.services.8888',
  9000: 'monitor.port.services.9000',
  9229: 'monitor.port.services.9229',
  24678: 'monitor.port.services.24678',
  35729: 'monitor.port.services.35729',

  // 基础设施 / DevOps
  2375: 'monitor.port.services.2375',
  2376: 'monitor.port.services.2376',
  2379: 'monitor.port.services.2379',
  2380: 'monitor.port.services.2380',
  3389: 'monitor.port.services.3389',
  5601: 'monitor.port.services.5601',
  6443: 'monitor.port.services.6443',
  8081: 'monitor.port.services.8081',
  9090: 'monitor.port.services.9090',
  9093: 'monitor.port.services.9093',
  9100: 'monitor.port.services.9100',
  9418: 'monitor.port.services.9418',
  10250: 'monitor.port.services.10250',
  16686: 'monitor.port.services.16686',

  // 消息队列 / 中间件
  1883: 'monitor.port.services.1883',
  4369: 'monitor.port.services.4369',
  9092: 'monitor.port.services.9092',
  2181: 'monitor.port.services.2181',

  // 代理 / Web 服务器
  8001: 'monitor.port.services.8001',
  8444: 'monitor.port.services.8444',
  9443: 'monitor.port.services.9443',
}

/**
 * Get the service label for a port number, or null if unknown.
 */
export function getPortLabel(port: number): string | null {
  const key = COMMON_PORT_LABEL_KEYS[port]
  return key ? String(i18n.t(key)) : null
}

// ============ Port Security Classification ============

export type PortSecurityCategory = 'external' | 'privileged' | 'ephemeral' | 'normal'

export interface PortSecurityInfo {
  category: PortSecurityCategory
  label: string
  description: string
}

/**
 * Classify port security characteristics.
 *
 * @param port - Port number
 * @param isExternalFacing - Whether the port is bound to a non-localhost address
 */
export function getPortSecurityInfo(port: number, isExternalFacing: boolean): PortSecurityInfo {
  if (isExternalFacing) {
    return {
      category: 'external',
      label: String(i18n.t('monitor.port.securityInfo.external.label')),
      description: String(i18n.t('monitor.port.securityInfo.external.description'))
    }
  }
  if (port < 1024) {
    return {
      category: 'privileged',
      label: String(i18n.t('monitor.port.securityInfo.privileged.label')),
      description: String(i18n.t('monitor.port.securityInfo.privileged.description'))
    }
  }
  if (port >= 49152) {
    return {
      category: 'ephemeral',
      label: String(i18n.t('monitor.port.securityInfo.ephemeral.label')),
      description: String(i18n.t('monitor.port.securityInfo.ephemeral.description'))
    }
  }
  return {
    category: 'normal',
    label: '',
    description: ''
  }
}
