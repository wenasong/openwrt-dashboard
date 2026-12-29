import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  AlertTriangle,
  Bell,
  Camera,
  Check,
  ExternalLink,
  LogOut,
  Menu,
  Monitor,
  Moon,
  Network,
  RefreshCw,
  Search,
  Server,
  Sun,
  TerminalSquare,
  X,
} from 'lucide-react'
import type {
  ArmMiniServer,
  DashboardSnapshot,
  IpCamera,
  NavSection,
  QuickAppLink,
  ThemeMode,
} from '../types/dashboard'
import { getLinkTarget, resolveRouterLink } from '../services/routerLinks'
import { formatAlertTimestamp } from '../utils/alertCenter'
import type { NotificationHistoryEntry } from '../utils/alertCenter'
import { getClientDisplayName, resolveClientIcon } from '../utils/deviceIcons'

const GITHUB_REPO_URL = 'https://github.com/wenasong/openwrt-dashboard'

interface TopBarProps {
  section: NavSection
  searchQuery: string
  onSearchChange: (value: string) => void
  themeMode: ThemeMode
  resolvedDark: boolean
  onChangeTheme: (mode: ThemeMode) => void
  onRefresh: () => void
  isRefreshing: boolean
  source: 'live' | 'fallback'
  onOpenMobileMenu: () => void
  lastUpdated: string
  routerModel?: string
  routerIp?: string
  routerUrl?: string
  snapshot: DashboardSnapshot
  quickApps: QuickAppLink[]
  onSelectSection: (section: NavSection) => void
  onInspectServer: (server: ArmMiniServer) => void
  onInspectCamera: (camera: IpCamera) => void
  onLogout: () => void
  username?: string
  alertHistory: NotificationHistoryEntry[]
  unreadAlertsCount: number
  onMarkAlertRead: (eventKey: string) => void
  onMarkAllAlertsRead: () => void
  onOpenNotificationsTab: (tab: 'settings' | 'history') => void
}

const SECTION_META: Record<NavSection, { title: string; subtitle: string }> = {
  overview: {
    title: 'Router & Homelab Overview',
    subtitle: 'OpenWrt Router · Mini Server Fleet',
  },
  servers: {
    title: 'Mini Servers',
    subtitle: 'LAN mini server fleet health, metrics & hosted services',
  },
  cameras: {
    title: 'IP Cameras (CCTV)',
    subtitle: 'LAN IP cameras, RTSP/ONVIF streams & live reachability',
  },
  network: {
    title: 'Network & Connected Clients',
    subtitle: 'Multi-WAN / LTE / LAN Bridge interfaces, speedtest, and DHCP access control',
  },
  topology: {
    title: 'Network Topology',
    subtitle: 'Interactive physical port map, Multi-WAN uplinks, L2 switches & wireless mesh',
  },
  system: {
    title: 'System, Schedules & Updates',
    subtitle: 'Running OpenWrt daemons, storage mounts, schedules, backup, and OTA updates',
  },
  notifications: {
    title: 'Notifications & Alerts',
    subtitle: 'Live alert timeline, Telegram / ntfy / Discord webhooks & custom templates',
  },
  settings: {
    title: 'Connection & Deployment',
    subtitle: 'Configure router API, quick apps, and LuCI installation',
  },
}

