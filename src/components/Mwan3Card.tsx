import React from 'react'
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Cable,
  Clock,
  ExternalLink,
  GitBranch,
  Network,
  Radio,
  ShieldCheck,
  Wifi,
} from 'lucide-react'
import type {
  LuciPaths,
  Mwan3Info,
  Mwan3InterfaceStatus,
  Mwan3TrackTarget,
} from '../types/dashboard'
import { formatMbps, formatShortUptime, formatWanLabel, getUplinkSharePct } from '../utils/format'
import { getLinkTarget, resolveRouterLink } from '../services/routerLinks'

interface Mwan3CardProps {
  mwan3: Mwan3Info
  routerUrl?: string
  luciPaths?: LuciPaths
}

function transportIcon(iface: Mwan3InterfaceStatus) {
  const hint = `${iface.transport} ${iface.device} ${iface.protocol}`.toLowerCase()
  if (
    hint.includes('wi-fi') ||
    hint.includes('wifi') ||
    hint.includes('phy') ||
    hint.includes('wlan')
  ) {
    return Wifi
  }
  if (
    hint.includes('lte') ||
    hint.includes('5g') ||
    hint.includes('modem') ||
    hint.includes('wwan') ||
    hint.includes('qmi') ||
    hint.includes('mbim')
  ) {
    return Radio
  }
  if (hint.includes('ge') || hint.includes('eth') || hint.includes('sfp')) {
    return Cable
  }
  return Network
}

function getStatusBadge(iface: Mwan3InterfaceStatus): {
  label: string
  badgeClass: string
  dotClass: string
  pulse: boolean
} {
  const norm = (iface.status || 'unknown').toLowerCase()
  if (iface.active && norm === 'online') {
    return {
      label: 'Active',
      badgeClass: 'bg-emerald-500/15 text-emerald-700 ring-emerald-500/35 dark:text-emerald-300',
      dotClass: 'bg-emerald-500',
      pulse: true,
    }
  }
  if (norm === 'online') {
    const isHotStandby = (iface.role || '').toLowerCase() === 'hot-standby'
    return {
      label: isHotStandby ? 'Hot-Standby' : 'Online',
      badgeClass: 'bg-emerald-500/15 text-emerald-700 ring-emerald-500/30 dark:text-emerald-300',
      dotClass: 'bg-emerald-500',
      pulse: true,
    }
  }
  if (norm === 'connecting' || norm === 'disconnecting') {
    return {
      label: norm.charAt(0).toUpperCase() + norm.slice(1),
      badgeClass: 'bg-amber-500/12 text-amber-700 ring-amber-500/25 dark:text-amber-300',
      dotClass: 'bg-amber-500',
      pulse: true,
    }
  }
  if (norm === 'offline') {
    return {
      label: 'Offline',
      badgeClass: 'bg-rose-500/12 text-rose-700 ring-rose-500/25 dark:text-rose-300',
      dotClass: 'bg-rose-500',
      pulse: false,
    }
  }
  if (norm === 'disabled') {
    return {
      label: 'Disabled',
      badgeClass:
        'bg-slate-500/12 text-slate-600 ring-slate-500/20 dark:bg-white/[0.06] dark:text-slate-400 dark:ring-white/10',
      dotClass: 'bg-slate-400 dark:bg-slate-500',
      pulse: false,
    }
  }
  return {
    label: iface.status || 'Unknown',
    badgeClass:
      'bg-slate-500/12 text-slate-600 ring-slate-500/20 dark:bg-white/[0.06] dark:text-slate-400 dark:ring-white/10',
    dotClass: 'bg-slate-400',
    pulse: false,
  }
}

function trackDotClass(status: Mwan3TrackTarget['status']): string {
  const s = (status || '').toLowerCase()
  if (s === 'up' || s === 'online') return 'bg-emerald-500'
  if (s === 'down' || s === 'offline') return 'bg-rose-500'
  if (s === 'skipped') return 'bg-sky-400/80'
  return 'bg-slate-400 dark:bg-slate-500'
}

function getTierLabel(iface: Mwan3InterfaceStatus, allInterfaces: Mwan3InterfaceStatus[]): string {
  const role = (iface.role || '').toLowerCase()
  if (role === 'hot-standby') {
    return `Tier ${iface.tier} · Hot-Standby`
  }
  const sameTierCount = allInterfaces.filter((item) => item.tier === iface.tier).length
  if (role === 'primary' || iface.tier === 1) {
    return sameTierCount > 1 ? `Tier ${iface.tier} · Balance` : `Tier ${iface.tier} · Primary`
  }
  return `Tier ${iface.tier}`
}

