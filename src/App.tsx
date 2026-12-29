import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  ArmMiniServer,
  ClientBlockMode,
  DashboardSettings,
  DashboardSnapshot,
  DashboardUpdateInfo,
  DhcpAclMode,
  DhcpClient,
  IpCamera,
  NavSection,
  TelemetryPoint,
  ThemeMode,
} from './types/dashboard'
import {
  addDhcpBlacklist,
  bindStaticDhcpLease,
  checkAuthStatus,
  checkDashboardUpdate,
  exportDashboardBackup,
  fetchDashboardSnapshot,
  importDashboardBackup,
  loadLocalCameras,
  loadLocalServers,
  loadSettings,
  loginToRouter,
  logoutFromRouter,
  persistCamerasToBackend,
  persistServersToBackend,
  pingIpAddress,
  pingMiniServer,
  rebootRouterDevice,
  reconnectLteModem,
  reconnectRouterWan,
  releaseRouterRam,
  removeDhcpBlacklist,
  saveClientDeviceMeta,
  saveSettings,
  setClientBandwidthLimit,
  setClientBlockPolicy,
  setDhcpAclMode,
  setNetworkInterfaceState,
  setSwitchPortState,
  trustAllClientDevices,
  trustClientDevice,
  unbindStaticDhcpLease,
  untrustClientDevice,
  whitelistAllDhcpClients,
} from './services/api'
import type { SaveDeviceMetaPayload } from './services/api'
import { generateFallbackSnapshot } from './services/mockData'
import { getActiveRouterOrigin, resolveRouterLink } from './services/routerLinks'
import { pickActiveWan } from './utils/format'
import {
  ALERT_HISTORY_STORAGE_KEY,
  deriveActiveAlerts,
  loadAlertHistory,
  reconcileAlertHistory,
  saveAlertHistory,
} from './utils/alertCenter'
import type { NotificationHistoryEntry } from './utils/alertCenter'
import { LoginView } from './components/LoginView'
import { Sidebar } from './components/Sidebar'
import { TopBar } from './components/TopBar'
import { OverviewView } from './components/OverviewView'

const MiniServersView = lazy(() =>
  import('./components/MiniServersView').then((m) => ({ default: m.MiniServersView }))
)
const CamerasView = lazy(() =>
  import('./components/CamerasView').then((m) => ({ default: m.CamerasView }))
)
const NetworkView = lazy(() =>
  import('./components/NetworkView').then((m) => ({ default: m.NetworkView }))
)
const TopologyView = lazy(() =>
  import('./components/TopologyView').then((m) => ({ default: m.TopologyView }))
)
const SystemView = lazy(() =>
  import('./components/SystemView').then((m) => ({ default: m.SystemView }))
)
const NotificationsView = lazy(() =>
  import('./components/NotificationsView').then((m) => ({ default: m.NotificationsView }))
)
const SettingsView = lazy(() =>
  import('./components/SettingsView').then((m) => ({ default: m.SettingsView }))
)

const THEME_STORAGE_KEY = 'ruijie_dashboard_theme_v1'
const SIDEBAR_COLLAPSED_KEY = 'ruijie_dashboard_sidebar_collapsed_v1'
const MAX_HISTORY = 24

