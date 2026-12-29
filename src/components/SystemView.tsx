import React, { useEffect, useRef, useState } from 'react'
import {
  Activity,
  AlertTriangle,
  ArrowUpCircle,
  CalendarClock,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  HardDrive,
  Info,
  Lightbulb,
  LightbulbOff,
  Moon,
  Power,
  RefreshCw,
  Save,
  ShieldCheck,
  Sparkles,
  TerminalSquare,
  Upload,
  WifiOff,
  XCircle,
} from 'lucide-react'
import type {
  DashboardSettings,
  DashboardSnapshot,
  DashboardUpdateInfo,
  DashboardUpdateJobState,
  RouterSchedulesConfig,
  SystemLogEntry,
  WifiScheduleBand,
} from '../types/dashboard'
import {
  CURRENT_APP_VERSION,
  CURRENT_GIT_SHA,
  DEFAULT_ROUTER_SCHEDULES,
  checkDashboardUpdate,
  fetchDashboardUpdateStatus,
  fetchRouterSchedules,
  saveRouterSchedules,
  setRouterLedState,
  startDashboardUpdate,
} from '../services/api'
import { getActiveRouterOrigin, getLinkTarget } from '../services/routerLinks'

interface SystemViewProps {
  snapshot: DashboardSnapshot
  settings: DashboardSettings
  routerUrl: string
  searchQuery: string
  onReconnectWan?: () => Promise<void>
  onRebootRouter?: () => Promise<void>
  onExportBackup?: () => Promise<void>
  onImportBackup?: (backup: Record<string, unknown>) => Promise<void>
  updateInfo?: DashboardUpdateInfo | null
  onUpdateInfoChange?: (info: DashboardUpdateInfo) => void
}

const WEEKDAYS = [
  { id: 0, short: 'Sun', full: 'Sunday' },
  { id: 1, short: 'Mon', full: 'Monday' },
  { id: 2, short: 'Tue', full: 'Tuesday' },
  { id: 3, short: 'Wed', full: 'Wednesday' },
  { id: 4, short: 'Thu', full: 'Thursday' },
  { id: 5, short: 'Fri', full: 'Friday' },
  { id: 6, short: 'Sat', full: 'Saturday' },
] as const

const WIFI_BANDS: { id: WifiScheduleBand; label: string }[] = [
  { id: '2.4G', label: 'Wi-Fi 2.4G' },
  { id: '5G', label: 'Wi-Fi 5G' },
  { id: 'guest', label: 'Guest' },
]

function summarizeDays(days: number[]): string {
  if (days.length >= 7) return 'Every day'
  if (days.length === 0) return 'No days selected'
  const sorted = [...days].sort((a, b) => a - b)
  if (sorted.length === 1) {
    return `Every ${WEEKDAYS[sorted[0]]?.full ?? 'day'}`
  }
  return sorted.map((d) => WEEKDAYS[d]?.short ?? String(d)).join(', ')
}

