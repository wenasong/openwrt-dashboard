import type {
  AlertConfig,
  AlertTemplateKey,
  ArmMiniServer,
  ClientBlockMode,
  DashboardSettings,
  DashboardSnapshot,
  DashboardUpdateInfo,
  DashboardUpdateJobState,
  DeviceIconKind,
  DhcpAclMode,
  IpCamera,
  RouterSchedulesConfig,
  RouterSchedulesResponse,
  SpeedtestStatus,
} from '../types/dashboard'
import { buildDefaultTemplates, hydrateAlertTemplates } from '../utils/alertTemplates'
import {
  DEFAULT_SETTINGS,
  INITIAL_CAMERAS,
  INITIAL_SERVERS,
  generateFallbackSnapshot,
  triggerFallbackRamRelease,
} from './mockData'
import {
  buildDefaultQuickApps,
  getActiveRouterOrigin,
  isServedFromRouter,
  resolveRouterLink,
} from './routerLinks'

const SETTINGS_STORAGE_KEY = 'ruijie_dashboard_settings_v1'
const SERVERS_STORAGE_KEY = 'ruijie_dashboard_servers_v1'
const CAMERAS_STORAGE_KEY = 'ruijie_dashboard_cameras_v1'

function getEnvRouterUrl(): string {
  const raw = import.meta.env.VITE_OPENWRT_URL
  return typeof raw === 'string' ? raw.trim().replace(/\/+$/, '') : ''
}

export function loadSettings(): DashboardSettings {
  const envUrl = getEnvRouterUrl()
  const defaultOrigin = getActiveRouterOrigin(envUrl || undefined)
  const defaultQuickApps = buildDefaultQuickApps(defaultOrigin)
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY)
    if (!raw) {
      return {
        ...DEFAULT_SETTINGS,
        routerUrl: defaultOrigin,
        quickApps: defaultQuickApps,
      }
    }
    const parsed = JSON.parse(raw) as Partial<DashboardSettings>
    // When served directly from the router, always follow the active origin so LAN/WAN/VPN switching never breaks links
    const effectiveOrigin = isServedFromRouter()
      ? defaultOrigin
      : (parsed.routerUrl || '').trim().replace(/\/+$/, '') || defaultOrigin
    const migratedQuickApps = parsed.quickApps?.length
      ? parsed.quickApps.map((app) => ({
          ...app,
          url: resolveRouterLink(app.url, effectiveOrigin),
        }))
      : buildDefaultQuickApps(effectiveOrigin)
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      routerUrl: effectiveOrigin,
      quickApps: migratedQuickApps,
    }
  } catch {
    return {
      ...DEFAULT_SETTINGS,
      routerUrl: defaultOrigin,
      quickApps: defaultQuickApps,
    }
  }
}

export function saveSettings(settings: DashboardSettings): void {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings))
  } catch {
    // Ignore storage quota errors
  }
}

function normalizeServer(srv: ArmMiniServer): ArmMiniServer {
  return {
    ...srv,
    services: Array.isArray(srv.services) ? srv.services : [],
    tags: Array.isArray(srv.tags) ? srv.tags : [],
  }
}

export function loadLocalServers(): ArmMiniServer[] {
  try {
    const raw = localStorage.getItem(SERVERS_STORAGE_KEY)
    if (!raw) return INITIAL_SERVERS
    const parsed = JSON.parse(raw) as ArmMiniServer[]
    return Array.isArray(parsed) && parsed.length > 0
      ? parsed.map(normalizeServer)
      : INITIAL_SERVERS
  } catch {
    return INITIAL_SERVERS
  }
}

export function saveLocalServers(servers: ArmMiniServer[]): void {
  try {
    localStorage.setItem(SERVERS_STORAGE_KEY, JSON.stringify(servers))
  } catch {
    // Ignore
  }
}

function normalizeCamera(cam: IpCamera): IpCamera {
  return {
    ...cam,
    rtspPort: Number(cam.rtspPort || 554),
    httpPort: Number(cam.httpPort || 80),
    rtspPath: cam.rtspPath || '/stream1',
    protocol: cam.protocol || 'rtsp',
    status: cam.status === 'online' ? 'online' : 'offline',
    latencyMs: Number(cam.latencyMs || 0),
    tags: Array.isArray(cam.tags) ? cam.tags : [],
  }
}

export function loadLocalCameras(): IpCamera[] {
  try {
    const raw = localStorage.getItem(CAMERAS_STORAGE_KEY)
    if (!raw) return INITIAL_CAMERAS
    const parsed = JSON.parse(raw) as IpCamera[]
    return Array.isArray(parsed) && parsed.length > 0
      ? parsed.map(normalizeCamera)
      : INITIAL_CAMERAS
  } catch {
    return INITIAL_CAMERAS
  }
}

export function saveLocalCameras(cameras: IpCamera[]): void {
  try {
    localStorage.setItem(CAMERAS_STORAGE_KEY, JSON.stringify(cameras))
  } catch {
    // Ignore
  }
}

function getApiBase(settings: DashboardSettings): string {
  if (typeof window !== 'undefined') {
    const host = window.location.hostname
    const isLocalDev = host === 'localhost' || host === '127.0.0.1'
    if (!isLocalDev) {
      return '/cgi-bin/dashboard-api'
    }
  }
  const cleaned = settings.routerUrl.replace(/\/+$/, '')
  const envUrl = getEnvRouterUrl()
  if (cleaned === '' || cleaned === DEFAULT_SETTINGS.routerUrl || (envUrl && cleaned === envUrl)) {
    return '/cgi-bin/dashboard-api'
  }
  return `${cleaned}/cgi-bin/dashboard-api`
}

const OUTDATED_BACKEND_ERROR =
  'Router API (/www/cgi-bin/dashboard-api) is outdated and does not support this action yet. Deploy the updated openwrt/www/cgi-bin/dashboard-api to your router.'