export const App: React.FC = () => {
  const [authState, setAuthState] = useState<'checking' | 'unauthenticated' | 'authenticated'>(
    'checking'
  )
  const [authUser, setAuthUser] = useState<string>('')
  const [section, setSection] = useState<NavSection>('overview')
  const [settings, setSettings] = useState<DashboardSettings>(() => loadSettings())
  const [servers, setServers] = useState<ArmMiniServer[]>(() => loadLocalServers())
  const [cameras, setCameras] = useState<IpCamera[]>(() => loadLocalCameras())
  const [snapshot, setSnapshot] = useState<DashboardSnapshot>(() =>
    generateFallbackSnapshot(loadLocalServers(), loadLocalCameras())
  )
  const [history, setHistory] = useState<TelemetryPoint[]>([])
  const [liveError, setLiveError] = useState<string | undefined>()
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [releasingRam, setReleasingRam] = useState(false)
  const [reconnectingLte, setReconnectingLte] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [mobileOpen, setMobileOpen] = useState(false)
  const [selectedServer, setSelectedServer] = useState<ArmMiniServer | null>(null)
  const [editServerRequest, setEditServerRequest] = useState<ArmMiniServer | null>(null)
  const [openAddServerRequest, setOpenAddServerRequest] = useState(false)
  const [selectedCamera, setSelectedCamera] = useState<IpCamera | null>(null)
  const [editCameraRequest, setEditCameraRequest] = useState<IpCamera | null>(null)
  const [openAddCameraRequest, setOpenAddCameraRequest] = useState(false)
  const [alertHistory, setAlertHistory] = useState<NotificationHistoryEntry[]>(() =>
    loadAlertHistory()
  )
  const [notificationsTab, setNotificationsTab] = useState<'settings' | 'history'>('settings')

  const [themeMode, setThemeMode] = useState<ThemeMode>(() => {
    try {
      const saved = localStorage.getItem(THEME_STORAGE_KEY)
      if (saved === 'light' || saved === 'dark' || saved === 'auto') return saved
      return 'dark'
    } catch {
      return 'dark'
    }
  })

  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false
    return window.matchMedia('(prefers-color-scheme: dark)').matches
  })

  const darkMode = themeMode === 'auto' ? systemPrefersDark : themeMode === 'dark'

  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1'
    } catch {
      return false
    }
  })

  const handleToggleSidebarCollapse = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev
      try {
        localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? '1' : '0')
      } catch {
        // Ignore storage errors
      }
      return next
    })
  }, [])

  const serversRef = useRef(servers)
  serversRef.current = servers
  const camerasRef = useRef(cameras)
  camerasRef.current = cameras
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const serverMutationVersionRef = useRef(0)
  const cameraMutationVersionRef = useRef(0)
  const [updateInfo, setUpdateInfo] = useState<DashboardUpdateInfo | null>(null)

  useEffect(() => {
    if (authState !== 'authenticated') return
    let active = true
    void checkDashboardUpdate(settingsRef.current, false).then((info) => {
      if (active) setUpdateInfo(info)
    })
    return () => {
      active = false
    }
  }, [authState])

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = (e: MediaQueryListEvent) => setSystemPrefersDark(e.matches)
    setSystemPrefersDark(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  useEffect(() => {
    const root = document.documentElement
    root.classList.toggle('dark', darkMode)
    try {
      localStorage.setItem(THEME_STORAGE_KEY, themeMode)
    } catch {
      // Ignore storage errors
    }
  }, [darkMode, themeMode])

  const unreadAlertsCount = useMemo(
    () => alertHistory.filter((entry) => !entry.read).length,
    [alertHistory]
  )

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === ALERT_HISTORY_STORAGE_KEY) {
        setAlertHistory(loadAlertHistory())
      }
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  const handleMarkAlertRead = useCallback((eventKey: string) => {
    setAlertHistory((prev) => {
      let changed = false
      const next = prev.map((entry) => {
        if (entry.eventKey === eventKey && !entry.read) {
          changed = true
          return { ...entry, read: true }
        }
        return entry
      })
      if (changed) saveAlertHistory(next)
      return changed ? next : prev
    })
  }, [])

  const handleMarkAllAlertsRead = useCallback(() => {
    setAlertHistory((prev) => {
      let changed = false
      const next = prev.map((entry) => {
        if (!entry.read) {
          changed = true
          return { ...entry, read: true }
        }
        return entry
      })
      if (changed) saveAlertHistory(next)
      return changed ? next : prev
    })
  }, [])

  const handleClearResolvedAlerts = useCallback(() => {
    setAlertHistory((prev) => {
      const next = prev.filter((entry) => entry.status === 'active')
      if (next.length !== prev.length) saveAlertHistory(next)
      return next.length !== prev.length ? next : prev
    })
  }, [])

  const handleOpenNotificationsTab = useCallback((tab: 'settings' | 'history') => {
    setNotificationsTab(tab)
    setSection('notifications')
  }, [])

  const showToast = useCallback((message: string) => {
    setToast(message)
    setTimeout(() => setToast((curr) => (curr === message ? null : curr)), 3200)
  }, [])

  const pollNow = useCallback(async (forceRefresh = false) => {
    setIsRefreshing(true)
    const versionBefore = serverMutationVersionRef.current
    const camVersionBefore = cameraMutationVersionRef.current
    const { snapshot: next, liveError: err, unauthorized } = await fetchDashboardSnapshot(
      settingsRef.current,
      serversRef.current,
      camerasRef.current,
      forceRefresh
    )

    if (unauthorized) {
      setAuthState('unauthenticated')
      setAuthUser('')
      setIsRefreshing(false)
      return
    }

    let mergedServers = next.servers
    if (next.source === 'live' && serverMutationVersionRef.current !== versionBefore) {
      // Preserve freshly mutated/reordered local list while merging updated live telemetry by id
      const liveById = new Map(next.servers.map((s) => [s.id, s]))
      mergedServers = serversRef.current.map((localSrv) => liveById.get(localSrv.id) ?? localSrv)
    }

    let mergedCameras = next.cameras
    if (next.source === 'live' && cameraMutationVersionRef.current !== camVersionBefore) {
      const liveCamById = new Map(next.cameras.map((c) => [c.id, c]))
      mergedCameras = camerasRef.current.map((localCam) => liveCamById.get(localCam.id) ?? localCam)
    }

    const finalSnapshot =
      mergedServers === next.servers && mergedCameras === next.cameras
        ? next
        : { ...next, servers: mergedServers, cameras: mergedCameras }

    setSnapshot(finalSnapshot)
    setLiveError(err)

    if (finalSnapshot.source === 'live') {
      const liveAlerts = deriveActiveAlerts(finalSnapshot)
      setAlertHistory((prev) => {
        const next = reconcileAlertHistory(prev, liveAlerts)
        if (next !== prev) saveAlertHistory(next)
        return next
      })
      setServers(finalSnapshot.servers)
      setCameras(finalSnapshot.cameras)
      const wan = pickActiveWan(finalSnapshot.interfaces)
      const memPct = Math.round(
        (finalSnapshot.memory.usedMb / Math.max(finalSnapshot.memory.totalMb, 1)) * 100
      )
      setHistory((prev) => [
        ...prev.slice(-(MAX_HISTORY - 1)),
        {
          time: new Date().toLocaleTimeString(),
          cpu: finalSnapshot.system.cpuUsagePercent,
          temp: finalSnapshot.system.temperatureC,
          rxMbps: wan?.rxMbps ?? 0,
          txMbps: wan?.txMbps ?? 0,
          memPercent: memPct,
        },
      ])
    }

    setSelectedServer((curr) => {
      if (!curr) return null
      return finalSnapshot.servers.find((s) => s.id === curr.id) ?? curr
    })

    setSelectedCamera((curr) => {
      if (!curr) return null
      return finalSnapshot.cameras.find((c) => c.id === curr.id) ?? curr
    })

    setIsRefreshing(false)
  }, [])

  useEffect(() => {
    let active = true
    void checkAuthStatus(settingsRef.current).then((res) => {
      if (!active) return
      if (res.authenticated) {
        setAuthUser(res.username || 'root')
        setAuthState('authenticated')
      } else {
        setAuthState('unauthenticated')
      }
    })
    return () => {
      active = false
    }
  }, [settings.routerUrl])

  useEffect(() => {
    if (authState !== 'authenticated') return
    void pollNow(false)
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void pollNow(false)
      }
    }, Math.max(1500, settings.pollIntervalMs))

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void pollNow(false)
      }
    }
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [authState, pollNow, settings.pollIntervalMs, settings.routerUrl])

  const handleLogin = async (username: string, password: string) => {
    const res = await loginToRouter(settingsRef.current, username, password)
    if (res.ok) {
      setAuthUser(res.username || username)
      setAuthState('authenticated')
      return { ok: true }
    }
    return { ok: false, error: res.error }
  }

  const handleLogout = async () => {
    await logoutFromRouter(settingsRef.current)
    setAuthState('unauthenticated')
    setAuthUser('')
    setSearchQuery('')
  }

  const handleUpdateSettings = (next: DashboardSettings) => {
    setSettings(next)
    saveSettings(next)
    showToast('Dashboard settings saved.')
  }

  const handleReleaseRam = async () => {
    setReleasingRam(true)
    const res = await releaseRouterRam(settings)
    showToast(res.message)
    await pollNow()
    setReleasingRam(false)
  }

  const handleSaveServer = async (srv: ArmMiniServer) => {
    const exists = servers.some((item) => item.id === srv.id)
    const nextServers = exists
      ? servers.map((item) => (item.id === srv.id ? srv : item))
      : [...servers, srv]
    serverMutationVersionRef.current += 1
    setServers(nextServers)
    setSnapshot((prev) => ({ ...prev, servers: nextServers }))
    const { savedToRouter } = await persistServersToBackend(settings, nextServers)
    showToast(
      savedToRouter
        ? `Saved ${srv.name} to OpenWrt (/etc/dashboard/servers.json).`
        : `Saved ${srv.name} locally.`
    )
  }

  const handleDeleteServer = async (id: string) => {
    const removed = servers.find((s) => s.id === id)
    const nextServers = servers.filter((s) => s.id !== id)
    serverMutationVersionRef.current += 1
    setServers(nextServers)
    setSnapshot((prev) => ({ ...prev, servers: nextServers }))
    await persistServersToBackend(settings, nextServers)
    if (removed) showToast(`Removed ${removed.name} from fleet.`)
  }

  const reorderByOrderedIds = <T extends { id: string }>(
    fullList: T[],
    orderedSubsetIds: string[]
  ): T[] => {
    const subsetSet = new Set(orderedSubsetIds)
    const byId = new Map(fullList.map((item) => [item.id, item]))
    const reorderedSubset = orderedSubsetIds
      .map((id) => byId.get(id))
      .filter((item): item is T => Boolean(item))
    let subIdx = 0
    return fullList.map((item) =>
      subsetSet.has(item.id) ? reorderedSubset[subIdx++] ?? item : item
    )
  }

  const handleReorderServers = async (orderedIds: string[]) => {
    const current = serversRef.current
    const nextServers = reorderByOrderedIds(current, orderedIds)
    if (nextServers.map((s) => s.id).join(',') === current.map((s) => s.id).join(',')) return

    serverMutationVersionRef.current += 1
    setServers(nextServers)
    setSnapshot((prev) => ({ ...prev, servers: nextServers }))
    const { savedToRouter } = await persistServersToBackend(settingsRef.current, nextServers)
    showToast(
      savedToRouter
        ? 'Server order saved to router.'
        : 'Server order updated locally.'
    )
  }

  const handleSaveCamera = async (cam: IpCamera) => {
    const exists = cameras.some((item) => item.id === cam.id)
    const nextCameras = exists
      ? cameras.map((item) => (item.id === cam.id ? cam : item))
      : [...cameras, cam]
    cameraMutationVersionRef.current += 1
    setCameras(nextCameras)
    setSnapshot((prev) => ({ ...prev, cameras: nextCameras }))
    const { savedToRouter } = await persistCamerasToBackend(settings, nextCameras)
    showToast(
      savedToRouter
        ? `Saved ${cam.name} to OpenWrt (/etc/dashboard/cameras.json).`
        : `Saved ${cam.name} locally.`
    )
  }

  const handleDeleteCamera = async (id: string) => {
    const removed = cameras.find((c) => c.id === id)
    const nextCameras = cameras.filter((c) => c.id !== id)
    cameraMutationVersionRef.current += 1
    setCameras(nextCameras)
    setSnapshot((prev) => ({ ...prev, cameras: nextCameras }))
    await persistCamerasToBackend(settings, nextCameras)
    if (removed) showToast(`Removed ${removed.name} from IP cameras.`)
  }

  const handleReorderCameras = async (orderedIds: string[]) => {
    const current = camerasRef.current
    const nextCameras = reorderByOrderedIds(current, orderedIds)
    if (nextCameras.map((c) => c.id).join(',') === current.map((c) => c.id).join(',')) return

    cameraMutationVersionRef.current += 1
    setCameras(nextCameras)
    setSnapshot((prev) => ({ ...prev, cameras: nextCameras }))
    const { savedToRouter } = await persistCamerasToBackend(settingsRef.current, nextCameras)
    showToast(
      savedToRouter ? 'Camera order saved to router.' : 'Camera order updated locally.'
    )
  }

  const handleReconnectWan = async () => {
    const res = await reconnectRouterWan(settingsRef.current)
    showToast(res.message)
  }

  const handleReconnectLte = async () => {
    setReconnectingLte(true)
    const res = await reconnectLteModem(settingsRef.current)
    showToast(res.message)
    await pollNow(true)
    setReconnectingLte(false)
  }

  const handleRebootRouter = async () => {
    const res = await rebootRouterDevice(settingsRef.current)
    showToast(res.message)
  }

  const handleExportBackup = async () => {
    const data = await exportDashboardBackup(settingsRef.current)
    if (!data) {
      showToast('Failed to export backup from router.')
      return
    }
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `openwrt-dashboard-backup-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    URL.revokeObjectURL(url)
    showToast('Dashboard backup downloaded.')
  }

  const handleImportBackup = async (backup: Record<string, unknown>) => {
    const res = await importDashboardBackup(settingsRef.current, backup)
    if (!res.ok) {
      showToast(res.error || 'Backup restore failed.')
      return
    }
    if (backup.settings && typeof backup.settings === 'object') {
      const nextSettings = {
        ...settingsRef.current,
        ...(backup.settings as Partial<DashboardSettings>),
      }
      setSettings(nextSettings)
      saveSettings(nextSettings)
    }
    await pollNow(true)
    const count = res.restored?.length ?? 0
    showToast(
      count > 0
        ? `Backup restored (${count} router config sections + dashboard settings).`
        : 'Backup restored to router & dashboard.'
    )
  }

  const handleTrustDevice = async (client: DhcpClient) => {
    const res = await trustClientDevice(settingsRef.current, client.mac, client.hostname, client.ip)
    if (res.ok) {
      showToast(`Trusted ${client.hostname} (${client.mac}).`)
      await pollNow(false)
    }
  }

  const handleUntrustDevice = async (mac: string) => {
    const res = await untrustClientDevice(settingsRef.current, mac)
    if (res.ok) {
      showToast(`Marked ${mac} as untrusted.`)
      await pollNow(false)
    }
  }

  const handleTrustAllDevices = async () => {
    const res = await trustAllClientDevices(settingsRef.current)
    if (res.ok) {
      showToast(`Trusted all ${res.count ?? ''} current LAN/WiFi devices.`)
      await pollNow(false)
    }
  }

  const handleBindStaticLease = async (payload: {
    mac: string
    ip: string
    name?: string
    currentIp?: string
  }): Promise<{ ok: boolean; error?: string }> => {
    const res = await bindStaticDhcpLease(settingsRef.current, {
      mac: payload.mac,
      ip: payload.ip,
      name: payload.name,
    })
    if (res.ok) {
      const label = payload.name || payload.mac
      if (payload.currentIp && payload.currentIp !== payload.ip) {
        showToast(
          `Bound ${label} to ${payload.ip}. Device will pick up the new IP on its next DHCP renewal or reconnect.`
        )
      } else {
        showToast(`Static DHCP lease ${res.updated ? 'updated' : 'bound'}: ${label} -> ${payload.ip}.`)
      }
      await pollNow(false)
      return { ok: true }
    }
    return { ok: false, error: res.error || 'Failed to bind static DHCP lease.' }
  }

  const handleUnbindStaticLease = async (payload: {
    mac?: string
    sectionId?: string
    label?: string
  }): Promise<{ ok: boolean; error?: string }> => {
    const res = await unbindStaticDhcpLease(settingsRef.current, {
      mac: payload.mac,
      sectionId: payload.sectionId,
    })
    if (res.ok) {
      showToast(`Removed static DHCP lease for ${payload.label || payload.mac || 'device'}.`)
      await pollNow(false)
      return { ok: true }
    }
    return { ok: false, error: res.error || 'Failed to remove static DHCP lease.' }
  }

  const handleSetDhcpAclMode = async (payload: {
    mode: DhcpAclMode
    autoWhitelistAdmin?: boolean
    force?: boolean
  }): Promise<{ ok: boolean; error?: string }> => {
    const res = await setDhcpAclMode(settingsRef.current, payload)
    if (res.ok) {
      const label =
        payload.mode === 'whitelist'
          ? 'DHCP Whitelist mode enabled (only pinned/whitelisted MACs receive IPs).'
          : payload.mode === 'blacklist'
          ? 'DHCP Blacklist mode enabled (blacklisted MACs are denied DHCP leases).'
          : 'DHCP MAC filtering disabled (open dynamic DHCP restored).'
      showToast(
        res.autoWhitelistedAdmin
          ? `${label} Current admin device was auto-whitelisted.`
          : label
      )
      await pollNow(false)
      return { ok: true }
    }
    return { ok: false, error: res.error || 'Failed to change DHCP access control mode.' }
  }

  const handleAddDhcpBlacklist = async (payload: {
    mac: string
    name?: string
    note?: string
  }): Promise<{ ok: boolean; error?: string }> => {
    const res = await addDhcpBlacklist(settingsRef.current, payload)
    if (res.ok) {
      const target = payload.name || payload.mac
      showToast(
        res.replacedStaticLease
          ? `Moved ${target} from static lease to DHCP Blacklist. Denied on next DHCP renewal.`
          : `Added ${target} to DHCP Blacklist. Device will be denied on its next DHCP renewal or reconnect.`
      )
      await pollNow(false)
      return { ok: true }
    }
    return { ok: false, error: res.error || 'Failed to blacklist MAC address.' }
  }

  const handleRemoveDhcpBlacklist = async (payload: {
    mac: string
    label?: string
  }): Promise<{ ok: boolean; error?: string }> => {
    const res = await removeDhcpBlacklist(settingsRef.current, { mac: payload.mac })
    if (res.ok) {
      showToast(`Removed ${payload.label || payload.mac} from DHCP Blacklist.`)
      await pollNow(false)
      return { ok: true }
    }
    return { ok: false, error: res.error || 'Failed to remove MAC from blacklist.' }
  }

  const handleWhitelistAllClients = async (
    payload: { includeIdle?: boolean } = {}
  ): Promise<{ ok: boolean; added?: number; error?: string }> => {
    const res = await whitelistAllDhcpClients(settingsRef.current, payload)
    if (res.ok) {
      const added = res.added ?? 0
      showToast(
        added > 0
          ? `Whitelisted ${added} connected device(s) as static DHCP leases.`
          : 'All eligible connected devices are already whitelisted.'
      )
      await pollNow(false)
      return { ok: true, added }
    }
    return { ok: false, error: res.error || 'Failed to whitelist connected clients.' }
  }

  const handleSaveDeviceMeta = async (payload: SaveDeviceMetaPayload): Promise<boolean> => {
    const res = await saveClientDeviceMeta(settingsRef.current, payload)
    if (!res.ok) {
      showToast(res.error || 'Failed to save device alias.')
      return false
    }
    const cleanAlias = payload.clear ? undefined : payload.alias?.trim() || undefined
    const cleanIcon = payload.clear ? undefined : payload.icon || undefined
    const cleanNotes = payload.clear ? undefined : payload.notes?.trim() || undefined
    const targetMac = payload.mac.toUpperCase()
    setSnapshot((prev) => ({
      ...prev,
      clients: prev.clients.map((c) =>
        c.mac.toUpperCase() === targetMac
          ? { ...c, alias: cleanAlias, icon: cleanIcon, notes: cleanNotes }
          : c
      ),
    }))
    showToast(
      cleanAlias
        ? `Saved device alias "${cleanAlias}".`
        : payload.clear || (!cleanAlias && !cleanIcon && !cleanNotes)
          ? `Reset device metadata for ${payload.mac}.`
          : `Updated device icon & notes for ${payload.mac}.`
    )
    void pollNow(false)
    return true
  }

  const handleSetClientLimit = async (payload: {
    client: DhcpClient
    limitDownKbps: number
    limitUpKbps: number
  }): Promise<{ ok: boolean; error?: string }> => {
    const label = payload.client.alias || payload.client.hostname
    const res = await setClientBandwidthLimit(settingsRef.current, {
      mac: payload.client.mac,
      hostname: payload.client.hostname,
      ip: payload.client.ip,
      limitDownKbps: payload.limitDownKbps,
      limitUpKbps: payload.limitUpKbps,
    })
    if (res.ok) {
      const cleared = payload.limitDownKbps === 0 && payload.limitUpKbps === 0
      showToast(
        cleared
          ? `Removed bandwidth limit for ${label}.`
          : `Updated bandwidth limit for ${label}.`
      )
      await pollNow(false)
      return { ok: true }
    }
    return { ok: false, error: res.error || 'Failed to update bandwidth limit.' }
  }

  const handleSetClientBlock = async (payload: {
    client: DhcpClient
    blocked: boolean
    blockMode?: ClientBlockMode
  }): Promise<{ ok: boolean; error?: string }> => {
    const label = payload.client.alias || payload.client.hostname
    const res = await setClientBlockPolicy(settingsRef.current, {
      mac: payload.client.mac,
      hostname: payload.client.hostname,
      ip: payload.client.ip,
      blocked: payload.blocked,
      blockMode: payload.blockMode,
    })
    if (res.ok) {
      showToast(
        payload.blocked
          ? `Blocked ${label} (${payload.blockMode === 'full' ? 'Full Network' : 'Internet WAN'}).`
          : `Unblocked ${label}.`
      )
      await pollNow(false)
      return { ok: true }
    }
    return { ok: false, error: res.error || 'Failed to update client block status.' }
  }

  const handleToggleSwitchPort = async (payload: {
    portId: number
    enabled: boolean
  }): Promise<{ ok: boolean; error?: string }> => {
    const res = await setSwitchPortState(settingsRef.current, payload)
    if (res.ok) {
      showToast(
        `Port ${payload.portId} turned ${payload.enabled ? 'ON' : 'OFF'}${
          res.method && res.method !== 'none' ? ` (${res.method})` : ''
        }.`
      )
      await pollNow(false)
      return { ok: true }
    }
    showToast(res.error || `Failed to toggle Port ${payload.portId}.`)
    return { ok: false, error: res.error }
  }

  const handleToggleInterface = async (payload: {
    id: string
    enabled: boolean
  }): Promise<{ ok: boolean; error?: string }> => {
    const res = await setNetworkInterfaceState(settingsRef.current, payload)
    if (res.ok) {
      showToast(
        `Interface ${payload.id.toUpperCase()} ${payload.enabled ? 'started (ifup)' : 'stopped (ifdown)'}.`
      )
      setTimeout(() => void pollNow(false), 1200)
      return { ok: true }
    }
    showToast(res.error || `Failed to toggle interface ${payload.id.toUpperCase()}.`)
    return { ok: false, error: res.error }
  }

  const onlineServerCount = snapshot.servers.filter((s) => s.status !== 'offline').length
  const onlineCameraCount = snapshot.cameras.filter((c) => c.status === 'online').length
  const effectiveRouterUrl = getActiveRouterOrigin(settings.routerUrl)
  const effectiveQuickApps = settings.quickApps.map((app) => ({
    ...app,
    url: resolveRouterLink(app.url, effectiveRouterUrl, snapshot.luciPaths),
  }))

  if (authState === 'checking') {
    return (
      <div className="glass-canvas flex min-h-screen items-center justify-center px-4 text-slate-700 dark:text-slate-200">
        <div className="glass-panel-strong flex items-center gap-3 rounded-2xl px-5 py-3.5 text-xs font-medium">
          <span className="h-2.5 w-2.5 rounded-full bg-sky-500 animate-pulse-dot" />
          Checking router session...
        </div>
      </div>
    )
  }

  if (authState === 'unauthenticated') {
    const routerHost = effectiveRouterUrl.replace(/^https?:\/\//, '')
    return (
      <LoginView
        onLogin={handleLogin}
        themeMode={themeMode}
        onChangeTheme={setThemeMode}
        routerHost={routerHost}
      />
    )
  }

  return (
    <div className="glass-canvas min-h-screen text-slate-900 dark:text-slate-100">
      <Sidebar
        active={section}
        onSelect={setSection}
        routerIp={snapshot.system.routerIp}
        hostname={snapshot.system.hostname}
        firmwareVersion={snapshot.system.firmwareVersion}
        onlineServers={onlineServerCount}
        totalServers={snapshot.servers.length}
        onlineCameras={onlineCameraCount}
        totalCameras={snapshot.cameras.length}
        source={snapshot.source}
        mobileOpen={mobileOpen}
        onCloseMobile={() => setMobileOpen(false)}
        collapsed={sidebarCollapsed}
        onToggleCollapse={handleToggleSidebarCollapse}
        routerUrl={effectiveRouterUrl}
        luciPaths={snapshot.luciPaths}
        username={authUser}
        onLogout={() => void handleLogout()}
        updateInfo={updateInfo}
        onOpenSystemUpdate={() => setSection('system')}
        unreadAlertsCount={unreadAlertsCount}
      />

      <main
        className={`min-h-screen px-3 pt-3 pb-10 transition-[padding] duration-200 ease-out sm:px-5 lg:pr-6 lg:pt-4 ${
          sidebarCollapsed ? 'lg:pl-[104px]' : 'lg:pl-[288px]'
        }`}
      >
        <div className="mx-auto max-w-[1440px]">
          <TopBar
            section={section}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            themeMode={themeMode}
            resolvedDark={darkMode}
            onChangeTheme={setThemeMode}
            onRefresh={() => void pollNow(true)}
            isRefreshing={isRefreshing}
            source={snapshot.source}
            onOpenMobileMenu={() => setMobileOpen(true)}
            lastUpdated={new Date(snapshot.fetchedAt).toLocaleTimeString()}
            routerModel={snapshot.system.model}
            routerIp={snapshot.system.routerIp}
            routerUrl={effectiveRouterUrl}
            snapshot={snapshot}
            quickApps={effectiveQuickApps}
            onSelectSection={setSection}
            onInspectServer={(srv) => {
              setSelectedServer(srv)
              setSection('servers')
            }}
            onInspectCamera={(cam) => {
              setSelectedCamera(cam)
              setSection('cameras')
            }}
            onLogout={() => void handleLogout()}
            username={authUser}
            alertHistory={alertHistory}
            unreadAlertsCount={unreadAlertsCount}
            onMarkAlertRead={handleMarkAlertRead}
            onMarkAllAlertsRead={handleMarkAllAlertsRead}
            onOpenNotificationsTab={handleOpenNotificationsTab}
          />

          {section === 'overview' && (
            <OverviewView
              snapshot={snapshot}
              history={history}
              quickApps={effectiveQuickApps}
              routerUrl={effectiveRouterUrl}
              hidePublicIp={settings.hidePublicIp}
              onToggleHideIp={() =>
                handleUpdateSettings({ ...settings, hidePublicIp: !settings.hidePublicIp })
              }
              onReleaseRam={handleReleaseRam}
              releasingRam={releasingRam}
              onRefresh={() => void pollNow(true)}
              isRefreshing={isRefreshing}
              onReconnectLte={handleReconnectLte}
              reconnectingLte={reconnectingLte}
              onOpenNetworkPage={() => setSection('network')}
              onOpenTopologyPage={() => setSection('topology')}
              onOpenServersPage={(openAdd) => {
                if (openAdd) setOpenAddServerRequest(true)
                setSection('servers')
              }}
              onInspectServer={(srv) => {
                setSelectedServer(srv)
                setSection('servers')
              }}
              onEditServer={(srv) => {
                setEditServerRequest(srv)
                setSection('servers')
              }}
              onReorderServers={(orderedIds) => void handleReorderServers(orderedIds)}
              onOpenCamerasPage={(openAdd) => {
                if (openAdd) setOpenAddCameraRequest(true)
                setSection('cameras')
              }}
              onInspectCamera={(cam) => {
                setSelectedCamera(cam)
                setSection('cameras')
              }}
              onEditCamera={(cam) => {
                setEditCameraRequest(cam)
                setSection('cameras')
              }}
              onReorderCameras={(orderedIds) => void handleReorderCameras(orderedIds)}
              searchQuery={searchQuery}
            />
          )}

          <Suspense
            fallback={
              <div className="glass-panel flex items-center justify-center rounded-3xl py-16 text-xs text-slate-500 dark:text-slate-400">
                Loading view...
              </div>
            }
          >
            {section === 'servers' && (
              <MiniServersView
                servers={snapshot.servers}
                clients={snapshot.clients}
                selectedServer={selectedServer}
                initialEditServer={editServerRequest}
                openAddOnMount={openAddServerRequest}
                onClearOpenAdd={() => setOpenAddServerRequest(false)}
                onClearInitialEdit={() => setEditServerRequest(null)}
                onSelectServer={setSelectedServer}
                onSaveServer={handleSaveServer}
                onDeleteServer={handleDeleteServer}
                onReorderServers={(orderedIds) => void handleReorderServers(orderedIds)}
                onPingServer={(srv) => pingMiniServer(settings, srv)}
                searchQuery={searchQuery}
              />
            )}

            {section === 'cameras' && (
              <CamerasView
                cameras={snapshot.cameras}
                clients={snapshot.clients}
                selectedCamera={selectedCamera}
                initialEditCamera={editCameraRequest}
                openAddOnMount={openAddCameraRequest}
                onClearOpenAdd={() => setOpenAddCameraRequest(false)}
                onClearInitialEdit={() => setEditCameraRequest(null)}
                onSelectCamera={setSelectedCamera}
                onSaveCamera={handleSaveCamera}
                onDeleteCamera={handleDeleteCamera}
                onReorderCameras={(orderedIds) => void handleReorderCameras(orderedIds)}
                onPingCamera={(cam) => pingIpAddress(settings, cam.ip)}
                searchQuery={searchQuery}
              />
            )}

            {section === 'network' && (
              <NetworkView
                snapshot={snapshot}
                history={history}
                settings={settings}
                searchQuery={searchQuery}
                routerUrl={effectiveRouterUrl}
                onRefresh={() => void pollNow(true)}
                isRefreshing={isRefreshing}
                onReconnectLte={handleReconnectLte}
                reconnectingLte={reconnectingLte}
                onTrustDevice={handleTrustDevice}
                onUntrustDevice={handleUntrustDevice}
                onTrustAllDevices={handleTrustAllDevices}
                onBindStaticLease={handleBindStaticLease}
                onUnbindStaticLease={handleUnbindStaticLease}
                onSetDhcpAclMode={handleSetDhcpAclMode}
                onAddDhcpBlacklist={handleAddDhcpBlacklist}
                onRemoveDhcpBlacklist={handleRemoveDhcpBlacklist}
                onWhitelistAllClients={handleWhitelistAllClients}
                onSaveDeviceMeta={handleSaveDeviceMeta}
                onToggleSwitchPort={handleToggleSwitchPort}
                onToggleInterface={handleToggleInterface}
                onSetClientLimit={handleSetClientLimit}
                onSetClientBlock={handleSetClientBlock}
              />
            )}

            {section === 'topology' && (
              <TopologyView
                snapshot={snapshot}
                routerUrl={effectiveRouterUrl}
                searchQuery={searchQuery}
                onSelectSection={setSection}
                onInspectServer={(srv) => {
                  setSelectedServer(srv)
                  setSection('servers')
                }}
                onInspectCamera={(cam) => {
                  setSelectedCamera(cam)
                  setSection('cameras')
                }}
                onTrustDevice={handleTrustDevice}
                onUntrustDevice={handleUntrustDevice}
                onNotify={showToast}
              />
            )}

            {section === 'system' && (
              <SystemView
                snapshot={snapshot}
                settings={settings}
                routerUrl={effectiveRouterUrl}
                searchQuery={searchQuery}
                onReconnectWan={handleReconnectWan}
                onRebootRouter={handleRebootRouter}
                onExportBackup={handleExportBackup}
                onImportBackup={handleImportBackup}
                updateInfo={updateInfo}
                onUpdateInfoChange={setUpdateInfo}
              />
            )}

            {section === 'notifications' && (
              <NotificationsView
                settings={settings}
                activeTab={notificationsTab}
                onTabChange={setNotificationsTab}
                alertHistory={alertHistory}
                unreadAlertsCount={unreadAlertsCount}
                onMarkAlertRead={handleMarkAlertRead}
                onMarkAllAlertsRead={handleMarkAllAlertsRead}
                onClearResolvedAlerts={handleClearResolvedAlerts}
                onNavigateSection={setSection}
                searchQuery={searchQuery}
              />
            )}

            {section === 'settings' && (
              <SettingsView
                settings={settings}
                luciPaths={snapshot.luciPaths}
                onUpdateSettings={handleUpdateSettings}
                source={snapshot.source}
                liveError={liveError}
              />
            )}
          </Suspense>
        </div>
      </main>

      {/* Glass Toast Notification */}
      {toast && (
        <div className="glass-panel-strong fixed right-5 bottom-5 z-50 flex items-center gap-2 rounded-2xl px-4 py-2.5 text-xs font-medium text-slate-800 shadow-xl dark:text-slate-100">
          <span className="h-2 w-2 rounded-full bg-sky-500" />
          {toast}
        </div>
      )}
    </div>
  )
}

export default App
