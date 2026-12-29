import type React from 'react'
import {
  Camera,
  Cpu,
  Gamepad2,
  HardDrive,
  Laptop,
  Network,
  Printer,
  Radio,
  Router,
  Server,
  Smartphone,
  Tablet,
  Tv,
} from 'lucide-react'
import type { DeviceIconKind, DhcpClient } from '../types/dashboard'

export interface DeviceIconOption {
  id: DeviceIconKind
  label: string
  icon: React.FC<{ className?: string }>
}

export const DEVICE_ICON_OPTIONS: DeviceIconOption[] = [
  { id: 'laptop', label: 'Laptop / PC', icon: Laptop },
  { id: 'smartphone', label: 'Phone', icon: Smartphone },
  { id: 'tablet', label: 'Tablet', icon: Tablet },
  { id: 'server', label: 'Server', icon: Server },
  { id: 'camera', label: 'Camera', icon: Camera },
  { id: 'tv', label: 'Smart TV', icon: Tv },
  { id: 'router', label: 'Router', icon: Router },
  { id: 'ap', label: 'Access Point', icon: Radio },
  { id: 'switch', label: 'Switch', icon: Network },
  { id: 'nas', label: 'NAS / NVR', icon: HardDrive },
  { id: 'printer', label: 'Printer', icon: Printer },
  { id: 'gaming', label: 'Gaming', icon: Gamepad2 },
  { id: 'iot', label: 'Smart / IoT', icon: Cpu },
]

const ICON_MAP: Record<DeviceIconKind, React.FC<{ className?: string }>> = Object.fromEntries(
  DEVICE_ICON_OPTIONS.map((o) => [o.id, o.icon])
) as Record<DeviceIconKind, React.FC<{ className?: string }>>

export function guessClientIconKind(name: string): DeviceIconKind {
  const lower = name.toLowerCase()
  if (lower.includes('cam') || lower.includes('cctv') || lower.includes('ezviz') || lower.includes('tapo')) {
    return 'camera'
  }
  if (lower.includes('nvr') || lower.includes('nas') || lower.includes('synology')) {
    return 'nas'
  }
  if (lower.includes('server') || lower.includes('node') || lower.includes('stb') || lower.includes('arm') || lower.includes('pi')) {
    return 'server'
  }
  if (lower.includes('ipad') || lower.includes('tab')) {
    return 'tablet'
  }
  if (lower.includes('iphone') || lower.includes('android') || lower.includes('pixel') || lower.includes('galaxy') || lower.includes('phone')) {
    return 'smartphone'
  }
  if (lower.includes('tv') || lower.includes('chromecast') || lower.includes('roku') || lower.includes('appletv')) {
    return 'tv'
  }
  if (lower.includes('ps5') || lower.includes('xbox') || lower.includes('nintendo') || lower.includes('switch')) {
    return 'gaming'
  }
  if (lower.includes('printer') || lower.includes('epson') || lower.includes('canon') || lower.includes('brother')) {
    return 'printer'
  }
  if (lower.includes('esp') || lower.includes('tuya') || lower.includes('smart') || lower.includes('plug') || lower.includes('lamp') || lower.includes('iot')) {
    return 'iot'
  }
  if (lower.includes('router') || lower.includes('openwrt') || lower.includes('mikrotik')) {
    return 'router'
  }
  return 'laptop'
}

export function resolveClientIcon(
  client: Pick<DhcpClient, 'hostname' | 'alias' | 'icon' | 'deviceModel' | 'vendor'>
): React.FC<{ className?: string }> {
  if (client.icon && ICON_MAP[client.icon]) {
    return ICON_MAP[client.icon]
  }
  const hint = [client.alias, client.hostname, client.deviceModel, client.vendor]
    .filter(Boolean)
    .join(' ')
  const guessed = guessClientIconKind(hint)
  return ICON_MAP[guessed] || Laptop
}

export function getClientDisplayName(
  client: Pick<DhcpClient, 'hostname' | 'alias' | 'ip' | 'isStatic' | 'leaseType' | 'vendor'>
): string {
  const alias = client.alias?.trim()
  if (alias) return alias
  const host = client.hostname?.trim()
  if (host && host !== '*' && host.toLowerCase() !== 'unknown') return host
  const vendor = client.vendor?.trim()
  if (vendor) {
    if (vendor.toLowerCase() === 'network device') {
      return client.isStatic || client.leaseType === 'static' ? 'Static Host' : 'Network Device'
    }
    return /\bdevice\b/i.test(vendor) ? vendor : `${vendor} Device`
  }
  if (client.isStatic || client.leaseType === 'static') return 'Static Host'
  return client.ip
}

export function getDiscoveryProtoBadgeClass(proto?: string): string {
  const p = (proto || '').toUpperCase()
  if (p === 'LLDP' || p === 'CDP' || p === 'MNDP') {
    return 'bg-violet-500/15 text-violet-700 ring-1 ring-inset ring-violet-500/25 dark:text-violet-300'
  }
  if (p === 'MDNS') {
    return 'bg-cyan-500/15 text-cyan-700 ring-1 ring-inset ring-cyan-500/25 dark:text-cyan-300'
  }
  if (p === 'NBNS') {
    return 'bg-teal-500/15 text-teal-700 ring-1 ring-inset ring-teal-500/25 dark:text-teal-300'
  }
  if (p === 'HTTP') {
    return 'bg-sky-500/15 text-sky-700 ring-1 ring-inset ring-sky-500/25 dark:text-sky-300'
  }
  return 'bg-slate-500/12 text-slate-600 ring-1 ring-inset ring-slate-500/20 dark:text-slate-300'
}