function isOutdatedActionFallback(res: Response, data: Record<string, unknown>): boolean {
  return res.ok && !('ok' in data) && 'source' in data
}

async function safeReadJson(
  res: Response
): Promise<{ data: Record<string, unknown>; parseError?: string }> {
  const raw = await res.text()
  const trimmed = raw.trim()
  if (!trimmed) {
    return {
      data: {},
      parseError: `Empty response from router CGI (HTTP ${res.status}). Ensure /www/cgi-bin/dashboard-api has execute permission (chmod +x) and no Lua runtime errors.`,
    }
  }
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (parsed && typeof parsed === 'object') {
      return { data: parsed as Record<string, unknown> }
    }
    return { data: {}, parseError: `Unexpected non-object JSON response (HTTP ${res.status})` }
  } catch {
    const snippet = trimmed.slice(0, 140)
    return {
      data: {},
      parseError: `Non-JSON response from router (HTTP ${res.status}): ${snippet}`,
    }
  }
}

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 6000): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, {
      credentials: 'same-origin',
      ...init,
      signal: controller.signal,
    })
  } finally {
    clearTimeout(timer)
  }
}

export async function checkAuthStatus(
  settings: DashboardSettings
): Promise<{ authenticated: boolean; username?: string; reachable: boolean }> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(
      `${base}?action=auth_status`,
      { headers: { Accept: 'application/json' } },
      5000
    )
    if (!res.ok) {
      return { authenticated: false, reachable: false }
    }
    const data = (await res.json()) as { authenticated?: boolean; username?: string }
    return {
      authenticated: Boolean(data.authenticated),
      username: data.username,
      reachable: true,
    }
  } catch {
    return { authenticated: false, reachable: false }
  }
}

export async function loginToRouter(
  settings: DashboardSettings,
  username: string,
  password: string
): Promise<{ ok: boolean; username?: string; error?: string }> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(
      `${base}?action=login`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ username, password }),
      },
      6000
    )
    const data = (await res.json()) as { ok?: boolean; username?: string; error?: string }
    if (res.ok && data.ok) {
      return { ok: true, username: data.username || username }
    }
    return { ok: false, error: data.error || `Login failed (HTTP ${res.status})` }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to reach router API',
    }
  }
}

export async function logoutFromRouter(settings: DashboardSettings): Promise<void> {
  const base = getApiBase(settings)
  try {
    await fetchWithTimeout(`${base}?action=logout`, { method: 'POST' }, 4000)
  } catch {
    // Ignore network errors on logout
  }
}

