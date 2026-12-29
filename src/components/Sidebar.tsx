import React from 'react'
import {
  Activity,
  Bell,
  Camera,
  Cpu,
  ExternalLink,
  GitFork,
  HardDrive,
  LayoutDashboard,
  LogOut,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Router,
  Server,
  Settings,
  Shield,
  Terminal,
  Wifi,
  X,
} from 'lucide-react'
import type { DashboardUpdateInfo, LuciPaths, NavSection } from '../types/dashboard'
import { CURRENT_APP_VERSION, CURRENT_GIT_SHA } from '../services/api'
import {
  getActiveRouterOrigin,
  getLinkTarget,
  isEmbeddedInFrame,
} from '../services/routerLinks'

const GITHUB_REPO_URL = 'https://github.com/wenasong/openwrt-dashboard'
const GITHUB_RELEASES_URL = `${GITHUB_REPO_URL}/releases`
const APP_VERSION = CURRENT_APP_VERSION
const GIT_SHA = CURRENT_GIT_SHA

const GitHubMark: React.FC<{ className?: string }> = ({ className = 'h-3.5 w-3.5' }) => (
  <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
    <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z" />
  </svg>
)

interface SidebarProps {
  active: NavSection
  onSelect: (section: NavSection) => void
  routerIp: string
  hostname: string
  firmwareVersion?: string
  onlineServers: number
  totalServers: number
  onlineCameras: number
  totalCameras: number
  source: 'live' | 'fallback'
  mobileOpen: boolean
  onCloseMobile: () => void
  collapsed: boolean
  onToggleCollapse: () => void
  routerUrl: string
  luciPaths?: LuciPaths
  username?: string
  onLogout: () => void
  updateInfo?: DashboardUpdateInfo | null
  onOpenSystemUpdate?: () => void
  unreadAlertsCount?: number
}

const NAV_ITEMS: {
  id: NavSection
  label: string
  icon: React.FC<{ className?: string }>
  badgeKey?: 'servers' | 'cameras' | 'notifications'
}[] = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'servers', label: 'Mini Servers', icon: Server, badgeKey: 'servers' },
  { id: 'cameras', label: 'IP Cameras', icon: Camera, badgeKey: 'cameras' },
  { id: 'network', label: 'Network & Clients', icon: Network },
  { id: 'topology', label: 'Topology', icon: GitFork },
  { id: 'system', label: 'System & Logs', icon: Activity },
  { id: 'notifications', label: 'Notifications', icon: Bell, badgeKey: 'notifications' },
  { id: 'settings', label: 'Connection', icon: Settings },
]

