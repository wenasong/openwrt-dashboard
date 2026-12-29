import React, { useCallback, useEffect, useState } from 'react'
import {
  Activity,
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Ban,
  Cable,
  CheckCircle2,
  Clock,
  Gauge,
  Globe,
  MoreHorizontal,
  Network,
  Pencil,
  Pin,
  PinOff,
  Play,
  Plus,
  Power,
  Radio,
  RotateCcw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Sparkles,
  Square,
  Trash2,
  Users,
  Wifi,
  X,
} from 'lucide-react'
import type {
  ClientBlockMode,
  DashboardSettings,
  DashboardSnapshot,
  DeviceIconKind,
  DhcpAclMode,
  DhcpBlacklistEntry,
  DhcpClient,
  SpeedtestStatus,
  StaticDhcpLease,
  SwitchPortInfo,
  TelemetryPoint,
} from '../types/dashboard'
import {
  EMPTY_SPEEDTEST_STATUS,
  cancelWanSpeedtest,
  fetchSpeedtestStatus,
  startWanSpeedtest,
  type SaveDeviceMetaPayload,
} from '../services/api'
import {
  DEVICE_ICON_OPTIONS,
  getClientDisplayName,
  getDiscoveryProtoBadgeClass,
  resolveClientIcon,
} from '../utils/deviceIcons'
import { formatMbps, formatShortUptime, formatWanLabel, pickActiveWan } from '../utils/format'
import { DualThroughputChart, Sparkline } from './Charts'
import { AnimatedNumber, SpeedtestGauge } from './SpeedtestGauge'
import { Mwan3Card } from './Mwan3Card'
import { CellularCard } from './CellularCard'
import { GpsNtpCard } from './GpsNtpCard'

interface NetworkViewProps {
  snapshot: DashboardSnapshot
  history: TelemetryPoint[]
  settings: DashboardSettings
  searchQuery: string
  routerUrl?: string
  onRefresh?: () => void
  isRefreshing?: boolean
  onReconnectLte?: () => Promise<void>
  reconnectingLte?: boolean
  onTrustDevice?: (client: DhcpClient) => Promise<void>
  onUntrustDevice?: (mac: string) => Promise<void>
  onTrustAllDevices?: () => Promise<void>
  onBindStaticLease?: (payload: {
    mac: string
    ip: string
    name?: string
    currentIp?: string
  }) => Promise<{ ok: boolean; error?: string }>
  onUnbindStaticLease?: (payload: {
    mac?: string
    sectionId?: string
    label?: string
  }) => Promise<{ ok: boolean; error?: string }>
  onSetDhcpAclMode?: (payload: {
    mode: DhcpAclMode
    autoWhitelistAdmin?: boolean
    force?: boolean
  }) => Promise<{ ok: boolean; error?: string }>
  onAddDhcpBlacklist?: (payload: {
    mac: string
    name?: string
    note?: string
  }) => Promise<{ ok: boolean; error?: string }>
  onRemoveDhcpBlacklist?: (payload: {
    mac: string
    label?: string
  }) => Promise<{ ok: boolean; error?: string }>
  onWhitelistAllClients?: (payload?: {
    includeIdle?: boolean
  }) => Promise<{ ok: boolean; added?: number; error?: string }>
  onSaveDeviceMeta?: (payload: SaveDeviceMetaPayload) => Promise<boolean>
  onToggleSwitchPort?: (payload: {
    portId: number
    enabled: boolean
  }) => Promise<{ ok: boolean; error?: string }>
  onToggleInterface?: (payload: {
    id: string
    enabled: boolean
  }) => Promise<{ ok: boolean; error?: string }>
  onSetClientLimit?: (payload: {
    client: DhcpClient
    limitDownKbps: number
    limitUpKbps: number
  }) => Promise<{ ok: boolean; error?: string }>
  onSetClientBlock?: (payload: {
    client: DhcpClient
    blocked: boolean
    blockMode?: ClientBlockMode
  }) => Promise<{ ok: boolean; error?: string }>
}

type ClientFilter =
  | 'all'
  | 'online'
  | 'dhcp'
  | 'static'
  | 'blacklisted'
  | 'blocked'
  | 'untrusted'
  | '5G'
  | '2.4G'
  | 'lan'

const RATE_PRESETS_MBPS = [
  { label: '2 Mbps', down: 2, up: 1 },
  { label: '5 Mbps', down: 5, up: 2 },
  { label: '10 Mbps', down: 10, up: 5 },
  { label: '25 Mbps', down: 25, up: 10 },
  { label: '50 Mbps', down: 50, up: 25 },
  { label: 'Unlimited', down: 0, up: 0 },
] as const

function formatKbpsRate(kbps?: number): string {
  if (!kbps || kbps <= 0) return '∞'
  if (kbps >= 1000) {
    const mbps = kbps / 1000
    return `${Number.isInteger(mbps) ? mbps : mbps.toFixed(1)} Mbps`
  }
  return `${kbps} Kbps`
}
type NetworkTab = 'clients' | 'isp' | 'interfaces'
type ClientSortKey = 'device' | 'ip' | 'connection' | 'signal' | 'uptime' | 'lease' | 'limit' | 'status'
type SortDir = 'asc' | 'desc'

interface PowerConfirmState {
  kind: 'port' | 'interface'
  id: string | number
  label: string
  targetEnabled: boolean
  warning: string
}

interface PinModalState {
  mac: string
  ip: string
  name: string
  currentIp?: string
  isUpdate: boolean
  fromBlacklist?: boolean
}

interface UnpinModalState {
  mac: string
  sectionId?: string
  ip: string
  label: string
}

interface BlacklistModalState {
  mac: string
  name: string
  note: string
  hasStaticLease: boolean
}

interface ManualAclModalState {
  tab: 'whitelist' | 'blacklist'
  mac: string
  ip: string
  name: string
  note: string
}

interface ActionMenuState {
  client: DhcpClient
  top: number
  right: number
  openUpward: boolean
}

function getConnectionBadge(client: DhcpClient): {
  kind: 'wifi' | 'lan' | 'other'
  label: string
  subTag?: string
  className: string
} {
  if (client.connectionType === 'wifi') {
    const band = (client.band || '').toLowerCase()
    if (band.includes('5')) {
      return {
        kind: 'wifi',
        label: `WiFi ${client.band}`,
        className:
          'bg-sky-500/15 text-sky-700 ring-1 ring-inset ring-sky-500/20 dark:bg-sky-500/15 dark:text-sky-300',
      }
    }
    if (band.includes('2.4')) {
      return {
        kind: 'wifi',
        label: `WiFi ${client.band}`,
        className:
          'bg-amber-500/15 text-amber-700 ring-1 ring-inset ring-amber-500/20 dark:bg-amber-500/15 dark:text-amber-300',
      }
    }
    return {
      kind: 'wifi',
      label: client.band ? `WiFi ${client.band}` : 'WiFi',
      className:
        'bg-cyan-500/15 text-cyan-700 ring-1 ring-inset ring-cyan-500/20 dark:bg-cyan-500/15 dark:text-cyan-300',
    }
  }

  if (client.connectionType === 'lan') {
    const baseLabel = client.portLabel
      ? `LAN ${client.portLabel}`
      : `LAN${client.port ? ` Port ${client.port}` : ''}`
    const speed = client.linkSpeedMbps ?? 0
    if (speed >= 1000) {
      return {
        kind: 'lan',
        label: baseLabel,
        subTag: 'GbE',
        className:
          'bg-emerald-500/15 text-emerald-700 ring-1 ring-inset ring-emerald-500/20 dark:bg-emerald-500/15 dark:text-emerald-300',
      }
    }
    if (speed > 0) {
      return {
        kind: 'lan',
        label: baseLabel,
        subTag: 'FE',
        className:
          'bg-violet-500/15 text-violet-700 ring-1 ring-inset ring-violet-500/20 dark:bg-violet-500/15 dark:text-violet-300',
      }
    }
    return {
      kind: 'lan',
      label: baseLabel,
      className:
        'bg-slate-500/12 text-slate-600 ring-1 ring-inset ring-slate-500/15 dark:bg-white/10 dark:text-slate-300',
    }
  }

  return {
    kind: 'other',
    label: client.interface,
    className:
      'bg-slate-500/12 text-slate-600 ring-1 ring-inset ring-slate-500/15 dark:bg-white/10 dark:text-slate-300',
  }
}

const Rj45PortIcon: React.FC<{
  connected: boolean
  disabled?: boolean
  speedMbps?: number
  size?: 'sm' | 'md'
}> = ({ connected, disabled = false, speedMbps = 0, size = 'md' }) => {
  const tone = disabled
    ? 'text-rose-500 dark:text-rose-400'
    : connected
    ? speedMbps >= 1000
      ? 'text-emerald-600 dark:text-emerald-400'
      : speedMbps > 0
      ? 'text-violet-600 dark:text-violet-400'
      : 'text-sky-600 dark:text-sky-400'
    : 'text-slate-400 dark:text-slate-500'

  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      className={`${size === 'sm' ? 'h-3.5 w-3.5' : 'h-6 w-6'} ${tone}`}
      aria-hidden="true"
    >
      <path d="M9 4h6v2h2.5c.83 0 1.5.67 1.5 1.5v11c0 .83-.67 1.5-1.5 1.5h-11c-.83 0-1.5-.67-1.5-1.5v-11C5 6.67 5.67 6 6.5 6H9V4z" />
    </svg>
  )
}

function ipv4ToSortNumber(ip: string): number {
  const parts = ip.split('.').map((p) => Number(p))
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return 0
  return ((parts[0] * 256 + parts[1]) * 256 + parts[2]) * 256 + parts[3]
}

function connectionSortRank(c: DhcpClient): number {
  if (c.connectionType === 'wifi') {
    const band = (c.band || '').toLowerCase()
    if (band.includes('5')) return 1
    if (band.includes('2.4')) return 2
    return 3
  }
  if (c.connectionType === 'lan') {
    const speed = c.linkSpeedMbps ?? 0
    if (speed >= 1000) return 4
    if (speed > 0) return 5
    return 6
  }
  return 7
}

function rssiTone(rssi?: number): string {
  if (rssi === undefined) return 'text-slate-400'
  if (rssi >= -60) return 'text-emerald-600 dark:text-emerald-400'
  if (rssi >= -72) return 'text-amber-600 dark:text-amber-400'
  return 'text-rose-600 dark:text-rose-400'
}

function formatPackets(pkts?: number): string {
  if (!pkts || pkts <= 0) return ''
  if (pkts >= 1_000_000) return `${(pkts / 1_000_000).toFixed(2)}M Pkts`
  if (pkts >= 1_000) return `${(pkts / 1_000).toFixed(1)}K Pkts`
  return `${pkts} Pkts`
}

