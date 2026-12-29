import type { LuciPaths, QuickAppLink } from '../types/dashboard'
import { DEFAULT_QUICK_APPS, DEFAULT_SETTINGS } from './mockData'

export function isEmbeddedInFrame(): boolean {
  if (typeof window === 'undefined') return false
  try {
    if (window.self !== window.top) return true
  } catch {
    return true
  }
  return new URLSearchParams(window.location.search).get('embed') === '1'
}

export function isServedFromRouter(): boolean {
  if (typeof window === 'undefined') return false
  const host = window.location.hostname
  return Boolean(host && host !== 'localhost' && host !== '127.0.0.1')
}

export function getActiveRouterOrigin(configuredUrl?: string): string {
  if (isServedFromRouter()) {
    return window.location.origin
  }
  const cleaned = (configuredUrl || DEFAULT_SETTINGS.routerUrl).replace(/\/+$/, '')
  return cleaned || DEFAULT_SETTINGS.routerUrl
}

export function resolveLuciPath(path: string, luciPaths?: LuciPaths): string {
  if (path === '/cgi-bin/luci/admin/status/routes' && luciPaths?.routes) {
    return luciPaths.routes
  }
  if (path === '/cgi-bin/luci/admin/status/syslog') {
    return luciPaths?.syslog || '/cgi-bin/luci/admin/status/logs/syslog'
  }
  if (path === '/cgi-bin/luci/admin/system/mounts' && luciPaths?.mounts) {
    return luciPaths.mounts
  }
  return path
}

export function resolveRouterLink(
  rawUrl: string,
  configuredRouterUrl?: string,
  luciPaths?: LuciPaths
): string {
  const origin = getActiveRouterOrigin(configuredRouterUrl)
  const trimmed = (rawUrl || '').trim()
  if (!trimmed) return origin

  // Relative router path
  if (trimmed.startsWith('/')) {
    return `${origin}${resolveLuciPath(trimmed, luciPaths)}`
  }

  try {
    const parsed = new URL(trimmed)
    // Rebase same-router LuCI/dashboard paths to the active origin so switching LAN/WAN/VPN never breaks links
    if (parsed.pathname.startsWith('/cgi-bin/luci') || parsed.pathname.startsWith('/dashboard')) {
      const fixedPath = resolveLuciPath(parsed.pathname, luciPaths)
      return `${origin}${fixedPath}${parsed.search}${parsed.hash}`
    }
    return trimmed
  } catch {
    return trimmed
  }
}

export function getLinkTarget(url: string): '_top' | '_blank' {
  if (isEmbeddedInFrame()) {
    try {
      const parsed = new URL(url, typeof window !== 'undefined' ? window.location.origin : 'http://192.168.1.1')
      if (
        typeof window !== 'undefined' &&
        parsed.origin === window.location.origin &&
        (parsed.pathname.startsWith('/cgi-bin/luci') || parsed.pathname.startsWith('/dashboard'))
      ) {
        return '_top'
      }
    } catch {
      // Fall through to _blank
    }
  }
  return '_blank'
}

export function buildDefaultQuickApps(
  configuredRouterUrl?: string,
  luciPaths?: LuciPaths
): QuickAppLink[] {
  return DEFAULT_QUICK_APPS.map((app) => ({
    ...app,
    url: resolveRouterLink(app.url, configuredRouterUrl, luciPaths),
  }))
}

export function formatCpuArch(cpuArch?: string, targetPlatform?: string): string {
  const arch = (cpuArch || '').toLowerCase()
  const target = (targetPlatform || '').toLowerCase()

  if (arch === 'x86_64' || target.startsWith('x86/64')) return 'x86_64'
  if (arch === 'i386' || arch === 'i686' || target.startsWith('x86/')) return 'x86'
  if (arch === 'aarch64' || arch === 'arm64') return 'ARM64'
  if (arch.startsWith('arm')) return 'ARM'
  if (arch.startsWith('mips')) return 'MIPS'
  if (arch.startsWith('riscv')) return 'RISC-V'
  if (cpuArch && cpuArch.trim()) return cpuArch.trim()
  if (targetPlatform && targetPlatform.trim()) return targetPlatform.trim()
  return 'CPU'
}