export const SystemView: React.FC<SystemViewProps> = ({
  snapshot,
  settings,
  routerUrl,
  searchQuery,
  onReconnectWan,
  onRebootRouter,
  onExportBackup,
  onImportBackup,
  updateInfo,
  onUpdateInfoChange,
}) => {
  const [logFilter, setLogFilter] = useState<'all' | SystemLogEntry['level']>('all')
  const [confirmAction, setConfirmAction] = useState<'wan' | 'reboot' | null>(null)
  const [busyAction, setBusyAction] = useState<'wan' | 'reboot' | null>(null)
  const [exporting, setExporting] = useState(false)
  const [importing, setImporting] = useState(false)
  const [schedules, setSchedules] = useState<RouterSchedulesConfig>(DEFAULT_ROUTER_SCHEDULES)
  const [routerClock, setRouterClock] = useState<string>('')
  const [ledOffLive, setLedOffLive] = useState<boolean>(false)
  const [ledBusy, setLedBusy] = useState(false)
  const [savingSchedules, setSavingSchedules] = useState(false)
  const [scheduleNotice, setScheduleNotice] = useState<string | null>(null)
  const [localUpdateInfo, setLocalUpdateInfo] = useState<DashboardUpdateInfo | null>(
    updateInfo ?? null
  )
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const [confirmUpgrade, setConfirmUpgrade] = useState(false)
  const [showReleaseNotes, setShowReleaseNotes] = useState(false)
  const [upgradeJob, setUpgradeJob] = useState<DashboardUpdateJobState>({
    status: 'idle',
    phase: 'idle',
  })
  const [upgradeError, setUpgradeError] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const baseRouter = getActiveRouterOrigin(routerUrl)
  const mountsHref = `${baseRouter}${snapshot.luciPaths?.mounts || '/cgi-bin/luci/admin/system/system'}`
  const processesHref = `${baseRouter}/cgi-bin/luci/admin/status/processes`

  useEffect(() => {
    if (updateInfo) setLocalUpdateInfo(updateInfo)
  }, [updateInfo])

  const activeUpdateInfo = updateInfo ?? localUpdateInfo

  useEffect(() => {
    let active = true
    void fetchDashboardUpdateStatus(settings).then((st) => {
      if (active && st.status === 'running') {
        setUpgradeJob(st)
      }
    })
    return () => {
      active = false
    }
  }, [settings])

  useEffect(() => {
    if (upgradeJob.status !== 'running') return
    const timer = setInterval(() => {
      void fetchDashboardUpdateStatus(settings).then((st) => {
        if (st.status === 'idle' && upgradeJob.phase === 'restarting') {
          setUpgradeJob({
            status: 'done',
            phase: 'done',
            targetVersion: upgradeJob.targetVersion,
            message: 'Upgrade installed and web server restarted. Reload to use the new version.',
          })
          return
        }
        if (st.status !== 'idle') {
          setUpgradeJob(st)
          if (st.status === 'done') {
            void checkDashboardUpdate(settings, true).then((fresh) => {
              setLocalUpdateInfo(fresh)
              onUpdateInfoChange?.(fresh)
            })
          }
        }
      })
    }, 1200)
    return () => clearInterval(timer)
  }, [upgradeJob.status, upgradeJob.phase, upgradeJob.targetVersion, settings, onUpdateInfoChange])

  const handleCheckUpdate = async (force = true) => {
    setCheckingUpdate(true)
    setUpgradeError(null)
    const info = await checkDashboardUpdate(settings, force)
    setLocalUpdateInfo(info)
    onUpdateInfoChange?.(info)
    setCheckingUpdate(false)
  }

  const handleStartUpgrade = async () => {
    setConfirmUpgrade(false)
    setUpgradeError(null)
    const res = await startDashboardUpdate(settings)
    if (res.ok) {
      setUpgradeJob({
        status: 'running',
        phase: 'checking',
        targetVersion: activeUpdateInfo?.latestVersion,
        message: 'Downloading latest release from GitHub...',
        elapsedSec: 0,
      })
    } else {
      setUpgradeError(res.error || 'Failed to start OTA dashboard upgrade.')
    }
  }

  useEffect(() => {
    let active = true
    void fetchRouterSchedules(settings).then((res) => {
      if (!active) return
      setSchedules(res.schedules)
      setRouterClock(res.localTime)
      setLedOffLive(res.ledOff)
    })
    return () => {
      active = false
    }
  }, [settings])

  const toggleDay = (section: 'reboot' | 'wifi', day: number) => {
    setSchedules((prev) => {
      const curr = prev[section].days
      const exists = curr.includes(day)
      const next = exists ? curr.filter((d) => d !== day) : [...curr, day].sort((a, b) => a - b)
      if (next.length === 0) return prev
      return {
        ...prev,
        [section]: { ...prev[section], days: next },
      }
    })
  }

  const toggleWifiBand = (band: WifiScheduleBand) => {
    setSchedules((prev) => {
      const curr = prev.wifi.bands
      const exists = curr.includes(band)
      const next = exists ? curr.filter((b) => b !== band) : [...curr, band]
      if (next.length === 0) return prev
      return {
        ...prev,
        wifi: { ...prev.wifi, bands: next },
      }
    })
  }

  const handleToggleLedNow = async () => {
    setLedBusy(true)
    setScheduleNotice(null)
    const nextOff = !ledOffLive
    const res = await setRouterLedState(settings, nextOff)
    if (res.ok) {
      setLedOffLive(nextOff)
      setSchedules((prev) => ({ ...prev, led: { ...prev.led, manualOff: nextOff } }))
      setScheduleNotice(nextOff ? 'Router LEDs turned OFF.' : 'Router LEDs restored ON.')
    } else {
      setScheduleNotice(res.error || 'Failed to toggle router LEDs.')
    }
    setLedBusy(false)
  }

  const handleSaveSchedules = async () => {
    setSavingSchedules(true)
    setScheduleNotice(null)
    const res = await saveRouterSchedules(settings, schedules)
    setScheduleNotice(
      res.ok
        ? 'Automation schedules saved & synced to OpenWrt cron.'
        : res.error || 'Failed to save automation schedules.'
    )
    setSavingSchedules(false)
  }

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
      {/* Router Quick Controls (Full Width at Top) */}
      {(onReconnectWan || onRebootRouter) && (
        <section className="glass-panel flex flex-col justify-between gap-3 rounded-3xl p-4 sm:flex-row sm:items-center sm:px-6 sm:py-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              Router Quick Controls
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Safe maintenance actions on {snapshot.system.model} ({snapshot.system.routerIp})
            </p>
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
                  className="rounded-lg px-2 py-1 text-[11px] font-medium text-slate-500 hover:bg-slate-900/5"
                >
                  Cancel
                </button>
              </div>
            ) : (
              onReconnectWan && (
                <button
                  type="button"
                  onClick={() => setConfirmAction('wan')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/80 bg-white/80 px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:border-amber-400/60 hover:text-amber-600 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-200"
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
                  className="rounded-lg px-2 py-1 text-[11px] font-medium text-slate-500 hover:bg-slate-900/5"
                >
                  Cancel
                </button>
              </div>
            ) : (
              onRebootRouter && (
                <button
                  type="button"
                  onClick={() => setConfirmAction('reboot')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-600 transition-colors hover:bg-rose-500/15 dark:text-rose-400"
                >
                  <Power className="h-3.5 w-3.5" />
                  Reboot Router
                </button>
              )
            )}
          </div>
        </section>
      )}

      {/* Schedules & LED Control */}
      <section className="glass-panel rounded-3xl p-5 sm:p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-indigo-500/12 text-indigo-600 dark:text-indigo-400">
              <CalendarClock className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                Schedules &amp; LED Control
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Native OpenWrt cron automation with anti-bootloop guard &amp; boot reconciliation
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900/[0.04] px-3 py-1.5 text-xs text-slate-600 dark:bg-white/[0.06] dark:text-slate-300">
              <Clock className="h-3.5 w-3.5 text-sky-500" />
              Router Time:{' '}
              <strong className="font-mono-tabular text-slate-900 dark:text-white">
                {snapshot.system.localTime || routerClock || '—'}
              </strong>
            </span>
            <button
              type="button"
              disabled={savingSchedules}
              onClick={() => void handleSaveSchedules()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:bg-indigo-500 disabled:opacity-60"
            >
              <Save className="h-3.5 w-3.5" />
              {savingSchedules ? 'Saving...' : 'Save Schedules'}
            </button>
          </div>
        </div>

        {scheduleNotice && (
          <div className="mb-4 rounded-2xl bg-sky-500/10 px-3.5 py-2 text-xs font-medium text-sky-700 dark:text-sky-300">
            {scheduleNotice}
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {/* LED Control & Night Mode */}
          <div className="glass-inset flex flex-col justify-between rounded-2xl p-4">
            <div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  {ledOffLive ? (
                    <LightbulbOff className="h-4.5 w-4.5 text-slate-400" />
                  ) : (
                    <Lightbulb className="h-4.5 w-4.5 text-amber-500" />
                  )}
                  <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
                    LED Control
                  </h4>
                </div>
                <button
                  type="button"
                  disabled={ledBusy}
                  onClick={() => void handleToggleLedNow()}
                  className={`rounded-xl px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                    ledOffLive
                      ? 'bg-slate-900 text-white hover:bg-slate-800 dark:bg-white dark:text-slate-950'
                      : 'border border-amber-500/30 bg-amber-500/12 text-amber-700 hover:bg-amber-500/20 dark:text-amber-300'
                  }`}
                >
                  {ledBusy ? 'Switching...' : ledOffLive ? 'LEDs OFF (Turn On)' : 'LEDs ON (Turn Off)'}
                </button>
              </div>

              <label className="mt-4 flex cursor-pointer items-center justify-between rounded-xl border border-slate-200/70 bg-white/60 px-3 py-2 text-xs font-medium text-slate-700 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200">
                <span className="inline-flex items-center gap-1.5">
                  <Moon className="h-3.5 w-3.5 text-indigo-500" />
                  Night Mode Schedule
                </span>
                <input
                  type="checkbox"
                  checked={schedules.led.nightModeEnabled}
                  onChange={(e) =>
                    setSchedules((prev) => ({
                      ...prev,
                      led: { ...prev.led, nightModeEnabled: e.target.checked },
                    }))
                  }
                  className="h-4 w-4 rounded accent-indigo-600"
                />
              </label>

              <div className="mt-3 grid grid-cols-2 gap-2.5 text-xs">
                <label className="block">
                  <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    Lights Off
                  </span>
                  <input
                    type="time"
                    value={schedules.led.offTime}
                    onChange={(e) =>
                      setSchedules((prev) => ({
                        ...prev,
                        led: { ...prev.led, offTime: e.target.value },
                      }))
                    }
                    className="font-mono-tabular mt-1 w-full rounded-xl border border-slate-200 bg-white/85 px-2.5 py-1.5 text-xs outline-none focus:border-indigo-400 dark:border-white/10 dark:bg-white/[0.06]"
                  />
                </label>
                <label className="block">
                  <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    Lights On
                  </span>
                  <input
                    type="time"
                    value={schedules.led.onTime}
                    onChange={(e) =>
                      setSchedules((prev) => ({
                        ...prev,
                        led: { ...prev.led, onTime: e.target.value },
                      }))
                    }
                    className="font-mono-tabular mt-1 w-full rounded-xl border border-slate-200 bg-white/85 px-2.5 py-1.5 text-xs outline-none focus:border-indigo-400 dark:border-white/10 dark:bg-white/[0.06]"
                  />
                </label>
              </div>
            </div>

            <p className="mt-3 text-[11px] text-slate-400">
              {schedules.led.nightModeEnabled
                ? `Auto-dims LEDs daily from ${schedules.led.offTime} to ${schedules.led.onTime}.`
                : 'Manual LED control active; enable Night Mode to auto-dim overnight.'}
            </p>
          </div>

          {/* Scheduled Reboot */}
          <div className="glass-inset flex flex-col justify-between rounded-2xl p-4">
            <div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Power className="h-4.5 w-4.5 text-rose-500" />
                  <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Scheduled Reboot
                  </h4>
                </div>
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={schedules.reboot.enabled}
                    onChange={(e) =>
                      setSchedules((prev) => ({
                        ...prev,
                        reboot: { ...prev.reboot, enabled: e.target.checked },
                      }))
                    }
                    className="h-4 w-4 rounded accent-rose-600"
                  />
                  Enable
                </label>
              </div>

              <div className="mt-3.5">
                <div className="mb-1.5 flex items-center justify-between text-[11px]">
                  <span className="font-medium text-slate-500 dark:text-slate-400">Days</span>
                  <button
                    type="button"
                    onClick={() =>
                      setSchedules((prev) => ({
                        ...prev,
                        reboot: {
                          ...prev.reboot,
                          days: prev.reboot.days.length === 7 ? [0] : [0, 1, 2, 3, 4, 5, 6],
                        },
                      }))
                    }
                    className="font-semibold text-sky-600 hover:underline dark:text-sky-400"
                  >
                    {schedules.reboot.days.length === 7 ? 'Weekly (Sun)' : 'Every Day'}
                  </button>
                </div>
                <div className="flex flex-wrap gap-1">
                  {WEEKDAYS.map((d) => {
                    const active = schedules.reboot.days.includes(d.id)
                    return (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() => toggleDay('reboot', d.id)}
                        className={`rounded-lg px-2 py-1 text-[10.5px] font-semibold transition-colors ${
                          active
                            ? 'bg-rose-600 text-white'
                            : 'bg-slate-900/[0.05] text-slate-500 hover:text-slate-800 dark:bg-white/[0.07] dark:text-slate-400'
                        }`}
                      >
                        {d.short}
                      </button>
                    )
                  })}
                </div>
              </div>

              <label className="mt-3 block text-xs">
                <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  Reboot Time
                </span>
                <input
                  type="time"
                  value={schedules.reboot.time}
                  onChange={(e) =>
                    setSchedules((prev) => ({
                      ...prev,
                      reboot: { ...prev.reboot, time: e.target.value },
                    }))
                  }
                  className="font-mono-tabular mt-1 w-full rounded-xl border border-slate-200 bg-white/85 px-2.5 py-1.5 text-xs outline-none focus:border-rose-400 dark:border-white/10 dark:bg-white/[0.06]"
                />
              </label>
            </div>

            <div className="mt-3 space-y-1 text-[11px]">
              <div className="font-medium text-slate-700 dark:text-slate-200">
                {schedules.reboot.enabled
                  ? `${summarizeDays(schedules.reboot.days)} at ${schedules.reboot.time}`
                  : 'Scheduled reboot disabled'}
              </div>
              <div className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                <ShieldCheck className="h-3 w-3" />
                Anti-bootloop guard active (skips if uptime &lt; 5m)
              </div>
            </div>
          </div>

          {/* Wi-Fi Night Schedule */}
          <div className="glass-inset flex flex-col justify-between rounded-2xl p-4">
            <div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <WifiOff className="h-4.5 w-4.5 text-sky-500" />
                  <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Wi-Fi Night Schedule
                  </h4>
                </div>
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={schedules.wifi.enabled}
                    onChange={(e) =>
                      setSchedules((prev) => ({
                        ...prev,
                        wifi: { ...prev.wifi, enabled: e.target.checked },
                      }))
                    }
                    className="h-4 w-4 rounded accent-sky-600"
                  />
                  Enable
                </label>
              </div>

              <div className="mt-3 flex flex-wrap gap-1.5">
                {WIFI_BANDS.map((b) => {
                  const active = schedules.wifi.bands.includes(b.id)
                  return (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => toggleWifiBand(b.id)}
                      className={`rounded-lg px-2.5 py-1 text-[10.5px] font-semibold transition-colors ${
                        active
                          ? 'bg-sky-600 text-white'
                          : 'bg-slate-900/[0.05] text-slate-500 hover:text-slate-800 dark:bg-white/[0.07] dark:text-slate-400'
                      }`}
                    >
                      {b.label}
                    </button>
                  )
                })}
              </div>

              <div className="mt-2.5 flex flex-wrap gap-1">
                {WEEKDAYS.map((d) => {
                  const active = schedules.wifi.days.includes(d.id)
                  return (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => toggleDay('wifi', d.id)}
                      className={`rounded-lg px-2 py-1 text-[10.5px] font-semibold transition-colors ${
                        active
                          ? 'bg-indigo-600 text-white'
                          : 'bg-slate-900/[0.05] text-slate-500 hover:text-slate-800 dark:bg-white/[0.07] dark:text-slate-400'
                      }`}
                    >
                      {d.short}
                    </button>
                  )
                })}
              </div>

              <div className="mt-3 grid grid-cols-2 gap-2.5 text-xs">
                <label className="block">
                  <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    Sleep (Off)
                  </span>
                  <input
                    type="time"
                    value={schedules.wifi.offTime}
                    onChange={(e) =>
                      setSchedules((prev) => ({
                        ...prev,
                        wifi: { ...prev.wifi, offTime: e.target.value },
                      }))
                    }
                    className="font-mono-tabular mt-1 w-full rounded-xl border border-slate-200 bg-white/85 px-2.5 py-1.5 text-xs outline-none focus:border-sky-400 dark:border-white/10 dark:bg-white/[0.06]"
                  />
                </label>
                <label className="block">
                  <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    Wake (On)
                  </span>
                  <input
                    type="time"
                    value={schedules.wifi.onTime}
                    onChange={(e) =>
                      setSchedules((prev) => ({
                        ...prev,
                        wifi: { ...prev.wifi, onTime: e.target.value },
                      }))
                    }
                    className="font-mono-tabular mt-1 w-full rounded-xl border border-slate-200 bg-white/85 px-2.5 py-1.5 text-xs outline-none focus:border-sky-400 dark:border-white/10 dark:bg-white/[0.06]"
                  />
                </label>
              </div>
            </div>

            <div className="mt-3 flex items-start gap-1.5 rounded-xl bg-amber-500/10 px-2.5 py-2 text-[10.5px] text-amber-700 dark:text-amber-300">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                Wireless clients lose dashboard access during Wi-Fi off-hours; wired LAN &amp; WAN stay active.
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Backup & Restore Configuration (Full Width below Schedules & LED Control) */}
      {(onExportBackup || onImportBackup) && (
        <section className="glass-panel flex flex-col justify-between gap-3 rounded-3xl p-4 sm:flex-row sm:items-center sm:px-6 sm:py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-emerald-500/12 text-emerald-600 dark:text-emerald-400">
              <Download className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                Backup &amp; Restore Configuration
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Full JSON backup of servers, cameras, alerts, schedules, DHCP bindings &amp; ACL, device aliases, bandwidth limits, port states &amp; UI settings
              </p>
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {onExportBackup && (
              <button
                type="button"
                disabled={exporting}
                onClick={async () => {
                  setExporting(true)
                  await onExportBackup()
                  setExporting(false)
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-white dark:text-slate-950"
              >
                <Download className="h-3.5 w-3.5" />
                {exporting ? 'Exporting...' : 'Export JSON'}
              </button>
            )}

            {onImportBackup && (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/json,.json"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0]
                    if (!file) return
                    setImporting(true)
                    try {
                      const text = await file.text()
                      const parsed = JSON.parse(text) as Record<string, unknown>
                      await onImportBackup(parsed)
                      const refreshed = await fetchRouterSchedules(settings)
                      setSchedules(refreshed.schedules)
                      setLedOffLive(refreshed.ledOff)
                      if (refreshed.localTime) setRouterClock(refreshed.localTime)
                    } catch {
                      // Invalid JSON handled silently / via toast
                    } finally {
                      setImporting(false)
                      if (fileInputRef.current) fileInputRef.current.value = ''
                    }
                  }}
                />
                <button
                  type="button"
                  disabled={importing}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white/80 px-3.5 py-2 text-xs font-semibold text-slate-700 hover:border-sky-400/50 hover:text-sky-600 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-200"
                >
                  <Upload className="h-3.5 w-3.5" />
                  {importing ? 'Restoring...' : 'Restore JSON'}
                </button>
              </>
            )}
          </div>
        </section>
      )}

      {/* Dashboard Version & GitHub OTA Update (Full Width) */}
      <section className="glass-panel rounded-3xl p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl ${
                activeUpdateInfo?.updateAvailable
                  ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                  : 'bg-sky-500/12 text-sky-600 dark:text-sky-400'
              }`}
            >
              {activeUpdateInfo?.updateAvailable ? (
                <Sparkles className="h-5 w-5" />
              ) : (
                <ArrowUpCircle className="h-5 w-5" />
              )}
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                  Dashboard Version &amp; OTA Update
                </h3>
                {activeUpdateInfo?.updateAvailable ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[10.5px] font-semibold text-amber-700 dark:text-amber-300">
                    <span className="h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse-dot" />
                    Update available · v{activeUpdateInfo.latestVersion}
                  </span>
                ) : activeUpdateInfo?.latestVersion ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2.5 py-0.5 text-[10.5px] font-semibold text-emerald-700 dark:text-emerald-300">
                    <CheckCircle2 className="h-3 w-3" />
                    Up to date
                  </span>
                ) : null}
              </div>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                Automatically downloads and installs the verified{' '}
                <span className="font-mono-tabular">*-openwrt.tar.gz</span> bundle from GitHub
                Releases while preserving all <span className="font-mono-tabular">/etc/dashboard/</span>{' '}
                configs
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={checkingUpdate || upgradeJob.status === 'running'}
              onClick={() => void handleCheckUpdate(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white/80 px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:border-sky-400/50 hover:text-sky-600 disabled:opacity-50 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-200"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${checkingUpdate ? 'animate-spin' : ''}`} />
              {checkingUpdate ? 'Checking...' : 'Check Updates'}
            </button>

            {upgradeJob.status === 'done' ? (
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:bg-emerald-500"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Reload Dashboard
              </button>
            ) : confirmUpgrade ? (
              <div className="flex items-center gap-1.5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-xs">
                <span className="font-medium text-amber-800 dark:text-amber-300">
                  Install {activeUpdateInfo?.latestTag || 'latest'}?
                </span>
                <button
                  type="button"
                  onClick={() => void handleStartUpgrade()}
                  className="rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-500"
                >
                  Confirm Upgrade
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmUpgrade(false)}
                  className="rounded-lg px-2 py-1 text-[11px] font-medium text-slate-500 hover:bg-slate-900/5"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={
                  upgradeJob.status === 'running' ||
                  !activeUpdateInfo?.latestVersion ||
                  !activeUpdateInfo?.assetUrl
                }
                onClick={() => setConfirmUpgrade(true)}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold shadow-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                  activeUpdateInfo?.updateAvailable
                    ? 'bg-indigo-600 text-white hover:bg-indigo-500'
                    : 'border border-slate-200/90 bg-white/80 text-slate-700 hover:border-indigo-400/50 hover:text-indigo-600 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-200'
                }`}
              >
                <ArrowUpCircle className="h-3.5 w-3.5" />
                {activeUpdateInfo?.updateAvailable
                  ? `Upgrade to v${activeUpdateInfo.latestVersion}`
                  : activeUpdateInfo?.latestVersion
                    ? `Reinstall v${activeUpdateInfo.latestVersion}`
                    : 'Upgrade Now'}
              </button>
            )}
          </div>
        </div>

        {/* Version Comparison Strip */}
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="glass-inset rounded-2xl p-3.5">
            <div className="text-[11px] font-medium text-slate-400">Installed Build</div>
            <div className="font-mono-tabular mt-1 flex items-baseline gap-2">
              <span className="text-lg font-bold text-slate-900 dark:text-white">
                v{CURRENT_APP_VERSION}
              </span>
              {CURRENT_GIT_SHA && (
                <span className="rounded bg-slate-900/[0.05] px-1.5 py-0.5 text-[10px] font-semibold text-slate-500 dark:bg-white/10 dark:text-slate-300">
                  {CURRENT_GIT_SHA}
                </span>
              )}
            </div>
            <div className="mt-0.5 text-[10.5px] text-slate-400">
              Active frontend &amp; router bundle
            </div>
          </div>

          <div className="glass-inset rounded-2xl p-3.5">
            <div className="flex items-center justify-between text-[11px] font-medium text-slate-400">
              <span>Latest GitHub Release</span>
              {activeUpdateInfo?.releaseUrl && (
                <a
                  href={activeUpdateInfo.releaseUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-0.5 text-sky-600 hover:underline dark:text-sky-400"
                >
                  Release
                  <ExternalLink className="h-2.5 w-2.5" />
                </a>
              )}
            </div>
            <div className="font-mono-tabular mt-1 flex items-baseline gap-2">
              <span className="text-lg font-bold text-slate-900 dark:text-white">
                {activeUpdateInfo?.latestVersion ? `v${activeUpdateInfo.latestVersion}` : '—'}
              </span>
              {activeUpdateInfo?.assetSize ? (
                <span className="text-[10.5px] text-slate-400">
                  {(activeUpdateInfo.assetSize / 1024).toFixed(0)} KB
                </span>
              ) : null}
            </div>
            <div className="mt-0.5 truncate text-[10.5px] text-slate-400">
              {activeUpdateInfo?.publishedAt
                ? `Published ${new Date(activeUpdateInfo.publishedAt).toLocaleDateString()}`
                : activeUpdateInfo?.checkedAt
                  ? `Checked ${activeUpdateInfo.checkedAt}`
                  : 'Click Check Updates to query GitHub'}
            </div>
          </div>

          <div className="glass-inset rounded-2xl p-3.5">
            <div className="text-[11px] font-medium text-slate-400">Release Package</div>
            <div className="font-mono-tabular mt-1 truncate text-xs font-semibold text-slate-800 dark:text-slate-100">
              {activeUpdateInfo?.assetName || 'No OpenWrt tarball detected'}
            </div>
            <div className="mt-1.5 flex items-center justify-between gap-2 text-[10.5px]">
              <span className="text-slate-400">
                SHA256 &amp; /overlay space guarded
              </span>
              {activeUpdateInfo?.releaseNotes && (
                <button
                  type="button"
                  onClick={() => setShowReleaseNotes((v) => !v)}
                  className="font-semibold text-sky-600 hover:underline dark:text-sky-400"
                >
                  {showReleaseNotes ? 'Hide Notes' : 'Release Notes'}
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Live 5-Step OTA Upgrade Progress */}
        {upgradeJob.status !== 'idle' && (
          <div className="mt-4 space-y-2.5">
            <div className="grid grid-cols-5 gap-1.5 text-[10.5px]">
              {(
                [
                  { id: 'checking', label: '1. Check' },
                  { id: 'downloading', label: '2. Download' },
                  { id: 'verifying', label: '3. Verify' },
                  { id: 'installing', label: '4. Install' },
                  { id: 'restarting', label: '5. Reload' },
                ] as const
              ).map((step, idx) => {
                const order = ['checking', 'downloading', 'verifying', 'installing', 'restarting', 'done']
                const currentIdx = order.indexOf(upgradeJob.phase)
                const done = upgradeJob.status === 'done' || (currentIdx > idx && upgradeJob.status === 'running')
                const active = upgradeJob.status === 'running' && currentIdx === idx
                return (
                  <div
                    key={step.id}
                    className={`rounded-xl border px-2.5 py-1.5 text-center font-semibold transition-colors ${
                      active
                        ? 'border-sky-400/50 bg-sky-500/12 text-sky-700 dark:text-sky-300'
                        : done
                          ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          : 'border-slate-200/70 bg-slate-900/[0.02] text-slate-400 dark:border-white/10 dark:bg-white/[0.03]'
                    }`}
                  >
                    {step.label}
                  </div>
                )
              })}
            </div>

            <div
              className={`flex items-center justify-between gap-2 rounded-2xl px-3.5 py-2.5 text-xs font-medium ${
                upgradeJob.status === 'error'
                  ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300'
                  : upgradeJob.status === 'done'
                    ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                    : 'bg-sky-500/12 text-sky-700 dark:text-sky-300'
              }`}
            >
              <span>
                {upgradeJob.message || upgradeJob.error || 'Processing update...'}
              </span>
              {upgradeJob.status === 'running' && typeof upgradeJob.elapsedSec === 'number' && (
                <span className="font-mono-tabular shrink-0 text-[11px] opacity-80">
                  {upgradeJob.elapsedSec}s
                </span>
              )}
            </div>
          </div>
        )}

        {(upgradeError || activeUpdateInfo?.error) && (
          <div className="mt-3 flex items-center gap-2 rounded-2xl bg-rose-500/12 px-3.5 py-2.5 text-xs font-medium text-rose-700 dark:text-rose-300">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{upgradeError || activeUpdateInfo?.error}</span>
          </div>
        )}

        {showReleaseNotes && activeUpdateInfo?.releaseNotes && (
          <div className="glass-inset mt-3 max-h-48 overflow-y-auto rounded-2xl p-3.5">
            <div className="mb-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-200">
              {activeUpdateInfo.releaseName}
            </div>
            <pre className="whitespace-pre-wrap font-sans text-[11px] leading-relaxed text-slate-600 dark:text-slate-300">
              {activeUpdateInfo.releaseNotes}
            </pre>
          </div>
        )}
      </section>

      {/* Storage Mounts */}
      <section className="glass-panel rounded-3xl p-5 sm:p-6">
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <HardDrive className="h-5 w-5 text-sky-500" />
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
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
            className="inline-flex items-center gap-1 text-xs font-medium text-sky-600 hover:underline dark:text-sky-400"
          >
            {snapshot.luciPaths?.hasMounts ? 'Mount Points' : 'System Admin'}{' '}
            <ExternalLink className="h-3 w-3" />
          </a>
        </div>

        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
          {snapshot.storage.map((mount) => (
            <div key={mount.mount} className="glass-inset rounded-2xl p-4">
              <div className="flex items-center justify-between">
                <span className="font-mono-tabular text-sm font-semibold text-slate-900 dark:text-white">
                  {mount.mount}
                </span>
                <span className="rounded-md bg-slate-900/[0.05] px-2 py-0.5 font-mono-tabular text-[10px] text-slate-500 dark:bg-white/10 dark:text-slate-300">
                  {mount.filesystem}
                </span>
              </div>
              <p className="font-mono-tabular mt-0.5 text-[11px] text-slate-400">{mount.device}</p>
              <div className="mt-3 flex items-center justify-between text-xs">
                <span className="font-mono-tabular font-semibold text-slate-700 dark:text-slate-200">
                  {mount.usedGb} / {mount.totalGb} GB
                </span>
                <span className="font-mono-tabular text-slate-400">{mount.percent}%</span>
              </div>
              <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-slate-200/80 dark:bg-white/10">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-sky-500 to-indigo-500"
                  style={{ width: `${mount.percent}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Running Processes + System Log Split */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        {/* Processes */}
        <section className="glass-panel rounded-3xl p-5 sm:p-6 xl:col-span-6">
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <Activity className="h-5 w-5 text-indigo-500" />
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-white">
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
              className="inline-flex items-center gap-1 text-xs font-medium text-sky-600 hover:underline dark:text-sky-400"
            >
              All Processes <ExternalLink className="h-3 w-3" />
            </a>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200/70 text-[11px] uppercase tracking-wider text-slate-400 dark:border-white/10">
                  <th className="pb-2.5 font-semibold">PID</th>
                  <th className="pb-2.5 font-semibold">Command</th>
                  <th className="pb-2.5 text-right font-semibold">CPU</th>
                  <th className="pb-2.5 text-right font-semibold">RAM</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/50 dark:divide-white/[0.06]">
                {filteredProcesses.map((proc) => (
                  <tr key={proc.pid}>
                    <td className="font-mono-tabular py-2.5 pr-3 text-slate-400">{proc.pid}</td>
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
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* System Log */}
        <section className="glass-panel rounded-3xl p-5 sm:p-6 xl:col-span-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <TerminalSquare className="h-5 w-5 text-emerald-500" />
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-white">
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
                      : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
                  }`}
                >
                  {lvl}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2 max-h-[340px] overflow-y-auto pr-1">
            {filteredLogs.map((log) => (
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
                    <span className="font-mono-tabular text-[10.5px] text-slate-400">
                      {log.timestamp}
                    </span>
                  </div>
                  <p className="mt-0.5 break-words text-[12px] leading-relaxed text-slate-600 dark:text-slate-300">
                    {log.message}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  )
}