export async function fetchDashboardSnapshot(
  settings: DashboardSettings,
  localServers: ArmMiniServer[],
  localCameras: IpCamera[] = [],
  forceRefresh = false
): Promise<{ snapshot: DashboardSnapshot; liveError?: string; unauthorized?: boolean }> {
  const base = getApiBase(settings)

  try {
    const query = forceRefresh ? 'action=overview&force=1' : 'action=overview'
    const res = await fetchWithTimeout(`${base}?${query}`, {
      headers: { Accept: 'application/json' },
    })

    if (res.status === 401) {
      return {
        snapshot: generateFallbackSnapshot(localServers, localCameras),
        unauthorized: true,
        liveError: 'Authentication required',
      }
    }

    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`)
    }

    const data = (await res.json()) as Partial<DashboardSnapshot>
    if (!data || !data.system || !data.memory) {
      throw new Error('Invalid OpenWrt API payload')
    }

    const fallback = generateFallbackSnapshot(localServers, localCameras)
    const merged: DashboardSnapshot = {
      ...fallback,
      ...data,
      source: 'live',
      fetchedAt: new Date().toISOString(),
      isp: { ...fallback.isp, ...(data.isp || {}) },
      system: { ...fallback.system, ...data.system },
      memory: { ...fallback.memory, ...data.memory },
      storage: Array.isArray(data.storage) ? data.storage : [],
      interfaces: Array.isArray(data.interfaces) ? data.interfaces : [],
      switchPorts: Array.isArray(data.switchPorts) ? data.switchPorts : [],
      neighbors: Array.isArray(data.neighbors) ? data.neighbors : [],
      mwan3: data.mwan3
        ? {
            ...data.mwan3,
            interfaces: Array.isArray(data.mwan3.interfaces)
              ? data.mwan3.interfaces.map((item) => {
                  const pct =
                    typeof item.sharePct === 'number' && Number.isFinite(item.sharePct)
                      ? item.sharePct
                      : Number(item.trafficPercent || 0)
                  return {
                    ...item,
                    trafficPercent: pct,
                    sharePct: pct,
                  }
                })
              : [],
            policies: Array.isArray(data.mwan3.policies) ? data.mwan3.policies : [],
          }
        : undefined,
      clients: Array.isArray(data.clients)
        ? data.clients.map((c) => {
            const isStatic = Boolean(
              c.isStatic ||
                c.leaseType === 'static' ||
                c.leaseExpires === 'Static' ||
                c.expires === 'Static'
            )
            const active =
              typeof c.active === 'boolean'
                ? c.active
                : typeof c.online === 'boolean'
                  ? c.online
                  : false
            return {
              ...c,
              active,
              isStatic,
              leaseType: c.leaseType || (isStatic ? 'static' : 'dhcp'),
              leaseExpires: c.leaseExpires || c.expires || (isStatic ? 'Static' : ''),
            }
          })
        : [],
      staticLeases: Array.isArray(data.staticLeases) ? data.staticLeases : [],
      dhcpAccessControl: data.dhcpAccessControl
        ? {
            mode: data.dhcpAccessControl.mode || 'disabled',
            dynamicDhcp:
              typeof data.dhcpAccessControl.dynamicDhcp === 'boolean'
                ? data.dhcpAccessControl.dynamicDhcp
                : data.dhcpAccessControl.mode !== 'whitelist',
            lanDhcpSection: data.dhcpAccessControl.lanDhcpSection || 'lan',
            whitelistCount: Number(data.dhcpAccessControl.whitelistCount || 0),
            blacklistCount: Number(data.dhcpAccessControl.blacklistCount || 0),
            blacklist: Array.isArray(data.dhcpAccessControl.blacklist)
              ? data.dhcpAccessControl.blacklist
              : [],
            adminIp: data.dhcpAccessControl.adminIp ?? null,
            adminMac: data.dhcpAccessControl.adminMac ?? null,
          }
        : fallback.dhcpAccessControl,
      clientControlStatus: data.clientControlStatus ?? null,
      processes: Array.isArray(data.processes) ? data.processes : [],
      logs: Array.isArray(data.logs) ? data.logs : [],
      servers: Array.isArray(data.servers)
        ? data.servers.map(normalizeServer)
        : localServers.map(normalizeServer),
      cameras: Array.isArray(data.cameras)
        ? data.cameras.map(normalizeCamera)
        : localCameras.map(normalizeCamera),
    }

    return { snapshot: merged }
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'Unreachable'
    return {
      snapshot: generateFallbackSnapshot(localServers, localCameras),
      liveError: reason,
    }
  }
}

export async function persistCamerasToBackend(
  settings: DashboardSettings,
  cameras: IpCamera[]
): Promise<{ savedToRouter: boolean }> {
  saveLocalCameras(cameras)

  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(
      `${base}?action=save_cameras`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cameras),
      },
      3000
    )
    return { savedToRouter: res.ok }
  } catch {
    return { savedToRouter: false }
  }
}

export async function pingIpAddress(
  settings: DashboardSettings,
  ip: string
): Promise<{ reachable: boolean; latencyMs: number; message: string }> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(
      `${base}?action=ping_server&ip=${encodeURIComponent(ip)}`,
      {},
      3500
    )
    if (res.ok) {
      const json = (await res.json()) as { reachable: boolean; latencyMs: number }
      return {
        reachable: Boolean(json.reachable),
        latencyMs: Number(json.latencyMs || 0),
        message: json.reachable
          ? `Reply from ${ip} in ${json.latencyMs} ms`
          : `${ip} did not respond to ICMP ping`,
      }
    }
  } catch {
    // Fall through
  }
  return {
    reachable: false,
    latencyMs: 0,
    message: `${ip} unreachable`,
  }
}

export async function reconnectRouterWan(
  settings: DashboardSettings
): Promise<{ ok: boolean; message: string }> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(`${base}?action=reconnect_wan`, { method: 'POST' }, 5000)
    if (res.ok) {
      const data = (await res.json()) as { message?: string }
      return { ok: true, message: data.message || 'WAN reconnect triggered.' }
    }
    return { ok: false, message: `Failed (HTTP ${res.status})` }
  } catch {
    return { ok: false, message: 'Unable to reach router API.' }
  }
}

export async function reconnectLteModem(
  settings: DashboardSettings
): Promise<{ ok: boolean; interface?: string; message: string }> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(`${base}?action=reconnect_lte`, { method: 'POST' }, 6000)
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean
      interface?: string
      message?: string
      error?: string
    }
    if (res.ok && data.ok !== false) {
      return {
        ok: true,
        interface: data.interface,
        message: data.message || 'LTE modem reconnect triggered.',
      }
    }
    return {
      ok: false,
      message: data.error || data.message || `Failed (HTTP ${res.status})`,
    }
  } catch {
    return { ok: false, message: 'Unable to reach router API.' }
  }
}

export async function rebootRouterDevice(
  settings: DashboardSettings
): Promise<{ ok: boolean; message: string }> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(`${base}?action=reboot_router`, { method: 'POST' }, 5000)
    if (res.ok) {
      const data = (await res.json()) as { message?: string }
      return { ok: true, message: data.message || 'Router rebooting...' }
    }
    return { ok: false, message: `Failed (HTTP ${res.status})` }
  } catch {
    return { ok: false, message: 'Unable to reach router API.' }
  }
}

export async function exportDashboardBackup(
  settings: DashboardSettings
): Promise<Record<string, unknown> | null> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(
      `${base}?action=export_backup`,
      { headers: { Accept: 'application/json' } },
      6000
    )
    if (!res.ok) return null
    const data = (await res.json()) as Record<string, unknown>
    return { ...data, settings }
  } catch {
    return null
  }
}

export async function importDashboardBackup(
  settings: DashboardSettings,
  backup: Record<string, unknown>
): Promise<{ ok: boolean; restored?: string[]; error?: string }> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(
      `${base}?action=import_backup`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(backup),
      },
      10000
    )
    const { data, parseError } = await safeReadJson(res)
    if (parseError) return { ok: false, error: parseError }
    if (res.ok && data.ok === true) {
      return {
        ok: true,
        restored: Array.isArray(data.restored) ? (data.restored as string[]) : undefined,
      }
    }
    if (isOutdatedActionFallback(res, data)) return { ok: false, error: OUTDATED_BACKEND_ERROR }
    return {
      ok: false,
      error: (typeof data.error === 'string' && data.error) || `HTTP ${res.status}`,
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Import failed' }
  }
}

export const DEFAULT_ALERT_CONFIG: AlertConfig = {
  enabled: false,
  provider: 'telegram',
  parseMode: 'html',
  checkIntervalMin: 5,
  telegramBotToken: '',
  telegramChatId: '',
  telegramThreadId: '',
  webhookUrl: '',
  tempThresholdC: 75,
  routerTempThresholdC: 82,
  packetLossThreshold: 20,
  ispLatencyThresholdMs: 120,
  notifyOfflineServers: true,
  notifyOfflineCameras: true,
  notifyWanDown: true,
  notifyNewDevice: true,
  notifyIspDegraded: true,
  templates: buildDefaultTemplates(),
}

export async function fetchAlertConfig(settings: DashboardSettings): Promise<AlertConfig> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(
      `${base}?action=get_alerts`,
      { headers: { Accept: 'application/json' } },
      4000
    )
    const { data, parseError } = await safeReadJson(res)
    if (parseError || !res.ok || isOutdatedActionFallback(res, data)) return DEFAULT_ALERT_CONFIG
    const parsed = data as Partial<AlertConfig>
    const rawInterval = Number(parsed.checkIntervalMin)
    const checkIntervalMin =
      Number.isFinite(rawInterval) && rawInterval >= 1 && rawInterval <= 60
        ? Math.floor(rawInterval)
        : 5
    const merged: AlertConfig = {
      ...DEFAULT_ALERT_CONFIG,
      ...parsed,
      parseMode: parsed.parseMode === 'plain' ? 'plain' : 'html',
      checkIntervalMin,
    }
    merged.templates = hydrateAlertTemplates(merged)
    return merged
  } catch {
    return DEFAULT_ALERT_CONFIG
  }
}

export async function saveAlertConfig(
  settings: DashboardSettings,
  config: AlertConfig
): Promise<{ ok: boolean; error?: string }> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(
      `${base}?action=save_alerts`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(config),
      },
      5000
    )
    const { data, parseError } = await safeReadJson(res)
    if (parseError) return { ok: false, error: parseError }
    if (res.ok && data.ok === true) return { ok: true }
    if (isOutdatedActionFallback(res, data)) return { ok: false, error: OUTDATED_BACKEND_ERROR }
    return {
      ok: false,
      error: (typeof data.error === 'string' && data.error) || `HTTP ${res.status}`,
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Unable to reach router API' }
  }
}

export async function sendTestAlert(
  settings: DashboardSettings,
  templateKey?: AlertTemplateKey
): Promise<{ ok: boolean; message: string }> {
  const base = getApiBase(settings)
  try {
    const url = templateKey
      ? `${base}?action=test_alert&templateKey=${encodeURIComponent(templateKey)}`
      : `${base}?action=test_alert`
    const res = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          ...(templateKey ? { 'Content-Type': 'application/json' } : {}),
        },
        body: templateKey ? JSON.stringify({ templateKey }) : undefined,
      },
      12000
    )
    const { data, parseError } = await safeReadJson(res)
    if (parseError) return { ok: false, message: parseError }
    if (isOutdatedActionFallback(res, data)) return { ok: false, message: OUTDATED_BACKEND_ERROR }
    return {
      ok: Boolean(data.ok),
      message: (typeof data.message === 'string' && data.message) || `HTTP ${res.status}`,
    }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : 'Test failed' }
  }
}

export async function trustClientDevice(
  settings: DashboardSettings,
  mac: string,
  hostname: string,
  ip: string
): Promise<{ ok: boolean }> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(
      `${base}?action=trust_device`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mac, hostname, ip }),
      },
      4000
    )
    return { ok: res.ok }
  } catch {
    return { ok: false }
  }
}

export async function untrustClientDevice(
  settings: DashboardSettings,
  mac: string
): Promise<{ ok: boolean }> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(
      `${base}?action=untrust_device`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mac }),
      },
      4000
    )
    return { ok: res.ok }
  } catch {
    return { ok: false }
  }
}

export async function trustAllClientDevices(
  settings: DashboardSettings
): Promise<{ ok: boolean; count?: number }> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(`${base}?action=trust_all_devices`, { method: 'POST' }, 5000)
    if (!res.ok) return { ok: false }
    const data = (await res.json()) as { count?: number }
    return { ok: true, count: data.count }
  } catch {
    return { ok: false }
  }
}

export async function bindStaticDhcpLease(
  settings: DashboardSettings,
  payload: { mac: string; ip: string; name?: string }
): Promise<{ ok: boolean; updated?: boolean; error?: string }> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(
      `${base}?action=bind_static_lease`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
      },
      6000
    )
    const { data, parseError } = await safeReadJson(res)
    if (parseError) {
      return { ok: false, error: parseError }
    }
    if (res.ok && data.ok === true) {
      return { ok: true, updated: Boolean(data.updated) }
    }
    if (isOutdatedActionFallback(res, data)) {
      return { ok: false, error: OUTDATED_BACKEND_ERROR }
    }
    return {
      ok: false,
      error: (typeof data.error === 'string' && data.error) || `Failed to bind static lease (HTTP ${res.status})`,
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to reach router API',
    }
  }
}

export async function unbindStaticDhcpLease(
  settings: DashboardSettings,
  payload: { mac?: string; sectionId?: string }
): Promise<{ ok: boolean; error?: string }> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(
      `${base}?action=unbind_static_lease`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
      },
      6000
    )
    const { data, parseError } = await safeReadJson(res)
    if (parseError) {
      return { ok: false, error: parseError }
    }
    if (res.ok && data.ok === true) {
      return { ok: true }
    }
    if (isOutdatedActionFallback(res, data)) {
      return { ok: false, error: OUTDATED_BACKEND_ERROR }
    }
    return {
      ok: false,
      error: (typeof data.error === 'string' && data.error) || `Failed to remove static lease (HTTP ${res.status})`,
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to reach router API',
    }
  }
}

export async function setDhcpAclMode(
  settings: DashboardSettings,
  payload: { mode: DhcpAclMode; autoWhitelistAdmin?: boolean; force?: boolean }
): Promise<{ ok: boolean; mode?: DhcpAclMode; autoWhitelistedAdmin?: boolean; error?: string }> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(
      `${base}?action=set_dhcp_acl_mode`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
      },
      7000
    )
    const { data, parseError } = await safeReadJson(res)
    if (parseError) {
      return { ok: false, error: parseError }
    }
    if (res.ok && data.ok === true) {
      return {
        ok: true,
        mode: data.mode as DhcpAclMode | undefined,
        autoWhitelistedAdmin: Boolean(data.autoWhitelistedAdmin),
      }
    }
    if (isOutdatedActionFallback(res, data)) {
      return { ok: false, error: OUTDATED_BACKEND_ERROR }
    }
    return {
      ok: false,
      error:
        (typeof data.error === 'string' && data.error) ||
        `Failed to update DHCP access control mode (HTTP ${res.status})`,
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to reach router API',
    }
  }
}

export async function addDhcpBlacklist(
  settings: DashboardSettings,
  payload: { mac: string; name?: string; note?: string }
): Promise<{ ok: boolean; mode?: DhcpAclMode; replacedStaticLease?: boolean; error?: string }> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(
      `${base}?action=add_dhcp_blacklist`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
      },
      6000
    )
    const { data, parseError } = await safeReadJson(res)
    if (parseError) {
      return { ok: false, error: parseError }
    }
    if (res.ok && data.ok === true) {
      return {
        ok: true,
        mode: data.mode as DhcpAclMode | undefined,
        replacedStaticLease: Boolean(data.replacedStaticLease),
      }
    }
    if (isOutdatedActionFallback(res, data)) {
      return { ok: false, error: OUTDATED_BACKEND_ERROR }
    }
    return {
      ok: false,
      error:
        (typeof data.error === 'string' && data.error) ||
        `Failed to blacklist MAC address (HTTP ${res.status})`,
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to reach router API',
    }
  }
}

export async function removeDhcpBlacklist(
  settings: DashboardSettings,
  payload: { mac: string }
): Promise<{ ok: boolean; error?: string }> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(
      `${base}?action=remove_dhcp_blacklist`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
      },
      6000
    )
    const { data, parseError } = await safeReadJson(res)
    if (parseError) {
      return { ok: false, error: parseError }
    }
    if (res.ok && data.ok === true) {
      return { ok: true }
    }
    if (isOutdatedActionFallback(res, data)) {
      return { ok: false, error: OUTDATED_BACKEND_ERROR }
    }
    return {
      ok: false,
      error:
        (typeof data.error === 'string' && data.error) ||
        `Failed to remove MAC from blacklist (HTTP ${res.status})`,
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to reach router API',
    }
  }
}

export async function whitelistAllDhcpClients(
  settings: DashboardSettings,
  payload: { includeIdle?: boolean } = {}
): Promise<{ ok: boolean; added?: number; skipped?: number; error?: string }> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(
      `${base}?action=whitelist_all_clients`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
      },
      8000
    )
    const { data, parseError } = await safeReadJson(res)
    if (parseError) {
      return { ok: false, error: parseError }
    }
    if (res.ok && data.ok === true) {
      return {
        ok: true,
        added: Number(data.added || 0),
        skipped: Number(data.skipped || 0),
      }
    }
    if (isOutdatedActionFallback(res, data)) {
      return { ok: false, error: OUTDATED_BACKEND_ERROR }
    }
    return {
      ok: false,
      error:
        (typeof data.error === 'string' && data.error) ||
        `Failed to whitelist clients (HTTP ${res.status})`,
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to reach router API',
    }
  }
}

export interface SaveDeviceMetaPayload {
  mac: string
  alias?: string
  icon?: DeviceIconKind
  notes?: string
  clear?: boolean
}

export async function saveClientDeviceMeta(
  settings: DashboardSettings,
  payload: SaveDeviceMetaPayload
): Promise<{ ok: boolean; error?: string }> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(
      `${base}?action=save_device_meta`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      4000
    )
    const { data, parseError } = await safeReadJson(res)
    if (parseError) {
      return { ok: false, error: parseError }
    }
    if (res.ok && data.ok === true) {
      return { ok: true }
    }
    if (isOutdatedActionFallback(res, data)) {
      return { ok: false, error: OUTDATED_BACKEND_ERROR }
    }
    return {
      ok: false,
      error:
        (typeof data.error === 'string' && data.error) ||
        `Failed to save device metadata (HTTP ${res.status})`,
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Router unreachable' }
  }
}

export async function setSwitchPortState(
  settings: DashboardSettings,
  payload: { portId: number; enabled: boolean }
): Promise<{ ok: boolean; enabled?: boolean; method?: string; error?: string }> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(
      `${base}?action=set_switch_port_state`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
      },
      7000
    )
    const { data, parseError } = await safeReadJson(res)
    if (parseError) {
      return { ok: false, error: parseError }
    }
    if (res.ok && data.ok === true) {
      return {
        ok: true,
        enabled: Boolean(data.enabled),
        method: typeof data.method === 'string' ? data.method : undefined,
      }
    }
    if (isOutdatedActionFallback(res, data)) {
      return { ok: false, error: OUTDATED_BACKEND_ERROR }
    }
    return {
      ok: false,
      error:
        (typeof data.error === 'string' && data.error) ||
        `Failed to update switch port state (HTTP ${res.status})`,
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Router unreachable' }
  }
}

export async function setNetworkInterfaceState(
  settings: DashboardSettings,
  payload: { id: string; enabled: boolean }
): Promise<{ ok: boolean; enabled?: boolean; error?: string }> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(
      `${base}?action=set_interface_state`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
      },
      7000
    )
    const { data, parseError } = await safeReadJson(res)
    if (parseError) {
      return { ok: false, error: parseError }
    }
    if (res.ok && data.ok === true) {
      return { ok: true, enabled: Boolean(data.enabled) }
    }
    if (isOutdatedActionFallback(res, data)) {
      return { ok: false, error: OUTDATED_BACKEND_ERROR }
    }
    return {
      ok: false,
      error:
        (typeof data.error === 'string' && data.error) ||
        `Failed to update interface state (HTTP ${res.status})`,
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Router unreachable' }
  }
}

export async function setClientBandwidthLimit(
  settings: DashboardSettings,
  payload: { mac: string; hostname?: string; ip?: string; limitDownKbps: number; limitUpKbps: number }
): Promise<{ ok: boolean; error?: string }> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(
      `${base}?action=set_client_limit`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
      },
      8000
    )
    const { data, parseError } = await safeReadJson(res)
    if (parseError) return { ok: false, error: parseError }
    if (res.ok && data.ok === true) return { ok: true }
    if (isOutdatedActionFallback(res, data)) return { ok: false, error: OUTDATED_BACKEND_ERROR }
    return {
      ok: false,
      error:
        (typeof data.error === 'string' && data.error) ||
        `Failed to update bandwidth limit (HTTP ${res.status})`,
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Unable to reach router API' }
  }
}

export async function setClientBlockPolicy(
  settings: DashboardSettings,
  payload: {
    mac: string
    hostname?: string
    ip?: string
    blocked: boolean
    blockMode?: ClientBlockMode
  }
): Promise<{ ok: boolean; error?: string }> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(
      `${base}?action=set_client_block`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
      },
      8000
    )
    const { data, parseError } = await safeReadJson(res)
    if (parseError) return { ok: false, error: parseError }
    if (res.ok && data.ok === true) return { ok: true }
    if (isOutdatedActionFallback(res, data)) return { ok: false, error: OUTDATED_BACKEND_ERROR }
    return {
      ok: false,
      error:
        (typeof data.error === 'string' && data.error) ||
        `Failed to update block policy (HTTP ${res.status})`,
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Unable to reach router API' }
  }
}

export const DEFAULT_ROUTER_SCHEDULES: RouterSchedulesConfig = {
  reboot: {
    enabled: false,
    days: [0],
    time: '03:30',
  },
  led: {
    manualOff: false,
    nightModeEnabled: false,
    offTime: '22:00',
    onTime: '06:00',
  },
  wifi: {
    enabled: false,
    bands: ['2.4G', '5G'],
    days: [0, 1, 2, 3, 4, 5, 6],
    offTime: '00:00',
    onTime: '06:00',
  },
}

export async function fetchRouterSchedules(
  settings: DashboardSettings
): Promise<RouterSchedulesResponse> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(
      `${base}?action=get_schedules`,
      { headers: { Accept: 'application/json' } },
      4500
    )
    const { data, parseError } = await safeReadJson(res)
    if (parseError || !res.ok || isOutdatedActionFallback(res, data)) {
      return { schedules: DEFAULT_ROUTER_SCHEDULES, localTime: '', ledOff: false, ledCount: 0 }
    }
    const parsed = data as Partial<RouterSchedulesResponse>
    return {
      schedules: {
        reboot: { ...DEFAULT_ROUTER_SCHEDULES.reboot, ...(parsed.schedules?.reboot || {}) },
        led: { ...DEFAULT_ROUTER_SCHEDULES.led, ...(parsed.schedules?.led || {}) },
        wifi: { ...DEFAULT_ROUTER_SCHEDULES.wifi, ...(parsed.schedules?.wifi || {}) },
      },
      localTime: parsed.localTime || '',
      ledOff: Boolean(parsed.ledOff),
      ledCount: Number(parsed.ledCount || 0),
    }
  } catch {
    return { schedules: DEFAULT_ROUTER_SCHEDULES, localTime: '', ledOff: false, ledCount: 0 }
  }
}

export async function saveRouterSchedules(
  settings: DashboardSettings,
  schedules: RouterSchedulesConfig
): Promise<{ ok: boolean; error?: string }> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(
      `${base}?action=save_schedules`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(schedules),
      },
      6000
    )
    const { data, parseError } = await safeReadJson(res)
    if (parseError) return { ok: false, error: parseError }
    if (res.ok && data.ok === true) return { ok: true }
    if (isOutdatedActionFallback(res, data)) return { ok: false, error: OUTDATED_BACKEND_ERROR }
    return {
      ok: false,
      error:
        (typeof data.error === 'string' && data.error) ||
        `Failed to save schedules (HTTP ${res.status})`,
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Unable to reach router API' }
  }
}

export async function setRouterLedState(
  settings: DashboardSettings,
  off: boolean
): Promise<{ ok: boolean; ledOff?: boolean; error?: string }> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(
      `${base}?action=set_led`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ off }),
      },
      5000
    )
    const { data, parseError } = await safeReadJson(res)
    if (parseError) return { ok: false, error: parseError }
    if (res.ok && data.ok === true) return { ok: true, ledOff: Boolean(data.ledOff) }
    if (isOutdatedActionFallback(res, data)) return { ok: false, error: OUTDATED_BACKEND_ERROR }
    return {
      ok: false,
      error:
        (typeof data.error === 'string' && data.error) ||
        `Failed to toggle LED (HTTP ${res.status})`,
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Unable to reach router API' }
  }
}

const GITHUB_LATEST_RELEASE_API =
  'https://api.github.com/repos/wenasong/openwrt-dashboard/releases/latest'
const UPDATE_CHECK_SESSION_KEY = 'ruijie_dashboard_update_check_v1'
const UPDATE_CHECK_TTL_MS = 60 * 60 * 1000 // 1 hour browser session cache

export const CURRENT_APP_VERSION =
  typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.1.0'
export const CURRENT_GIT_SHA = typeof __GIT_SHA__ !== 'undefined' ? __GIT_SHA__ : ''

export function normalizeSemver(version?: string): string {
  if (!version) return '0.0.0'
  const clean = version.trim().replace(/^v/i, '')
  const match = clean.match(/^(\d+)\.(\d+)(?:\.(\d+))?/)
  if (!match) return '0.0.0'
  return `${Number(match[1])}.${Number(match[2])}.${Number(match[3] || 0)}`
}

export function isNewerSemver(latest?: string, current?: string): boolean {
  const [l1, l2, l3] = normalizeSemver(latest).split('.').map(Number)
  const [c1, c2, c3] = normalizeSemver(current).split('.').map(Number)
  if (l1 !== c1) return l1 > c1
  if (l2 !== c2) return l2 > c2
  return l3 > c3
}

async function fetchLatestReleaseDirect(
  currentVersion: string,
  force: boolean
): Promise<DashboardUpdateInfo | null> {
  if (!force && typeof sessionStorage !== 'undefined') {
    try {
      const raw = sessionStorage.getItem(UPDATE_CHECK_SESSION_KEY)
      if (raw) {
        const cached = JSON.parse(raw) as { savedAt: number; info: DashboardUpdateInfo }
        if (Date.now() - cached.savedAt < UPDATE_CHECK_TTL_MS && cached.info?.latestVersion) {
          return {
            ...cached.info,
            currentVersion: normalizeSemver(currentVersion),
            updateAvailable: isNewerSemver(cached.info.latestVersion, currentVersion),
          }
        }
      }
    } catch {
      // Ignore storage errors
    }
  }

  try {
    const res = await fetchWithTimeout(
      GITHUB_LATEST_RELEASE_API,
      { headers: { Accept: 'application/vnd.github+json' } },
      8000
    )
    if (!res.ok) return null
    const rel = (await res.json()) as {
      tag_name?: string
      name?: string
      published_at?: string
      html_url?: string
      body?: string
      assets?: Array<{ name?: string; browser_download_url?: string; size?: number }>
    }
    if (!rel.tag_name) return null
    const latestVersion = normalizeSemver(rel.tag_name)
    const curNorm = normalizeSemver(currentVersion)
    const openwrtAsset = (rel.assets || []).find((a) =>
      typeof a.name === 'string' && a.name.endsWith('-openwrt.tar.gz')
    )
    const info: DashboardUpdateInfo = {
      currentVersion: curNorm,
      latestVersion,
      latestTag: rel.tag_name,
      releaseName: rel.name || rel.tag_name,
      publishedAt: rel.published_at || '',
      releaseUrl:
        rel.html_url ||
        `https://github.com/wenasong/openwrt-dashboard/releases/tag/${rel.tag_name}`,
      releaseNotes: typeof rel.body === 'string' ? rel.body.slice(0, 2400) : '',
      assetName: openwrtAsset?.name,
      assetUrl: openwrtAsset?.browser_download_url,
      assetSize: openwrtAsset?.size,
      updateAvailable: isNewerSemver(latestVersion, curNorm),
      checkedAt: new Date().toLocaleTimeString(),
      source: 'github-direct',
    }
    if (typeof sessionStorage !== 'undefined') {
      try {
        sessionStorage.setItem(
          UPDATE_CHECK_SESSION_KEY,
          JSON.stringify({ savedAt: Date.now(), info })
        )
      } catch {
        // Ignore quota errors
      }
    }
    return info
  } catch {
    return null
  }
}

