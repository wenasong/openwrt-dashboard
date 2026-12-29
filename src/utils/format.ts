import type { NetworkInterface } from '../types/dashboard'

const WAN_PRIORITY = ['wan', 'wanb', 'wan2', 'wan3', 'wan4', 'wwan']

export function pickActiveWan(interfaces: NetworkInterface[]): NetworkInterface | undefined {
  if (!Array.isArray(interfaces) || interfaces.length === 0) return undefined
  for (const id of WAN_PRIORITY) {
    const match = interfaces.find((i) => i.id === id && i.status === 'up')
    if (match) return match
  }
  const anyUpWan = interfaces.find(
    (i) => i.status === 'up' && i.id !== 'lan' && i.id !== 'loopback' && Boolean(i.gateway)
  )
  if (anyUpWan) return anyUpWan
  for (const id of WAN_PRIORITY) {
    const match = interfaces.find((i) => i.id === id)
    if (match) return match
  }
  return interfaces[0]
}

export function formatUptime(seconds: number): string {
  const safe = Number.isFinite(seconds) ? seconds : 0
  const s = Math.max(0, Math.floor(safe))
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  if (d > 0) return `${d}d ${h}h ${m}m ${sec}s`
  if (h > 0) return `${h}h ${m}m ${sec}s`
  return `${m}m ${sec}s`
}

export function formatShortUptime(seconds: number): string {
  const safe = Number.isFinite(seconds) ? seconds : 0
  const s = Math.max(0, Math.floor(safe))
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (d > 0) return `${d}d ${h}h`
  if (h > 0) return `${h}h ${m}m`
  return `${m}m`
}

export function formatMb(mb: number): string {
  const safe = Number.isFinite(mb) ? Math.max(0, mb) : 0
  if (safe >= 1024) {
    return `${(safe / 1024).toFixed(2)} GB`
  }
  return `${Math.round(safe)} MB`
}

export function formatMbps(mbps: number): string {
  const safe = Number.isFinite(mbps) ? Math.max(0, mbps) : 0
  if (safe < 1) {
    return `${Math.round(safe * 1000)} Kbps`
  }
  return `${safe.toFixed(1)} Mbps`
}

export function maskIp(ip: string): string {
  if (!ip || typeof ip !== 'string') return '•••.•••.•••.•••'
  const parts = ip.split('.')
  if (parts.length !== 4) return '•••.•••.•••.•••'
  return `${parts[0]}.${parts[1]}.•••.•••`
}

export function tempStatus(tempC: number): {
  label: string
  tone: 'emerald' | 'amber' | 'rose'
} {
  const safe = Number.isFinite(tempC) ? tempC : 0
  if (safe >= 70) return { label: 'Hot', tone: 'rose' }
  if (safe >= 60) return { label: 'Warm', tone: 'amber' }
  return { label: 'Nominal', tone: 'emerald' }
}