export const NetworkView: React.FC<NetworkViewProps> = ({
  snapshot,
  history,
  settings,
  searchQuery,
  routerUrl,
  onRefresh,
  isRefreshing,
  onReconnectLte,
  reconnectingLte,
  onTrustDevice,
  onUntrustDevice,
  onTrustAllDevices,
  onBindStaticLease,
  onUnbindStaticLease,
  onSetDhcpAclMode,
  onAddDhcpBlacklist,
  onRemoveDhcpBlacklist,
  onWhitelistAllClients,
  onSaveDeviceMeta,
  onToggleSwitchPort,
  onToggleInterface,
  onSetClientLimit,
  onSetClientBlock,
}) => {
  const [networkTab, setNetworkTab] = useState<NetworkTab>('clients')
  const [clientFilter, setClientFilter] = useState<ClientFilter>('all')
  const [sortKey, setSortKey] = useState<ClientSortKey | null>(null)
  const [sortDir, setSortDir] = useState<SortDir>('asc')
  const [powerBusyKey, setPowerBusyKey] = useState<string | null>(null)
  const [powerConfirm, setPowerConfirm] = useState<PowerConfirmState | null>(null)
  const [limitTarget, setLimitTarget] = useState<DhcpClient | null>(null)
  const [downMbpsInput, setDownMbpsInput] = useState<string>('')
  const [upMbpsInput, setUpMbpsInput] = useState<string>('')
  const [blockTarget, setBlockTarget] = useState<DhcpClient | null>(null)
  const [blockMode, setBlockMode] = useState<ClientBlockMode>('wan')
  const [policyBusy, setPolicyBusy] = useState(false)
  const [policyError, setPolicyError] = useState<string | null>(null)
  const [trustingAll, setTrustingAll] = useState(false)
  const [editingClient, setEditingClient] = useState<DhcpClient | null>(null)
  const [aliasInput, setAliasInput] = useState('')
  const [iconInput, setIconInput] = useState<DeviceIconKind | ''>('')
  const [notesInput, setNotesInput] = useState('')
  const [savingMeta, setSavingMeta] = useState(false)
  const [pinModal, setPinModal] = useState<PinModalState | null>(null)
  const [unpinModal, setUnpinModal] = useState<UnpinModalState | null>(null)
  const [blacklistModal, setBlacklistModal] = useState<BlacklistModalState | null>(null)
  const [whitelistModeModal, setWhitelistModeModal] = useState(false)
  const [autoWhitelistAdmin, setAutoWhitelistAdmin] = useState(true)
  const [manualAclModal, setManualAclModal] = useState<ManualAclModalState | null>(null)
  const [leaseBusy, setLeaseBusy] = useState(false)
  const [aclBusy, setAclBusy] = useState(false)
  const [leaseError, setLeaseError] = useState<string | null>(null)
  const [aclError, setAclError] = useState<string | null>(null)
  const [actionMenu, setActionMenu] = useState<ActionMenuState | null>(null)
  const [speedtest, setSpeedtest] = useState<SpeedtestStatus>(EMPTY_SPEEDTEST_STATUS)
  const [speedProtocol, setSpeedProtocol] = useState<'https' | 'http'>('http')
  const [speedActionBusy, setSpeedActionBusy] = useState(false)
  const [speedLocalError, setSpeedLocalError] = useState<string | null>(null)
  const { interfaces, clients } = snapshot

  const refreshSpeedtest = useCallback(async () => {
    const next = await fetchSpeedtestStatus(settings)
    setSpeedtest(next)
  }, [settings])

  useEffect(() => {
    void refreshSpeedtest()
  }, [refreshSpeedtest])

  useEffect(() => {
    if (speedtest.status !== 'running') return
    const timer = setInterval(() => {
      void refreshSpeedtest()
    }, 1200)
    return () => clearInterval(timer)
  }, [speedtest.status, refreshSpeedtest])

  const handleRunSpeedtest = async () => {
    setSpeedActionBusy(true)
    setSpeedLocalError(null)
    const res = await startWanSpeedtest(settings, speedProtocol)
    if (res.ok) {
      setSpeedtest((prev) => ({
        ...prev,
        status: 'running',
        phase: 'ping',
        elapsedSec: 0,
        downloadMbps: 0,
        uploadMbps: 0,
        pingMs: 0,
        jitterMs: 0,
        protocol: speedProtocol,
        error: '',
      }))
    } else {
      setSpeedLocalError(res.error || 'Failed to start WAN speedtest.')
    }
    setSpeedActionBusy(false)
  }

  const handleCancelSpeedtest = async () => {
    setSpeedActionBusy(true)
    await cancelWanSpeedtest(settings)
    await refreshSpeedtest()
    setSpeedActionBusy(false)
  }

  const isSpeedRunning = speedtest.status === 'running'
  const latestRun = speedtest.history[0]
  const displayDown =
    isSpeedRunning || speedtest.status === 'done'
      ? speedtest.downloadMbps
      : (latestRun?.downloadMbps ?? 0)
  const displayUp =
    isSpeedRunning || speedtest.status === 'done'
      ? speedtest.uploadMbps
      : (latestRun?.uploadMbps ?? 0)
  const displayPing =
    isSpeedRunning || speedtest.status === 'done' ? speedtest.pingMs : (latestRun?.pingMs ?? 0)
  const displayJitter =
    isSpeedRunning || speedtest.status === 'done'
      ? speedtest.jitterMs
      : (latestRun?.jitterMs ?? 0)
  const displayTestedAt = speedtest.testedAt || latestRun?.testedAt || ''
  const speedErrorMsg = speedLocalError || (speedtest.status === 'error' ? speedtest.error : '')

  const phaseLabel =
    speedtest.phase === 'ping'
      ? 'Measuring Ping & Jitter...'
      : speedtest.phase === 'download'
        ? 'Testing Download Throughput...'
        : speedtest.phase === 'upload'
          ? 'Testing Upload Throughput...'
          : speedtest.status === 'cancelled'
            ? 'Speedtest cancelled'
            : speedtest.status === 'done'
              ? 'Speedtest complete'
              : 'Ready to measure direct router WAN speed'
  const staticLeases: StaticDhcpLease[] = snapshot.staticLeases ?? []
  const dhcpAcl = snapshot.dhcpAccessControl ?? {
    mode: 'disabled' as DhcpAclMode,
    dynamicDhcp: true,
    lanDhcpSection: 'lan',
    whitelistCount: staticLeases.length,
    blacklistCount: 0,
    blacklist: [] as DhcpBlacklistEntry[],
    adminIp: null,
    adminMac: null,
  }
  const aclMode: DhcpAclMode = dhcpAcl.mode
  const blacklistEntries: DhcpBlacklistEntry[] = dhcpAcl.blacklist ?? []
  const blacklistMacSet = new Set(blacklistEntries.map((item) => item.mac.toUpperCase()))

  const isClientBlacklisted = (c: DhcpClient) =>
    Boolean(c.dhcpBlacklisted || blacklistMacSet.has(c.mac.toUpperCase()))

  const isClientStatic = (c: DhcpClient) =>
    !isClientBlacklisted(c) &&
    Boolean(
      c.isStatic ||
        c.leaseType === 'static' ||
        c.staticLease ||
        c.leaseExpires === 'Static' ||
        c.leaseExpires === 'Static Lease'
    )

  const isClientManualStatic = (c: DhcpClient) =>
    Boolean(c.isStatic || c.leaseType === 'static') && !c.staticLease

  const openEditModal = (client: DhcpClient) => {
    setEditingClient(client)
    setAliasInput(client.alias || '')
    setIconInput(client.icon || '')
    setNotesInput(client.notes || '')
  }

  useEffect(() => {
    if (!editingClient) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setEditingClient(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [editingClient])

  useEffect(() => {
    if (!actionMenu) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setActionMenu(null)
    }
    const onDismiss = () => setActionMenu(null)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', onDismiss)
    window.addEventListener('scroll', onDismiss, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', onDismiss)
      window.removeEventListener('scroll', onDismiss, true)
    }
  }, [actionMenu])

  const openActionMenu = (e: React.MouseEvent<HTMLButtonElement>, client: DhcpClient) => {
    e.stopPropagation()
    if (actionMenu && actionMenu.client.mac.toUpperCase() === client.mac.toUpperCase()) {
      setActionMenu(null)
      return
    }
    const rect = e.currentTarget.getBoundingClientRect()
    const spaceBelow = window.innerHeight - rect.bottom
    const openUpward = spaceBelow < 320 && rect.top > 260
    setActionMenu({
      client,
      top: openUpward ? rect.top - 6 : rect.bottom + 6,
      right: Math.max(12, window.innerWidth - rect.right),
      openUpward,
    })
  }

  const handleSubmitMeta = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!editingClient || !onSaveDeviceMeta) return
    setSavingMeta(true)
    const ok = await onSaveDeviceMeta({
      mac: editingClient.mac,
      alias: aliasInput.trim(),
      icon: iconInput || undefined,
      notes: notesInput.trim(),
    })
    setSavingMeta(false)
    if (ok) setEditingClient(null)
  }

  const handleClearMeta = async () => {
    if (!editingClient || !onSaveDeviceMeta) return
    setSavingMeta(true)
    const ok = await onSaveDeviceMeta({
      mac: editingClient.mac,
      clear: true,
    })
    setSavingMeta(false)
    if (ok) setEditingClient(null)
  }

  const filteredInterfaces = interfaces.filter((iface) => {
    if (!searchQuery.trim()) return true
    const q = searchQuery.toLowerCase()
    return (
      iface.name.toLowerCase().includes(q) ||
      iface.device.toLowerCase().includes(q) ||
      iface.ipv4.toLowerCase().includes(q) ||
      iface.protocol.toLowerCase().includes(q)
    )
  })

  const filteredClients = clients.filter((c) => {
    if (clientFilter === 'online' && !c.active) return false
    if (clientFilter === 'dhcp' && (isClientStatic(c) || isClientBlacklisted(c))) return false
    if (clientFilter === 'static' && !isClientStatic(c)) return false
    if (clientFilter === 'blacklisted' && !isClientBlacklisted(c)) return false
    if (clientFilter === 'blocked' && c.blocked !== true) return false
    if (clientFilter === 'untrusted' && c.trusted !== false) return false
    if (clientFilter === '5G' && c.band !== '5G') return false
    if (clientFilter === '2.4G' && c.band !== '2.4G') return false
    if (clientFilter === 'lan' && c.connectionType !== 'lan') return false
    if (!searchQuery.trim()) return true
    const q = searchQuery.toLowerCase()
    return (
      c.hostname.toLowerCase().includes(q) ||
      (c.alias ?? '').toLowerCase().includes(q) ||
      (c.notes ?? '').toLowerCase().includes(q) ||
      (c.vendor ?? '').toLowerCase().includes(q) ||
      (c.deviceModel ?? '').toLowerCase().includes(q) ||
      (c.discoveryProto ?? '').toLowerCase().includes(q) ||
      (c.portLabel ?? '').toLowerCase().includes(q) ||
      c.ip.includes(q) ||
      (c.staticLeaseIp ?? '').includes(q) ||
      c.mac.toLowerCase().includes(q) ||
      (c.ssid ?? '').toLowerCase().includes(q) ||
      (c.band ?? '').toLowerCase().includes(q)
    )
  })

  const handleToggleSort = (key: ClientSortKey) => {
    if (sortKey !== key) {
      setSortKey(key)
      setSortDir(key === 'signal' || key === 'uptime' || key === 'status' ? 'desc' : 'asc')
      return
    }
    if (sortDir === 'asc') {
      setSortDir('desc')
    } else if (sortDir === 'desc') {
      setSortKey(null)
    }
  }

  const sortedClients = (() => {
    if (!sortKey) return filteredClients
    const factor = sortDir === 'asc' ? 1 : -1
    return [...filteredClients].sort((a, b) => {
      let cmp = 0
      switch (sortKey) {
        case 'device':
          cmp = getClientDisplayName(a).localeCompare(getClientDisplayName(b), undefined, {
            sensitivity: 'base',
            numeric: true,
          })
          break
        case 'ip':
          cmp = ipv4ToSortNumber(a.ip) - ipv4ToSortNumber(b.ip)
          break
        case 'connection': {
          cmp = connectionSortRank(a) - connectionSortRank(b)
          if (cmp === 0) cmp = (a.port ?? 0) - (b.port ?? 0)
          break
        }
        case 'signal': {
          const sa = a.linkSpeedMbps ?? (a.rssi !== undefined ? 100 + a.rssi : -1)
          const sb = b.linkSpeedMbps ?? (b.rssi !== undefined ? 100 + b.rssi : -1)
          cmp = sa - sb
          break
        }
        case 'uptime': {
          const ua = a.active ? a.uptimeSeconds ?? 0 : -(a.inactiveSeconds ?? 1)
          const ub = b.active ? b.uptimeSeconds ?? 0 : -(b.inactiveSeconds ?? 1)
          cmp = ua - ub
          break
        }
        case 'lease': {
          const rank = (c: DhcpClient) => (isClientBlacklisted(c) ? 2 : isClientStatic(c) ? 0 : 1)
          cmp = rank(a) - rank(b)
          break
        }
        case 'limit': {
          const cap = (c: DhcpClient) => {
            if (c.blocked) return Number.MAX_SAFE_INTEGER
            const dn = c.limitDownKbps && c.limitDownKbps > 0 ? c.limitDownKbps : 0
            const up = c.limitUpKbps && c.limitUpKbps > 0 ? c.limitUpKbps : 0
            if (dn > 0) return dn
            if (up > 0) return up
            return Number.MAX_SAFE_INTEGER - 1
          }
          cmp = cap(a) - cap(b)
          break
        }
        case 'status':
          cmp = (a.blocked ? -1 : a.active ? 1 : 0) - (b.blocked ? -1 : b.active ? 1 : 0)
          break
      }
      if (cmp === 0) {
        return ipv4ToSortNumber(a.ip) - ipv4ToSortNumber(b.ip)
      }
      return cmp * factor
    })
  })()

  const renderSortButton = (label: string, key: ClientSortKey) => {
    const active = sortKey === key
    return (
      <button
        type="button"
        onClick={() => handleToggleSort(key)}
        className={`inline-flex items-center gap-1 uppercase tracking-wider transition-colors ${
          active
            ? 'text-sky-600 dark:text-sky-400'
            : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
        }`}
      >
        <span>{label}</span>
        {active ? (
          sortDir === 'asc' ? (
            <ArrowUp className="h-3 w-3" />
          ) : (
            <ArrowDown className="h-3 w-3" />
          )
        ) : (
          <ArrowUpDown className="h-3 w-3 opacity-55" />
        )}
      </button>
    )
  }

  const executePowerToggle = async (confirm: PowerConfirmState) => {
    const busyKey = `${confirm.kind}:${confirm.id}`
    setPowerBusyKey(busyKey)
    if (confirm.kind === 'port' && onToggleSwitchPort) {
      await onToggleSwitchPort({ portId: Number(confirm.id), enabled: confirm.targetEnabled })
    } else if (confirm.kind === 'interface' && onToggleInterface) {
      await onToggleInterface({ id: String(confirm.id), enabled: confirm.targetEnabled })
    }
    setPowerBusyKey(null)
    setPowerConfirm(null)
  }

  const requestPortToggle = (port: SwitchPortInfo, isAdminPort: boolean, activeCountOnPort: number) => {
    if (!onToggleSwitchPort || isAdminPort) return
    const currentEnabled = port.enabled !== false
    const nextEnabled = !currentEnabled
    const isWan = port.role.toUpperCase() === 'WAN'
    if (!nextEnabled && (isWan || port.connected || activeCountOnPort > 0)) {
      setPowerConfirm({
        kind: 'port',
        id: port.id,
        label: `${port.label} (${port.role})`,
        targetEnabled: false,
        warning: isWan
          ? 'Turning OFF the WAN port will disconnect internet access for the entire network until turned back ON.'
          : `Turning OFF ${port.label} will disconnect ${
              activeCountOnPort > 0 ? `${activeCountOnPort} active wired device(s)` : 'the linked device'
            } plugged into this port.`,
      })
      return
    }
    void executePowerToggle({
      kind: 'port',
      id: port.id,
      label: `${port.label} (${port.role})`,
      targetEnabled: nextEnabled,
      warning: '',
    })
  }

  const requestInterfaceToggle = (ifaceId: string, ifaceName: string, currentlyUp: boolean) => {
    if (!onToggleInterface || ifaceId.toLowerCase() === 'lan') return
    const nextEnabled = !currentlyUp
    if (!nextEnabled) {
      setPowerConfirm({
        kind: 'interface',
        id: ifaceId,
        label: `Interface ${ifaceName}`,
        targetEnabled: false,
        warning:
          ifaceId.toLowerCase().startsWith('wan')
            ? `Stopping ${ifaceName} (ifdown ${ifaceId}) will drop upstream internet connectivity until started again.`
            : `Stopping ${ifaceName} (ifdown ${ifaceId}) will bring down traffic on this network interface.`,
      })
      return
    }
    void executePowerToggle({
      kind: 'interface',
      id: ifaceId,
      label: `Interface ${ifaceName}`,
      targetEnabled: true,
      warning: '',
    })
  }

  const clientMacSet = new Set(clients.map((c) => c.mac.toUpperCase()))
  const offlineStaticLeases = staticLeases.filter((lease) => {
    if (clientMacSet.has(lease.mac.toUpperCase())) return false
    if (!searchQuery.trim()) return true
    const q = searchQuery.toLowerCase()
    return (
      (lease.name ?? '').toLowerCase().includes(q) ||
      lease.ip.includes(q) ||
      lease.mac.toLowerCase().includes(q)
    )
  })

  const filteredBlacklistEntries = blacklistEntries.filter((entry) => {
    if (!searchQuery.trim()) return true
    const q = searchQuery.toLowerCase()
    return (
      (entry.name ?? '').toLowerCase().includes(q) ||
      (entry.note ?? '').toLowerCase().includes(q) ||
      entry.mac.toLowerCase().includes(q)
    )
  })

  const activeCount = clients.filter((c) => c.active).length
  const idleCount = Math.max(0, clients.length - activeCount)
  const wifiClients = clients.filter((c) => c.connectionType === 'wifi')
  const wifiActiveCount = wifiClients.filter((c) => c.active).length
  const wifi5Count = wifiClients.filter((c) => (c.band || '').toLowerCase().includes('5')).length
  const wifi24Count = wifiClients.filter((c) => (c.band || '').toLowerCase().includes('2.4')).length
  const lanClients = clients.filter((c) => c.connectionType === 'lan')
  const lanActiveCount = lanClients.filter((c) => c.active).length
  const lanGbeCount = lanClients.filter((c) => (c.linkSpeedMbps ?? 0) >= 1000).length
  const lanFeCount = lanClients.filter(
    (c) => (c.linkSpeedMbps ?? 0) > 0 && (c.linkSpeedMbps ?? 0) < 1000
  ).length
  const staticCount = clients.filter(isClientStatic).length
  const dhcpCount = clients.filter((c) => !isClientStatic(c) && !isClientBlacklisted(c)).length
  const totalWhitelistedCount = staticLeases.length
  const blacklistedCount = blacklistEntries.length
  const blockedCount = clients.filter((c) => c.blocked === true).length
  const untrustedCount = clients.filter((c) => c.trusted === false).length
  const unpinnedOnlineCount = clients.filter(
    (c) => c.active && !isClientStatic(c) && !isClientBlacklisted(c)
  ).length
  const adminMacUpper = dhcpAcl.adminMac ? dhcpAcl.adminMac.toUpperCase() : null
  const isAdminWhitelisted = adminMacUpper
    ? staticLeases.some((l) => l.mac.toUpperCase() === adminMacUpper)
    : false
  const wanIface = pickActiveWan(interfaces)
  const switchPorts: SwitchPortInfo[] =
    snapshot.switchPorts && snapshot.switchPorts.length > 0
      ? snapshot.switchPorts
      : [
          { id: 1, label: 'Port 1', role: 'WAN', connected: wanIface?.status === 'up', speedMbps: wanIface?.status === 'up' ? 1000 : 0 },
          { id: 2, label: 'Port 2', role: 'LAN', connected: false, speedMbps: 0 },
          { id: 3, label: 'Port 3', role: 'LAN', connected: false, speedMbps: 0 },
          { id: 4, label: 'Port 4', role: 'LAN', connected: false, speedMbps: 0 },
        ]
  const clientsByLanPort = new Map<number, DhcpClient[]>()
  for (const c of lanClients) {
    if (c.port) {
      const list = clientsByLanPort.get(c.port) ?? []
      list.push(c)
      clientsByLanPort.set(c.port, list)
    }
  }
  const lanCidr =
    snapshot.interfaces.find((i) => i.id === 'lan')?.ipv4 || snapshot.system.routerIp
  const lanPrefixHint = (snapshot.system.routerIp || '192.168.1.1')
    .split('.')
    .slice(0, 3)
    .join('.')

  const jumpToClientFilter = (filter: ClientFilter) => {
    setNetworkTab('clients')
    setClientFilter(filter)
  }

  const openLimitModal = (client: DhcpClient) => {
    setPolicyError(null)
    setLimitTarget(client)
    setDownMbpsInput(client.limitDownKbps ? String(client.limitDownKbps / 1000) : '')
    setUpMbpsInput(client.limitUpKbps ? String(client.limitUpKbps / 1000) : '')
  }

  const handleSaveLimit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!limitTarget || !onSetClientLimit) return
    const downVal = downMbpsInput.trim() === '' ? 0 : Number(downMbpsInput)
    const upVal = upMbpsInput.trim() === '' ? 0 : Number(upMbpsInput)
    if (
      Number.isNaN(downVal) ||
      Number.isNaN(upVal) ||
      downVal < 0 ||
      upVal < 0 ||
      downVal > 1000 ||
      upVal > 1000
    ) {
      setPolicyError('Please enter valid speeds between 0 and 1000 Mbps.')
      return
    }
    setPolicyBusy(true)
    setPolicyError(null)
    const res = await onSetClientLimit({
      client: limitTarget,
      limitDownKbps: Math.round(downVal * 1000),
      limitUpKbps: Math.round(upVal * 1000),
    })
    setPolicyBusy(false)
    if (res.ok) {
      setLimitTarget(null)
    } else {
      setPolicyError(res.error || 'Failed to apply bandwidth limit.')
    }
  }

  const handleConfirmBlock = async () => {
    if (!blockTarget || !onSetClientBlock) return
    setPolicyBusy(true)
    setPolicyError(null)
    const res = await onSetClientBlock({
      client: blockTarget,
      blocked: true,
      blockMode,
    })
    setPolicyBusy(false)
    if (res.ok) {
      setBlockTarget(null)
    } else {
      setPolicyError(res.error || 'Failed to block client.')
    }
  }

  const handleUnblock = async (client: DhcpClient) => {
    if (!onSetClientBlock) return
    setPolicyBusy(true)
    await onSetClientBlock({ client, blocked: false })
    setPolicyBusy(false)
  }

  const openPinForClient = (client: DhcpClient, fromBlacklist = false) => {
    setLeaseError(null)
    const defaultName =
      client.staticLeaseName ||
      (client.hostname && client.hostname !== client.ip ? client.hostname : '')
    setPinModal({
      mac: client.mac,
      ip: client.staticLeaseIp || client.ip,
      name: defaultName,
      currentIp: client.ip,
      isUpdate: Boolean(client.staticLease) && !fromBlacklist,
      fromBlacklist,
    })
  }

  const handleConfirmPin = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!pinModal || !onBindStaticLease) return
    setLeaseBusy(true)
    setLeaseError(null)
    const res = await onBindStaticLease({
      mac: pinModal.mac,
      ip: pinModal.ip.trim(),
      name: pinModal.name.trim() || undefined,
      currentIp: pinModal.currentIp,
    })
    setLeaseBusy(false)
    if (res.ok) {
      setPinModal(null)
    } else {
      setLeaseError(res.error || 'Failed to save static DHCP lease.')
    }
  }

  const handleConfirmUnpin = async () => {
    if (!unpinModal || !onUnbindStaticLease) return
    setLeaseBusy(true)
    setLeaseError(null)
    const res = await onUnbindStaticLease({
      mac: unpinModal.mac,
      sectionId: unpinModal.sectionId,
      label: unpinModal.label,
    })
    setLeaseBusy(false)
    if (res.ok) {
      setUnpinModal(null)
    } else {
      setLeaseError(res.error || 'Failed to remove static DHCP lease.')
    }
  }

  const handleSwitchAclMode = async (nextMode: DhcpAclMode) => {
    if (!onSetDhcpAclMode || nextMode === aclMode || aclBusy) return
    setAclError(null)
    if (nextMode === 'whitelist') {
      setAutoWhitelistAdmin(true)
      setWhitelistModeModal(true)
      return
    }
    setAclBusy(true)
    const res = await onSetDhcpAclMode({ mode: nextMode })
    setAclBusy(false)
    if (!res.ok) {
      setAclError(res.error || 'Failed to update DHCP access control mode.')
    }
  }

  const handleConfirmWhitelistMode = async () => {
    if (!onSetDhcpAclMode) return
    setAclBusy(true)
    setAclError(null)
    const res = await onSetDhcpAclMode({
      mode: 'whitelist',
      autoWhitelistAdmin,
    })
    setAclBusy(false)
    if (res.ok) {
      setWhitelistModeModal(false)
    } else {
      setAclError(res.error || 'Failed to enable Whitelist mode.')
    }
  }

  const handleConfirmBlacklist = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!blacklistModal || !onAddDhcpBlacklist) return
    setAclBusy(true)
    setAclError(null)
    const res = await onAddDhcpBlacklist({
      mac: blacklistModal.mac,
      name: blacklistModal.name.trim() || undefined,
      note: blacklistModal.note.trim() || undefined,
    })
    setAclBusy(false)
    if (res.ok) {
      setBlacklistModal(null)
    } else {
      setAclError(res.error || 'Failed to blacklist MAC address.')
    }
  }

  const handleQuickRemoveBlacklist = async (mac: string, label?: string) => {
    if (!onRemoveDhcpBlacklist || aclBusy) return
    setAclBusy(true)
    setAclError(null)
    const res = await onRemoveDhcpBlacklist({ mac, label })
    setAclBusy(false)
    if (!res.ok) {
      setAclError(res.error || 'Failed to remove MAC from blacklist.')
    }
  }

  const handleWhitelistAllOnline = async () => {
    if (!onWhitelistAllClients || aclBusy) return
    setAclBusy(true)
    setAclError(null)
    const res = await onWhitelistAllClients({ includeIdle: false })
    setAclBusy(false)
    if (!res.ok) {
      setAclError(res.error || 'Failed to whitelist online devices.')
    }
  }

  const handleConfirmManualAcl = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!manualAclModal) return
    setAclBusy(true)
    setAclError(null)
    if (manualAclModal.tab === 'whitelist') {
      if (!onBindStaticLease) {
        setAclBusy(false)
        return
      }
      const res = await onBindStaticLease({
        mac: manualAclModal.mac.trim(),
        ip: manualAclModal.ip.trim(),
        name: manualAclModal.name.trim() || undefined,
      })
      setAclBusy(false)
      if (res.ok) {
        setManualAclModal(null)
      } else {
        setAclError(res.error || 'Failed to add MAC to Whitelist / Static DHCP.')
      }
    } else {
      if (!onAddDhcpBlacklist) {
        setAclBusy(false)
        return
      }
      const res = await onAddDhcpBlacklist({
        mac: manualAclModal.mac.trim(),
        name: manualAclModal.name.trim() || undefined,
        note: manualAclModal.note.trim() || undefined,
      })
      setAclBusy(false)
      if (res.ok) {
        setManualAclModal(null)
      } else {
        setAclError(res.error || 'Failed to add MAC to DHCP Blacklist.')
      }
    }
  }

  return (
    <div className="space-y-4">
      {/* Connected Devices Overview KPI Strip */}
      <section className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <button
          type="button"
          onClick={() => jumpToClientFilter(clientFilter === 'online' ? 'all' : 'online')}
          className={`glass-panel glass-panel-hover rounded-3xl p-4 text-left transition-all ${
            networkTab === 'clients' && (clientFilter === 'all' || clientFilter === 'online')
              ? 'ring-1 ring-sky-500/30'
              : ''
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
              Connected Devices
            </span>
            <div className="flex h-7 w-7 items-center justify-center rounded-xl bg-emerald-500/12 text-emerald-600 dark:text-emerald-400">
              <Users className="h-3.5 w-3.5" />
            </div>
          </div>
          <div className="mt-2 flex items-baseline gap-1.5 font-mono-tabular">
            <span className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              {activeCount}
            </span>
            <span className="text-xs font-medium text-slate-400">/ {clients.length} total</span>
          </div>
          <div className="mt-1.5 flex items-center gap-2 text-[10.5px]">
            <span className="inline-flex items-center gap-1 font-semibold text-emerald-600 dark:text-emerald-400">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              {activeCount} Online
            </span>
            <span className="text-slate-300 dark:text-slate-600">·</span>
            <span className="text-slate-500 dark:text-slate-400">{idleCount} Idle</span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => jumpToClientFilter(clientFilter === '5G' ? '2.4G' : '5G')}
          className={`glass-panel glass-panel-hover rounded-3xl p-4 text-left transition-all ${
            networkTab === 'clients' && (clientFilter === '5G' || clientFilter === '2.4G')
              ? 'ring-1 ring-sky-500/30'
              : ''
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
              Wireless (WiFi)
            </span>
            <div className="flex h-7 w-7 items-center justify-center rounded-xl bg-sky-500/12 text-sky-600 dark:text-sky-400">
              <Wifi className="h-3.5 w-3.5" />
            </div>
          </div>
          <div className="mt-2 flex items-baseline gap-1.5 font-mono-tabular">
            <span className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              {wifiActiveCount}
            </span>
            <span className="text-xs font-medium text-slate-400">/ {wifiClients.length} WiFi</span>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px] font-semibold">
            <span className="rounded-md bg-sky-500/15 px-1.5 py-0.5 text-sky-700 dark:text-sky-300">
              5G: {wifi5Count}
            </span>
            <span className="rounded-md bg-amber-500/15 px-1.5 py-0.5 text-amber-700 dark:text-amber-300">
              2.4G: {wifi24Count}
            </span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => jumpToClientFilter('lan')}
          className={`glass-panel glass-panel-hover rounded-3xl p-4 text-left transition-all ${
            networkTab === 'clients' && clientFilter === 'lan' ? 'ring-1 ring-emerald-500/30' : ''
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
              Wired (LAN)
            </span>
            <div className="flex h-7 w-7 items-center justify-center rounded-xl bg-emerald-500/12 text-emerald-600 dark:text-emerald-400">
              <Cable className="h-3.5 w-3.5" />
            </div>
          </div>
          <div className="mt-2 flex items-baseline gap-1.5 font-mono-tabular">
            <span className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              {lanActiveCount}
            </span>
            <span className="text-xs font-medium text-slate-400">/ {lanClients.length} LAN</span>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px] font-semibold">
            <span className="rounded-md bg-emerald-500/15 px-1.5 py-0.5 text-emerald-700 dark:text-emerald-300">
              GbE: {lanGbeCount}
            </span>
            <span className="rounded-md bg-violet-500/15 px-1.5 py-0.5 text-violet-700 dark:text-violet-300">
              FE: {lanFeCount}
            </span>
          </div>
        </button>

        <button
          type="button"
          onClick={() =>
            jumpToClientFilter(
              blockedCount > 0
                ? 'blocked'
                : untrustedCount > 0
                ? 'untrusted'
                : blacklistedCount > 0
                ? 'blacklisted'
                : 'static'
            )
          }
          className={`glass-panel glass-panel-hover rounded-3xl p-4 text-left transition-all ${
            networkTab === 'clients' &&
            (clientFilter === 'static' ||
              clientFilter === 'blacklisted' ||
              clientFilter === 'blocked' ||
              clientFilter === 'untrusted')
              ? 'ring-1 ring-indigo-500/30'
              : ''
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
              DHCP &amp; Security
            </span>
            <div className="flex h-7 w-7 items-center justify-center rounded-xl bg-indigo-500/12 text-indigo-600 dark:text-indigo-400">
              <Shield className="h-3.5 w-3.5" />
            </div>
          </div>
          <div className="mt-2 flex items-baseline gap-1.5 font-mono-tabular">
            <span className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              {totalWhitelistedCount}
            </span>
            <span className="text-xs font-medium text-slate-400">bound static</span>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px] font-semibold">
            <span
              className={`rounded-md px-1.5 py-0.5 ${
                aclMode === 'whitelist'
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : aclMode === 'blacklist'
                  ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                  : 'bg-slate-200/80 text-slate-600 dark:bg-white/10 dark:text-slate-300'
              }`}
            >
              {aclMode === 'whitelist'
                ? 'Whitelist'
                : aclMode === 'blacklist'
                ? `Blacklist: ${blacklistedCount}`
                : 'Open DHCP'}
            </span>
            {blockedCount > 0 && (
              <span className="rounded-md bg-rose-500/15 px-1.5 py-0.5 text-rose-700 dark:text-rose-300">
                Blocked: {blockedCount}
              </span>
            )}
            {untrustedCount > 0 && (
              <span className="rounded-md bg-amber-500/15 px-1.5 py-0.5 text-amber-700 dark:text-amber-300">
                New: {untrustedCount}
              </span>
            )}
          </div>
        </button>
      </section>

      {/* Compact Workspace Sub-Navigation Bar (3 Tabs) */}
      <div className="glass-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl px-3.5 py-2.5 sm:px-4">
        <div className="flex flex-wrap items-center gap-1 rounded-xl bg-slate-900/[0.05] p-1 dark:bg-white/[0.06]">
          <button
            type="button"
            onClick={() => setNetworkTab('clients')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
              networkTab === 'clients'
                ? 'bg-white text-slate-900 shadow-xs dark:bg-white/15 dark:text-white'
                : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            <Users className="h-3.5 w-3.5" />
            Clients &amp; DHCP
            <span className="font-mono-tabular rounded-md bg-slate-900/[0.06] px-1.5 py-0.5 text-[10px] dark:bg-white/10">
              {activeCount}/{clients.length}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setNetworkTab('isp')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
              networkTab === 'isp'
                ? 'bg-white text-slate-900 shadow-xs dark:bg-white/15 dark:text-white'
                : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            <Activity className="h-3.5 w-3.5" />
            ISP &amp; WAN Traffic
            {isSpeedRunning ? (
              <span className="h-2 w-2 rounded-full bg-sky-500 animate-pulse-dot" />
            ) : (
              snapshot.ispHealth && (
                <span
                  className={`h-2 w-2 rounded-full ${
                    snapshot.ispHealth.overallStatus === 'healthy'
                      ? 'bg-emerald-500'
                      : snapshot.ispHealth.overallStatus === 'degraded'
                      ? 'bg-amber-500'
                      : 'bg-rose-500'
                  }`}
                />
              )
            )}
          </button>
          <button
            type="button"
            onClick={() => setNetworkTab('interfaces')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
              networkTab === 'interfaces'
                ? 'bg-white text-slate-900 shadow-xs dark:bg-white/15 dark:text-white'
                : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            <Network className="h-3.5 w-3.5" />
            Interfaces
          </button>
        </div>

        {/* Live WAN Quick Glance */}
        <div className="flex flex-wrap items-center gap-3 font-mono-tabular text-[11px] text-slate-500 dark:text-slate-400">
          {wanIface && (
            <>
              <span className="inline-flex items-center gap-1 font-semibold text-sky-600 dark:text-sky-400">
                <ArrowDown className="h-3 w-3" />
                {formatMbps(wanIface.rxMbps)}
              </span>
              <span className="inline-flex items-center gap-1 font-semibold text-indigo-600 dark:text-indigo-400">
                <ArrowUp className="h-3 w-3" />
                {formatMbps(wanIface.txMbps)}
              </span>
            </>
          )}
          {snapshot.ispHealth && (
            <span className="hidden items-center gap-1 sm:inline-flex">
              ISP{' '}
              <strong className="text-slate-700 dark:text-slate-200">
                {snapshot.ispHealth.avgLatencyMs}ms
              </strong>
              · Loss{' '}
              <strong
                className={
                  snapshot.ispHealth.packetLossPercent === 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }
              >
                {snapshot.ispHealth.packetLossPercent}%
              </strong>
            </span>
          )}
        </div>
      </div>

      {/* TAB 2: ISP & WAN Traffic */}
      {networkTab === 'isp' && (
        <div className="space-y-4">
          {snapshot.mwan3?.present && (
            <Mwan3Card
              mwan3={snapshot.mwan3}
              routerUrl={routerUrl ?? settings.routerUrl}
              luciPaths={snapshot.luciPaths}
            />
          )}
          {snapshot.cellular?.present && (
            <CellularCard
              cellular={snapshot.cellular}
              routerUrl={routerUrl ?? settings.routerUrl}
              luciPaths={snapshot.luciPaths}
              onRefresh={onRefresh}
              isRefreshing={isRefreshing}
              onReconnectLte={onReconnectLte}
              reconnecting={reconnectingLte}
            />
          )}
          {(snapshot.gps?.present || snapshot.ntp?.present) && (
            <GpsNtpCard gps={snapshot.gps} ntp={snapshot.ntp} />
          )}
          {/* ISP Health Monitor (Multi-Target Latency, Jitter, Loss & WAN Events) */}
          {snapshot.ispHealth && (
            <section className="glass-panel rounded-3xl p-5 sm:p-6">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-sky-500/12 text-sky-600 dark:text-sky-400">
                    <Globe className="h-5 w-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                        ISP Health Monitor
                      </h3>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold capitalize ${
                          snapshot.ispHealth.overallStatus === 'healthy'
                            ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                            : snapshot.ispHealth.overallStatus === 'degraded'
                            ? 'bg-amber-500/12 text-amber-700 dark:text-amber-300'
                            : 'bg-rose-500/12 text-rose-700 dark:text-rose-300'
                        }`}
                      >
                        {snapshot.ispHealth.overallStatus}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {snapshot.isp.provider} · 24/7 cron &amp; live multi-target probe · Checked{' '}
                      <span className="font-mono-tabular">{snapshot.ispHealth.checkedAt}</span>
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 font-mono-tabular text-xs">
                  <span className="rounded-xl bg-slate-900/[0.04] px-2.5 py-1 text-slate-700 dark:bg-white/[0.06] dark:text-slate-200">
                    Avg <strong>{snapshot.ispHealth.avgLatencyMs} ms</strong>
                  </span>
                  <span className="rounded-xl bg-slate-900/[0.04] px-2.5 py-1 text-slate-700 dark:bg-white/[0.06] dark:text-slate-200">
                    Jitter <strong>{snapshot.ispHealth.avgJitterMs} ms</strong>
                  </span>
                  <span
                    className={`rounded-xl px-2.5 py-1 font-semibold ${
                      snapshot.ispHealth.packetLossPercent === 0
                        ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                        : 'bg-rose-500/12 text-rose-700 dark:text-rose-300'
                    }`}
                  >
                    Loss {snapshot.ispHealth.packetLossPercent}%
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                {(snapshot.ispHealth.targets ?? []).map((t) => (
                  <div key={t.id} className="glass-inset rounded-2xl p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                          {t.label}
                        </div>
                        <div className="font-mono-tabular text-[11px] text-slate-400">{t.host}</div>
                      </div>
                      <span
                        className={`h-2.5 w-2.5 rounded-full ${
                          t.status === 'healthy'
                            ? 'bg-emerald-500'
                            : t.status === 'degraded'
                            ? 'bg-amber-500'
                            : 'bg-rose-500'
                        }`}
                      />
                    </div>
                    <div className="mt-3 grid grid-cols-3 divide-x divide-slate-200/70 border-t border-slate-200/70 pt-2 text-center font-mono-tabular dark:divide-white/10 dark:border-white/10">
                      <div>
                        <div className="text-[10px] text-slate-400">Avg</div>
                        <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                          {t.status === 'down' ? '—' : `${t.avgMs}ms`}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-400">Jitter</div>
                        <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                          {t.status === 'down' ? '—' : `${t.jitterMs}ms`}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-400">Loss</div>
                        <div
                          className={`text-xs font-semibold ${
                            t.lossPercent === 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {t.lossPercent}%
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-12">
                {/* Latency Trend */}
                <div className="glass-inset rounded-2xl p-3.5 lg:col-span-6">
                  <div className="mb-2 flex items-center justify-between text-xs">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200">
                      <Activity className="h-3.5 w-3.5 text-sky-500" />
                      ISP Latency Trend
                    </span>
                    <span className="font-mono-tabular text-[11px] text-slate-400">
                      {(snapshot.ispHealth.history ?? []).length} samples
                    </span>
                  </div>
                  <Sparkline
                    values={(snapshot.ispHealth.history ?? []).map((p) => p.avgMs)}
                    color={snapshot.ispHealth.overallStatus === 'healthy' ? '#0ea5e9' : '#f59e0b'}
                    height={52}
                  />
                </div>

                {/* WAN Outage / Reconnect Log */}
                <div className="glass-inset rounded-2xl p-3.5 lg:col-span-6">
                  <div className="mb-2 flex items-center justify-between text-xs">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200">
                      <Clock className="h-3.5 w-3.5 text-indigo-500" />
                      WAN Link Event History
                    </span>
                    <span className="font-mono-tabular text-[11px] text-slate-400">
                      {(snapshot.ispHealth.wanEvents ?? []).length} events
                    </span>
                  </div>
                  <div className="max-h-[82px] space-y-1.5 overflow-y-auto pr-1 text-[11px]">
                    {(snapshot.ispHealth.wanEvents ?? []).length === 0 ? (
                      <p className="text-slate-400">No WAN interruptions recorded.</p>
                    ) : (
                      (snapshot.ispHealth.wanEvents ?? []).slice(0, 6).map((ev, idx) => (
                        <div key={`${ev.time}-${idx}`} className="flex items-center justify-between gap-2">
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span
                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                ev.event === 'up'
                                  ? 'bg-emerald-500'
                                  : ev.event === 'down'
                                  ? 'bg-rose-500'
                                  : 'bg-sky-500'
                              }`}
                            />
                            <span className="truncate text-slate-700 dark:text-slate-200">{ev.detail}</span>
                          </span>
                          <span className="font-mono-tabular shrink-0 text-[10px] text-slate-400">
                            {ev.time}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* Live Aggregate WAN Chart */}
          <section className="glass-panel rounded-3xl p-5 sm:p-6">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                  Real-Time WAN Traffic
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Router Up{' '}
                  <span className="font-mono-tabular font-medium text-slate-700 dark:text-slate-200">
                    {formatShortUptime(snapshot.system.uptimeSeconds)}
                  </span>
                  {wanIface && (
                    <>
                      {' '}· WAN Up{' '}
                      <span className="font-mono-tabular font-medium text-slate-700 dark:text-slate-200">
                        {formatShortUptime(wanIface.uptimeSeconds)}
                      </span>
                    </>
                  )}
                </p>
              </div>
              <div className="flex items-center gap-4 text-xs">
                <span className="flex items-center gap-1.5 font-medium text-sky-600 dark:text-sky-400">
                  <span className="h-2.5 w-2.5 rounded-full bg-sky-500" />
                  Download (Rx)
                </span>
                <span className="flex items-center gap-1.5 font-medium text-indigo-600 dark:text-indigo-400">
                  <span className="h-2.5 w-2.5 rounded-full bg-indigo-500" />
                  Upload (Tx)
                </span>
              </div>
            </div>
            <DualThroughputChart
              rxValues={history.map((h) => h.rxMbps)}
              txValues={history.map((h) => h.txMbps)}
              height={165}
            />
          </section>

          {/* On-Demand WAN Speedtest (Native Multi-Stream Router Measurement) */}
          <section className="glass-panel rounded-3xl p-5 sm:p-6">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-indigo-500/12 text-indigo-600 dark:text-indigo-400">
                  <Gauge className="h-5 w-5" />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                      On-Demand WAN Speedtest
                    </h3>
                    {isSpeedRunning && (
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-sky-500/12 px-2.5 py-0.5 text-[10.5px] font-semibold text-sky-700 dark:text-sky-300">
                        <span className="h-1.5 w-1.5 rounded-full bg-sky-500 animate-pulse-dot" />
                        {phaseLabel} ({speedtest.elapsedSec}s)
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Multi-stream test directly on router ({speedtest.server}
                    {speedtest.streams ? ` · ${speedtest.streams} streams` : ''})
                    {displayTestedAt && !isSpeedRunning ? (
                      <>
                        {' '}· Last run{' '}
                        <span className="font-mono-tabular text-slate-600 dark:text-slate-300">
                          {displayTestedAt}
                        </span>
                      </>
                    ) : null}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-0.5 rounded-xl bg-slate-900/[0.05] p-1 text-[11px] dark:bg-white/[0.06]">
                  <button
                    type="button"
                    disabled={isSpeedRunning}
                    onClick={() => setSpeedProtocol('http')}
                    title="Plain HTTP avoids IPQ5018 TLS CPU bottleneck on high-speed fiber (recommended)"
                    className={`rounded-lg px-2.5 py-1 font-semibold transition-colors disabled:opacity-50 ${
                      speedProtocol === 'http'
                        ? 'bg-white text-slate-900 shadow-xs dark:bg-white/15 dark:text-white'
                        : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
                    }`}
                  >
                    HTTP Fast
                  </button>
                  <button
                    type="button"
                    disabled={isSpeedRunning}
                    onClick={() => setSpeedProtocol('https')}
                    className={`rounded-lg px-2.5 py-1 font-semibold transition-colors disabled:opacity-50 ${
                      speedProtocol === 'https'
                        ? 'bg-white text-slate-900 shadow-xs dark:bg-white/15 dark:text-white'
                        : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
                    }`}
                  >
                    HTTPS
                  </button>
                </div>

                {isSpeedRunning ? (
                  <button
                    type="button"
                    disabled={speedActionBusy}
                    onClick={() => void handleCancelSpeedtest()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:bg-rose-500 disabled:opacity-60"
                  >
                    <Square className="h-3.5 w-3.5" />
                    Cancel
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={speedActionBusy}
                    onClick={() => void handleRunSpeedtest()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:bg-indigo-500 disabled:opacity-60"
                  >
                    <Play className="h-3.5 w-3.5" />
                    Run Speedtest
                  </button>
                )}
              </div>
            </div>

            {/* 3-step live phase indicator */}
            {isSpeedRunning && (
              <div className="mb-4 grid grid-cols-3 gap-2 text-[11px]">
                {(
                  [
                    { id: 'ping', label: '1. Ping & Jitter' },
                    { id: 'download', label: '2. Download' },
                    { id: 'upload', label: '3. Upload' },
                  ] as const
                ).map((step, idx) => {
                  const phaseIdx =
                    speedtest.phase === 'ping' ? 0 : speedtest.phase === 'download' ? 1 : 2
                  const done = idx < phaseIdx
                  const active = idx === phaseIdx
                  return (
                    <div
                      key={step.id}
                      className={`rounded-xl border px-3 py-2 font-semibold transition-colors ${
                        active
                          ? 'border-sky-400/50 bg-sky-500/12 text-sky-700 dark:text-sky-300'
                          : done
                            ? 'border-emerald-400/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                            : 'border-slate-200/70 bg-slate-900/[0.02] text-slate-400 dark:border-white/10 dark:bg-white/[0.03]'
                      }`}
                    >
                      {step.label}
                    </div>
                  )
                })}
              </div>
            )}

            {speedErrorMsg && (
              <div className="mb-4 flex items-center gap-2 rounded-2xl bg-rose-500/12 px-3.5 py-2.5 text-xs font-medium text-rose-700 dark:text-rose-300">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{speedErrorMsg}</span>
              </div>
            )}

            {/* Speedometer Gauge + Animated Metric Tiles */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              <div className="lg:col-span-5">
                <SpeedtestGauge
                  downloadMbps={displayDown}
                  uploadMbps={displayUp}
                  pingMs={displayPing}
                  phase={speedtest.phase}
                  isRunning={isSpeedRunning}
                  elapsedSec={speedtest.elapsedSec}
                  protocol={speedtest.protocol || latestRun?.protocol}
                  streams={speedtest.streams || latestRun?.streams}
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:col-span-7 lg:grid-cols-1">
                <div
                  className={`glass-inset flex items-center justify-between rounded-2xl px-4 py-3.5 transition-all ${
                    isSpeedRunning && speedtest.phase === 'download'
                      ? 'ring-1 ring-sky-400/50'
                      : ''
                  }`}
                >
                  <div>
                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      <ArrowDown className="h-3.5 w-3.5 text-sky-500" />
                      <span>Download</span>
                    </div>
                    <div className="font-mono-tabular mt-1 flex items-baseline gap-1.5">
                      <AnimatedNumber
                        value={displayDown}
                        decimals={2}
                        className="text-2xl font-bold text-slate-900 dark:text-white"
                      />
                      <span className="text-xs font-medium text-slate-400">Mbps</span>
                    </div>
                  </div>
                  <div className="hidden h-9 w-9 items-center justify-center rounded-xl bg-sky-500/12 text-sky-600 sm:flex dark:text-sky-400">
                    <ArrowDown className="h-4 w-4" />
                  </div>
                </div>

                <div
                  className={`glass-inset flex items-center justify-between rounded-2xl px-4 py-3.5 transition-all ${
                    isSpeedRunning && speedtest.phase === 'upload'
                      ? 'ring-1 ring-violet-400/50'
                      : ''
                  }`}
                >
                  <div>
                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      <ArrowUp className="h-3.5 w-3.5 text-indigo-500" />
                      <span>Upload</span>
                    </div>
                    <div className="font-mono-tabular mt-1 flex items-baseline gap-1.5">
                      <AnimatedNumber
                        value={displayUp}
                        decimals={2}
                        className="text-2xl font-bold text-slate-900 dark:text-white"
                      />
                      <span className="text-xs font-medium text-slate-400">Mbps</span>
                    </div>
                  </div>
                  <div className="hidden h-9 w-9 items-center justify-center rounded-xl bg-indigo-500/12 text-indigo-600 sm:flex dark:text-indigo-400">
                    <ArrowUp className="h-4 w-4" />
                  </div>
                </div>

                <div
                  className={`glass-inset flex items-center justify-between rounded-2xl px-4 py-3.5 transition-all ${
                    isSpeedRunning && speedtest.phase === 'ping'
                      ? 'ring-1 ring-emerald-400/50'
                      : ''
                  }`}
                >
                  <div>
                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      <Activity className="h-3.5 w-3.5 text-emerald-500" />
                      <span>Ping / Jitter</span>
                    </div>
                    <div className="font-mono-tabular mt-1 flex items-baseline gap-2">
                      <AnimatedNumber
                        value={displayPing}
                        decimals={1}
                        className="text-2xl font-bold text-slate-900 dark:text-white"
                      />
                      <span className="text-xs font-medium text-slate-400">ms</span>
                      {displayPing > 0 && (
                        <span className="text-[11px] text-slate-400">
                          ±{' '}
                          <AnimatedNumber value={displayJitter} decimals={1} placeholder="0.0" />{' '}
                          ms
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="hidden h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/12 text-emerald-600 sm:flex dark:text-emerald-400">
                    <Activity className="h-4 w-4" />
                  </div>
                </div>
              </div>
            </div>

            {/* Recent Speedtest History + Sparkline */}
            {speedtest.history.length > 0 && (
              <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-12">
                <div className="glass-inset rounded-2xl p-3.5 lg:col-span-5">
                  <div className="mb-2 flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-700 dark:text-slate-200">
                      Download Trend
                    </span>
                    <span className="font-mono-tabular text-[11px] text-slate-400">
                      {speedtest.history.length} runs
                    </span>
                  </div>
                  <Sparkline
                    values={[...speedtest.history].reverse().map((r) => r.downloadMbps)}
                    color="#6366f1"
                    height={52}
                  />
                </div>

                <div className="glass-inset rounded-2xl p-3.5 lg:col-span-7">
                  <div className="mb-2 flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-700 dark:text-slate-200">
                      Recent Speedtest Runs
                    </span>
                    <span className="text-[10.5px] text-slate-400">Saved on router</span>
                  </div>
                  <div className="max-h-[92px] space-y-1.5 overflow-y-auto pr-1 text-[11px]">
                    {speedtest.history.slice(0, 6).map((run, idx) => (
                      <div
                        key={`${run.testedAt}-${idx}`}
                        className="flex flex-wrap items-center justify-between gap-2"
                      >
                        <span className="font-mono-tabular text-slate-500 dark:text-slate-400">
                          {run.testedAt}
                        </span>
                        <div className="font-mono-tabular flex items-center gap-3">
                          <span className="font-semibold text-sky-600 dark:text-sky-400">
                            ↓ {run.downloadMbps.toFixed(1)} Mbps
                          </span>
                          <span className="font-semibold text-indigo-600 dark:text-indigo-400">
                            ↑ {run.uploadMbps.toFixed(1)} Mbps
                          </span>
                          <span className="text-slate-500 dark:text-slate-300">
                            {run.pingMs.toFixed(1)} ms
                          </span>
                          {run.protocol && (
                            <span className="rounded bg-slate-900/[0.06] px-1.5 py-0.5 text-[9.5px] uppercase text-slate-500 dark:bg-white/10 dark:text-slate-300">
                              {run.protocol}
                              {run.streams ? ` ×${run.streams}` : ''}
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            <p className="mt-3 text-[11px] text-slate-400">
              Uses 4 parallel streams directly on the router (use <strong>HTTP Fast</strong> on 300–500 Mbps+ fiber to avoid IPQ5018 TLS CPU limits; forwarded client speed via hardware offload can still exceed router-local curl speed).
            </p>
          </section>
        </div>
      )}

      {/* TAB 3: Interfaces & Switch Port Mapping (LuCI Interface Overview style) */}
      {networkTab === 'interfaces' && (
        <div className="space-y-4">
          {snapshot.mwan3?.present && (
            <Mwan3Card
              mwan3={snapshot.mwan3}
              routerUrl={routerUrl ?? settings.routerUrl}
              luciPaths={snapshot.luciPaths}
            />
          )}
          {snapshot.cellular?.present && (
            <CellularCard
              cellular={snapshot.cellular}
              routerUrl={routerUrl ?? settings.routerUrl}
              luciPaths={snapshot.luciPaths}
              onRefresh={onRefresh}
              isRefreshing={isRefreshing}
              onReconnectLte={onReconnectLte}
              reconnecting={reconnectingLte}
            />
          )}
          {(snapshot.gps?.present || snapshot.ntp?.present) && (
            <GpsNtpCard gps={snapshot.gps} ntp={snapshot.ntp} />
          )}
          {/* Physical Switch Port Mapping Card */}
          <section className="glass-panel rounded-3xl p-5 sm:p-6">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-emerald-500/12 text-emerald-600 dark:text-emerald-400">
                  <Cable className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                    Physical Switch Port Mapping
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Live RJ45 link speed, duplex &amp; mapped LAN/WAN devices on {snapshot.system.model}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 text-[11px] font-semibold">
                <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300">
                  <span className="flex h-5 w-5 items-center justify-center rounded-md border border-emerald-400/60 bg-emerald-500/10">
                    <Rj45PortIcon connected={true} speedMbps={1000} size="sm" />
                  </span>
                  1000M GbE
                </span>
                <span className="inline-flex items-center gap-1.5 text-violet-700 dark:text-violet-300">
                  <span className="flex h-5 w-5 items-center justify-center rounded-md border border-violet-400/60 bg-violet-500/10">
                    <Rj45PortIcon connected={true} speedMbps={100} size="sm" />
                  </span>
                  100M FE
                </span>
                <span className="inline-flex items-center gap-1.5 text-slate-500 dark:text-slate-400">
                  <span className="flex h-5 w-5 items-center justify-center rounded-md border border-slate-300/80 bg-slate-200/40 dark:border-white/15 dark:bg-white/[0.04]">
                    <Rj45PortIcon connected={false} size="sm" />
                  </span>
                  No Link
                </span>
                <span className="inline-flex items-center gap-1.5 text-rose-600 dark:text-rose-400">
                  <span className="flex h-5 w-5 items-center justify-center rounded-md border border-rose-400/60 bg-rose-500/10">
                    <Rj45PortIcon connected={false} disabled={true} size="sm" />
                  </span>
                  Port OFF
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {switchPorts.map((port) => {
                const isWan = port.role.toUpperCase() === 'WAN'
                const isEnabled = port.enabled !== false
                const isGbe = isEnabled && port.connected && port.speedMbps >= 1000
                const isFe = isEnabled && port.connected && port.speedMbps > 0 && port.speedMbps < 1000
                const mappedClients = !isWan ? clientsByLanPort.get(port.id) ?? [] : []
                const activeMapped = mappedClients.filter((c) => c.active)
                const isAdminPort = mappedClients.some((c) => Boolean(c.isCurrentAdmin))
                const isPortBusy = powerBusyKey === `port:${port.id}`

                return (
                  <div
                    key={port.id}
                    className={`glass-inset flex flex-col justify-between rounded-2xl p-4 transition-colors ${
                      !isEnabled
                        ? 'opacity-80 ring-1 ring-rose-500/25'
                        : isGbe
                        ? 'ring-1 ring-emerald-500/25'
                        : isFe
                        ? 'ring-1 ring-violet-500/25'
                        : ''
                    }`}
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2.5">
                          <div
                            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border transition-colors ${
                              !isEnabled
                                ? 'border-rose-400/50 bg-rose-500/10'
                                : isGbe
                                ? 'border-emerald-400/60 bg-emerald-500/12 shadow-xs shadow-emerald-500/10'
                                : isFe
                                ? 'border-violet-400/60 bg-violet-500/12 shadow-xs shadow-violet-500/10'
                                : port.connected
                                ? 'border-sky-400/60 bg-sky-500/12'
                                : 'border-slate-300/70 bg-slate-200/40 dark:border-white/10 dark:bg-white/[0.04]'
                            }`}
                          >
                            <Rj45PortIcon
                              connected={isEnabled && port.connected}
                              disabled={!isEnabled}
                              speedMbps={port.speedMbps}
                              size="md"
                            />
                          </div>
                          <div>
                            <div className="text-xs font-semibold text-slate-900 dark:text-white">
                              {port.label}
                            </div>
                            <div className="mt-0.5 flex items-center gap-1.5">
                              <span
                                className={`inline-block rounded px-1.5 py-[1px] text-[9.5px] font-bold uppercase ${
                                  isEnabled && port.connected
                                    ? 'bg-sky-500/15 text-sky-600 dark:text-sky-400'
                                    : 'bg-slate-200/70 text-slate-500 dark:bg-white/[0.08] dark:text-slate-400'
                                }`}
                              >
                                {port.role}
                              </span>
                              <span
                                className={`font-mono-tabular text-[10px] font-semibold ${
                                  !isEnabled
                                    ? 'text-rose-600 dark:text-rose-400'
                                    : isGbe
                                    ? 'text-emerald-700 dark:text-emerald-300'
                                    : isFe
                                    ? 'text-violet-700 dark:text-violet-300'
                                    : 'text-slate-400'
                                }`}
                              >
                                {!isEnabled
                                  ? 'Disabled'
                                  : port.connected
                                  ? `${port.speedMbps}M${isGbe ? ' GbE' : ' FE'}`
                                  : 'Down'}
                              </span>
                            </div>
                          </div>
                        </div>

                        {onToggleSwitchPort && (
                          <button
                            type="button"
                            disabled={isPortBusy || isAdminPort}
                            onClick={() => requestPortToggle(port, isAdminPort, activeMapped.length)}
                            title={
                              isAdminPort
                                ? 'Protected: your current admin device is plugged into this port'
                                : isEnabled
                                ? `Turn OFF ${port.label}`
                                : `Turn ON ${port.label}`
                            }
                            aria-label={isEnabled ? `Turn off ${port.label}` : `Turn on ${port.label}`}
                            className={`inline-flex items-center gap-1 rounded-xl border px-2 py-1 text-[10px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                              isEnabled
                                ? 'border-emerald-500/30 bg-emerald-500/12 text-emerald-700 hover:bg-rose-500/12 hover:border-rose-500/30 hover:text-rose-700 dark:text-emerald-300 dark:hover:text-rose-300'
                                : 'border-rose-500/30 bg-rose-500/12 text-rose-700 hover:bg-emerald-500/12 hover:border-emerald-500/30 hover:text-emerald-700 dark:text-rose-300 dark:hover:text-emerald-300'
                            }`}
                          >
                            <Power className="h-3 w-3" />
                            {isPortBusy ? '...' : isEnabled ? 'ON' : 'OFF'}
                          </button>
                        )}
                      </div>

                      <div className="mt-2.5 flex items-center justify-between text-[10.5px] text-slate-400">
                        <span>
                          {!isEnabled
                            ? 'Admin powered off'
                            : port.connected
                            ? 'Link Active'
                            : 'Cable unplugged'}
                        </span>
                        {isEnabled && port.connected && port.duplex && (
                          <span className="capitalize">{port.duplex} duplex</span>
                        )}
                      </div>
                    </div>

                    {/* Mapped Interface / Connected Clients */}
                    <div className="mt-3 border-t border-slate-200/70 pt-2.5 text-[11px] dark:border-white/10">
                      {isWan ? (
                        wanIface ? (
                          <div className="space-y-0.5">
                            <div className="flex items-center justify-between">
                              <span className="font-semibold text-slate-700 dark:text-slate-200">
                                {wanIface.device}
                              </span>
                              <span className="text-[10px] uppercase text-slate-400">
                                {wanIface.protocol}
                              </span>
                            </div>
                            <div className="font-mono-tabular text-[10.5px] text-sky-700 dark:text-sky-300">
                              {wanIface.ipv4}
                            </div>
                          </div>
                        ) : (
                          <span className="text-slate-400">WAN uplink port</span>
                        )
                      ) : mappedClients.length > 0 ? (
                        <div className="space-y-1">
                          <div className="flex items-center justify-between text-[10px] font-semibold text-slate-400">
                            <span>Connected on Port {port.id}</span>
                            <span className="font-mono-tabular">
                              {activeMapped.length}/{mappedClients.length}
                            </span>
                          </div>
                          {mappedClients.slice(0, 3).map((c) => (
                            <button
                              key={c.mac}
                              type="button"
                              onClick={() => jumpToClientFilter('lan')}
                              className="flex w-full items-center justify-between gap-2 rounded-lg px-1.5 py-0.5 text-left hover:bg-slate-900/[0.04] dark:hover:bg-white/[0.06]"
                            >
                              <span className="flex min-w-0 items-center gap-1.5">
                                <span
                                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                    c.active ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-slate-600'
                                  }`}
                                />
                                <span className="truncate font-medium text-slate-700 dark:text-slate-200">
                                  {getClientDisplayName(c)}
                                </span>
                              </span>
                              <span className="font-mono-tabular shrink-0 text-[10px] text-slate-400">
                                {c.ip}
                              </span>
                            </button>
                          ))}
                          {mappedClients.length > 3 && (
                            <button
                              type="button"
                              onClick={() => jumpToClientFilter('lan')}
                              className="px-1.5 text-[10px] font-semibold text-sky-600 hover:underline dark:text-sky-400"
                            >
                              +{mappedClients.length - 3} more devices
                            </button>
                          )}
                        </div>
                      ) : (
                        <span className="text-[10.5px] text-slate-400">
                          {port.connected ? 'Bridge / switch uplink active' : 'No device connected'}
                        </span>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </section>

          {/* Network Interfaces Overview (LuCI /admin/network/network detail cards: WAN left, LAN right) */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {[...filteredInterfaces]
              .sort((a, b) => {
                const rank = (id: string) => {
                  const low = id.toLowerCase()
                  if (low === 'wan') return 0
                  if (low === 'lan') return 1
                  if (low.startsWith('wan')) return 2
                  return 3
                }
                const diff = rank(a.id) - rank(b.id)
                return diff !== 0 ? diff : a.name.localeCompare(b.name)
              })
              .map((iface) => {
              const isLan = iface.id.toLowerCase() === 'lan'
              const isWanType = iface.id.toLowerCase().startsWith('wan')
              const members = iface.bridgeMembers ?? []
              const wiredMembers = members.filter(
                (m) => !m.startsWith('ath') && !m.startsWith('wlan') && !m.startsWith('ra')
              )
              const wifiMembers = members.filter(
                (m) => m.startsWith('ath') || m.startsWith('wlan') || m.startsWith('ra')
              )

              return (
                <div
                  key={iface.id}
                  className="glass-panel glass-panel-hover overflow-hidden rounded-3xl"
                >
                  {/* Color-coded top bar (matches OpenWrt LuCI LAN green / WAN coral-rose) */}
                  <div
                    className={`h-1.5 w-full ${
                      isLan
                        ? 'bg-gradient-to-r from-emerald-400 to-teal-500'
                        : isWanType
                        ? 'bg-gradient-to-r from-rose-400 to-orange-400'
                        : 'bg-gradient-to-r from-sky-400 to-indigo-500'
                    }`}
                  />
                  <div className="p-5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <div
                          className={`flex h-10 w-10 items-center justify-center rounded-2xl ${
                            isLan
                              ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                              : isWanType
                              ? 'bg-rose-500/12 text-rose-600 dark:text-rose-400'
                              : 'bg-sky-500/12 text-sky-600 dark:text-sky-400'
                          }`}
                        >
                          {iface.id === 'wwan' ||
                          iface.id === 'wan4' ||
                          /modem|qmi|mbim|lte/i.test(iface.protocol) ? (
                            <Radio className="h-5 w-5" />
                          ) : isLan ? (
                            <Wifi className="h-5 w-5" />
                          ) : (
                            <Network className="h-5 w-5" />
                          )}
                        </div>
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <h4 className="text-sm font-bold text-slate-900 dark:text-white">
                              {isWanType || iface.id.toLowerCase() === 'wwan'
                                ? formatWanLabel(iface)
                                : iface.name}
                            </h4>
                            <span className="font-mono-tabular rounded-md bg-slate-900/[0.05] px-2 py-0.5 text-[10.5px] font-medium text-slate-600 dark:bg-white/10 dark:text-slate-300">
                              {iface.device}
                            </span>
                            {snapshot.cellular?.present &&
                              (iface.id === snapshot.cellular.interfaceName ||
                                /modem|qmi|mbim/i.test(iface.protocol)) && (
                                <span className="font-mono-tabular rounded-md bg-cyan-500/12 px-1.5 py-0.5 text-[10px] font-semibold text-cyan-700 dark:text-cyan-300">
                                  {snapshot.cellular.model} · {snapshot.cellular.accessTech}{' '}
                                  {snapshot.cellular.signalQuality}%
                                  {snapshot.cellular.rsrp !== null
                                    ? ` · ${snapshot.cellular.rsrp} dBm`
                                    : ''}
                                </span>
                              )}
                          </div>
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            Protocol: <strong className="font-medium uppercase">{iface.protocol}</strong> · Up{' '}
                            <span className="font-mono-tabular font-medium">
                              {formatShortUptime(iface.uptimeSeconds)}
                            </span>
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                            iface.status === 'up'
                              ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                              : 'bg-rose-500/12 text-rose-700 dark:text-rose-300'
                          }`}
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              iface.status === 'up' ? 'bg-emerald-500' : 'bg-rose-500'
                            }`}
                          />
                          {iface.status.toUpperCase()}
                        </span>

                        {onToggleInterface && (
                          <button
                            type="button"
                            disabled={isLan || powerBusyKey === `interface:${iface.id}`}
                            onClick={() =>
                              requestInterfaceToggle(iface.id, iface.name, iface.status === 'up')
                            }
                            title={
                              isLan
                                ? 'Protected: LAN management interface cannot be turned off'
                                : iface.status === 'up'
                                ? `Turn OFF ${iface.name} (ifdown ${iface.id})`
                                : `Turn ON ${iface.name} (ifup ${iface.id})`
                            }
                            className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1 text-[10.5px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                              iface.status === 'up'
                                ? 'border-slate-200/90 bg-white/85 text-slate-600 hover:border-rose-400/50 hover:bg-rose-500/10 hover:text-rose-700 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-300 dark:hover:text-rose-300'
                                : 'border-emerald-500/30 bg-emerald-500/12 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300'
                            }`}
                          >
                            <Power className="h-3 w-3" />
                            {powerBusyKey === `interface:${iface.id}`
                              ? '...'
                              : isLan
                              ? 'Protected'
                              : iface.status === 'up'
                              ? 'Turn OFF'
                              : 'Turn ON'}
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="mt-4 grid grid-cols-2 gap-3 text-xs">
                      <div className="glass-inset rounded-2xl p-3">
                        <div className="text-[10.5px] text-slate-400">IPv4 / Gateway</div>
                        <div className="font-mono-tabular mt-0.5 font-semibold text-slate-800 dark:text-slate-100">
                          {iface.ipv4}
                        </div>
                        {iface.gateway && (
                          <div className="font-mono-tabular mt-0.5 text-[10.5px] text-slate-400">
                            GW {iface.gateway}
                          </div>
                        )}
                        {iface.mac && (
                          <div className="font-mono-tabular mt-1 text-[10px] text-slate-400">
                            MAC {iface.mac}
                          </div>
                        )}
                      </div>

                      <div className="glass-inset rounded-2xl p-3">
                        <div className="text-[10.5px] text-slate-400">Live Throughput &amp; Totals</div>
                        <div className="mt-0.5 flex items-center gap-3 font-mono-tabular font-semibold">
                          <span className="flex items-center gap-0.5 text-sky-600 dark:text-sky-400">
                            <ArrowDown className="h-3 w-3" />
                            {formatMbps(iface.rxMbps)}
                          </span>
                          <span className="flex items-center gap-0.5 text-indigo-600 dark:text-indigo-400">
                            <ArrowUp className="h-3 w-3" />
                            {formatMbps(iface.txMbps)}
                          </span>
                        </div>
                        <div className="font-mono-tabular mt-1 space-y-0.5 text-[10.5px] text-slate-500 dark:text-slate-400">
                          <div>
                            RX: <strong className="text-slate-700 dark:text-slate-200">{iface.rxTotalGb} GB</strong>
                            {iface.rxPackets ? (
                              <span className="text-slate-400"> ({formatPackets(iface.rxPackets)})</span>
                            ) : null}
                          </div>
                          <div>
                            TX: <strong className="text-slate-700 dark:text-slate-200">{iface.txTotalGb} GB</strong>
                            {iface.txPackets ? (
                              <span className="text-slate-400"> ({formatPackets(iface.txPackets)})</span>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Live WAN Throughput Mini-Chart (matches Overview card & balances LAN card height) */}
                    {iface.id.toLowerCase() === 'wan' && (
                      <div className="mt-3 border-t border-slate-200/70 pt-3 dark:border-white/10">
                        <div className="mb-1.5 flex items-center justify-between text-[10.5px]">
                          <span className="font-semibold text-slate-500 dark:text-slate-400">
                            Live WAN Throughput
                          </span>
                          <div className="flex items-center gap-3 text-[10px]">
                            <span className="flex items-center gap-1 font-medium text-sky-600 dark:text-sky-400">
                              <span className="h-2 w-2 rounded-full bg-sky-500" />
                              Download (Rx)
                            </span>
                            <span className="flex items-center gap-1 font-medium text-indigo-600 dark:text-indigo-400">
                              <span className="h-2 w-2 rounded-full bg-indigo-500" />
                              Upload (Tx)
                            </span>
                          </div>
                        </div>
                        <DualThroughputChart
                          rxValues={history.map((h) => h.rxMbps)}
                          txValues={history.map((h) => h.txMbps)}
                          height={52}
                        />
                      </div>
                    )}

                    {/* Bridge / Physical Port Members (like LuCI br-lan port icons) */}
                    {members.length > 0 && (
                      <div className="mt-3 border-t border-slate-200/70 pt-3 dark:border-white/10">
                        <div className="mb-2 flex items-center justify-between text-[10.5px]">
                          <span className="font-semibold text-slate-500 dark:text-slate-400">
                            Bridged Members ({members.length})
                          </span>
                          <span className="font-mono-tabular text-[10px] text-slate-400">
                            {wiredMembers.length} wired · {wifiMembers.length} wireless
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {wiredMembers.map((devName) => (
                            <span
                              key={devName}
                              className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/12 px-2 py-0.5 font-mono-tabular text-[10px] font-semibold text-emerald-700 dark:text-emerald-300"
                            >
                              <Cable className="h-2.5 w-2.5" />
                              {devName}
                            </span>
                          ))}
                          {wifiMembers.map((devName) => (
                            <span
                              key={devName}
                              className="inline-flex items-center gap-1 rounded-lg bg-sky-500/12 px-2 py-0.5 font-mono-tabular text-[10px] font-semibold text-sky-700 dark:text-sky-300"
                            >
                              <Wifi className="h-2.5 w-2.5" />
                              {devName}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* TAB 1: DHCP Leases & Active Clients Table (default front-and-center) */}
      {networkTab === 'clients' && (
      <section className="glass-panel rounded-3xl p-5 sm:p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Connected Clients
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {activeCount} active / {clients.length} total devices
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {untrustedCount > 0 && onTrustAllDevices && (
              <button
                type="button"
                disabled={trustingAll}
                onClick={async () => {
                  setTrustingAll(true)
                  await onTrustAllDevices()
                  setTrustingAll(false)
                }}
                className="inline-flex items-center gap-1 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-300"
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                {trustingAll ? 'Trusting...' : `Trust All (${untrustedCount})`}
              </button>
            )}

            <div className="flex flex-wrap items-center gap-1 rounded-xl bg-slate-900/[0.05] p-1 dark:bg-white/[0.06]">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'online', label: 'Online' },
                  {
                    id: 'dhcp',
                    label: dhcpCount > 0 ? `DHCP (${dhcpCount})` : 'DHCP',
                  },
                  {
                    id: 'static',
                    label: staticCount > 0 ? `Static (${staticCount})` : 'Static',
                  },
                  {
                    id: 'blacklisted',
                    label: blacklistedCount > 0 ? `Blacklisted (${blacklistedCount})` : 'Blacklisted',
                  },
                  {
                    id: 'blocked',
                    label: blockedCount > 0 ? `Blocked (${blockedCount})` : 'Blocked',
                  },
                  { id: 'untrusted', label: untrustedCount > 0 ? `Untrusted (${untrustedCount})` : 'Untrusted' },
                  { id: '5G', label: 'WiFi 5G' },
                  { id: '2.4G', label: 'WiFi 2.4G' },
                  { id: 'lan', label: 'Wired LAN' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setClientFilter(tab.id)}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                    clientFilter === tab.id
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-white/15 dark:text-white'
                      : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* User-Friendly DHCP Access Policy Card */}
        {onSetDhcpAclMode && (
          <div className="glass-inset mb-5 rounded-2xl p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
                    aclMode === 'whitelist'
                      ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                      : aclMode === 'blacklist'
                      ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                      : 'bg-sky-500/12 text-sky-600 dark:text-sky-400'
                  }`}
                >
                  {aclMode === 'whitelist' ? (
                    <ShieldCheck className="h-4 w-4" />
                  ) : aclMode === 'blacklist' ? (
                    <Ban className="h-4 w-4" />
                  ) : (
                    <Shield className="h-4 w-4" />
                  )}
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="text-xs font-semibold text-slate-900 dark:text-white">
                      DHCP Access Policy
                    </h4>
                    <span className="text-[11px] text-slate-400">
                      Choose who can receive an IP address from this router
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {onWhitelistAllClients && unpinnedOnlineCount > 0 && (
                  <button
                    type="button"
                    disabled={aclBusy}
                    onClick={() => void handleWhitelistAllOnline()}
                    title="Bind current IP addresses for all online non-blacklisted devices as static leases"
                    className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-[11px] font-semibold text-emerald-700 transition-colors hover:bg-emerald-500/15 disabled:opacity-50 dark:text-emerald-300"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Bind All Online ({unpinnedOnlineCount})
                  </button>
                )}

                {(onBindStaticLease || onAddDhcpBlacklist) && (
                  <button
                    type="button"
                    disabled={aclBusy}
                    onClick={() => {
                      setAclError(null)
                      setManualAclModal({
                        tab: aclMode === 'blacklist' ? 'blacklist' : 'whitelist',
                        mac: '',
                        ip: `${lanPrefixHint}.`,
                        name: '',
                        note: '',
                      })
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white/90 px-3 py-1.5 text-[11px] font-semibold text-slate-700 transition-colors hover:border-indigo-400/50 hover:text-indigo-600 disabled:opacity-50 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-200 dark:hover:text-indigo-300"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add MAC Rule
                  </button>
                )}
              </div>
            </div>

            {/* 3 Self-Explanatory Policy Selector Cards */}
            <div className="mt-3 grid grid-cols-1 gap-2.5 md:grid-cols-3">
              {(
                [
                  {
                    id: 'disabled' as const,
                    title: 'Open (Allow All)',
                    badge: 'Default',
                    desc: 'Any connected device receives an IP automatically. Static IP bindings still apply.',
                    activeClass:
                      'border-sky-400/70 bg-sky-500/[0.08] ring-1 ring-sky-500/20 dark:border-sky-400/50 dark:bg-sky-500/12',
                    dotClass: 'bg-sky-500',
                    badgeClass: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
                  },
                  {
                    id: 'blacklist' as const,
                    title: 'Blacklist (Block Listed)',
                    badge: `${blacklistedCount} blocked`,
                    desc: 'Allow all devices except blacklisted MAC addresses, which are denied an IP.',
                    activeClass:
                      'border-rose-400/70 bg-rose-500/[0.08] ring-1 ring-rose-500/20 dark:border-rose-400/50 dark:bg-rose-500/12',
                    dotClass: 'bg-rose-500',
                    badgeClass: 'bg-rose-500/15 text-rose-700 dark:text-rose-300',
                  },
                  {
                    id: 'whitelist' as const,
                    title: 'Whitelist (Bound Only)',
                    badge: `${totalWhitelistedCount} allowed`,
                    desc: 'Strict mode: only devices with a static IP binding can receive a DHCP lease.',
                    activeClass:
                      'border-emerald-400/70 bg-emerald-500/[0.08] ring-1 ring-emerald-500/20 dark:border-emerald-400/50 dark:bg-emerald-500/12',
                    dotClass: 'bg-emerald-500',
                    badgeClass: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
                  },
                ] as const
              ).map((policy) => {
                const isSelected = aclMode === policy.id
                return (
                  <button
                    key={policy.id}
                    type="button"
                    disabled={aclBusy}
                    onClick={() => void handleSwitchAclMode(policy.id)}
                    className={`flex flex-col items-start rounded-xl border p-3 text-left transition-all disabled:opacity-60 ${
                      isSelected
                        ? policy.activeClass
                        : 'border-slate-200/80 bg-white/65 hover:border-slate-300 hover:bg-white/90 dark:border-white/10 dark:bg-white/[0.03] dark:hover:bg-white/[0.06]'
                    }`}
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-white">
                        <span
                          className={`flex h-3.5 w-3.5 items-center justify-center rounded-full border ${
                            isSelected
                              ? 'border-transparent bg-white shadow-xs dark:bg-slate-900'
                              : 'border-slate-300 dark:border-slate-600'
                          }`}
                        >
                          {isSelected && (
                            <span className={`h-2 w-2 rounded-full ${policy.dotClass}`} />
                          )}
                        </span>
                        {policy.title}
                      </span>
                      <span
                        className={`font-mono-tabular rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
                          isSelected
                            ? policy.badgeClass
                            : 'bg-slate-200/70 text-slate-500 dark:bg-white/10 dark:text-slate-400'
                        }`}
                      >
                        {policy.badge}
                      </span>
                    </div>
                    <p className="mt-1.5 pl-5.5 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                      {policy.desc}
                    </p>
                  </button>
                )
              })}
            </div>

            {aclError && !whitelistModeModal && !blacklistModal && !manualAclModal && (
              <div className="mt-3 flex items-center gap-2 rounded-xl bg-rose-500/12 px-3 py-2 text-[11px] font-medium text-rose-700 dark:text-rose-300">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span>{aclError}</span>
              </div>
            )}
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200/70 text-[11px] uppercase tracking-wider text-slate-400 dark:border-white/10">
                <th className="pb-3 pl-3.5 font-semibold">{renderSortButton('Device', 'device')}</th>
                <th className="pb-3 font-semibold">{renderSortButton('IPv4 / MAC', 'ip')}</th>
                <th className="pb-3 font-semibold">{renderSortButton('Connection', 'connection')}</th>
                <th className="pb-3 font-semibold">{renderSortButton('Link', 'signal')}</th>
                <th className="pb-3 font-semibold">{renderSortButton('Uptime', 'uptime')}</th>
                <th className="pb-3 font-semibold">{renderSortButton('Lease', 'lease')}</th>
                <th className="pb-3 font-semibold">{renderSortButton('Limit', 'limit')}</th>
                <th className="pb-3 font-semibold">{renderSortButton('Status', 'status')}</th>
                <th className="pr-3.5 pb-3 text-right font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/50 dark:divide-white/[0.06]">
              {sortedClients.length === 0 && (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-xs text-slate-400">
                    No active or leased clients match the current filter.
                  </td>
                </tr>
              )}
              {sortedClients.map((client) => {
                const Icon = resolveClientIcon(client)
                const displayName = getClientDisplayName(client)
                const hasAlias = Boolean(client.alias && client.alias.trim() !== '' && client.alias.trim() !== client.hostname)
                const isWifi = client.connectionType === 'wifi'
                const connBadge = getConnectionBadge(client)
                const hasLimit = Boolean(
                  (client.limitDownKbps && client.limitDownKbps > 0) ||
                    (client.limitUpKbps && client.limitUpKbps > 0)
                )
                const isMenuOpen =
                  actionMenu !== null &&
                  actionMenu.client.mac.toUpperCase() === client.mac.toUpperCase()
                const hasRowActions = Boolean(
                  onSaveDeviceMeta ||
                    onBindStaticLease ||
                    onUnbindStaticLease ||
                    onAddDhcpBlacklist ||
                    onRemoveDhcpBlacklist ||
                    onTrustDevice ||
                    onUntrustDevice ||
                    onSetClientLimit ||
                    onSetClientBlock
                )
                return (
                  <tr
                    key={`${client.ip}-${client.mac}`}
                    className={`group transition-colors ${
                      client.blocked
                        ? 'bg-rose-500/[0.04] hover:bg-rose-500/[0.07] dark:bg-rose-500/[0.06]'
                        : 'hover:bg-slate-900/[0.025] dark:hover:bg-white/[0.03]'
                    }`}
                  >
                    <td className="py-3 pr-4 pl-3.5">
                      <div className="flex items-center gap-2.5">
                        <div className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-900/[0.04] text-slate-600 dark:bg-white/[0.07] dark:text-slate-300">
                          <Icon className="h-4 w-4" />
                          <span
                            className={`absolute -right-0.5 -bottom-0.5 h-2 w-2 rounded-full ring-2 ring-white dark:ring-slate-900 ${
                              client.blocked
                                ? 'bg-rose-500'
                                : client.active
                                  ? 'bg-emerald-500'
                                  : 'bg-slate-300 dark:bg-slate-600'
                            }`}
                          />
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="max-w-[175px] truncate font-semibold text-slate-800 dark:text-slate-100">
                              {displayName}
                            </span>
                            {onSaveDeviceMeta && (
                              <button
                                type="button"
                                onClick={() => openEditModal(client)}
                                title="Rename device & set icon"
                                aria-label={`Rename ${displayName}`}
                                className="rounded-md p-0.5 text-slate-400 opacity-70 transition-all hover:bg-slate-900/5 hover:text-sky-600 focus-visible:opacity-100 sm:opacity-0 sm:group-hover:opacity-100 dark:hover:bg-white/10 dark:hover:text-sky-400"
                              >
                                <Pencil className="h-3 w-3" />
                              </button>
                            )}
                            {client.isCurrentAdmin && (
                              <span className="inline-flex shrink-0 items-center rounded-md bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700 dark:text-sky-300">
                                This Device
                              </span>
                            )}
                            {client.blocked && (
                              <span className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700 dark:text-rose-300">
                                <ShieldOff className="h-2.5 w-2.5" />
                                Blocked ({client.blockMode === 'full' ? 'Full' : 'WAN'})
                              </span>
                            )}
                            {client.trusted === false && !client.blocked && (
                              <span className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                                <ShieldAlert className="h-2.5 w-2.5" />
                                New
                              </span>
                            )}
                            {client.discoveryProto &&
                              client.discoveryProto.toUpperCase() !== 'DHCP' && (
                                <span
                                  title={`Discovered via ${client.discoveryProto}${client.remotePort ? ` (${client.remotePort})` : ''}`}
                                  className={`font-mono-tabular inline-flex shrink-0 items-center rounded-md px-1.5 py-0.5 text-[9.5px] font-semibold ${getDiscoveryProtoBadgeClass(client.discoveryProto)}`}
                                >
                                  {client.discoveryProto.toUpperCase() === 'MDNS'
                                    ? 'mDNS'
                                    : client.discoveryProto.toUpperCase()}
                                </span>
                              )}
                          </div>
                          {(hasAlias ||
                            client.notes ||
                            client.deviceModel ||
                            client.vendor ||
                            client.remotePort) && (
                            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10.5px] text-slate-400">
                              {hasAlias && (
                                <span className="font-mono-tabular max-w-[140px] truncate">
                                  {client.hostname}
                                </span>
                              )}
                              {client.deviceModel && (
                                <span className="max-w-[150px] truncate text-slate-500 dark:text-slate-400">
                                  {client.deviceModel}
                                </span>
                              )}
                              {client.vendor &&
                                (!client.deviceModel ||
                                  !client.deviceModel
                                    .toLowerCase()
                                    .includes(client.vendor.toLowerCase())) && (
                                  <span className="max-w-[120px] truncate text-slate-500 dark:text-slate-400">
                                    {client.vendor}
                                  </span>
                                )}
                              {client.remotePort && (
                                <span className="font-mono-tabular text-[10px] text-violet-600 dark:text-violet-400">
                                  {client.remotePort}
                                </span>
                              )}
                              {client.notes && (
                                <span className="max-w-[140px] truncate text-slate-500 dark:text-slate-400">
                                  {client.notes}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="font-mono-tabular py-3 pr-4">
                      <div className="font-medium text-sky-700 dark:text-sky-300">{client.ip}</div>
                      <div className="text-[10.5px] text-slate-400">{client.mac}</div>
                    </td>
                    <td className="py-3 pr-4">
                      {connBadge.kind === 'wifi' ? (
                        <div className="flex flex-col">
                          <span
                            className={`inline-flex w-fit items-center gap-1 rounded-lg px-2 py-0.5 text-[10.5px] font-semibold ${connBadge.className}`}
                          >
                            <Wifi className="h-3 w-3" />
                            {connBadge.label}
                          </span>
                          {client.ssid && (
                            <span className="mt-0.5 text-[10.5px] text-slate-400">{client.ssid}</span>
                          )}
                        </div>
                      ) : connBadge.kind === 'lan' ? (
                        <span
                          className={`inline-flex w-fit items-center gap-1 rounded-lg px-2 py-0.5 text-[10.5px] font-semibold ${connBadge.className}`}
                        >
                          <Cable className="h-3 w-3" />
                          <span className="text-nowrap">{connBadge.label}</span>
                          {connBadge.subTag && (
                            <span className="font-mono-tabular rounded bg-black/5 px-1 py-[1px] text-[9.5px] font-bold tracking-tight dark:bg-white/10">
                              {connBadge.subTag}
                            </span>
                          )}
                        </span>
                      ) : (
                        <span className="font-mono-tabular text-slate-500">{connBadge.label}</span>
                      )}
                    </td>
                    <td className="font-mono-tabular py-3 pr-4">
                      {isWifi && client.rssi !== undefined ? (
                        <div>
                          <span className={`font-semibold text-nowrap ${rssiTone(client.rssi)}`}>
                            {client.rssi} dBm
                          </span>
                          {client.linkSpeedMbps ? (
                            <div className="text-[10.5px] text-slate-400">
                              {client.linkSpeedMbps} Mbps
                            </div>
                          ) : null}
                        </div>
                      ) : client.linkSpeedMbps ? (
                        <span
                          className={`font-semibold text-nowrap ${
                            client.linkSpeedMbps >= 1000
                              ? 'text-emerald-700 dark:text-emerald-300'
                              : 'text-violet-700 dark:text-violet-300'
                          }`}
                        >
                          {client.linkSpeedMbps} Mbps
                        </span>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="font-mono-tabular py-3 pr-4">
                      {client.active && client.uptimeSeconds !== undefined && client.uptimeSeconds > 0 ? (
                        <span className="font-medium text-slate-700 dark:text-slate-200 text-nowrap">
                          {formatShortUptime(client.uptimeSeconds)}
                        </span>
                      ) : !client.active && client.inactiveSeconds !== undefined && client.inactiveSeconds > 0 ? (
                        <span className="text-[11px] text-slate-400 text-nowrap">
                          Idle {formatShortUptime(client.inactiveSeconds)}
                        </span>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="py-3 pr-4">
                      {isClientBlacklisted(client) ? (
                        <div className="flex flex-col items-start gap-0.5">
                          <span className="inline-flex items-center gap-1 rounded-lg bg-rose-500/15 px-2 py-0.5 text-[11px] font-semibold text-rose-700 dark:text-rose-300">
                            <Ban className="h-3 w-3" />
                            Blacklisted
                          </span>
                          <span className="text-[10px] text-slate-400">
                            {aclMode === 'disabled' ? 'Saved (paused)' : 'DHCP ignored'}
                          </span>
                        </div>
                      ) : isClientStatic(client) ? (
                        <div className="flex flex-col items-start gap-0.5">
                          <span
                            className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] font-semibold ${
                              isClientManualStatic(client)
                                ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                                : aclMode === 'whitelist'
                                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                  : 'bg-indigo-500/12 text-indigo-700 dark:text-indigo-300'
                            }`}
                          >
                            <Pin className="h-3 w-3" />
                            {isClientManualStatic(client)
                              ? 'Static'
                              : aclMode === 'whitelist'
                                ? 'Whitelisted'
                                : 'Static'}
                          </span>
                          {isClientManualStatic(client) && (
                            <span className="text-[10px] text-slate-400">
                              Manual IP
                            </span>
                          )}
                          {client.staticLeaseIp && client.staticLeaseIp !== client.ip && (
                            <span className="font-mono-tabular text-[10px] text-amber-600 dark:text-amber-400">
                              Bound → {client.staticLeaseIp}
                            </span>
                          )}
                        </div>
                      ) : (
                        <div className="flex flex-col items-start gap-0.5">
                          <span className="rounded-lg bg-slate-200/70 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-white/10 dark:text-slate-300 text-nowrap">
                            {client.leaseExpires}
                          </span>
                          {aclMode === 'whitelist' && (
                            <span className="text-[10px] font-medium text-amber-600 dark:text-amber-400">
                              Not whitelisted
                            </span>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="py-3 pr-4">
                      {client.blocked ? (
                        <span className="text-[11px] text-slate-400">—</span>
                      ) : hasLimit ? (
                        onSetClientLimit ? (
                          <button
                            type="button"
                            onClick={() => openLimitModal(client)}
                            title="Edit or clear bandwidth limit"
                            className="inline-flex items-center gap-1 rounded-lg bg-indigo-500/12 px-2 py-0.5 font-mono-tabular text-[10.5px] font-semibold text-indigo-700 ring-1 ring-inset ring-indigo-500/20 transition-colors hover:bg-indigo-500/20 dark:text-indigo-300"
                          >
                            <Gauge className="h-3 w-3 shrink-0" />
                            <span>
                              ↓ {formatKbpsRate(client.limitDownKbps)} · ↑{' '}
                              {formatKbpsRate(client.limitUpKbps)}
                            </span>
                          </button>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-lg bg-indigo-500/12 px-2 py-0.5 font-mono-tabular text-[10.5px] font-semibold text-indigo-700 dark:text-indigo-300">
                            <Gauge className="h-3 w-3 shrink-0" />
                            <span>
                              ↓ {formatKbpsRate(client.limitDownKbps)} · ↑{' '}
                              {formatKbpsRate(client.limitUpKbps)}
                            </span>
                          </span>
                        )
                      ) : onSetClientLimit ? (
                        <button
                          type="button"
                          onClick={() => openLimitModal(client)}
                          title="Set bandwidth speed limit"
                          className="inline-flex items-center gap-1 rounded-lg border border-transparent bg-slate-200/60 px-2 py-0.5 text-[10.5px] font-medium text-slate-500 transition-colors hover:border-indigo-400/40 hover:bg-indigo-500/10 hover:text-indigo-700 dark:bg-white/[0.06] dark:text-slate-400 dark:hover:text-indigo-300"
                        >
                          Unlimited
                        </button>
                      ) : (
                        <span className="text-[11px] text-slate-400">Unlimited</span>
                      )}
                    </td>
                    <td className="py-3 pr-4">
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold ${
                          client.blocked
                            ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                            : client.active
                              ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                              : 'bg-slate-200/70 text-slate-500 dark:bg-white/10 dark:text-slate-400'
                        }`}
                      >
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            client.blocked
                              ? 'bg-rose-500'
                              : client.active
                                ? 'bg-emerald-500'
                                : 'bg-slate-400 dark:bg-slate-500'
                          }`}
                        />
                        {client.blocked ? 'Blocked' : client.active ? 'Online' : 'Idle'}
                      </span>
                    </td>
                    <td className="py-3 pr-3.5 text-right">
                      {hasRowActions ? (
                        <button
                          type="button"
                          aria-haspopup="menu"
                          aria-expanded={isMenuOpen}
                          aria-label={`Actions for ${displayName}`}
                          onClick={(e) => openActionMenu(e, client)}
                          className={`inline-flex h-8 w-8 items-center justify-center rounded-xl border transition-colors ${
                            isMenuOpen
                              ? 'border-sky-400/60 bg-sky-500/12 text-sky-700 dark:text-sky-300'
                              : 'border-slate-200/80 bg-white/75 text-slate-500 hover:border-slate-300 hover:bg-white hover:text-slate-800 dark:border-white/10 dark:bg-white/[0.05] dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white'
                          }`}
                        >
                          <MoreHorizontal className="h-4 w-4" />
                        </button>
                      ) : (
                        <span className="text-slate-300 dark:text-slate-600">—</span>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>

        {/* Statically bound offline devices (present in /etc/config/dhcp but not active/leased) */}
        {offlineStaticLeases.length > 0 && (clientFilter === 'all' || clientFilter === 'static') && (
          <div className="mt-5 border-t border-slate-200/70 pt-4 dark:border-white/10">
            <div className="mb-2.5 flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
                <Pin className="h-3.5 w-3.5 text-indigo-500" />
                Offline Static / Whitelisted DHCP Bindings ({offlineStaticLeases.length})
              </span>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {offlineStaticLeases.map((lease) => (
                <div
                  key={`${lease.sectionId}-${lease.mac}`}
                  className="glass-inset flex items-center justify-between gap-2 rounded-2xl px-3.5 py-2.5 text-xs"
                >
                  <div className="min-w-0">
                    <div className="truncate font-semibold text-slate-800 dark:text-slate-100">
                      {lease.name || lease.ip}
                    </div>
                    <div className="font-mono-tabular text-[11px] text-sky-700 dark:text-sky-300">
                      {lease.ip}
                    </div>
                    <div className="font-mono-tabular text-[10px] text-slate-400">{lease.mac}</div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {onBindStaticLease && (
                      <button
                        type="button"
                        onClick={() => {
                          setLeaseError(null)
                          setPinModal({
                            mac: lease.mac,
                            ip: lease.ip,
                            name: lease.name || '',
                            isUpdate: true,
                          })
                        }}
                        className="rounded-lg border border-slate-200/80 bg-white/80 px-2 py-1 text-[10.5px] font-semibold text-slate-600 hover:border-indigo-400/50 hover:text-indigo-600 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-300"
                      >
                        Edit
                      </button>
                    )}
                    {onUnbindStaticLease && (
                      <button
                        type="button"
                        onClick={() => {
                          setLeaseError(null)
                          setUnpinModal({
                            mac: lease.mac,
                            sectionId: lease.sectionId,
                            ip: lease.ip,
                            label: lease.name || lease.ip,
                          })
                        }}
                        title="Remove static lease"
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400"
                      >
                        <PinOff className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* DHCP Blacklisted MACs Panel */}
        {filteredBlacklistEntries.length > 0 &&
          (clientFilter === 'all' || clientFilter === 'blacklisted') && (
            <div className="mt-5 border-t border-slate-200/70 pt-4 dark:border-white/10">
              <div className="mb-2.5 flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
                  <Ban className="h-3.5 w-3.5 text-rose-500" />
                  DHCP Blacklisted MACs ({filteredBlacklistEntries.length})
                </span>
                <span className="text-[11px] text-slate-400">
                  {aclMode === 'disabled'
                    ? 'Paused while Open DHCP mode is active'
                    : 'Enforced via uci dhcp option ignore=1'}
                </span>
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                {filteredBlacklistEntries.map((entry) => (
                  <div
                    key={entry.mac}
                    className="glass-inset flex items-center justify-between gap-2 rounded-2xl px-3.5 py-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-semibold text-slate-800 dark:text-slate-100">
                          {entry.name || entry.mac}
                        </span>
                        <span
                          className={`shrink-0 rounded-md px-1.5 py-0.5 text-[9.5px] font-semibold ${
                            aclMode === 'disabled'
                              ? 'bg-slate-200/80 text-slate-500 dark:bg-white/10 dark:text-slate-400'
                              : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                          }`}
                        >
                          {aclMode === 'disabled' ? 'Paused' : 'Denied'}
                        </span>
                      </div>
                      <div className="font-mono-tabular text-[10.5px] text-rose-600 dark:text-rose-400">
                        {entry.mac}
                      </div>
                      {entry.note && (
                        <div className="truncate text-[10px] text-slate-400">{entry.note}</div>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {onBindStaticLease && (
                        <button
                          type="button"
                          onClick={() => {
                            setLeaseError(null)
                            setPinModal({
                              mac: entry.mac,
                              ip: `${lanPrefixHint}.`,
                              name: entry.name || '',
                              isUpdate: false,
                              fromBlacklist: true,
                            })
                          }}
                          title="Move from blacklist to static DHCP whitelist"
                          className="rounded-lg border border-slate-200/80 bg-white/80 px-2 py-1 text-[10.5px] font-semibold text-slate-600 hover:border-emerald-400/50 hover:text-emerald-600 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-300"
                        >
                          Whitelist
                        </button>
                      )}
                      {onRemoveDhcpBlacklist && (
                        <button
                          type="button"
                          disabled={aclBusy}
                          onClick={() =>
                            void handleQuickRemoveBlacklist(entry.mac, entry.name || entry.mac)
                          }
                          title="Remove from DHCP blacklist"
                          className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-500/10 hover:text-rose-600 disabled:opacity-50 dark:hover:text-rose-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

        {snapshot.clientControlStatus &&
          (snapshot.clientControlStatus.blockedCount > 0 ||
            snapshot.clientControlStatus.limitedCount > 0) && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/70 pt-3 text-[11px] text-slate-500 dark:border-white/10 dark:text-slate-400">
              <span>
                Active firewall &amp; QoS policies:{' '}
                <strong className="text-slate-700 dark:text-slate-200">
                  {snapshot.clientControlStatus.blockedCount} blocked
                </strong>
                {' · '}
                <strong className="text-slate-700 dark:text-slate-200">
                  {snapshot.clientControlStatus.limitedCount} rate-limited
                </strong>
              </span>
              <span className="font-mono-tabular text-[10.5px] text-slate-400">
                Shaper: {snapshot.clientControlStatus.shaperEngine}
                {typeof snapshot.clientControlStatus.appliedRules === 'number' &&
                snapshot.clientControlStatus.appliedRules > 0
                  ? ` (${snapshot.clientControlStatus.appliedRules} rules)`
                  : ''}
                {snapshot.clientControlStatus.fastPathMode &&
                snapshot.clientControlStatus.fastPathMode !== 'none'
                  ? ` · Fast-path: ${snapshot.clientControlStatus.fastPathMode}`
                  : ''}
                {snapshot.clientControlStatus.appliedAt
                  ? ` · Synced ${snapshot.clientControlStatus.appliedAt}`
                  : ''}
              </span>
            </div>
          )}
      </section>
      )}

      {/* Confirm Turn OFF Port / Interface Modal */}
      {powerConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-xs"
          onClick={() => !powerBusyKey && setPowerConfirm(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="glass-panel-strong w-full max-w-sm rounded-3xl p-5 shadow-2xl sm:p-6"
          >
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-rose-500/15 text-rose-600 dark:text-rose-400">
                <Power className="h-4.5 w-4.5" />
              </div>
              <div>
                <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Turn OFF {powerConfirm.label}?
                </h4>
                <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                  {powerConfirm.warning}
                </p>
              </div>
            </div>
            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={Boolean(powerBusyKey)}
                onClick={() => setPowerConfirm(null)}
                className="rounded-xl border border-slate-200/90 bg-white/80 px-3.5 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-300"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={Boolean(powerBusyKey)}
                onClick={() => void executePowerToggle(powerConfirm)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-rose-500 disabled:opacity-60"
              >
                <Power className="h-3.5 w-3.5" />
                {powerBusyKey ? 'Applying...' : 'Turn OFF'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Floating Grouped Client Actions Menu (⋯) */}
      {actionMenu && (() => {
        const liveClient =
          clients.find((c) => c.mac.toUpperCase() === actionMenu.client.mac.toUpperCase()) ??
          actionMenu.client
        const displayName = getClientDisplayName(liveClient)
        const blacklisted = isClientBlacklisted(liveClient)
        const isStatic = isClientStatic(liveClient)
        const disableUnpinAdmin = aclMode === 'whitelist' && Boolean(liveClient.isCurrentAdmin)
        const disableBlacklistAdmin = Boolean(liveClient.isCurrentAdmin)

        return (
          <div
            className="fixed inset-0 z-40"
            onClick={() => setActionMenu(null)}
          >
            <div
              role="menu"
              onClick={(e) => e.stopPropagation()}
              style={{
                top: actionMenu.top,
                right: actionMenu.right,
                transform: actionMenu.openUpward ? 'translateY(-100%)' : undefined,
              }}
              className="glass-panel-strong fixed z-50 max-h-[calc(100vh-24px)] w-64 overflow-y-auto rounded-2xl border border-slate-200/80 bg-white/[0.97] p-1.5 shadow-2xl dark:border-white/12 dark:bg-slate-900/[0.97]"
            >
              {/* Menu Header */}
              <div className="border-b border-slate-200/70 px-2.5 py-2 dark:border-white/10">
                <div className="truncate text-xs font-semibold text-slate-900 dark:text-white">
                  {displayName}
                </div>
                <div className="font-mono-tabular text-[10.5px] text-slate-400">
                  {liveClient.ip} · {liveClient.mac}
                </div>
              </div>

              {/* Group 1: Identity */}
              {onSaveDeviceMeta && (
                <div className="py-1">
                  <div className="px-2.5 py-1 text-[9.5px] font-semibold uppercase tracking-wider text-slate-400">
                    Device Identity
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setActionMenu(null)
                      openEditModal(liveClient)
                    }}
                    className="flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-slate-900/[0.05] dark:hover:bg-white/[0.07]"
                  >
                    <Pencil className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                        Rename &amp; Set Icon
                      </div>
                      <div className="text-[10.5px] text-slate-400">
                        Custom alias, category icon &amp; note
                      </div>
                    </div>
                  </button>
                </div>
              )}

              {/* Group 2: DHCP Lease */}
              {(onBindStaticLease || onUnbindStaticLease) && (
                <div className="border-t border-slate-200/70 py-1 dark:border-white/10">
                  <div className="px-2.5 py-1 text-[9.5px] font-semibold uppercase tracking-wider text-slate-400">
                    DHCP Lease
                  </div>
                  {blacklisted ? (
                    onBindStaticLease && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setActionMenu(null)
                          openPinForClient(liveClient, true)
                        }}
                        className="flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-indigo-500/10"
                      >
                        <Pin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-600 dark:text-indigo-400" />
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-indigo-700 dark:text-indigo-300">
                            Whitelist &amp; Bind Static IP
                          </div>
                          <div className="text-[10.5px] text-slate-400">
                            Unblock and bind a static IPv4
                          </div>
                        </div>
                      </button>
                    )
                  ) : isStatic ? (
                    <>
                      {onBindStaticLease && (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setActionMenu(null)
                            openPinForClient(liveClient)
                          }}
                          className="flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-slate-900/[0.05] dark:hover:bg-white/[0.07]"
                        >
                          <Pin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-600 dark:text-indigo-400" />
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                              Edit Static IP
                            </div>
                            <div className="text-[10.5px] text-slate-400">
                              Change bound IP or DHCP hostname
                            </div>
                          </div>
                        </button>
                      )}
                      {onUnbindStaticLease && (
                        <button
                          type="button"
                          role="menuitem"
                          disabled={disableUnpinAdmin}
                          onClick={() => {
                            setActionMenu(null)
                            setLeaseError(null)
                            setUnpinModal({
                              mac: liveClient.mac,
                              ip: liveClient.staticLeaseIp || liveClient.ip,
                              label: liveClient.alias || liveClient.staticLeaseName || liveClient.hostname,
                            })
                          }}
                          className="flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-rose-500/10 disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          <PinOff className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-600 dark:text-rose-400" />
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-rose-700 dark:text-rose-300">
                              Unbind Static IP
                            </div>
                            <div className="text-[10.5px] text-slate-400">
                              {disableUnpinAdmin
                                ? 'Locked while Whitelist mode is active'
                                : 'Release static IP binding'}
                            </div>
                          </div>
                        </button>
                      )}
                    </>
                  ) : (
                    onBindStaticLease && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setActionMenu(null)
                          openPinForClient(liveClient)
                        }}
                        className="flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-slate-900/[0.05] dark:hover:bg-white/[0.07]"
                      >
                        <Pin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-600 dark:text-indigo-400" />
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                            {aclMode === 'whitelist' ? 'Whitelist & Bind IP' : 'Bind Static IP'}
                          </div>
                          <div className="text-[10.5px] text-slate-400">
                            Bind {liveClient.ip} in /etc/config/dhcp
                          </div>
                        </div>
                      </button>
                    )
                  )}
                </div>
              )}

              {/* Group 2.5: Bandwidth & Firewall */}
              {(onSetClientLimit || onSetClientBlock) && (
                <div className="border-t border-slate-200/70 py-1 dark:border-white/10">
                  <div className="px-2.5 py-1 text-[9.5px] font-semibold uppercase tracking-wider text-slate-400">
                    Bandwidth &amp; Firewall
                  </div>
                  {onSetClientLimit && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setActionMenu(null)
                        openLimitModal(liveClient)
                      }}
                      className="flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-indigo-500/10"
                    >
                      <Gauge className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-600 dark:text-indigo-400" />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                          {(liveClient.limitDownKbps && liveClient.limitDownKbps > 0) ||
                          (liveClient.limitUpKbps && liveClient.limitUpKbps > 0)
                            ? 'Edit Bandwidth Limit'
                            : 'Set Bandwidth Limit'}
                        </div>
                        <div className="font-mono-tabular text-[10.5px] text-slate-400">
                          {(liveClient.limitDownKbps && liveClient.limitDownKbps > 0) ||
                          (liveClient.limitUpKbps && liveClient.limitUpKbps > 0)
                            ? `↓ ${formatKbpsRate(liveClient.limitDownKbps)} · ↑ ${formatKbpsRate(
                                liveClient.limitUpKbps
                              )}`
                            : 'Cap download & upload speed'}
                        </div>
                      </div>
                    </button>
                  )}

                  {onSetClientBlock &&
                    (liveClient.blocked ? (
                      <button
                        type="button"
                        role="menuitem"
                        disabled={policyBusy}
                        onClick={() => {
                          setActionMenu(null)
                          void handleUnblock(liveClient)
                        }}
                        className="flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-emerald-500/10 disabled:opacity-50"
                      >
                        <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                            Unblock Network Access
                          </div>
                          <div className="text-[10.5px] text-slate-400">
                            Restore internet &amp; LAN connectivity
                          </div>
                        </div>
                      </button>
                    ) : (
                      <button
                        type="button"
                        role="menuitem"
                        disabled={disableBlacklistAdmin}
                        onClick={() => {
                          setActionMenu(null)
                          setPolicyError(null)
                          setBlockMode('wan')
                          setBlockTarget(liveClient)
                        }}
                        className="flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-rose-500/10 disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        <ShieldOff className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-600 dark:text-rose-400" />
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-rose-700 dark:text-rose-300">
                            Block Network Access
                          </div>
                          <div className="text-[10.5px] text-slate-400">
                            {disableBlacklistAdmin
                              ? 'Protected (current admin device)'
                              : 'Drop WAN internet or kick client'}
                          </div>
                        </div>
                      </button>
                    ))}
                </div>
              )}

              {/* Group 3: Access & Security */}
              {(onTrustDevice || onUntrustDevice || onAddDhcpBlacklist || onRemoveDhcpBlacklist) && (
                <div className="border-t border-slate-200/70 py-1 dark:border-white/10">
                  <div className="px-2.5 py-1 text-[9.5px] font-semibold uppercase tracking-wider text-slate-400">
                    Access &amp; Security
                  </div>
                  {liveClient.trusted === false && onTrustDevice ? (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setActionMenu(null)
                        void onTrustDevice(liveClient)
                      }}
                      className="flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-emerald-500/10"
                    >
                      <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                          Mark as Trusted
                        </div>
                        <div className="text-[10.5px] text-slate-400">
                          Approve new device &amp; clear alert badge
                        </div>
                      </div>
                    </button>
                  ) : liveClient.trusted === true && onUntrustDevice ? (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setActionMenu(null)
                        void onUntrustDevice(liveClient.mac)
                      }}
                      className="flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-amber-500/10"
                    >
                      <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                          Mark as Untrusted
                        </div>
                        <div className="text-[10.5px] text-slate-400">
                          Flag device as unverified / new
                        </div>
                      </div>
                    </button>
                  ) : null}

                  {blacklisted
                    ? onRemoveDhcpBlacklist && (
                        <button
                          type="button"
                          role="menuitem"
                          disabled={aclBusy}
                          onClick={() => {
                            setActionMenu(null)
                            void handleQuickRemoveBlacklist(liveClient.mac, displayName)
                          }}
                          className="flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-emerald-500/10 disabled:opacity-50"
                        >
                          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                              Remove from Blacklist
                            </div>
                            <div className="text-[10.5px] text-slate-400">
                              Allow DHCP lease requests again
                            </div>
                          </div>
                        </button>
                      )
                    : onAddDhcpBlacklist && (
                        <button
                          type="button"
                          role="menuitem"
                          disabled={disableBlacklistAdmin}
                          onClick={() => {
                            setActionMenu(null)
                            setAclError(null)
                            setBlacklistModal({
                              mac: liveClient.mac,
                              name:
                                liveClient.alias ||
                                liveClient.staticLeaseName ||
                                (liveClient.hostname !== liveClient.ip ? liveClient.hostname : ''),
                              note: liveClient.notes || '',
                              hasStaticLease: isStatic,
                            })
                          }}
                          className="flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-rose-500/10 disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          <Ban className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-600 dark:text-rose-400" />
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-rose-700 dark:text-rose-300">
                              Blacklist from DHCP
                            </div>
                            <div className="text-[10.5px] text-slate-400">
                              {disableBlacklistAdmin
                                ? 'Protected (current admin device)'
                                : 'Deny future DHCP IP leases'}
                            </div>
                          </div>
                        </button>
                      )}
                </div>
              )}
            </div>
          </div>
        )
      })()}

      {/* Per-Client Bandwidth Limit Modal */}
      {limitTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-xs"
          onClick={() => !policyBusy && setLimitTarget(null)}
        >
          <form
            onSubmit={handleSaveLimit}
            onClick={(e) => e.stopPropagation()}
            className="glass-panel-strong w-full max-w-md rounded-3xl p-5 shadow-2xl sm:p-6"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-2xl bg-indigo-500/15 text-indigo-600 dark:text-indigo-400">
                  <Gauge className="h-4.5 w-4.5" />
                </div>
                <div>
                  <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Bandwidth Limit
                  </h4>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {getClientDisplayName(limitTarget)} ·{' '}
                    <span className="font-mono-tabular">{limitTarget.mac}</span>
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={policyBusy}
                onClick={() => setLimitTarget(null)}
                className="rounded-xl p-1 text-slate-400 hover:bg-slate-900/5 hover:text-slate-600 dark:hover:bg-white/10"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4">
              <div className="mb-1.5 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                Quick Presets
              </div>
              <div className="flex flex-wrap gap-1.5">
                {RATE_PRESETS_MBPS.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => {
                      setDownMbpsInput(p.down > 0 ? String(p.down) : '')
                      setUpMbpsInput(p.up > 0 ? String(p.up) : '')
                    }}
                    className="rounded-xl border border-slate-200/80 bg-white/80 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:border-indigo-400 hover:text-indigo-600 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-200"
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3 text-xs">
              <label className="block">
                <span className="font-semibold text-slate-600 dark:text-slate-300">
                  Download (Mbps)
                </span>
                <input
                  type="number"
                  min={0}
                  max={1000}
                  step="0.5"
                  placeholder="Unlimited"
                  value={downMbpsInput}
                  onChange={(e) => setDownMbpsInput(e.target.value)}
                  className="font-mono-tabular mt-1 w-full rounded-xl border border-slate-200 bg-white/85 px-3 py-2 text-xs outline-none focus:border-indigo-400 dark:border-white/10 dark:bg-white/[0.06]"
                />
              </label>

              <label className="block">
                <span className="font-semibold text-slate-600 dark:text-slate-300">
                  Upload (Mbps)
                </span>
                <input
                  type="number"
                  min={0}
                  max={1000}
                  step="0.5"
                  placeholder="Unlimited"
                  value={upMbpsInput}
                  onChange={(e) => setUpMbpsInput(e.target.value)}
                  className="font-mono-tabular mt-1 w-full rounded-xl border border-slate-200 bg-white/85 px-3 py-2 text-xs outline-none focus:border-indigo-400 dark:border-white/10 dark:bg-white/[0.06]"
                />
              </label>
            </div>

            <p className="mt-2.5 text-[11px] text-slate-400">
              Policies are bound by MAC address and persist across DHCP renewals, firewall restarts, and router reboots.
            </p>

            {policyError && (
              <div className="mt-3 flex items-start gap-2 rounded-xl bg-rose-500/12 px-3 py-2 text-[11px] font-medium text-rose-700 dark:text-rose-300">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{policyError}</span>
              </div>
            )}

            <div className="mt-5 flex items-center justify-between gap-2">
              <button
                type="button"
                disabled={policyBusy}
                onClick={async () => {
                  if (!onSetClientLimit) return
                  setPolicyBusy(true)
                  const res = await onSetClientLimit({
                    client: limitTarget,
                    limitDownKbps: 0,
                    limitUpKbps: 0,
                  })
                  setPolicyBusy(false)
                  if (res.ok) setLimitTarget(null)
                  else setPolicyError(res.error || 'Failed to clear limit.')
                }}
                className="rounded-xl px-3 py-2 text-xs font-semibold text-slate-500 hover:bg-slate-900/5 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-white/10"
              >
                Clear Limit
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={policyBusy}
                  onClick={() => setLimitTarget(null)}
                  className="rounded-xl border border-slate-200/90 bg-white/80 px-3.5 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={policyBusy}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-indigo-500 disabled:opacity-60"
                >
                  <Gauge className="h-3.5 w-3.5" />
                  {policyBusy ? 'Applying...' : 'Apply Limit'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Confirm Block Client Modal */}
      {blockTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-xs"
          onClick={() => !policyBusy && setBlockTarget(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="glass-panel-strong w-full max-w-md rounded-3xl p-5 shadow-2xl sm:p-6"
          >
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-rose-500/15 text-rose-600 dark:text-rose-400">
                <ShieldOff className="h-4.5 w-4.5" />
              </div>
              <div>
                <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Block Client Access?
                </h4>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Restrict{' '}
                  <strong className="text-slate-800 dark:text-slate-100">
                    {getClientDisplayName(blockTarget)}
                  </strong>{' '}
                  (<span className="font-mono-tabular">{blockTarget.ip}</span> ·{' '}
                  <span className="font-mono-tabular">{blockTarget.mac}</span>). Active connections
                  will be terminated immediately.
                </p>
              </div>
            </div>

            <div className="mt-4 space-y-2 text-xs">
              <label className="glass-inset flex cursor-pointer items-start gap-2.5 rounded-2xl p-3">
                <input
                  type="radio"
                  name="blockMode"
                  checked={blockMode === 'wan'}
                  onChange={() => setBlockMode('wan')}
                  className="mt-0.5 accent-rose-600"
                />
                <div>
                  <div className="font-semibold text-slate-800 dark:text-slate-100">
                    Block Internet (WAN Only)
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Drops forwarded internet traffic by MAC/IP while keeping LAN visibility.
                  </div>
                </div>
              </label>

              <label className="glass-inset flex cursor-pointer items-start gap-2.5 rounded-2xl p-3">
                <input
                  type="radio"
                  name="blockMode"
                  checked={blockMode === 'full'}
                  onChange={() => setBlockMode('full')}
                  className="mt-0.5 accent-rose-600"
                />
                <div>
                  <div className="font-semibold text-slate-800 dark:text-slate-100">
                    Full Network &amp; Wi-Fi Disconnect
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Blocks WAN + router access and sends Wi-Fi deauth kick where supported.
                  </div>
                </div>
              </label>
            </div>

            {policyError && (
              <div className="mt-3 flex items-start gap-2 rounded-xl bg-rose-500/12 px-3 py-2 text-[11px] font-medium text-rose-700 dark:text-rose-300">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{policyError}</span>
              </div>
            )}

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={policyBusy}
                onClick={() => setBlockTarget(null)}
                className="rounded-xl border border-slate-200/90 bg-white/80 px-3.5 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-300"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={policyBusy}
                onClick={() => void handleConfirmBlock()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-rose-500 disabled:opacity-60"
              >
                <ShieldOff className="h-3.5 w-3.5" />
                {policyBusy ? 'Blocking...' : 'Confirm Block'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Pin / Edit Static DHCP Lease Modal */}
      {pinModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-xs"
          onClick={() => !leaseBusy && setPinModal(null)}
        >
          <form
            onSubmit={handleConfirmPin}
            onClick={(e) => e.stopPropagation()}
            className="glass-panel-strong w-full max-w-md rounded-3xl p-5 shadow-2xl sm:p-6"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-2xl bg-indigo-500/15 text-indigo-600 dark:text-indigo-400">
                  <Pin className="h-4.5 w-4.5" />
                </div>
                <div>
                  <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
                    {pinModal.fromBlacklist
                      ? 'Move to DHCP Whitelist (Static Lease)'
                      : pinModal.isUpdate
                      ? 'Update Static DHCP Lease'
                      : 'Bind Static DHCP Lease'}
                  </h4>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Bind IPv4 to MAC in OpenWrt <span className="font-mono-tabular">/etc/config/dhcp</span>
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={leaseBusy}
                onClick={() => setPinModal(null)}
                className="rounded-xl p-1 text-slate-400 hover:bg-slate-900/5 hover:text-slate-600 dark:hover:bg-white/10"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3 text-xs">
              <label className="block">
                <span className="font-semibold text-slate-600 dark:text-slate-300">MAC Address</span>
                <input
                  value={pinModal.mac}
                  readOnly
                  className="font-mono-tabular mt-1 w-full cursor-not-allowed rounded-xl border border-slate-200/80 bg-slate-100/80 px-3 py-2 text-xs text-slate-500 outline-none dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-400"
                />
              </label>

              <label className="block">
                <span className="font-semibold text-slate-600 dark:text-slate-300">
                  Static IPv4 Address{' '}
                  <span className="font-mono-tabular font-normal text-slate-400">({lanCidr})</span>
                </span>
                <input
                  required
                  value={pinModal.ip}
                  onChange={(e) => setPinModal({ ...pinModal, ip: e.target.value })}
                  placeholder={`${lanPrefixHint}.100`}
                  className="font-mono-tabular mt-1 w-full rounded-xl border border-slate-200 bg-white/85 px-3 py-2 text-xs outline-none focus:border-indigo-400 dark:border-white/10 dark:bg-white/[0.06]"
                />
              </label>

              <label className="block">
                <span className="font-semibold text-slate-600 dark:text-slate-300">
                  Hostname <span className="font-normal text-slate-400">(optional)</span>
                </span>
                <input
                  value={pinModal.name}
                  onChange={(e) => setPinModal({ ...pinModal, name: e.target.value })}
                  placeholder="e.g. mini-server-1"
                  maxLength={63}
                  className="mt-1 w-full rounded-xl border border-slate-200 bg-white/85 px-3 py-2 text-xs outline-none focus:border-indigo-400 dark:border-white/10 dark:bg-white/[0.06]"
                />
              </label>

              {pinModal.currentIp && pinModal.ip.trim() !== pinModal.currentIp && (
                <div className="flex items-start gap-2 rounded-xl bg-amber-500/10 px-3 py-2 text-[11px] text-amber-700 dark:text-amber-300">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>
                    Changing IP from <strong className="font-mono-tabular">{pinModal.currentIp}</strong> takes
                    effect when the client renews its DHCP lease or reconnects to Wi-Fi/LAN.
                  </span>
                </div>
              )}

              {leaseError && (
                <div className="flex items-start gap-2 rounded-xl bg-rose-500/12 px-3 py-2 text-[11px] font-medium text-rose-700 dark:text-rose-300">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{leaseError}</span>
                </div>
              )}
            </div>

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={leaseBusy}
                onClick={() => setPinModal(null)}
                className="rounded-xl border border-slate-200/90 bg-white/80 px-3.5 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={leaseBusy}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-indigo-500 disabled:opacity-60"
              >
                <Pin className="h-3.5 w-3.5" />
                {leaseBusy
                  ? 'Saving...'
                  : pinModal.isUpdate
                  ? 'Update Lease'
                  : 'Bind Static IP'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Confirm Unpin Static DHCP Lease Modal */}
      {unpinModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-xs"
          onClick={() => !leaseBusy && setUnpinModal(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="glass-panel-strong w-full max-w-sm rounded-3xl p-5 shadow-2xl sm:p-6"
          >
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-rose-500/15 text-rose-600 dark:text-rose-400">
                <PinOff className="h-4.5 w-4.5" />
              </div>
              <div>
                <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Unbind Static DHCP Lease?
                </h4>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Remove the IP/MAC binding for{' '}
                  <strong className="text-slate-800 dark:text-slate-100">{unpinModal.label}</strong> (
                  <span className="font-mono-tabular">{unpinModal.ip}</span> /{' '}
                  <span className="font-mono-tabular">{unpinModal.mac}</span>)? The device will receive a
                  dynamic IP on future renewals.
                  {aclMode === 'whitelist' && (
                    <span className="mt-1 block font-medium text-amber-600 dark:text-amber-400">
                      Whitelist mode is active: removing this binding will deny future DHCP leases to this device.
                    </span>
                  )}
                </p>
              </div>
            </div>

            {leaseError && (
              <div className="mt-3 flex items-start gap-2 rounded-xl bg-rose-500/12 px-3 py-2 text-[11px] font-medium text-rose-700 dark:text-rose-300">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{leaseError}</span>
              </div>
            )}

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={leaseBusy}
                onClick={() => setUnpinModal(null)}
                className="rounded-xl border border-slate-200/90 bg-white/80 px-3.5 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-300"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={leaseBusy}
                onClick={() => void handleConfirmUnpin()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-rose-500 disabled:opacity-60"
              >
                <PinOff className="h-3.5 w-3.5" />
                {leaseBusy ? 'Removing...' : 'Unbind Lease'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Enable DHCP Whitelist Mode Modal */}
      {whitelistModeModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-xs"
          onClick={() => !aclBusy && setWhitelistModeModal(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="glass-panel-strong w-full max-w-md rounded-3xl p-5 shadow-2xl sm:p-6"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                  <ShieldCheck className="h-4.5 w-4.5" />
                </div>
                <div>
                  <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Enable DHCP Whitelist Mode?
                  </h4>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Sets <span className="font-mono-tabular">dhcp.{dhcpAcl.lanDhcpSection}.dynamicdhcp=&apos;0&apos;</span>
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={aclBusy}
                onClick={() => setWhitelistModeModal(false)}
                className="rounded-xl p-1 text-slate-400 hover:bg-slate-900/5 hover:text-slate-600 dark:hover:bg-white/10"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3 text-xs text-slate-600 dark:text-slate-300">
              <p>
                In <strong>Whitelist Only</strong> mode, <span className="font-mono-tabular">dnsmasq</span> disables
                dynamic IP allocation. Only devices with a <strong>Static DHCP Lease</strong> ({totalWhitelistedCount}{' '}
                currently configured) will be assigned IP addresses.
              </p>

              {unpinnedOnlineCount > 0 && (
                <div className="flex items-start gap-2 rounded-xl bg-amber-500/10 px-3 py-2 text-[11px] text-amber-700 dark:text-amber-300">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <div className="space-y-1.5">
                    <p>
                      <strong>{unpinnedOnlineCount}</strong> currently online device(s) are not yet whitelisted
                      and will fail to renew DHCP leases once their current lease expires.
                    </p>
                    {onWhitelistAllClients && (
                      <button
                        type="button"
                        disabled={aclBusy}
                        onClick={() => void handleWhitelistAllOnline()}
                        className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-2.5 py-1 text-[10.5px] font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
                      >
                        <CheckCircle2 className="h-3 w-3" />
                        Whitelist All Online Devices First
                      </button>
                    )}
                  </div>
                </div>
              )}

              {dhcpAcl.adminIp && (
                <label className="glass-inset flex cursor-pointer items-start gap-2.5 rounded-2xl p-3">
                  <input
                    type="checkbox"
                    checked={isAdminWhitelisted || autoWhitelistAdmin}
                    disabled={isAdminWhitelisted}
                    onChange={(e) => setAutoWhitelistAdmin(e.target.checked)}
                    className="mt-0.5 h-3.5 w-3.5 rounded accent-emerald-600"
                  />
                  <span className="text-[11px] leading-relaxed">
                    <strong className="text-slate-800 dark:text-slate-100">
                      Self-lockout protection
                    </strong>
                    {isAdminWhitelisted ? (
                      <span className="block text-emerald-600 dark:text-emerald-400">
                        This admin device (<span className="font-mono-tabular">{dhcpAcl.adminIp}</span>
                        {dhcpAcl.adminMac ? ` / ${dhcpAcl.adminMac}` : ''}) is already whitelisted.
                      </span>
                    ) : (
                      <span className="block text-slate-500 dark:text-slate-400">
                        Automatically pin this admin device (
                        <span className="font-mono-tabular">{dhcpAcl.adminIp}</span>
                        {dhcpAcl.adminMac ? ` / ${dhcpAcl.adminMac}` : ''}) to the whitelist before enabling.
                      </span>
                    )}
                  </span>
                </label>
              )}

              {aclError && (
                <div className="flex items-start gap-2 rounded-xl bg-rose-500/12 px-3 py-2 text-[11px] font-medium text-rose-700 dark:text-rose-300">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{aclError}</span>
                </div>
              )}
            </div>

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={aclBusy}
                onClick={() => setWhitelistModeModal(false)}
                className="rounded-xl border border-slate-200/90 bg-white/80 px-3.5 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-300"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={aclBusy}
                onClick={() => void handleConfirmWhitelistMode()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-emerald-500 disabled:opacity-60"
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                {aclBusy ? 'Applying...' : 'Enable Whitelist Mode'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Blacklist Client Modal */}
      {blacklistModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-xs"
          onClick={() => !aclBusy && setBlacklistModal(null)}
        >
          <form
            onSubmit={handleConfirmBlacklist}
            onClick={(e) => e.stopPropagation()}
            className="glass-panel-strong w-full max-w-md rounded-3xl p-5 shadow-2xl sm:p-6"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-rose-500/15 text-rose-600 dark:text-rose-400">
                  <Ban className="h-4.5 w-4.5" />
                </div>
                <div>
                  <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Add MAC to DHCP Blacklist
                  </h4>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Configures <span className="font-mono-tabular">option ignore &apos;1&apos;</span> in{' '}
                    <span className="font-mono-tabular">/etc/config/dhcp</span>
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={aclBusy}
                onClick={() => setBlacklistModal(null)}
                className="rounded-xl p-1 text-slate-400 hover:bg-slate-900/5 hover:text-slate-600 dark:hover:bg-white/10"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3 text-xs">
              <label className="block">
                <span className="font-semibold text-slate-600 dark:text-slate-300">MAC Address</span>
                <input
                  value={blacklistModal.mac}
                  readOnly
                  className="font-mono-tabular mt-1 w-full cursor-not-allowed rounded-xl border border-slate-200/80 bg-slate-100/80 px-3 py-2 text-xs text-slate-500 outline-none dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-400"
                />
              </label>

              <label className="block">
                <span className="font-semibold text-slate-600 dark:text-slate-300">
                  Label / Hostname <span className="font-normal text-slate-400">(optional)</span>
                </span>
                <input
                  value={blacklistModal.name}
                  onChange={(e) => setBlacklistModal({ ...blacklistModal, name: e.target.value })}
                  placeholder="e.g. unknown-phone"
                  maxLength={63}
                  className="mt-1 w-full rounded-xl border border-slate-200 bg-white/85 px-3 py-2 text-xs outline-none focus:border-rose-400 dark:border-white/10 dark:bg-white/[0.06]"
                />
              </label>

              <label className="block">
                <span className="font-semibold text-slate-600 dark:text-slate-300">
                  Reason / Note <span className="font-normal text-slate-400">(optional)</span>
                </span>
                <input
                  value={blacklistModal.note}
                  onChange={(e) => setBlacklistModal({ ...blacklistModal, note: e.target.value })}
                  placeholder="e.g. Unauthorized device"
                  maxLength={120}
                  className="mt-1 w-full rounded-xl border border-slate-200 bg-white/85 px-3 py-2 text-xs outline-none focus:border-rose-400 dark:border-white/10 dark:bg-white/[0.06]"
                />
              </label>

              {blacklistModal.hasStaticLease && (
                <div className="flex items-start gap-2 rounded-xl bg-amber-500/10 px-3 py-2 text-[11px] text-amber-700 dark:text-amber-300">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>
                    This device currently has a static DHCP lease. Blacklisting it will replace its static
                    IP reservation with a DHCP ignore rule.
                  </span>
                </div>
              )}

              {aclMode === 'disabled' && (
                <div className="flex items-start gap-2 rounded-xl bg-sky-500/10 px-3 py-2 text-[11px] text-sky-700 dark:text-sky-300">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>DHCP Access Control will automatically switch to Blacklist mode.</span>
                </div>
              )}

              {aclError && (
                <div className="flex items-start gap-2 rounded-xl bg-rose-500/12 px-3 py-2 text-[11px] font-medium text-rose-700 dark:text-rose-300">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{aclError}</span>
                </div>
              )}
            </div>

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={aclBusy}
                onClick={() => setBlacklistModal(null)}
                className="rounded-xl border border-slate-200/90 bg-white/80 px-3.5 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={aclBusy}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-rose-500 disabled:opacity-60"
              >
                <Ban className="h-3.5 w-3.5" />
                {aclBusy ? 'Blocking...' : 'Blacklist MAC'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Manual Add MAC to Whitelist / Blacklist Modal */}
      {manualAclModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-xs"
          onClick={() => !aclBusy && setManualAclModal(null)}
        >
          <form
            onSubmit={handleConfirmManualAcl}
            onClick={(e) => e.stopPropagation()}
            className="glass-panel-strong w-full max-w-md rounded-3xl p-5 shadow-2xl sm:p-6"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl ${
                    manualAclModal.tab === 'whitelist'
                      ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                      : 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                  }`}
                >
                  {manualAclModal.tab === 'whitelist' ? (
                    <ShieldCheck className="h-4.5 w-4.5" />
                  ) : (
                    <Ban className="h-4.5 w-4.5" />
                  )}
                </div>
                <div>
                  <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Add DHCP MAC Rule
                  </h4>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Pick a connected device or enter a MAC address manually
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={aclBusy}
                onClick={() => setManualAclModal(null)}
                className="rounded-xl p-1 text-slate-400 hover:bg-slate-900/5 hover:text-slate-600 dark:hover:bg-white/10"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-1 rounded-xl bg-slate-900/[0.05] p-1 dark:bg-white/[0.06]">
              <button
                type="button"
                onClick={() => {
                  setAclError(null)
                  setManualAclModal({ ...manualAclModal, tab: 'whitelist' })
                }}
                className={`rounded-lg py-1.5 text-xs font-semibold transition-colors ${
                  manualAclModal.tab === 'whitelist'
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
                }`}
              >
                Whitelist (Static IP)
              </button>
              <button
                type="button"
                onClick={() => {
                  setAclError(null)
                  setManualAclModal({ ...manualAclModal, tab: 'blacklist' })
                }}
                className={`rounded-lg py-1.5 text-xs font-semibold transition-colors ${
                  manualAclModal.tab === 'blacklist'
                    ? 'bg-rose-600 text-white shadow-xs'
                    : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
                }`}
              >
                Blacklist (Deny DHCP)
              </button>
            </div>

            <div className="mt-4 space-y-3 text-xs">
              {clients.length > 0 && (() => {
                const pickerClients = [...clients].sort((a, b) => {
                  if (a.active !== b.active) return a.active ? -1 : 1
                  return getClientDisplayName(a).localeCompare(getClientDisplayName(b), undefined, {
                    sensitivity: 'base',
                    numeric: true,
                  })
                })
                const selectedMacUpper = manualAclModal.mac.trim().toUpperCase()
                const matchedClient = pickerClients.find(
                  (c) => c.mac.toUpperCase() === selectedMacUpper
                )
                const handleClearPickedDevice = () => {
                  setAclError(null)
                  setManualAclModal({
                    ...manualAclModal,
                    mac: '',
                    ip: `${lanPrefixHint}.`,
                    name: '',
                  })
                }
                return (
                  <div className="block">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="manual-acl-device-picker"
                        className="font-semibold text-slate-600 dark:text-slate-300"
                      >
                        Pick from Connected Devices
                      </label>
                    </div>
                    <div className="mt-1 flex items-center gap-1.5">
                      <select
                        id="manual-acl-device-picker"
                        value={matchedClient ? matchedClient.mac : ''}
                        onChange={(e) => {
                          const chosenMac = e.target.value
                          if (!chosenMac) {
                            handleClearPickedDevice()
                            return
                          }
                          const chosen = pickerClients.find((c) => c.mac === chosenMac)
                          if (!chosen) return
                          setAclError(null)
                          const suggestedName =
                            chosen.staticLeaseName ||
                            chosen.alias ||
                            (chosen.hostname && chosen.hostname !== chosen.ip ? chosen.hostname : '')
                          setManualAclModal({
                            ...manualAclModal,
                            mac: chosen.mac.toUpperCase(),
                            ip: chosen.staticLeaseIp || chosen.ip || `${lanPrefixHint}.`,
                            name: suggestedName,
                          })
                        }}
                        className="w-full min-w-0 rounded-xl border border-slate-200 bg-white/85 px-3 py-2 text-xs text-slate-800 outline-none focus:border-indigo-400 dark:border-white/10 dark:bg-slate-900/90 dark:text-slate-100"
                      >
                        <option value="">
                          {matchedClient
                            ? '— Clear selection (enter MAC manually) —'
                            : '— Enter MAC manually or select a device —'}
                        </option>
                        {pickerClients.map((c) => {
                          const label = getClientDisplayName(c)
                          const statusTag = c.active ? 'Online' : 'Idle'
                          const flags: string[] = []
                          if (c.isCurrentAdmin) flags.push('This Device')
                          if (isClientStatic(c)) flags.push('Static')
                          if (isClientBlacklisted(c)) flags.push('Blacklisted')
                          const disabledForBlacklist =
                            manualAclModal.tab === 'blacklist' && Boolean(c.isCurrentAdmin)
                          return (
                            <option
                              key={c.mac}
                              value={c.mac}
                              disabled={disabledForBlacklist}
                            >
                              [{statusTag}] {label} — {c.ip} ({c.mac})
                              {flags.length > 0 ? ` · ${flags.join(', ')}` : ''}
                            </option>
                          )
                        })}
                      </select>
                      {matchedClient && (
                        <button
                          type="button"
                          onClick={handleClearPickedDevice}
                          title="Cancel selected device & reset fields"
                          aria-label="Clear selected device"
                          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white/85 text-slate-500 transition-colors hover:border-rose-400/50 hover:bg-rose-500/10 hover:text-rose-600 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-300 dark:hover:text-rose-300"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                )
              })()}

              <label className="block">
                <span className="font-semibold text-slate-600 dark:text-slate-300">MAC Address</span>
                <input
                  required
                  value={manualAclModal.mac}
                  onChange={(e) => setManualAclModal({ ...manualAclModal, mac: e.target.value })}
                  placeholder="AA:BB:CC:DD:EE:FF"
                  className="font-mono-tabular mt-1 w-full rounded-xl border border-slate-200 bg-white/85 px-3 py-2 text-xs uppercase outline-none focus:border-indigo-400 dark:border-white/10 dark:bg-white/[0.06]"
                />
              </label>

              {manualAclModal.tab === 'whitelist' && (
                <label className="block">
                  <span className="font-semibold text-slate-600 dark:text-slate-300">
                    Static IPv4 Address{' '}
                    <span className="font-mono-tabular font-normal text-slate-400">({lanCidr})</span>
                  </span>
                  <input
                    required
                    value={manualAclModal.ip}
                    onChange={(e) => setManualAclModal({ ...manualAclModal, ip: e.target.value })}
                    placeholder={`${lanPrefixHint}.150`}
                    className="font-mono-tabular mt-1 w-full rounded-xl border border-slate-200 bg-white/85 px-3 py-2 text-xs outline-none focus:border-emerald-400 dark:border-white/10 dark:bg-white/[0.06]"
                  />
                </label>
              )}

              <label className="block">
                <span className="font-semibold text-slate-600 dark:text-slate-300">
                  Hostname / Label <span className="font-normal text-slate-400">(optional)</span>
                </span>
                <input
                  value={manualAclModal.name}
                  onChange={(e) => setManualAclModal({ ...manualAclModal, name: e.target.value })}
                  placeholder={
                    manualAclModal.tab === 'whitelist' ? 'e.g. ip-camera-front' : 'e.g. blocked-guest'
                  }
                  maxLength={63}
                  className="mt-1 w-full rounded-xl border border-slate-200 bg-white/85 px-3 py-2 text-xs outline-none focus:border-indigo-400 dark:border-white/10 dark:bg-white/[0.06]"
                />
              </label>

              {manualAclModal.tab === 'blacklist' && (
                <label className="block">
                  <span className="font-semibold text-slate-600 dark:text-slate-300">
                    Reason / Note <span className="font-normal text-slate-400">(optional)</span>
                  </span>
                  <input
                    value={manualAclModal.note}
                    onChange={(e) => setManualAclModal({ ...manualAclModal, note: e.target.value })}
                    placeholder="e.g. Unauthorized client"
                    maxLength={120}
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-white/85 px-3 py-2 text-xs outline-none focus:border-rose-400 dark:border-white/10 dark:bg-white/[0.06]"
                  />
                </label>
              )}

              {aclError && (
                <div className="flex items-start gap-2 rounded-xl bg-rose-500/12 px-3 py-2 text-[11px] font-medium text-rose-700 dark:text-rose-300">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{aclError}</span>
                </div>
              )}
            </div>

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={aclBusy}
                onClick={() => setManualAclModal(null)}
                className="rounded-xl border border-slate-200/90 bg-white/80 px-3.5 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={aclBusy}
                className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold text-white shadow-sm disabled:opacity-60 ${
                  manualAclModal.tab === 'whitelist'
                    ? 'bg-emerald-600 hover:bg-emerald-500'
                    : 'bg-rose-600 hover:bg-rose-500'
                }`}
              >
                {manualAclModal.tab === 'whitelist' ? (
                  <>
                    <ShieldCheck className="h-3.5 w-3.5" />
                    {aclBusy ? 'Saving...' : 'Add to Whitelist'}
                  </>
                ) : (
                  <>
                    <Ban className="h-3.5 w-3.5" />
                    {aclBusy ? 'Saving...' : 'Add to Blacklist'}
                  </>
                )}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Edit Device Alias & Category Icon Modal */}
      {editingClient && (() => {
        const PreviewIcon = resolveClientIcon({
          hostname: editingClient.hostname,
          alias: aliasInput || undefined,
          icon: iconInput || undefined,
        })
        const hasExistingMeta = Boolean(
          editingClient.alias || editingClient.icon || editingClient.notes
        )
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <div
              className="absolute inset-0 bg-slate-950/45 backdrop-blur-sm"
              onClick={() => setEditingClient(null)}
            />
            <form
              onSubmit={(e) => void handleSubmitMeta(e)}
              className="glass-panel-strong relative z-10 w-full max-w-md rounded-3xl bg-white/[0.97] p-5 shadow-2xl dark:bg-slate-900/[0.97] sm:p-6"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-sky-500/12 text-sky-600 ring-1 ring-sky-500/20 dark:text-sky-400">
                    <PreviewIcon className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <h4 className="truncate text-sm font-semibold text-slate-900 dark:text-white">
                      Rename &amp; Tag Device
                    </h4>
                    <p className="font-mono-tabular truncate text-[11px] text-slate-500 dark:text-slate-400">
                      {editingClient.ip} · {editingClient.mac}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setEditingClient(null)}
                  aria-label="Close modal"
                  className="rounded-xl p-1.5 text-slate-400 hover:bg-slate-900/5 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="mt-4 space-y-4">
                {/* Friendly Alias Input */}
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <label className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                      Friendly Alias
                    </label>
                    {aliasInput && (
                      <button
                        type="button"
                        onClick={() => setAliasInput('')}
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-600 hover:underline dark:text-sky-400"
                      >
                        <RotateCcw className="h-3 w-3" />
                        Reset to DHCP ({editingClient.hostname})
                      </button>
                    )}
                  </div>
                  <input
                    type="text"
                    maxLength={48}
                    autoFocus
                    value={aliasInput}
                    onChange={(e) => setAliasInput(e.target.value)}
                    placeholder={`e.g. Living Room TV (DHCP: ${editingClient.hostname})`}
                    className="w-full rounded-xl border border-slate-200 bg-white/90 px-3 py-2 text-xs text-slate-900 placeholder-slate-400 outline-none focus:border-sky-400 focus:ring-2 focus:ring-sky-500/15 dark:border-white/12 dark:bg-white/[0.06] dark:text-white"
                  />
                </div>

                {/* Category Icon Grid */}
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <label className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                      Device Category Icon
                    </label>
                    <span className="text-[10.5px] text-slate-400">
                      {iconInput ? DEVICE_ICON_OPTIONS.find((o) => o.id === iconInput)?.label : 'Auto-detected'}
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-5">
                    <button
                      type="button"
                      onClick={() => setIconInput('')}
                      className={`flex flex-col items-center justify-center gap-1 rounded-xl border px-1.5 py-2 text-[10px] font-medium transition-colors ${
                        iconInput === ''
                          ? 'border-sky-400 bg-sky-500/12 text-sky-700 dark:text-sky-300'
                          : 'border-slate-200/80 bg-white/60 text-slate-600 hover:border-slate-300 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300'
                      }`}
                    >
                      <Sparkles className="h-4 w-4" />
                      <span className="truncate">Auto</span>
                    </button>
                    {DEVICE_ICON_OPTIONS.map((opt) => {
                      const OptIcon = opt.icon
                      const active = iconInput === opt.id
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setIconInput(opt.id)}
                          className={`flex flex-col items-center justify-center gap-1 rounded-xl border px-1.5 py-2 text-[10px] font-medium transition-colors ${
                            active
                              ? 'border-sky-400 bg-sky-500/12 text-sky-700 dark:text-sky-300'
                              : 'border-slate-200/80 bg-white/60 text-slate-600 hover:border-slate-300 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300'
                          }`}
                        >
                          <OptIcon className="h-4 w-4" />
                          <span className="w-full truncate text-center">{opt.label.split(' /')[0]}</span>
                        </button>
                      )
                    })}
                  </div>
                </div>

                {/* Optional Notes */}
                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Short Note <span className="font-normal text-slate-400">(optional)</span>
                  </label>
                  <input
                    type="text"
                    maxLength={80}
                    value={notesInput}
                    onChange={(e) => setNotesInput(e.target.value)}
                    placeholder="e.g. Living Room, Work Laptop, Kids iPad"
                    className="w-full rounded-xl border border-slate-200 bg-white/90 px-3 py-2 text-xs text-slate-900 placeholder-slate-400 outline-none focus:border-sky-400 focus:ring-2 focus:ring-sky-500/15 dark:border-white/12 dark:bg-white/[0.06] dark:text-white"
                  />
                </div>
              </div>

              <div className="mt-5 flex items-center justify-between gap-2 border-t border-slate-200/70 pt-4 dark:border-white/10">
                {hasExistingMeta ? (
                  <button
                    type="button"
                    disabled={savingMeta}
                    onClick={() => void handleClearMeta()}
                    className="rounded-xl px-2.5 py-1.5 text-xs font-semibold text-rose-600 hover:bg-rose-500/10 disabled:opacity-50 dark:text-rose-400"
                  >
                    Clear All
                  </button>
                ) : (
                  <span />
                )}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingClient(null)}
                    className="rounded-xl px-3.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-900/5 dark:text-slate-300 dark:hover:bg-white/10"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingMeta}
                    className="rounded-xl bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-sky-500 disabled:opacity-60"
                  >
                    {savingMeta ? 'Saving...' : 'Save'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        )
      })()}
    </div>
  )
}