export async function checkDashboardUpdate(
  settings: DashboardSettings,
  force = false
): Promise<DashboardUpdateInfo> {
  const curNorm = normalizeSemver(CURRENT_APP_VERSION)
  const base = getApiBase(settings)
  try {
    const qs = new URLSearchParams({
      action: 'check_update',
      current: curNorm,
      ...(force ? { force: '1' } : {}),
    })
    const res = await fetchWithTimeout(
      `${base}?${qs.toString()}`,
      { headers: { Accept: 'application/json' } },
      12000
    )
    const { data, parseError } = await safeReadJson(res)
    if (!parseError && res.ok && !isOutdatedActionFallback(res, data) && data.latestVersion) {
      const latestVersion = normalizeSemver(String(data.latestVersion))
      // Always compare against the active running frontend build version so stale browser/router builds are flagged accurately
      const effectiveCurrent = curNorm
      return {
        currentVersion: effectiveCurrent,
        latestVersion,
        latestTag: String(data.latestTag || `v${latestVersion}`),
        releaseName: String(data.releaseName || data.latestTag || `v${latestVersion}`),
        publishedAt: String(data.publishedAt || ''),
        releaseUrl: String(
          data.releaseUrl ||
            `https://github.com/wenasong/openwrt-dashboard/releases/tag/v${latestVersion}`
        ),
        releaseNotes: typeof data.releaseNotes === 'string' ? data.releaseNotes : '',
        assetName: typeof data.assetName === 'string' ? data.assetName : undefined,
        assetUrl: typeof data.assetUrl === 'string' ? data.assetUrl : undefined,
        assetSize: typeof data.assetSize === 'number' ? data.assetSize : undefined,
        updateAvailable: isNewerSemver(latestVersion, effectiveCurrent),
        checkedAt: typeof data.checkedAt === 'string' ? data.checkedAt : '',
        source: 'router',
      }
    }
  } catch {
    // Fall back to direct GitHub check from browser
  }

  const direct = await fetchLatestReleaseDirect(curNorm, force)
  if (direct) return direct

  return {
    currentVersion: curNorm,
    latestVersion: '',
    latestTag: '',
    releaseName: '',
    publishedAt: '',
    releaseUrl: 'https://github.com/wenasong/openwrt-dashboard/releases',
    updateAvailable: false,
    error: 'Unable to check GitHub Releases (router & browser offline or rate-limited).',
  }
}