export const TopBar: React.FC<TopBarProps> = ({
  section,
  searchQuery,
  onSearchChange,
  themeMode,
  resolvedDark,
  onChangeTheme,
  onRefresh,
  isRefreshing,
  source,
  onOpenMobileMenu,
  lastUpdated,
  routerModel,
  routerIp,
  routerUrl,
  snapshot,
  quickApps,
  onSelectSection,
  onInspectServer,
  onInspectCamera,
  onLogout,
  username,
  alertHistory,
  unreadAlertsCount,
  onMarkAlertRead,
  onMarkAllAlertsRead,
  onOpenNotificationsTab,
}) => {
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false)
  const [dropdownOpen, setDropdownOpen] = useState(false)
  const [alertsOpen, setAlertsOpen] = useState(false)
  const [themeMenuOpen, setThemeMenuOpen] = useState(false)
  const headerRef = useRef<HTMLElement>(null)
  const desktopSearchRef = useRef<HTMLInputElement>(null)

  const activeAlerts = useMemo(
    () => alertHistory.filter((entry) => entry.status === 'active'),
    [alertHistory]
  )

  const baseMeta = SECTION_META[section]
  const activeHost =
    routerIp ||
    (routerUrl ? routerUrl.replace(/^https?:\/\//, '').replace(/\/.*$/, '') : '')
  const meta = {
    title: baseMeta.title,
    subtitle:
      section === 'overview' && routerModel
        ? `${routerModel} · Mini Server Fleet`
        : section === 'settings' && activeHost
          ? `Configure ${activeHost} API, quick apps, and LuCI installation`
          : baseMeta.subtitle,
  }

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (headerRef.current && !headerRef.current.contains(e.target as Node)) {
        setDropdownOpen(false)
        setAlertsOpen(false)
        setThemeMenuOpen(false)
      }
    }
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDropdownOpen(false)
        setAlertsOpen(false)
        setThemeMenuOpen(false)
        return
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setDropdownOpen(true)
        if (window.innerWidth < 768) {
          setMobileSearchOpen(true)
        } else {
          desktopSearchRef.current?.focus()
          desktopSearchRef.current?.select()
        }
      }
    }
    document.addEventListener('mousedown', handleOutside)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('mousedown', handleOutside)
      document.removeEventListener('keydown', handleKey)
    }
  }, [])

  const trimmedQuery = searchQuery.trim().toLowerCase()

  const searchResults = useMemo(() => {
    if (!trimmedQuery) {
      return {
        servers: [],
        cameras: [],
        clients: [],
        interfaces: [],
        processes: [],
        logs: [],
        apps: [],
        total: 0,
      }
    }
    const servers = snapshot.servers
      .filter((s) => {
        const services = Array.isArray(s.services) ? s.services : []
        const tags = Array.isArray(s.tags) ? s.tags : []
        return (
          s.name.toLowerCase().includes(trimmedQuery) ||
          s.hostname.toLowerCase().includes(trimmedQuery) ||
          s.ip.toLowerCase().includes(trimmedQuery) ||
          s.model.toLowerCase().includes(trimmedQuery) ||
          s.role.toLowerCase().includes(trimmedQuery) ||
          tags.some((t) => t.toLowerCase().includes(trimmedQuery)) ||
          services.some(
            (svc) =>
              svc.name.toLowerCase().includes(trimmedQuery) ||
              String(svc.port).includes(trimmedQuery)
          )
        )
      })
      .slice(0, 5)

    const cameras = (snapshot.cameras ?? [])
      .filter((c) => {
        const tags = Array.isArray(c.tags) ? c.tags : []
        return (
          c.name.toLowerCase().includes(trimmedQuery) ||
          c.location.toLowerCase().includes(trimmedQuery) ||
          c.ip.toLowerCase().includes(trimmedQuery) ||
          c.brand.toLowerCase().includes(trimmedQuery) ||
          c.model.toLowerCase().includes(trimmedQuery) ||
          tags.some((t) => t.toLowerCase().includes(trimmedQuery))
        )
      })
      .slice(0, 5)

    const clients = snapshot.clients
      .filter(
        (c) =>
          c.hostname.toLowerCase().includes(trimmedQuery) ||
          (c.alias ?? '').toLowerCase().includes(trimmedQuery) ||
          c.ip.toLowerCase().includes(trimmedQuery) ||
          c.mac.toLowerCase().includes(trimmedQuery)
      )
      .slice(0, 5)

    const interfaces = snapshot.interfaces
      .filter(
        (i) =>
          i.name.toLowerCase().includes(trimmedQuery) ||
          i.device.toLowerCase().includes(trimmedQuery) ||
          i.ipv4.toLowerCase().includes(trimmedQuery) ||
          i.protocol.toLowerCase().includes(trimmedQuery)
      )
      .slice(0, 4)

    const processes = snapshot.processes
      .filter(
        (p) =>
          p.command.toLowerCase().includes(trimmedQuery) ||
          String(p.pid).includes(trimmedQuery) ||
          p.user.toLowerCase().includes(trimmedQuery)
      )
      .slice(0, 4)

    const logs = snapshot.logs
      .filter(
        (l) =>
          l.daemon.toLowerCase().includes(trimmedQuery) ||
          l.message.toLowerCase().includes(trimmedQuery)
      )
      .slice(0, 4)

    const apps = quickApps
      .filter(
        (a) =>
          a.name.toLowerCase().includes(trimmedQuery) ||
          a.subtitle.toLowerCase().includes(trimmedQuery)
      )
      .slice(0, 4)

    const total =
      servers.length +
      cameras.length +
      clients.length +
      interfaces.length +
      processes.length +
      logs.length +
      apps.length

    return { servers, cameras, clients, interfaces, processes, logs, apps, total }
  }, [trimmedQuery, snapshot, quickApps])

  const showResults = dropdownOpen && trimmedQuery.length > 0

  return (
    <header
      ref={headerRef}
      className="glass-navbar sticky top-2 z-30 mb-5 rounded-2xl px-3 py-2.5 sm:top-3 sm:px-5 sm:py-3"
    >
      <div className="flex flex-nowrap items-center justify-between gap-2 sm:gap-3">
        <div className="flex min-w-0 flex-1 items-center gap-2.5 sm:gap-3">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200/80 bg-white/75 text-slate-700 transition-all duration-150 hover:bg-white hover:text-slate-950 active:scale-95 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-200 dark:hover:bg-white/[0.1] lg:hidden"
            aria-label="Open menu"
          >
            <Menu className="h-4 w-4" />
          </button>
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-[14px] font-semibold tracking-tight text-slate-900 dark:text-white sm:text-base">
              {meta.title}
            </h2>
            <p className="hidden truncate text-xs text-slate-600 dark:text-slate-400 sm:block">
              {meta.subtitle}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          {/* Desktop Global Search */}
          <div className="relative hidden md:block">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-500 dark:text-slate-400" />
            <input
              ref={desktopSearchRef}
              type="text"
              value={searchQuery}
              onFocus={() => setDropdownOpen(true)}
              onChange={(e) => {
                onSearchChange(e.target.value)
                setDropdownOpen(true)
              }}
              placeholder="Search servers, IPs, logs..."
              aria-label="Search servers, IPs, logs"
              className="h-9 w-52 rounded-xl border border-slate-200/90 bg-slate-100/85 pr-12 pl-8.5 text-xs text-slate-900 placeholder-slate-500 outline-none transition-all duration-150 hover:border-slate-300 focus:w-64 focus:border-sky-400 focus:bg-white focus:ring-2 focus:ring-sky-400/25 dark:border-white/12 dark:bg-white/[0.07] dark:text-slate-100 dark:placeholder-slate-400 dark:hover:border-white/20 dark:focus:border-sky-400/80 dark:focus:bg-white/[0.11] dark:focus:ring-sky-400/25"
            />
            {searchQuery ? (
              <button
                type="button"
                onClick={() => {
                  onSearchChange('')
                  setDropdownOpen(false)
                }}
                aria-label="Clear search"
                className="absolute top-1/2 right-2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-slate-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : (
              <kbd className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 rounded-md border border-slate-200/90 bg-white/90 px-1.5 py-0.5 font-mono-tabular text-[10px] font-semibold text-slate-600 shadow-2xs dark:border-white/12 dark:bg-white/[0.08] dark:text-slate-300">
                ⌘K
              </kbd>
            )}
          </div>

          {/* Mobile Search Toggle */}
          <button
            type="button"
            onClick={() => {
              setMobileSearchOpen((open) => !open)
              setDropdownOpen(true)
            }}
            title="Search servers, clients, logs"
            className={`flex h-9 w-9 items-center justify-center rounded-xl border transition-all duration-150 active:scale-95 md:hidden ${
              mobileSearchOpen || searchQuery
                ? 'border-sky-400/70 bg-sky-500/12 text-sky-700 dark:text-sky-300'
                : 'border-slate-200/85 bg-white/75 text-slate-600 hover:bg-white hover:text-slate-900 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-300 dark:hover:bg-white/[0.1]'
            }`}
            aria-label="Toggle search"
            aria-expanded={mobileSearchOpen}
          >
            <Search className="h-4 w-4" />
          </button>

          {/* Status Badge */}
          <div
            title={source === 'live' ? `Connected · Synced ${lastUpdated}` : `Last synced ${lastUpdated}`}
            className="hidden h-9 items-center gap-2 rounded-xl border border-slate-200/85 bg-white/75 px-3 text-xs font-medium text-slate-700 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-200 sm:flex"
          >
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                source === 'live'
                  ? 'bg-emerald-500 animate-pulse-dot shadow-[0_0_6px_rgba(16,185,129,0.65)]'
                  : 'bg-sky-500 animate-pulse-dot shadow-[0_0_6px_rgba(14,165,233,0.65)]'
              }`}
            />
            <span className="font-mono-tabular text-[11px]">{lastUpdated}</span>
          </div>

          {/* Active Alerts Bell */}
          <button
            type="button"
            onClick={() => {
              const nextOpen = !alertsOpen
              setAlertsOpen(nextOpen)
              setDropdownOpen(false)
              setThemeMenuOpen(false)
              if (nextOpen && unreadAlertsCount > 0) {
                onMarkAllAlertsRead()
              }
            }}
            title={
              unreadAlertsCount > 0
                ? `${unreadAlertsCount} unread alert(s)`
                : activeAlerts.length > 0
                ? `${activeAlerts.length} active alert(s) (read)`
                : 'No active alerts'
            }
            className={`relative flex h-9 w-9 items-center justify-center rounded-xl border transition-all duration-150 active:scale-95 ${
              unreadAlertsCount > 0
                ? 'border-amber-400/70 bg-amber-500/12 text-amber-700 dark:text-amber-300'
                : alertsOpen
                  ? 'border-sky-400/70 bg-sky-500/12 text-sky-700 dark:text-sky-300'
                  : 'border-slate-200/85 bg-white/75 text-slate-600 hover:bg-white hover:text-sky-600 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-300 dark:hover:bg-white/[0.1] dark:hover:text-sky-300'
            }`}
            aria-label="System alerts"
            aria-expanded={alertsOpen}
            aria-haspopup="true"
          >
            <Bell className="h-4 w-4" />
            {unreadAlertsCount > 0 && (
              <span className="font-mono-tabular absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 text-[9.5px] font-bold text-white shadow-xs ring-2 ring-white dark:ring-slate-900">
                {unreadAlertsCount}
              </span>
            )}
          </button>

          {/* Manual Refresh */}
          <button
            type="button"
            onClick={onRefresh}
            title={`Last synced: ${lastUpdated}`}
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200/85 bg-white/75 text-slate-600 transition-all duration-150 hover:bg-white hover:text-sky-600 active:scale-95 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-300 dark:hover:bg-white/[0.1] dark:hover:text-sky-300"
            aria-label="Refresh telemetry"
          >
            <RefreshCw className={`h-4 w-4 ${isRefreshing ? 'animate-spin text-sky-500' : ''}`} />
          </button>

          {/* Theme Switcher (Light / Dark / Auto) */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setThemeMenuOpen((o) => !o)
                setAlertsOpen(false)
                setDropdownOpen(false)
              }}
              title={
                themeMode === 'auto'
                  ? `Theme: Auto (${resolvedDark ? 'Dark' : 'Light'})`
                  : `Theme: ${themeMode === 'dark' ? 'Dark' : 'Light'}`
              }
              className={`flex h-9 min-w-9 items-center justify-center gap-1.5 rounded-xl border px-2.5 transition-all duration-150 active:scale-95 ${
                themeMenuOpen
                  ? 'border-sky-400/70 bg-sky-500/12 text-sky-700 dark:text-sky-300'
                  : 'border-slate-200/85 bg-white/75 text-slate-600 hover:bg-white hover:text-slate-900 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-200 dark:hover:bg-white/[0.1] dark:hover:text-white'
              }`}
              aria-label="Choose color theme"
              aria-expanded={themeMenuOpen}
              aria-haspopup="menu"
            >
              {themeMode === 'auto' ? (
                <Monitor className="h-4 w-4 text-sky-600 dark:text-sky-400" />
              ) : themeMode === 'dark' ? (
                <Moon className="h-4 w-4 text-indigo-400" />
              ) : (
                <Sun className="h-4 w-4 text-amber-500" />
              )}
              {themeMode === 'auto' && (
                <span className="hidden text-[11px] font-semibold text-slate-700 dark:text-slate-200 sm:inline">
                  Auto
                </span>
              )}
            </button>

            {themeMenuOpen && (
              <div
                role="menu"
                className="glass-dropdown absolute right-0 top-full z-40 mt-2 w-48 rounded-2xl p-1.5"
              >
                {(
                  [
                    { id: 'light', label: 'Light', sub: 'Crisp Light Glass', icon: Sun },
                    { id: 'dark', label: 'Dark', sub: 'Deep Slate Glass', icon: Moon },
                    {
                      id: 'auto',
                      label: 'Auto',
                      sub: `System (${resolvedDark ? 'Dark' : 'Light'})`,
                      icon: Monitor,
                    },
                  ] as const
                ).map((opt) => {
                  const OptIcon = opt.icon
                  const selected = themeMode === opt.id
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={selected}
                      onClick={() => {
                        onChangeTheme(opt.id)
                        setThemeMenuOpen(false)
                      }}
                      className={`flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-xs transition-colors ${
                        selected
                          ? 'bg-sky-500/12 text-sky-800 dark:bg-sky-400/15 dark:text-sky-200'
                          : 'text-slate-700 hover:bg-slate-900/[0.045] dark:text-slate-200 dark:hover:bg-white/[0.06]'
                      }`}
                    >
                      <span className="flex items-center gap-2.5">
                        <OptIcon className="h-3.5 w-3.5 shrink-0" />
                        <span>
                          <span className="block font-semibold leading-tight">{opt.label}</span>
                          <span className="block text-[10.5px] text-slate-600 dark:text-slate-400">
                            {opt.sub}
                          </span>
                        </span>
                      </span>
                      {selected && <Check className="h-3.5 w-3.5 shrink-0 text-sky-600 dark:text-sky-400" />}
                    </button>
                  )
                })}
              </div>
            )}
          </div>

          {/* GitHub Repository Link */}
          <a
            href={GITHUB_REPO_URL}
            target="_blank"
            rel="noreferrer"
            title="OpenWrt Dashboard on GitHub"
            aria-label="OpenWrt Dashboard on GitHub"
            className="hidden h-9 w-9 items-center justify-center rounded-xl border border-slate-200/85 bg-white/75 text-slate-600 transition-all duration-150 hover:bg-white hover:text-slate-950 active:scale-95 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-300 dark:hover:bg-white/[0.1] dark:hover:text-white sm:flex"
          >
            <svg viewBox="0 0 24 24" fill="currentColor" className="h-4 w-4" aria-hidden="true">
              <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z" />
            </svg>
          </a>

          {/* Logout */}
          <button
            type="button"
            onClick={onLogout}
            title={username ? `Sign out (${username})` : 'Sign out'}
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200/85 bg-white/75 text-slate-600 transition-all duration-150 hover:border-rose-400/60 hover:bg-rose-500/10 hover:text-rose-600 active:scale-95 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-300 dark:hover:border-rose-400/40 dark:hover:bg-rose-500/15 dark:hover:text-rose-400"
            aria-label="Sign out"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Expandable Mobile Search Bar */}
      {mobileSearchOpen && (
        <div className="relative mt-2.5 md:hidden">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-500 dark:text-slate-400" />
          <input
            type="text"
            autoFocus
            value={searchQuery}
            onFocus={() => setDropdownOpen(true)}
            onChange={(e) => {
              onSearchChange(e.target.value)
              setDropdownOpen(true)
            }}
            placeholder="Search servers, IPs, ports, clients, logs..."
            aria-label="Search servers, IPs, ports, clients, logs"
            className="h-9 w-full rounded-xl border border-slate-200/90 bg-white/85 pr-9 pl-8.5 text-xs text-slate-900 placeholder-slate-500 outline-none transition-all focus:border-sky-400 focus:bg-white focus:ring-2 focus:ring-sky-400/25 dark:border-white/12 dark:bg-white/[0.08] dark:text-slate-100 dark:placeholder-slate-400 dark:focus:border-sky-400/80 dark:focus:bg-white/[0.12]"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => {
                onSearchChange('')
                setDropdownOpen(false)
              }}
              aria-label="Clear search"
              className="absolute top-1/2 right-2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-md text-slate-500 hover:bg-slate-200/70 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-slate-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Active Alerts Dropdown */}
      {alertsOpen && (
        <div className="glass-dropdown absolute right-0 top-full z-40 mt-2 w-[calc(100vw-1.5rem)] max-w-sm rounded-2xl p-3 sm:w-96">
          <div className="mb-2 flex items-center justify-between border-b border-slate-200/70 px-1 pb-2 dark:border-white/[0.08]">
            <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              Active Health Alerts ({activeAlerts.length})
            </span>
            <button
              type="button"
              onClick={() => {
                onOpenNotificationsTab('settings')
                setAlertsOpen(false)
              }}
              className="rounded-md px-1.5 py-0.5 text-[11px] font-semibold text-sky-700 hover:underline dark:text-sky-400"
            >
              Bot Settings
            </button>
          </div>
          {activeAlerts.length === 0 ? (
            <p className="rounded-xl border border-emerald-500/20 bg-emerald-500/10 px-3 py-2.5 text-xs font-medium text-emerald-800 dark:text-emerald-300">
              All router sensors, mini servers, and IP cameras look healthy.
            </p>
          ) : (
            <div className="max-h-72 space-y-1 overflow-y-auto pr-0.5">
              {activeAlerts.map((a) => (
                <button
                  key={a.eventKey}
                  type="button"
                  onClick={() => {
                    onMarkAlertRead(a.eventKey)
                    onSelectSection(a.target)
                    setAlertsOpen(false)
                  }}
                  className="flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs transition-colors hover:bg-slate-900/[0.045] dark:hover:bg-white/[0.06]"
                >
                  <AlertTriangle
                    className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                      a.severity === 'crit' ? 'text-rose-500' : 'text-amber-500'
                    }`}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold text-slate-900 dark:text-slate-100">{a.title}</div>
                    <div className="truncate text-[11px] text-slate-600 dark:text-slate-400">
                      {a.detail}
                    </div>
                    <div className="mt-0.5 text-[10px] text-slate-500 dark:text-slate-400">
                      {formatAlertTimestamp(a.firstSeenAt)}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}

          <div className="mt-2.5 flex items-center justify-between border-t border-slate-200/70 px-1 pt-2 dark:border-white/[0.08]">
            <span className="text-[10.5px] text-slate-500 dark:text-slate-400">
              {alertHistory.length} event{alertHistory.length === 1 ? '' : 's'} logged
            </span>
            <button
              type="button"
              onClick={() => {
                onOpenNotificationsTab('history')
                setAlertsOpen(false)
              }}
              className="text-[11px] font-semibold text-sky-700 hover:underline dark:text-sky-400"
            >
              View Alert History →
            </button>
          </div>
        </div>
      )}

      {/* Global Search Quick-Jump Results Panel */}
      {showResults && (
        <div className="glass-dropdown absolute right-0 left-0 top-full z-40 mt-2 max-h-[65vh] overflow-y-auto rounded-2xl p-3">
          <div className="mb-2.5 flex items-center justify-between border-b border-slate-200/70 px-1.5 pb-2 text-[11px] text-slate-600 dark:border-white/[0.08] dark:text-slate-400">
            <span>
              {searchResults.total > 0
                ? `${searchResults.total} matching item${searchResults.total === 1 ? '' : 's'} across dashboard`
                : `No matches for "${searchQuery.trim()}"`}
            </span>
            <button
              type="button"
              onClick={() => setDropdownOpen(false)}
              className="rounded-md px-1.5 py-0.5 text-[11px] font-semibold text-sky-700 hover:underline dark:text-sky-400"
            >
              Close
            </button>
          </div>

          {searchResults.servers.length > 0 && (
            <div className="mb-2.5">
              <div className="mb-1 px-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                Mini Servers
              </div>
              <div className="space-y-1">
                {searchResults.servers.map((srv) => (
                  <button
                    key={srv.id}
                    type="button"
                    onClick={() => {
                      onInspectServer(srv)
                      setDropdownOpen(false)
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition-colors hover:bg-sky-500/10"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Server className="h-3.5 w-3.5 shrink-0 text-indigo-500 dark:text-indigo-400" />
                      <span className="truncate font-semibold text-slate-900 dark:text-slate-100">
                        {srv.name}
                      </span>
                      <span className="font-mono-tabular shrink-0 text-[11px] text-sky-700 dark:text-sky-400">
                        {srv.ip}
                      </span>
                    </span>
                    <span className="font-mono-tabular shrink-0 text-[10.5px] text-slate-600 dark:text-slate-400">
                      {srv.tempC}°C · {srv.status}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {searchResults.cameras.length > 0 && (
            <div className="mb-2.5">
              <div className="mb-1 px-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                IP Cameras
              </div>
              <div className="space-y-1">
                {searchResults.cameras.map((cam) => (
                  <button
                    key={cam.id}
                    type="button"
                    onClick={() => {
                      onInspectCamera(cam)
                      setDropdownOpen(false)
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition-colors hover:bg-sky-500/10"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Camera className="h-3.5 w-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
                      <span className="truncate font-semibold text-slate-900 dark:text-slate-100">
                        {cam.name}
                      </span>
                      <span className="font-mono-tabular shrink-0 text-[11px] text-sky-700 dark:text-sky-400">
                        {cam.ip}
                      </span>
                    </span>
                    <span className="shrink-0 text-[10.5px] text-slate-600 dark:text-slate-400">
                      {cam.location || cam.brand} · {cam.status}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {searchResults.clients.length > 0 && (
            <div className="mb-2.5">
              <div className="mb-1 px-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                LAN Clients
              </div>
              <div className="space-y-1">
                {searchResults.clients.map((c) => {
                  const ClientIcon = resolveClientIcon(c)
                  const displayName = getClientDisplayName(c)
                  const hasAlias = Boolean(
                    c.alias && c.alias.trim() !== '' && c.alias.trim() !== c.hostname
                  )
                  return (
                    <button
                      key={`${c.ip}-${c.mac}`}
                      type="button"
                      onClick={() => {
                        onSelectSection('network')
                        setDropdownOpen(false)
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition-colors hover:bg-sky-500/10"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <ClientIcon className="h-3.5 w-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
                        <span className="truncate font-medium text-slate-900 dark:text-slate-100">
                          {displayName}
                        </span>
                        {hasAlias && (
                          <span className="hidden truncate font-mono-tabular text-[10.5px] text-slate-500 dark:text-slate-400 sm:inline">
                            ({c.hostname})
                          </span>
                        )}
                        <span className="font-mono-tabular shrink-0 text-[11px] text-slate-600 dark:text-slate-400">
                          {c.ip}
                        </span>
                      </span>
                      <span className="font-mono-tabular hidden shrink-0 text-[10.5px] text-slate-600 dark:text-slate-400 sm:inline">
                        {c.mac}
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          {searchResults.interfaces.length > 0 && (
            <div className="mb-2.5">
              <div className="mb-1 px-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                Network Interfaces
              </div>
              <div className="space-y-1">
                {searchResults.interfaces.map((i) => (
                  <button
                    key={i.id}
                    type="button"
                    onClick={() => {
                      onSelectSection('network')
                      setDropdownOpen(false)
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition-colors hover:bg-sky-500/10"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Network className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      <span className="truncate font-medium text-slate-900 dark:text-slate-100">
                        {i.name} ({i.device})
                      </span>
                    </span>
                    <span className="font-mono-tabular shrink-0 text-[11px] text-slate-600 dark:text-slate-400">
                      {i.ipv4}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {searchResults.processes.length > 0 && (
            <div className="mb-2.5">
              <div className="mb-1 px-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                Processes
              </div>
              <div className="space-y-1">
                {searchResults.processes.map((p) => (
                  <button
                    key={p.pid}
                    type="button"
                    onClick={() => {
                      onSelectSection('system')
                      setDropdownOpen(false)
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition-colors hover:bg-sky-500/10"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Activity className="h-3.5 w-3.5 shrink-0 text-indigo-500 dark:text-indigo-400" />
                      <span className="truncate font-mono-tabular text-[11px] text-slate-800 dark:text-slate-200">
                        {p.command}
                      </span>
                    </span>
                    <span className="font-mono-tabular shrink-0 text-[10.5px] text-slate-600 dark:text-slate-400">
                      PID {p.pid}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {searchResults.logs.length > 0 && (
            <div className="mb-2.5">
              <div className="mb-1 px-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                System Logs
              </div>
              <div className="space-y-1">
                {searchResults.logs.map((l) => (
                  <button
                    key={l.id}
                    type="button"
                    onClick={() => {
                      onSelectSection('system')
                      setDropdownOpen(false)
                    }}
                    className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition-colors hover:bg-sky-500/10"
                  >
                    <TerminalSquare className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    <span className="shrink-0 font-mono-tabular text-[11px] font-semibold text-slate-800 dark:text-slate-200">
                      {l.daemon}
                    </span>
                    <span className="truncate text-[11px] text-slate-600 dark:text-slate-400">
                      {l.message}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {searchResults.apps.length > 0 && (
            <div>
              <div className="mb-1 px-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                Shortcuts
              </div>
              <div className="space-y-1">
                {searchResults.apps.map((app) => {
                  const href = resolveRouterLink(app.url, routerUrl, snapshot.luciPaths)
                  const target = getLinkTarget(href)
                  return (
                    <a
                      key={app.id}
                      href={href}
                      target={target}
                      rel={target === '_blank' ? 'noreferrer' : undefined}
                      onClick={() => setDropdownOpen(false)}
                      className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-xs transition-colors hover:bg-sky-500/10"
                    >
                      <span className="truncate font-medium text-slate-900 dark:text-slate-100">
                        {app.name}{' '}
                        <span className="text-slate-600 dark:text-slate-400">· {app.subtitle}</span>
                      </span>
                      <ExternalLink className="h-3 w-3 shrink-0 text-slate-500 dark:text-slate-400" />
                    </a>
                  )
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </header>
  )
}