export const Sidebar: React.FC<SidebarProps> = ({
  active,
  onSelect,
  routerIp,
  hostname,
  firmwareVersion,
  onlineServers,
  totalServers,
  onlineCameras,
  totalCameras,
  source,
  mobileOpen,
  onCloseMobile,
  collapsed,
  onToggleCollapse,
  routerUrl,
  luciPaths,
  username,
  onLogout,
  updateInfo,
  onOpenSystemUpdate,
  unreadAlertsCount = 0,
}) => {
  const hasUpdate = Boolean(updateInfo?.updateAvailable && updateInfo?.latestVersion)
  const baseRouter = getActiveRouterOrigin(routerUrl)
  const routerHostOnly = baseRouter.replace(/:\d+$/, '')
  const embedded = isEmbeddedInFrame()
  const fwTag = firmwareVersion?.match(/\d+\.\d+(?:\.\d+)?/)?.[0] || 'OpenWrt'
  const isLegacyRuijie = baseRouter.includes(':8088')
  const routesPath =
    luciPaths?.routes ||
    (isLegacyRuijie ? '/cgi-bin/luci/admin/status/routes' : '/cgi-bin/luci/admin/status/routesj')

  const extraShortcut = isLegacyRuijie
    ? { label: 'Ruijie Web', href: `${routerHostOnly}/`, icon: Terminal }
    : luciPaths?.hasTtyd
      ? { label: 'Terminal', href: `${routerHostOnly}:7681`, icon: Terminal }
      : { label: 'Wireless', href: `${baseRouter}/cgi-bin/luci/admin/network/wireless`, icon: Wifi }

  const luciLinks = [
    { label: 'Routing', href: `${baseRouter}${routesPath}`, icon: Network },
    { label: 'Firewall', href: `${baseRouter}/cgi-bin/luci/admin/network/firewall`, icon: Shield },
    { label: 'Interfaces', href: `${baseRouter}/cgi-bin/luci/admin/network/network`, icon: Cpu },
    extraShortcut,
    { label: 'LuCI Admin', href: `${baseRouter}/cgi-bin/luci/admin/status/overview`, icon: HardDrive },
  ]

  const renderContent = (isCollapsed: boolean) => (
    <aside
      className={`flex h-full w-full flex-col overflow-x-hidden ${
        isCollapsed ? 'px-2 py-3.5' : 'p-4'
      }`}
    >
      {/* Brand Identity */}
      <div
        className={`flex shrink-0 items-center ${
          isCollapsed
            ? 'mb-3 flex-col gap-2.5'
            : 'mb-4 justify-between border-b border-slate-200/75 px-1.5 pb-3.5 dark:border-white/[0.08]'
        }`}
      >
        <div
          className={`flex min-w-0 items-center ${isCollapsed ? 'justify-center' : 'gap-3'}`}
          title={isCollapsed ? `${hostname} (${routerIp})` : undefined}
        >
          <div
            className={`flex shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-sky-500 via-blue-500 to-indigo-600 text-white shadow-md shadow-sky-500/25 ring-1 ring-inset ring-white/25 ${
              isCollapsed ? 'h-9 w-9' : 'h-10 w-10'
            }`}
          >
            <Router className={isCollapsed ? 'h-4.5 w-4.5' : 'h-5 w-5'} />
          </div>
          {!isCollapsed && (
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h1 className="truncate text-sm font-semibold tracking-tight text-slate-900 dark:text-white">
                  {hostname}
                </h1>
              </div>
              <p className="font-mono-tabular text-[11px] font-medium text-slate-600 dark:text-slate-400">
                {routerIp}
              </p>
            </div>
          )}
        </div>

        {/* Desktop Collapse / Expand Button */}
        <button
          type="button"
          onClick={onToggleCollapse}
          title={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-label={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-xl text-slate-600 transition-all duration-150 hover:bg-slate-900/[0.06] hover:text-slate-900 active:scale-95 dark:text-slate-400 dark:hover:bg-white/[0.09] dark:hover:text-white lg:flex"
        >
          {isCollapsed ? (
            <PanelLeftOpen className="h-4 w-4" />
          ) : (
            <PanelLeftClose className="h-4 w-4" />
          )}
        </button>

        {/* Mobile Close Button */}
        <button
          type="button"
          onClick={onCloseMobile}
          className="flex h-8 w-8 items-center justify-center rounded-xl text-slate-600 transition-colors hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white lg:hidden"
          aria-label="Close sidebar"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Scrollable Navigation Region */}
      <div
        className={`min-h-0 flex-1 overflow-y-auto overflow-x-hidden ${
          isCollapsed ? 'no-scrollbar' : 'pr-0.5'
        }`}
      >
        {/* Navigation Section */}
        {isCollapsed ? (
          <div className="mx-2 mb-2.5 border-t border-slate-200/80 dark:border-white/[0.08]" />
        ) : (
          <div className="mb-2 px-2.5 text-[10.5px] font-semibold uppercase tracking-[0.11em] text-slate-600 dark:text-slate-400">
            Dashboard
          </div>
        )}
        <nav aria-label="Primary navigation" className={isCollapsed ? 'space-y-1.5' : 'space-y-1'}>
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon
            const isActive = active === item.id
            const badgeText =
              item.badgeKey === 'servers'
                ? `${onlineServers}/${totalServers}`
                : item.badgeKey === 'cameras'
                  ? `${onlineCameras}/${totalCameras}`
                  : item.badgeKey === 'notifications' && unreadAlertsCount > 0
                    ? `${unreadAlertsCount}`
                    : null
            const compactCount =
              item.badgeKey === 'servers'
                ? totalServers
                : item.badgeKey === 'cameras'
                  ? totalCameras
                  : item.badgeKey === 'notifications'
                    ? unreadAlertsCount
                    : null
            const isAlertBadge = item.badgeKey === 'notifications' && unreadAlertsCount > 0

            return (
              <button
                key={item.id}
                type="button"
                title={
                  isCollapsed
                    ? badgeText
                      ? `${item.label} (${badgeText})`
                      : item.label
                    : undefined
                }
                aria-label={item.label}
                aria-current={isActive ? 'page' : undefined}
                onClick={() => {
                  onSelect(item.id)
                  onCloseMobile()
                }}
                className={`group relative flex items-center rounded-xl text-[13px] font-medium transition-all duration-150 active:scale-[0.99] ${
                  isCollapsed
                    ? 'mx-auto h-9 w-9 justify-center p-0'
                    : 'w-full justify-between py-2.5 pr-3 pl-3.5'
                } ${
                  isActive
                    ? 'bg-sky-500/[0.12] text-sky-800 shadow-[inset_0_0_0_1px_rgba(14,165,233,0.24)] dark:bg-sky-400/[0.14] dark:text-sky-200 dark:shadow-[inset_0_0_0_1px_rgba(56,189,248,0.24)]'
                    : 'text-slate-700 hover:bg-slate-900/[0.045] hover:text-slate-950 dark:text-slate-300 dark:hover:bg-white/[0.06] dark:hover:text-white'
                }`}
              >
                {/* Active Left Accent Pill (Expanded Mode) */}
                {!isCollapsed && isActive && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute top-1/2 left-1 h-5 w-[3px] -translate-y-1/2 rounded-full bg-gradient-to-b from-sky-400 to-blue-500 shadow-[0_0_8px_rgba(56,189,248,0.65)]"
                  />
                )}

                <span className={`flex min-w-0 items-center ${isCollapsed ? 'justify-center' : 'gap-2.5'}`}>
                  <Icon
                    className={`h-4 w-4 shrink-0 transition-colors duration-150 ${
                      isActive
                        ? 'text-sky-600 dark:text-sky-300'
                        : 'text-slate-500 group-hover:text-slate-800 dark:text-slate-400 dark:group-hover:text-slate-100'
                    }`}
                  />
                  {!isCollapsed && <span className="truncate">{item.label}</span>}
                </span>

                {isCollapsed && compactCount !== null && compactCount > 0 && (
                  <span
                    className={`font-mono-tabular pointer-events-none absolute top-0.5 right-0.5 flex h-3.5 min-w-[14px] items-center justify-center rounded-full px-1 text-[8.5px] leading-none font-bold text-white shadow-xs ${
                      isAlertBadge ? 'bg-rose-500' : 'bg-sky-500'
                    }`}
                  >
                    {compactCount}
                  </span>
                )}

                {!isCollapsed && badgeText && (
                  <span
                    className={`font-mono-tabular shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                      isAlertBadge
                        ? 'bg-rose-500 text-white'
                        : isActive
                          ? 'bg-sky-500/15 text-sky-800 dark:bg-sky-400/20 dark:text-sky-200'
                          : 'bg-slate-200/80 text-slate-700 dark:bg-white/[0.09] dark:text-slate-300'
                    }`}
                  >
                    {badgeText}
                  </span>
                )}
              </button>
            )
          })}
        </nav>

        {/* LuCI Direct Shortcuts (hidden when embedded inside LuCI to avoid duplicate chrome) */}
        {!embedded && (
          <>
            {isCollapsed ? (
              <div className="mx-2 my-3 border-t border-slate-200/80 dark:border-white/[0.08]" />
            ) : (
              <div className="mt-5 mb-2 border-t border-slate-200/70 px-2.5 pt-4 text-[10.5px] font-semibold uppercase tracking-[0.11em] text-slate-600 dark:border-white/[0.07] dark:text-slate-400">
                OpenWrt LuCI
              </div>
            )}
            <div className={isCollapsed ? 'space-y-1 pb-1' : 'space-y-0.5 pb-1'}>
              {luciLinks.map((link) => {
                const Icon = link.icon
                const target = getLinkTarget(link.href)
                return (
                  <a
                    key={link.label}
                    href={link.href}
                    target={target}
                    rel={target === '_blank' ? 'noreferrer' : undefined}
                    title={isCollapsed ? `${link.label} (OpenWrt LuCI)` : undefined}
                    aria-label={link.label}
                    className={`group flex items-center rounded-xl text-[12.5px] font-medium text-slate-600 transition-all duration-150 hover:bg-slate-900/[0.045] hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/[0.06] dark:hover:text-white ${
                      isCollapsed
                        ? 'mx-auto h-8 w-8 justify-center p-0'
                        : 'justify-between px-3 py-1.5'
                    }`}
                  >
                    <span className={`flex min-w-0 items-center ${isCollapsed ? 'justify-center' : 'gap-2.5'}`}>
                      <Icon className="h-3.5 w-3.5 shrink-0 text-slate-500 transition-colors duration-150 group-hover:text-sky-600 dark:text-slate-400 dark:group-hover:text-sky-400" />
                      {!isCollapsed && <span className="truncate">{link.label}</span>}
                    </span>
                    {!isCollapsed && (
                      <ExternalLink className="h-3 w-3 shrink-0 text-slate-500 opacity-45 transition-all duration-150 group-hover:translate-x-0.5 group-hover:opacity-90 dark:text-slate-400" />
                    )}
                  </a>
                )
              })}
            </div>
          </>
        )}
      </div>

      {/* Footer Status Card */}
      {isCollapsed ? (
        <div className="glass-inset mt-3 flex shrink-0 flex-col items-center gap-1.5 rounded-2xl py-2">
          <div
            title={
              source === 'live'
                ? `Router Connected (${routerIp} · ${fwTag})`
                : `Standby Telemetry (${routerIp})`
            }
            className="relative flex h-8 w-8 items-center justify-center rounded-xl text-slate-700 dark:text-slate-300"
          >
            <Router className="h-4 w-4" />
            <span className="absolute top-0.5 right-0.5 flex h-2.5 w-2.5">
              <span
                className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-75 ${
                  source === 'live' ? 'bg-emerald-400' : 'bg-amber-400'
                }`}
              />
              <span
                className={`relative inline-flex h-2.5 w-2.5 rounded-full ring-2 ring-white dark:ring-slate-900 ${
                  source === 'live' ? 'bg-emerald-500' : 'bg-amber-500'
                }`}
              />
            </span>
          </div>
          <div className="w-6 border-t border-slate-200/80 dark:border-white/[0.09]" />
          <button
            type="button"
            onClick={onLogout}
            title={`Logout (${username || 'admin'})`}
            aria-label="Logout"
            className="flex h-8 w-8 items-center justify-center rounded-xl text-rose-600 transition-colors hover:bg-rose-500/12 dark:text-rose-400 dark:hover:bg-rose-500/15"
          >
            <LogOut className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : (
        <div className="glass-inset mt-3.5 shrink-0 rounded-2xl p-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${
                  source === 'live'
                    ? 'bg-emerald-500 animate-pulse-dot shadow-[0_0_6px_rgba(16,185,129,0.65)]'
                    : 'bg-amber-500 animate-pulse-dot shadow-[0_0_6px_rgba(245,158,11,0.65)]'
                }`}
              />
              <span className="truncate text-xs font-semibold text-slate-800 dark:text-slate-100">
                {source === 'live' ? 'Router Connected' : 'Standby Telemetry'}
              </span>
            </div>
            <span className="font-mono-tabular shrink-0 rounded-md bg-slate-200/80 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 dark:bg-white/[0.08] dark:text-slate-300">
              {fwTag}
            </span>
          </div>
          <p className="mt-1.5 text-[11px] leading-relaxed text-slate-600 dark:text-slate-400">
            {source === 'live'
              ? `Streaming live metrics from ${routerIp} & mini servers.`
              : `Waiting for /cgi-bin/dashboard-api on ${routerIp}.`}
          </p>
          <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-slate-200/80 pt-2.5 dark:border-white/[0.09]">
            <span className="truncate font-mono-tabular text-[11px] text-slate-600 dark:text-slate-400">
              Signed in:{' '}
              <strong className="font-semibold text-slate-800 dark:text-slate-100">
                {username || 'admin'}
              </strong>
            </span>
            <button
              type="button"
              onClick={onLogout}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold text-rose-700 transition-colors hover:bg-rose-500/12 dark:text-rose-400 dark:hover:bg-rose-500/15"
            >
              <LogOut className="h-3 w-3" />
              Logout
            </button>
          </div>
          <div className="mt-2 flex items-center justify-between gap-1.5 border-t border-slate-200/70 pt-2 dark:border-white/[0.08]">
            <a
              href={GITHUB_RELEASES_URL}
              target="_blank"
              rel="noreferrer"
              title={`OpenWrt Dashboard v${APP_VERSION}${GIT_SHA ? ` (${GIT_SHA})` : ''} — View releases on GitHub`}
              className="inline-flex items-center gap-1.5 rounded-lg px-1.5 py-0.5 font-mono-tabular text-[10.5px] font-medium text-slate-600 transition-colors hover:bg-slate-900/[0.05] hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/[0.08] dark:hover:text-white"
            >
              <GitHubMark className="h-3 w-3 shrink-0" />
              <span>v{APP_VERSION}</span>
              {GIT_SHA && <span className="text-slate-400 dark:text-slate-500">· {GIT_SHA}</span>}
            </a>
            {hasUpdate && onOpenSystemUpdate && (
              <button
                type="button"
                onClick={() => {
                  onOpenSystemUpdate()
                  onCloseMobile()
                }}
                className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 font-mono-tabular text-[10px] font-semibold text-emerald-700 ring-1 ring-emerald-500/30 transition-colors hover:bg-emerald-500/25 dark:text-emerald-300"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse-dot" />
                v{updateInfo?.latestVersion}
              </button>
            )}
          </div>
        </div>
      )}
    </aside>
  )

  return (
    <>
      {/* Desktop Frosted Sidebar */}
      <div
        className={`glass-panel-strong hidden transition-[width] duration-200 ease-out lg:fixed lg:inset-y-4 lg:left-4 lg:z-30 lg:flex lg:flex-col lg:overflow-hidden lg:rounded-3xl ${
          collapsed ? 'lg:w-[72px]' : 'lg:w-[256px]'
        }`}
      >
        {renderContent(collapsed)}
      </div>

      {/* Mobile Drawer (always expanded) */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div
            className="absolute inset-0 bg-slate-950/50 backdrop-blur-sm"
            onClick={onCloseMobile}
          />
          <div className="glass-panel-strong relative z-10 flex h-full w-[268px] flex-col overflow-hidden rounded-r-3xl shadow-2xl">
            {renderContent(false)}
          </div>
        </div>
      )}
    </>
  )
}