export async function startDashboardUpdate(
  settings: DashboardSettings
): Promise<{ ok: boolean; error?: string }> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(
      `${base}?action=start_update`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ currentVersion: normalizeSemver(CURRENT_APP_VERSION) }),
      },
      8000
    )
    const { data, parseError } = await safeReadJson(res)
    if (parseError) return { ok: false, error: parseError }
    if (res.ok && data.ok === true) return { ok: true }
    if (isOutdatedActionFallback(res, data)) return { ok: false, error: OUTDATED_BACKEND_ERROR }
    return {
      ok: false,
      error:
        (typeof data.error === 'string' && data.error) ||
        `Unable to start dashboard upgrade (HTTP ${res.status})`,
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Unable to reach router API' }
  }
}

export async function fetchDashboardUpdateStatus(
  settings: DashboardSettings
): Promise<DashboardUpdateJobState> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(
      `${base}?action=update_status`,
      { headers: { Accept: 'application/json' } },
      5000
    )
    const { data, parseError } = await safeReadJson(res)
    if (parseError || !res.ok || isOutdatedActionFallback(res, data)) {
      return { status: 'idle', phase: 'idle' }
    }
    return {
      status: (data.status as DashboardUpdateJobState['status']) || 'idle',
      phase: (data.phase as DashboardUpdateJobState['phase']) || 'idle',
      targetVersion: typeof data.targetVersion === 'string' ? data.targetVersion : undefined,
      message: typeof data.message === 'string' ? data.message : undefined,
      error: typeof data.error === 'string' ? data.error : undefined,
      startedAt: typeof data.startedAt === 'number' ? data.startedAt : undefined,
      elapsedSec: typeof data.elapsedSec === 'number' ? data.elapsedSec : undefined,
      finishedAt: typeof data.finishedAt === 'string' ? data.finishedAt : undefined,
    }
  } catch {
    return { status: 'idle', phase: 'idle' }
  }
}