export const Mwan3Card: React.FC<Mwan3CardProps> = ({ mwan3, routerUrl, luciPaths }) => {
  const interfaces = Array.isArray(mwan3.interfaces) ? mwan3.interfaces : []
  const policies = Array.isArray(mwan3.policies) ? mwan3.policies : []
  const activeIfaces = interfaces.filter((i) => i.active)
  const activeDisplayName =
    activeIfaces.length > 0
      ? activeIfaces.map((i) => formatWanLabel(i)).join(' + ')
      : mwan3.activeInterface
        ? formatWanLabel(mwan3.activeInterface)
        : 'None'

  const mwanLuciHref = resolveRouterLink('/cgi-bin/luci/admin/status/mwan3', routerUrl, luciPaths)
  const mwanLuciTarget = getLinkTarget(mwanLuciHref)

  const activePolicyObj = policies.find((p) => p.name === mwan3.activePolicy) ?? policies[0]

  return (
    <section className="glass-panel rounded-3xl p-4 sm:p-5">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-500/18 via-sky-500/15 to-indigo-500/18 text-emerald-600 ring-1 ring-emerald-500/25 dark:text-emerald-400">
            <GitBranch className="h-4.5 w-4.5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
              <h3 className="text-sm font-semibold tracking-tight text-slate-900 dark:text-white sm:text-base">
                Multi-WAN Status
              </h3>
              <span className="rounded-md bg-slate-900/[0.06] px-1.5 py-0.5 font-mono-tabular text-[10px] font-semibold text-slate-600 dark:bg-white/[0.08] dark:text-slate-300">
                mwan3
              </span>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-mono-tabular text-[10.5px] font-semibold ring-1 ${
                  mwan3.onlineCount > 0
                    ? 'bg-emerald-500/12 text-emerald-700 ring-emerald-500/25 dark:text-emerald-300'
                    : 'bg-rose-500/12 text-rose-700 ring-rose-500/25 dark:text-rose-300'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    mwan3.onlineCount > 0 ? 'bg-emerald-500 animate-pulse-dot' : 'bg-rose-500'
                  }`}
                />
                {mwan3.onlineCount}/{mwan3.totalCount} Online
              </span>
              {mwan3.activeInterface && (
                <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/12 px-2.5 py-0.5 font-mono-tabular text-[10.5px] font-semibold text-sky-700 ring-1 ring-sky-500/25 dark:text-sky-300">
                  <ShieldCheck className="h-3 w-3" />
                  Active: {activeDisplayName}
                </span>
              )}
              {mwan3.activePolicy && (
                <span className="rounded-full bg-indigo-500/12 px-2.5 py-0.5 font-mono-tabular text-[10.5px] font-semibold text-indigo-700 ring-1 ring-indigo-500/20 dark:text-indigo-300">
                  Policy: {mwan3.activePolicy}
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Live uplink failover order, active routing share, and reachability probes
            </p>
          </div>
        </div>

        <a
          href={mwanLuciHref}
          target={mwanLuciTarget}
          rel={mwanLuciTarget === '_blank' ? 'noreferrer' : undefined}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xl bg-slate-900 px-3 text-xs font-semibold text-white transition-colors hover:bg-slate-800 dark:bg-white/12 dark:text-slate-100 dark:hover:bg-white/20"
        >
          Multi-WAN LuCI
          <ExternalLink className="h-3 w-3 opacity-80" />
        </a>
      </div>

      {/* WAN Uplinks Grid (Sorted by Failover Tier / Metric) */}
      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {interfaces.map((iface) => {
          const Icon = transportIcon(iface)
          const badge = getStatusBadge(iface)
          const targets = Array.isArray(iface.trackTargets) ? iface.trackTargets : []
          const normStatus = (iface.status || '').toLowerCase()
          const isOnline = normStatus === 'online'
          const isMuted = !iface.active && !isOnline
          const tierLabel = getTierLabel(iface, interfaces)
          const sharePct = getUplinkSharePct(iface)
          const wanLabel = formatWanLabel(iface)
          const durationLabel =
            isOnline && (iface.onlineSeconds > 0 || iface.uptimeSeconds > 0)
              ? `Up ${formatShortUptime(iface.onlineSeconds || iface.uptimeSeconds)}`
              : iface.offlineSeconds > 0
                ? `Down ${formatShortUptime(iface.offlineSeconds)}`
                : (iface.role || '').toLowerCase() === 'hot-standby'
                  ? 'Hot-Standby'
                  : 'Standby'

          return (
            <div
              key={iface.id}
              className={`flex h-full flex-col justify-between rounded-2xl p-3.5 transition-all ${
                iface.active && isOnline
                  ? 'border border-emerald-500/50 bg-gradient-to-b from-emerald-500/[0.11] to-emerald-500/[0.03] shadow-sm shadow-emerald-500/10 ring-1 ring-emerald-500/25 dark:border-emerald-400/45 dark:from-emerald-500/[0.15] dark:to-emerald-500/[0.04]'
                  : isOnline
                    ? 'border border-emerald-500/25 bg-emerald-500/[0.03] hover:border-emerald-500/40 dark:border-emerald-400/25 dark:bg-emerald-500/[0.045] dark:hover:border-emerald-400/40'
                    : isMuted
                      ? 'glass-inset opacity-80 hover:opacity-100'
                      : 'glass-inset hover:border-sky-400/40'
              }`}
            >
              <div>
                {/* Tier / Metric + Status Pill */}
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`whitespace-nowrap rounded-md px-1.5 py-0.5 font-mono-tabular text-[10px] font-semibold ${
                        iface.active || isOnline
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : 'bg-slate-900/[0.06] text-slate-600 dark:bg-white/[0.08] dark:text-slate-300'
                      }`}
                    >
                      {tierLabel}
                    </span>
                    <span
                      title={`Metric ${iface.metric} · Weight ${iface.weight}`}
                      className="whitespace-nowrap font-mono-tabular text-[10px] text-slate-500 dark:text-slate-400"
                    >
                      M{iface.metric} · W{iface.weight}
                    </span>
                  </div>
                  <span
                    className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ${badge.badgeClass}`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${badge.dotClass} ${
                        badge.pulse ? 'animate-pulse-dot' : ''
                      }`}
                    />
                    {badge.label}
                  </span>
                </div>

                {/* Interface Name & Transport */}
                <div className="mt-3 flex items-center gap-2.5">
                  <div
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ring-1 ${
                      iface.active
                        ? 'bg-emerald-500/18 text-emerald-600 ring-emerald-500/30 dark:text-emerald-300'
                        : isOnline
                          ? 'bg-emerald-500/12 text-emerald-600 ring-emerald-500/25 dark:text-emerald-400'
                          : 'bg-slate-900/[0.05] text-slate-500 ring-slate-900/5 dark:bg-white/[0.06] dark:text-slate-400 dark:ring-white/10'
                    }`}
                  >
                    <Icon className="h-4.5 w-4.5" />
                  </div>
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-slate-900 dark:text-white">
                      {wanLabel}{' '}
                      <span className="font-normal text-slate-500 dark:text-slate-400">
                        · {iface.transport}
                      </span>
                    </div>
                    <div className="font-mono-tabular truncate text-[10.5px] text-slate-500 dark:text-slate-400">
                      {iface.isp ? `${iface.isp} · ` : ''}
                      {iface.device || '—'} · {iface.protocol || '—'}
                    </div>
                  </div>
                </div>

                {/* Traffic Share Progress Bar */}
                <div className="mt-3">
                  <div className="mb-1 flex items-center justify-between text-[10px]">
                    <span className="font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Traffic Share
                    </span>
                    <span
                      className={`font-mono-tabular font-semibold ${
                        sharePct > 0
                          ? 'text-emerald-700 dark:text-emerald-300'
                          : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {sharePct}%
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200/80 dark:bg-white/10">
                    <div
                      className={`h-full rounded-full transition-all duration-500 ${
                        iface.active
                          ? 'bg-gradient-to-r from-emerald-500 to-teal-400'
                          : 'bg-sky-500'
                      }`}
                      style={{ width: `${sharePct}%` }}
                    />
                  </div>
                </div>

                {/* IPv4 & Live RX/TX */}
                <div className="mt-3 space-y-1.5 rounded-xl bg-slate-900/[0.035] px-2.5 py-2 text-[11px] dark:bg-white/[0.04]">
                  {iface.publicIp && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        Public
                      </span>
                      <span
                        title={iface.asn ? `${iface.isp || ''} (${iface.asn})` : iface.isp || undefined}
                        className="font-mono-tabular truncate font-semibold text-emerald-700 dark:text-emerald-300"
                      >
                        {iface.publicIp}
                        {typeof iface.latencyMs === 'number' && iface.latencyMs > 0
                          ? ` · ${Math.round(iface.latencyMs)}ms`
                          : ''}
                      </span>
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      IPv4
                    </span>
                    <span
                      title={iface.gateway ? `Gateway ${iface.gateway}` : undefined}
                      className="font-mono-tabular truncate font-semibold text-slate-800 dark:text-slate-100"
                    >
                      {iface.ipv4 || 'No IPv4'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Rate
                    </span>
                    <div className="flex items-center gap-2.5 font-mono-tabular font-semibold">
                      <span className="inline-flex items-center gap-0.5 text-sky-600 dark:text-sky-400">
                        <ArrowDown className="h-3 w-3" />
                        {formatMbps(iface.rxMbps)}
                      </span>
                      <span className="inline-flex items-center gap-0.5 text-indigo-600 dark:text-indigo-400">
                        <ArrowUp className="h-3 w-3" />
                        {formatMbps(iface.txMbps)}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Footer: Duration + Score/Lost + Track Targets */}
              <div className="mt-3 space-y-2 border-t border-slate-200/70 pt-2.5 dark:border-white/10">
                <div className="flex items-center justify-between gap-2 font-mono-tabular text-[10.5px]">
                  <span className="inline-flex items-center gap-1 text-slate-500 dark:text-slate-400">
                    <Clock className="h-3 w-3" />
                    {durationLabel}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className={
                        iface.score > 0
                          ? 'font-semibold text-emerald-700 dark:text-emerald-400'
                          : 'text-slate-500 dark:text-slate-400'
                      }
                    >
                      Score {iface.score}
                    </span>
                    <span className="text-slate-300 dark:text-slate-600">·</span>
                    <span
                      className={
                        iface.lost > 0
                          ? 'font-semibold text-rose-600 dark:text-rose-400'
                          : 'text-slate-500 dark:text-slate-400'
                      }
                    >
                      Lost {iface.lost}
                    </span>
                  </span>
                </div>

                {targets.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {targets.map((t) => (
                      <span
                        key={`${iface.id}-${t.ip}`}
                        title={`${t.ip} · ${t.status}${t.latencyMs > 0 ? ` · ${t.latencyMs}ms` : ''}${t.packetLoss > 0 ? ` · ${t.packetLoss}% loss` : ''}`}
                        className="inline-flex items-center gap-1 rounded-lg bg-slate-900/[0.045] px-1.5 py-0.5 font-mono-tabular text-[10px] text-slate-600 dark:bg-white/[0.06] dark:text-slate-300"
                      >
                        <span className={`h-1.5 w-1.5 rounded-full ${trackDotClass(t.status)}`} />
                        {t.ip}
                        {t.latencyMs > 0 && (
                          <span className="text-slate-500 dark:text-slate-400">
                            {Math.round(t.latencyMs)}ms
                          </span>
                        )}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )
        })}
      </div>

      {/* Active Policy Distribution Strip */}
      {activePolicyObj && activePolicyObj.members.length > 0 && (
        <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/70 pt-3 text-[11px] text-slate-500 dark:border-white/10 dark:text-slate-400">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <Activity className="h-3.5 w-3.5 text-sky-500" />
            Active Policy Distribution (
            <span className="font-mono-tabular font-semibold text-slate-700 dark:text-slate-200">
              {activePolicyObj.name}
            </span>
            )
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {activePolicyObj.members.map((m) => {
              const matchedIface = interfaces.find((i) => i.id === m.interface)
              const memberLabel = formatWanLabel(matchedIface ?? m.interface)
              return (
                <span
                  key={`${activePolicyObj.name}-${m.interface}`}
                  className="rounded-lg bg-sky-500/12 px-2 py-0.5 font-mono-tabular text-[10.5px] font-semibold text-sky-700 dark:text-sky-300"
                >
                  {memberLabel} {m.percent}%
                </span>
              )
            })}
          </div>
        </div>
      )}
    </section>
  )
}
