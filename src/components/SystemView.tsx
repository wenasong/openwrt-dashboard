import React, { useState } from 'react'
import {
  Activity,
  AlertTriangle,
  ExternalLink,
  HardDrive,
  Info,
  Power,
  RefreshCw,
  TerminalSquare,
  XCircle,
} from 'lucide-react'
import type { DashboardSnapshot, SystemLogEntry } from '../types/dashboard'
import { getActiveRouterOrigin, getLinkTarget } from '../services/routerLinks'

interface SystemViewProps {
  snapshot: DashboardSnapshot
  routerUrl: string
  searchQuery: string
  onReconnectWan?: () => Promise<void>
  onRebootRouter?: () => Promise<void>
}

export const SystemView: React.FC<SystemViewProps> = ({
  snapshot,
  routerUrl,
  searchQuery,
  onReconnectWan,
  onRebootRouter,
}) => {
  const [logFilter, setLogFilter] = useState<'all' | SystemLogEntry['level']>('all')
  const [confirmAction, setConfirmAction] = useState<'wan' | 'reboot' | null>(null)
  const [busyAction, setBusyAction] = useState<'wan' | 'reboot' | null>(null)
  const baseRouter = getActiveRouterOrigin(routerUrl)
  const mountsHref = `${baseRouter}${snapshot.luciPaths?.mounts || '/cgi-bin/luci/admin/system/system'}`
  const processesHref = `${baseRouter}/cgi-bin/luci/admin/status/processes`

  const filteredProcesses = snapshot.processes.filter((proc) => {
    if (!searchQuery.trim()) return true
    const q = searchQuery.toLowerCase()
    return (
      proc.command.toLowerCase().includes(q) ||
      String(proc.pid).includes(q) ||
      proc.user.toLowerCase().includes(q)
    )
  })

  const filteredLogs = snapshot.logs.filter((log) => {
    if (logFilter !== 'all' && log.level !== logFilter) return false
    if (!searchQuery.trim()) return true
    const q = searchQuery.toLowerCase()
    return (
      log.daemon.toLowerCase().includes(q) ||
      log.message.toLowerCase().includes(q)
    )
  })

  return (
    <div className="space-y-5">
      {/* Router Quick Controls */}
      {(onReconnectWan || onRebootRouter) && (
        <section className="glass-panel flex flex-col gap-3 rounded-3xl p-4 sm:flex-row sm:items-center sm:justify-between sm:px-5 sm:py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-amber-500/15 text-amber-600 ring-1 ring-amber-500/25 dark:text-amber-400">
              <Power className="h-4.5 w-4.5" />
            </div>
            <div>
              <h3 className="text-sm font-semibold tracking-tight text-slate-900 dark:text-white">
                Router Quick Controls
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Safe maintenance actions on {snapshot.system.model} ({snapshot.system.routerIp})
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {confirmAction === 'wan' ? (
              <div className="flex items-center gap-1.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-xs">
                <span className="font-medium text-amber-800 dark:text-amber-300">
                  Reconnect WAN?
                </span>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={async () => {
                    setBusyAction('wan')
                    await onReconnectWan?.()
                    setBusyAction(null)
                    setConfirmAction(null)
                  }}
                  className="rounded-lg bg-amber-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-500"
                >
                  {busyAction === 'wan' ? 'Running...' : 'Confirm'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmAction(null)}
                  className="rounded-lg px-2 py-1 text-[11px] font-medium text-slate-500 hover:bg-slate-900/5 dark:text-slate-300 dark:hover:bg-white/10"
                >
                  Cancel
                </button>
              </div>
            ) : (
              onReconnectWan && (
                <button
                  type="button"
                  onClick={() => setConfirmAction('wan')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/80 bg-white/80 px-3.5 py-2 text-xs font-semibold text-slate-700 transition-colors hover:border-amber-400/60 hover:text-amber-600 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-200"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Reconnect WAN
                </button>
              )
            )}

            {confirmAction === 'reboot' ? (
              <div className="flex items-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs">
                <span className="font-medium text-rose-700 dark:text-rose-300">
                  Reboot router now?
                </span>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={async () => {
                    setBusyAction('reboot')
                    await onRebootRouter?.()
                    setBusyAction(null)
                    setConfirmAction(null)
                  }}
                  className="rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-500"
                >
                  {busyAction === 'reboot' ? 'Rebooting...' : 'Confirm Reboot'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmAction(null)}
                  className="rounded-lg px-2 py-1 text-[11px] font-medium text-slate-500 hover:bg-slate-900/5 dark:text-slate-300 dark:hover:bg-white/10"
                >
                  Cancel
                </button>
              </div>
            ) : (
              onRebootRouter && (
                <button
                  type="button"
                  onClick={() => setConfirmAction('reboot')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/25 bg-rose-500/10 px-3.5 py-2 text-xs font-semibold text-rose-600 transition-colors hover:bg-rose-500/15 dark:text-rose-400"
                >
                  <Power className="h-3.5 w-3.5" />
                  Reboot Router
                </button>
              )
            )}
          </div>
        </section>
      )}

      {/* Storage Mounts */}
      <section className="glass-panel rounded-3xl p-4 sm:p-5">
        <div className="mb-4 flex items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-sky-500/15 text-sky-600 ring-1 ring-sky-500/25 dark:text-sky-400">
              <HardDrive className="h-4.5 w-4.5" />
            </div>
            <div>
              <h3 className="text-sm font-semibold tracking-tight text-slate-900 dark:text-white sm:text-base">
                Router Storage &amp; Partitions
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Storage &amp; tmpfs mounts on {snapshot.system.model}
              </p>
            </div>
          </div>
          <a
            href={mountsHref}
            target={getLinkTarget(mountsHref)}
            rel={getLinkTarget(mountsHref) === '_blank' ? 'noreferrer' : undefined}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xl bg-slate-900/[0.04] px-2.5 text-xs font-semibold text-sky-600 transition-colors hover:bg-sky-500/12 dark:bg-white/[0.06] dark:text-sky-400 dark:hover:bg-sky-400/15"
          >
            {snapshot.luciPaths?.hasMounts ? 'Mount Points' : 'System Admin'}{' '}
            <ExternalLink className="h-3 w-3" />
          </a>
        </div>

        {snapshot.storage.length === 0 ? (
          <div className="glass-inset rounded-2xl py-8 text-center text-xs text-slate-500 dark:text-slate-400">
            No storage partitions reported.
          </div>
        ) : (
        <div className="grid grid-cols-1 gap-3.5 md:grid-cols-3">
          {snapshot.storage.map((mount) => (
            <div key={mount.mount} className="glass-inset rounded-2xl p-4">
              <div className="flex items-center justify-between">
                <span className="font-mono-tabular text-sm font-semibold text-slate-900 dark:text-white">
                  {mount.mount}
                </span>
                <span className="rounded-md bg-slate-900/[0.05] px-2 py-0.5 font-mono-tabular text-[10px] font-medium text-slate-600 dark:bg-white/10 dark:text-slate-300">
                  {mount.filesystem}
                </span>
              </div>
              <p className="font-mono-tabular mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                {mount.device}
              </p>
              <div className="mt-3 flex items-center justify-between text-xs">
                <span className="font-mono-tabular font-semibold text-slate-700 dark:text-slate-200">
                  {mount.usedGb} / {mount.totalGb} GB
                </span>
                <span className="font-mono-tabular text-slate-500 dark:text-slate-400">
                  {mount.percent}%
                </span>
              </div>
              <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-slate-200/80 dark:bg-white/10">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-sky-500 to-indigo-500 transition-all duration-500"
                  style={{ width: `${mount.percent}%` }}
                />
              </div>
            </div>
          ))}
        </div>
        )}
      </section>

      {/* Running Processes + System Log Split */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        {/* Processes */}
        <section className="glass-panel rounded-3xl p-4 sm:p-5 xl:col-span-6">
          <div className="mb-4 flex items-center justify-between gap-2">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-indigo-500/15 text-indigo-600 ring-1 ring-indigo-500/25 dark:text-indigo-400">
                <Activity className="h-4.5 w-4.5" />
              </div>
              <div>
                <h3 className="text-sm font-semibold tracking-tight text-slate-900 dark:text-white sm:text-base">
                  Top OpenWrt Processes
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Sorted by CPU &amp; resident memory
                </p>
              </div>
            </div>
            <a
              href={processesHref}
              target={getLinkTarget(processesHref)}
              rel={getLinkTarget(processesHref) === '_blank' ? 'noreferrer' : undefined}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xl bg-slate-900/[0.04] px-2.5 text-xs font-semibold text-sky-600 transition-colors hover:bg-sky-500/12 dark:bg-white/[0.06] dark:text-sky-400 dark:hover:bg-sky-400/15"
            >
              All Processes <ExternalLink className="h-3 w-3" />
            </a>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200/70 text-[11px] uppercase tracking-wider text-slate-500 dark:border-white/10 dark:text-slate-400">
                  <th className="pb-2.5 font-semibold">PID</th>
                  <th className="pb-2.5 font-semibold">Command</th>
                  <th className="pb-2.5 text-right font-semibold">CPU</th>
                  <th className="pb-2.5 text-right font-semibold">RAM</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/50 dark:divide-white/[0.06]">
                {filteredProcesses.length === 0 ? (
                  <tr>
                    <td
                      colSpan={4}
                      className="py-8 text-center text-xs text-slate-500 dark:text-slate-400"
                    >
                      No matching processes.
                    </td>
                  </tr>
                ) : (
                  filteredProcesses.map((proc) => (
                    <tr
                      key={proc.pid}
                      className="transition-colors hover:bg-slate-900/[0.025] dark:hover:bg-white/[0.03]"
                    >
                      <td className="font-mono-tabular py-2.5 pr-3 text-slate-500 dark:text-slate-400">
                        {proc.pid}
                      </td>
                      <td className="max-w-[260px] truncate py-2.5 pr-3 font-mono-tabular text-[11.5px] text-slate-800 dark:text-slate-200">
                        {proc.command}
                      </td>
                      <td className="font-mono-tabular py-2.5 pr-3 text-right font-semibold text-sky-600 dark:text-sky-400">
                        {Number(proc.cpuPercent || 0).toFixed(1)}%
                      </td>
                      <td className="font-mono-tabular py-2.5 text-right text-slate-600 dark:text-slate-300">
                        {proc.memMb} MB
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* System Log */}
        <section className="glass-panel rounded-3xl p-4 sm:p-5 xl:col-span-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-emerald-500/15 text-emerald-600 ring-1 ring-emerald-500/25 dark:text-emerald-400">
                <TerminalSquare className="h-4.5 w-4.5" />
              </div>
              <div>
                <h3 className="text-sm font-semibold tracking-tight text-slate-900 dark:text-white sm:text-base">
                  System Log (logread)
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Recent daemon &amp; kernel events
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1 rounded-xl bg-slate-900/[0.05] p-1 dark:bg-white/[0.06]">
              {(['all', 'info', 'warn', 'err'] as const).map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  onClick={() => setLogFilter(lvl)}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold uppercase transition-colors ${
                    logFilter === lvl
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-white/15 dark:text-white'
                      : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-white'
                  }`}
                >
                  {lvl}
                </button>
              ))}
            </div>
          </div>

          <div className="max-h-[340px] space-y-2 overflow-y-auto pr-1">
            {filteredLogs.length === 0 ? (
              <div className="glass-inset rounded-2xl py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                No log entries match the selected severity or search query.
              </div>
            ) : (
              filteredLogs.map((log) => (
                <div
                  key={log.id}
                  className="glass-inset flex items-start gap-2.5 rounded-2xl p-3 text-xs"
                >
                  {log.level === 'err' ? (
                    <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-500" />
                  ) : log.level === 'warn' ? (
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
                  ) : (
                    <Info className="mt-0.5 h-4 w-4 shrink-0 text-sky-500" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono-tabular font-semibold text-slate-800 dark:text-slate-100">
                        {log.daemon}
                      </span>
                      <span className="font-mono-tabular text-[10.5px] text-slate-500 dark:text-slate-400">
                        {log.timestamp}
                      </span>
                    </div>
                    <p className="mt-0.5 break-words text-[12px] leading-relaxed text-slate-600 dark:text-slate-300">
                      {log.message}
                    </p>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  )
}