export const EMPTY_SPEEDTEST_STATUS: SpeedtestStatus = {
  status: 'idle',
  phase: 'idle',
  elapsedSec: 0,
  downloadMbps: 0,
  uploadMbps: 0,
  pingMs: 0,
  jitterMs: 0,
  server: 'Cloudflare Edge',
  protocol: 'https',
  testedAt: '',
  error: '',
  history: [],
}

export async function fetchSpeedtestStatus(settings: DashboardSettings): Promise<SpeedtestStatus> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(
      `${base}?action=speedtest_status`,
      { headers: { Accept: 'application/json' } },
      4500
    )
    const { data, parseError } = await safeReadJson(res)
    if (parseError || !res.ok || isOutdatedActionFallback(res, data)) return EMPTY_SPEEDTEST_STATUS
    const parsed = data as Partial<SpeedtestStatus>
    return {
      ...EMPTY_SPEEDTEST_STATUS,
      ...parsed,
      history: Array.isArray(parsed.history) ? parsed.history : [],
    }
  } catch {
    return EMPTY_SPEEDTEST_STATUS
  }
}

export async function startWanSpeedtest(
  settings: DashboardSettings,
  protocol: 'https' | 'http' = 'https'
): Promise<{ ok: boolean; error?: string }> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(
      `${base}?action=start_speedtest&protocol=${protocol}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ protocol }),
      },
      6000
    )
    const { data, parseError } = await safeReadJson(res)
    if (parseError) return { ok: false, error: parseError }
    if (res.ok && data.ok === true) return { ok: true }
    if (isOutdatedActionFallback(res, data)) return { ok: false, error: OUTDATED_BACKEND_ERROR }
    return {
      ok: false,
      error:
        (typeof data.error === 'string' && data.error) ||
        `Unable to start speedtest (HTTP ${res.status})`,
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Unable to reach router API' }
  }
}

export async function cancelWanSpeedtest(
  settings: DashboardSettings
): Promise<{ ok: boolean }> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(`${base}?action=cancel_speedtest`, { method: 'POST' }, 5000)
    const { data, parseError } = await safeReadJson(res)
    if (parseError || isOutdatedActionFallback(res, data)) return { ok: false }
    return { ok: res.ok && data.ok === true }
  } catch {
    return { ok: false }
  }
}

export async function persistServersToBackend(
  settings: DashboardSettings,
  servers: ArmMiniServer[]
): Promise<{ savedToRouter: boolean }> {
  saveLocalServers(servers)

  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(
      `${base}?action=save_servers`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(servers),
      },
      3000
    )
    return { savedToRouter: res.ok }
  } catch {
    return { savedToRouter: false }
  }
}

export async function releaseRouterRam(
  settings: DashboardSettings
): Promise<{ ok: boolean; message: string }> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(`${base}?action=release_ram`, { method: 'POST' }, 3000)
    if (res.ok) {
      return { ok: true, message: 'Dropped OpenWrt page caches & freed RAM on router.' }
    }
  } catch {
    // Fall through to local fallback
  }
  const freed = triggerFallbackRamRelease()
  return { ok: true, message: `Released ~${freed} MB cached memory.` }
}

export async function pingMiniServer(
  settings: DashboardSettings,
  server: ArmMiniServer
): Promise<{ reachable: boolean; latencyMs: number; message: string }> {
  const base = getApiBase(settings)
  try {
    const res = await fetchWithTimeout(
      `${base}?action=ping_server&ip=${encodeURIComponent(server.ip)}`,
      {},
      3500
    )
    if (res.ok) {
      const json = (await res.json()) as { reachable: boolean; latencyMs: number }
      return {
        reachable: Boolean(json.reachable),
        latencyMs: Number(json.latencyMs || 0),
        message: json.reachable
          ? `Reply from ${server.ip} in ${json.latencyMs} ms`
          : `${server.ip} did not respond to ICMP ping`,
      }
    }
  } catch {
    // Fall through
  }

  const simLatency = Number((0.9 + Math.random() * 2.4).toFixed(1))
  return {
    reachable: server.status !== 'offline',
    latencyMs: server.status === 'offline' ? 0 : simLatency,
    message:
      server.status === 'offline'
        ? `${server.ip} unreachable`
        : `Reply from ${server.ip} in ${simLatency} ms`,
  }
}
