import React, { useEffect, useRef, useState } from 'react'
import { Bell, Check, Copy, Download, RotateCcw, Save, Send, Server, Terminal, Upload, Wifi } from 'lucide-react'
import type { AlertConfig, DashboardSettings, LuciPaths } from '../types/dashboard'
import { DEFAULT_ALERT_CONFIG, fetchAlertConfig, saveAlertConfig, sendTestAlert } from '../services/api'
import { buildDefaultQuickApps, getActiveRouterOrigin, getLinkTarget } from '../services/routerLinks'

interface SettingsViewProps {
  settings: DashboardSettings
  luciPaths?: LuciPaths
  onUpdateSettings: (next: DashboardSettings) => void
  onExportBackup: () => Promise<void>
  onImportBackup: (backup: Record<string, unknown>) => Promise<void>
  source: 'live' | 'fallback'
  liveError?: string
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  luciPaths,
  onUpdateSettings,
  onExportBackup,
  onImportBackup,
  source,
  liveError,
}) => {
  const [draft, setDraft] = useState<DashboardSettings>(settings)
  const [savedNotice, setSavedNotice] = useState(false)
  const [copiedDeploy, setCopiedDeploy] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [importing, setImporting] = useState(false)
  const [backupError, setBackupError] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [alertCfg, setAlertCfg] = useState<AlertConfig>(DEFAULT_ALERT_CONFIG)
  const [savingAlerts, setSavingAlerts] = useState(false)
  const [testingAlert, setTestingAlert] = useState(false)
  const [alertFeedback, setAlertFeedback] = useState<string | null>(null)

  useEffect(() => {
    setDraft(settings)
  }, [settings])

  useEffect(() => {
    void fetchAlertConfig(settings).then(setAlertCfg)
  }, [settings])

  const handleSaveAlerts = async (e: React.FormEvent) => {
    e.preventDefault()
    setSavingAlerts(true)
    setAlertFeedback(null)
    const res = await saveAlertConfig(settings, alertCfg)
    setAlertFeedback(
      res.ok
        ? alertCfg.enabled
          ? 'Alerts saved & cron monitor enabled (every 5 min).'
          : 'Alerts saved (cron monitor paused).'
        : 'Failed to save alert settings.'
    )
    setSavingAlerts(false)
  }

  const handleTestAlert = async () => {
    setTestingAlert(true)
    setAlertFeedback(null)
    await saveAlertConfig(settings, alertCfg)
    const res = await sendTestAlert(settings)
    setAlertFeedback(res.ok ? `Test sent: ${res.message}` : `Error: ${res.message}`)
    setTestingAlert(false)
  }

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault()
    onUpdateSettings(draft)
    setSavedNotice(true)
    setTimeout(() => setSavedNotice(false), 1800)
  }

  const currentOrigin = getActiveRouterOrigin(settings.routerUrl)
  const currentHost = currentOrigin.replace(/^https?:\/\//, '').replace(/:\d+$/, '')
  const deployCmd = `./deploy/install-openwrt.sh root@${currentHost}`
  const standaloneUrl = `${currentOrigin}/dashboard/`
  const standaloneTarget = getLinkTarget(standaloneUrl)
  const luciOverviewUrl = `${currentOrigin}/cgi-bin/luci/admin/status/overview`
  const luciOverviewTarget = getLinkTarget(luciOverviewUrl)

  const copyDeploy = () => {
    navigator.clipboard?.writeText(deployCmd)
    setCopiedDeploy(true)
    setTimeout(() => setCopiedDeploy(false), 1600)
  }

  return (
    <div className="space-y-5">
      {/* Router API Connection Settings */}
      <form onSubmit={handleSave} className="glass-panel rounded-3xl p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-sky-500/15 text-sky-600 ring-1 ring-sky-500/25 dark:text-sky-400">
              <Wifi className="h-4.5 w-4.5" />
            </div>
            <div>
              <h3 className="text-sm font-semibold tracking-tight text-slate-900 dark:text-white sm:text-base">
                OpenWrt API Connection
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Status:{' '}
                <strong className="text-slate-700 dark:text-slate-200">
                  {source === 'live' ? 'Connected to OpenWrt' : 'Awaiting Router API'}
                </strong>
                {liveError ? ` · ${liveError}` : ''}
              </p>
            </div>
          </div>

          <button
            type="submit"
            className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-sky-600 px-4 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-sky-500 active:scale-[0.98]"
          >
            {savedNotice ? <Check className="h-3.5 w-3.5" /> : <Save className="h-3.5 w-3.5" />}
            {savedNotice ? 'Saved' : 'Save Settings'}
          </button>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-2">
          <label className="block text-xs">
            <span className="font-semibold text-slate-700 dark:text-slate-200">
              OpenWrt Router URL
            </span>
            <input
              value={draft.routerUrl}
              onChange={(e) => setDraft({ ...draft, routerUrl: e.target.value })}
              placeholder="http://192.168.1.1"
              className="font-mono-tabular mt-1.5 h-9 w-full rounded-xl border border-slate-200/90 bg-white/85 px-3 text-xs text-slate-900 placeholder:text-slate-400 outline-none transition-all focus:border-sky-400 focus:ring-2 focus:ring-sky-500/15 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-100 dark:placeholder:text-slate-500"
            />
          </label>

          <label className="block text-xs">
            <span className="font-semibold text-slate-700 dark:text-slate-200">
              Refresh Interval
            </span>
            <select
              value={draft.pollIntervalMs}
              onChange={(e) => setDraft({ ...draft, pollIntervalMs: Number(e.target.value) })}
              className="font-mono-tabular mt-1.5 h-9 w-full rounded-xl border border-slate-200/90 bg-white/85 px-3 text-xs text-slate-900 outline-none transition-all focus:border-sky-400 focus:ring-2 focus:ring-sky-500/15 dark:border-white/10 dark:bg-slate-900 dark:text-slate-100"
            >
              <option value={2000}>Every 2 seconds</option>
              <option value={3000}>Every 3 seconds</option>
              <option value={5000}>Every 5 seconds</option>
              <option value={10000}>Every 10 seconds</option>
            </select>
          </label>
        </div>

        {/* Editable Quick Apps */}
        <div className="mt-6 border-t border-slate-200/70 pt-5 dark:border-white/10">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div>
              <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
                Quick Services Dock URLs
              </h4>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Customize links for Multi-WAN, LuCI Admin, Interfaces, Firewall, and Logs
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                setDraft({ ...draft, quickApps: buildDefaultQuickApps(currentOrigin, luciPaths) })
              }
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xl border border-slate-200/80 bg-white/75 px-3 text-xs font-semibold text-slate-600 transition-colors hover:border-sky-400/50 hover:text-sky-600 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white"
            >
              <RotateCcw className="h-3.5 w-3.5" /> Reset Defaults
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {draft.quickApps.map((app, idx) => (
              <div key={app.id} className="glass-inset flex flex-col gap-1.5 rounded-2xl p-3">
                <div className="flex items-baseline justify-between gap-2">
                  <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                    {app.name}
                  </div>
                  <div className="truncate text-[10.5px] text-slate-500 dark:text-slate-400">
                    {app.subtitle}
                  </div>
                </div>
                <input
                  value={app.url}
                  onChange={(e) => {
                    const nextApps = [...draft.quickApps]
                    nextApps[idx] = { ...app, url: e.target.value }
                    setDraft({ ...draft, quickApps: nextApps })
                  }}
                  className="font-mono-tabular h-8 w-full rounded-xl border border-slate-200/85 bg-white/85 px-2.5 text-[11px] text-slate-900 outline-none transition-all focus:border-sky-400 focus:ring-2 focus:ring-sky-500/15 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-100"
                />
              </div>
            ))}
          </div>
        </div>
      </form>

      {/* Alerts & Webhook Notifications Card */}
      <form onSubmit={handleSaveAlerts} className="glass-panel rounded-3xl p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-amber-500/15 text-amber-600 ring-1 ring-amber-500/25 dark:text-amber-400">
              <Bell className="h-4.5 w-4.5" />
            </div>
            <div>
              <h3 className="text-sm font-semibold tracking-tight text-slate-900 dark:text-white sm:text-base">
                Thermal &amp; Offline Alerts (Cron Webhook)
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Runs on router every 5 min · Sends Telegram, ntfy, or Discord alerts on overheat or offline nodes
              </p>
            </div>
          </div>

          <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
            <input
              type="checkbox"
              checked={alertCfg.enabled}
              onChange={(e) => setAlertCfg({ ...alertCfg, enabled: e.target.checked })}
              className="h-4 w-4 rounded accent-sky-600"
            />
            Enable Monitor
          </label>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-3">
          <label className="block text-xs">
            <span className="font-semibold text-slate-600 dark:text-slate-300">Provider</span>
            <select
              value={alertCfg.provider}
              onChange={(e) =>
                setAlertCfg({ ...alertCfg, provider: e.target.value as AlertConfig['provider'] })
              }
              className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white/80 px-3 py-2 text-xs outline-none focus:border-sky-400 dark:border-white/10 dark:bg-slate-900"
            >
              <option value="telegram">Telegram Bot</option>
              <option value="ntfy">ntfy.sh / Self-hosted ntfy</option>
              <option value="discord">Discord Webhook</option>
            </select>
          </label>

          <label className="block text-xs">
            <span className="font-semibold text-slate-600 dark:text-slate-300">
              Mini Server Temp Alert (°C)
            </span>
            <input
              type="number"
              min={50}
              max={95}
              value={alertCfg.tempThresholdC}
              onChange={(e) =>
                setAlertCfg({ ...alertCfg, tempThresholdC: Number(e.target.value) })
              }
              className="font-mono-tabular mt-1.5 w-full rounded-xl border border-slate-200 bg-white/80 px-3 py-2 text-xs outline-none focus:border-sky-400 dark:border-white/10 dark:bg-white/[0.06]"
            />
          </label>

          <label className="block text-xs">
            <span className="font-semibold text-slate-600 dark:text-slate-300">
              Router Temp Alert (°C)
            </span>
            <input
              type="number"
              min={60}
              max={100}
              value={alertCfg.routerTempThresholdC}
              onChange={(e) =>
                setAlertCfg({ ...alertCfg, routerTempThresholdC: Number(e.target.value) })
              }
              className="font-mono-tabular mt-1.5 w-full rounded-xl border border-slate-200 bg-white/80 px-3 py-2 text-xs outline-none focus:border-sky-400 dark:border-white/10 dark:bg-white/[0.06]"
            />
          </label>

          <label className="block text-xs">
            <span className="font-semibold text-slate-600 dark:text-slate-300">
              ISP Packet Loss Alert (%)
            </span>
            <input
              type="number"
              min={5}
              max={100}
              value={alertCfg.packetLossThreshold}
              onChange={(e) =>
                setAlertCfg({ ...alertCfg, packetLossThreshold: Number(e.target.value) })
              }
              className="font-mono-tabular mt-1.5 w-full rounded-xl border border-slate-200 bg-white/80 px-3 py-2 text-xs outline-none focus:border-sky-400 dark:border-white/10 dark:bg-white/[0.06]"
            />
          </label>

          <label className="block text-xs">
            <span className="font-semibold text-slate-600 dark:text-slate-300">
              ISP High Latency Alert (ms)
            </span>
            <input
              type="number"
              min={30}
              max={1000}
              value={alertCfg.ispLatencyThresholdMs}
              onChange={(e) =>
                setAlertCfg({ ...alertCfg, ispLatencyThresholdMs: Number(e.target.value) })
              }
              className="font-mono-tabular mt-1.5 w-full rounded-xl border border-slate-200 bg-white/80 px-3 py-2 text-xs outline-none focus:border-sky-400 dark:border-white/10 dark:bg-white/[0.06]"
            />
          </label>

          <div className="hidden md:block" />

          {alertCfg.provider === 'telegram' ? (
            <>
              <label className="block text-xs">
                <span className="font-semibold text-slate-600 dark:text-slate-300">
                  Telegram Bot Token
                </span>
                <input
                  type="password"
                  value={alertCfg.telegramBotToken}
                  onChange={(e) =>
                    setAlertCfg({ ...alertCfg, telegramBotToken: e.target.value })
                  }
                  placeholder="123456:ABC-DEF..."
                  className="font-mono-tabular mt-1.5 w-full rounded-xl border border-slate-200 bg-white/80 px-3 py-2 text-xs outline-none focus:border-sky-400 dark:border-white/10 dark:bg-white/[0.06]"
                />
              </label>

              <label className="block text-xs">
                <span className="font-semibold text-slate-600 dark:text-slate-300">
                  Telegram Chat ID
                </span>
                <input
                  value={alertCfg.telegramChatId}
                  onChange={(e) =>
                    setAlertCfg({ ...alertCfg, telegramChatId: e.target.value })
                  }
                  placeholder="-100123456789"
                  className="font-mono-tabular mt-1.5 w-full rounded-xl border border-slate-200 bg-white/80 px-3 py-2 text-xs outline-none focus:border-sky-400 dark:border-white/10 dark:bg-white/[0.06]"
                />
              </label>

              <label className="block text-xs">
                <span className="font-semibold text-slate-600 dark:text-slate-300">
                  Message Thread ID <span className="font-normal text-slate-400">(optional)</span>
                </span>
                <input
                  value={alertCfg.telegramThreadId}
                  onChange={(e) =>
                    setAlertCfg({ ...alertCfg, telegramThreadId: e.target.value })
                  }
                  placeholder="e.g. 42 (Forum Topic)"
                  className="font-mono-tabular mt-1.5 w-full rounded-xl border border-slate-200 bg-white/80 px-3 py-2 text-xs outline-none focus:border-sky-400 dark:border-white/10 dark:bg-white/[0.06]"
                />
              </label>
            </>
          ) : (
            <label className="block text-xs md:col-span-3">
              <span className="font-semibold text-slate-600 dark:text-slate-300">
                {alertCfg.provider === 'discord' ? 'Discord Webhook URL' : 'ntfy Topic URL'}
              </span>
              <input
                value={alertCfg.webhookUrl}
                onChange={(e) => setAlertCfg({ ...alertCfg, webhookUrl: e.target.value })}
                placeholder={
                  alertCfg.provider === 'discord'
                    ? 'https://discord.com/api/webhooks/...'
                    : 'https://ntfy.sh/openwrt-homelab-alerts'
                }
                className="font-mono-tabular mt-1.5 w-full rounded-xl border border-slate-200 bg-white/80 px-3 py-2 text-xs outline-none focus:border-sky-400 dark:border-white/10 dark:bg-white/[0.06]"
              />
            </label>
          )}
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-4 text-xs text-slate-600 dark:text-slate-300">
          <label className="inline-flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={alertCfg.notifyOfflineServers}
              onChange={(e) =>
                setAlertCfg({ ...alertCfg, notifyOfflineServers: e.target.checked })
              }
              className="rounded accent-sky-600"
            />
            Notify Mini Server Offline
          </label>
          <label className="inline-flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={alertCfg.notifyOfflineCameras}
              onChange={(e) =>
                setAlertCfg({ ...alertCfg, notifyOfflineCameras: e.target.checked })
              }
              className="rounded accent-sky-600"
            />
            Notify IP Camera Offline
          </label>
          <label className="inline-flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={alertCfg.notifyWanDown}
              onChange={(e) => setAlertCfg({ ...alertCfg, notifyWanDown: e.target.checked })}
              className="rounded accent-sky-600"
            />
            Notify WAN Down
          </label>
          <label className="inline-flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={alertCfg.notifyNewDevice}
              onChange={(e) => setAlertCfg({ ...alertCfg, notifyNewDevice: e.target.checked })}
              className="rounded accent-sky-600"
            />
            Notify New / Unknown Device (Intruder)
          </label>
          <label className="inline-flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={alertCfg.notifyIspDegraded}
              onChange={(e) => setAlertCfg({ ...alertCfg, notifyIspDegraded: e.target.checked })}
              className="rounded accent-sky-600"
            />
            Notify ISP Packet Loss / High Latency
          </label>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200/70 pt-4 dark:border-white/10">
          <div className="text-xs text-slate-500 dark:text-slate-400">
            {alertFeedback || 'Deduplicated: alerts once on trigger and once on recovery.'}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={testingAlert}
              onClick={() => void handleTestAlert()}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white/80 px-3.5 text-xs font-semibold text-slate-700 transition-colors hover:border-sky-400/50 hover:text-sky-600 disabled:cursor-not-allowed disabled:opacity-60 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-200 dark:hover:bg-white/10 dark:hover:text-sky-400"
            >
              <Send className="h-3.5 w-3.5" />
              {testingAlert ? 'Sending...' : 'Send Test'}
            </button>
            <button
              type="submit"
              disabled={savingAlerts}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-amber-600 px-3.5 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-amber-500 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Save className="h-3.5 w-3.5" />
              {savingAlerts ? 'Saving...' : 'Save Alerts'}
            </button>
          </div>
        </div>
      </form>

      {/* Backup & Restore Card */}
      <section className="glass-panel rounded-3xl p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-emerald-500/15 text-emerald-600 ring-1 ring-emerald-500/25 dark:text-emerald-400">
              <Download className="h-4.5 w-4.5" />
            </div>
            <div>
              <h3 className="text-sm font-semibold tracking-tight text-slate-900 dark:text-white sm:text-base">
                Backup &amp; Restore Configuration
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Export or restore mini servers, IP cameras, alerts, and dashboard settings as JSON
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={exporting}
              onClick={async () => {
                setExporting(true)
                await onExportBackup()
                setExporting(false)
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 text-xs font-semibold text-white transition-colors hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-100"
            >
              <Download className="h-3.5 w-3.5" />
              {exporting ? 'Exporting...' : 'Export JSON'}
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={async (e) => {
                const file = e.target.files?.[0]
                if (!file) return
                setImporting(true)
                setBackupError(null)
                try {
                  const text = await file.text()
                  const parsed = JSON.parse(text) as Record<string, unknown>
                  await onImportBackup(parsed)
                } catch {
                  setBackupError('Invalid JSON backup file. Please select a valid exported backup.')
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
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white/80 px-3.5 text-xs font-semibold text-slate-700 transition-colors hover:border-sky-400/50 hover:text-sky-600 disabled:cursor-not-allowed disabled:opacity-60 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-200 dark:hover:bg-white/10 dark:hover:text-sky-400"
            >
              <Upload className="h-3.5 w-3.5" />
              {importing ? 'Restoring...' : 'Restore JSON'}
            </button>
          </div>
        </div>
        {backupError && (
          <p className="mt-3 rounded-xl border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs text-rose-600 dark:text-rose-300">
            {backupError}
          </p>
        )}
      </section>

      {/* Deploy onto OpenWrt Router Card */}
      <section className="glass-panel rounded-3xl p-4 sm:p-5">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-indigo-500/15 text-indigo-600 ring-1 ring-indigo-500/25 dark:text-indigo-400">
            <Terminal className="h-4.5 w-4.5" />
          </div>
          <div>
            <h3 className="text-sm font-semibold tracking-tight text-slate-900 dark:text-white sm:text-base">
              Deploy Directly to OpenWrt ({currentHost})
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Installs the Dashboard SPA, native Lua/ubus collector, and LuCI menu entry
            </p>
          </div>
        </div>

        <div className="mt-4 flex items-center justify-between gap-2 rounded-2xl border border-white/10 bg-slate-950/90 px-4 py-3 font-mono-tabular text-xs text-sky-300">
          <code className="overflow-x-auto">{deployCmd}</code>
          <button
            type="button"
            onClick={copyDeploy}
            aria-label="Copy deploy command"
            className="shrink-0 rounded-lg bg-white/10 p-1.5 text-white transition-colors hover:bg-white/20"
          >
            {copiedDeploy ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
          </button>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
          <a
            href={standaloneUrl}
            target={standaloneTarget}
            rel={standaloneTarget === '_blank' ? 'noreferrer' : undefined}
            className="glass-inset block rounded-2xl p-3.5 transition-all hover:-translate-y-0.5 hover:border-sky-400/50"
          >
            <div className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
              <Server className="h-3.5 w-3.5 text-sky-500" /> Standalone URL
            </div>
            <p className="font-mono-tabular mt-1 break-all text-[11px] text-sky-600 hover:underline dark:text-sky-400">
              {standaloneUrl}
            </p>
          </a>
          <a
            href={luciOverviewUrl}
            target={luciOverviewTarget}
            rel={luciOverviewTarget === '_blank' ? 'noreferrer' : undefined}
            className="glass-inset block rounded-2xl p-3.5 transition-all hover:-translate-y-0.5 hover:border-sky-400/50"
          >
            <div className="font-semibold text-slate-800 dark:text-slate-100">Inside OpenWrt LuCI</div>
            <p className="font-mono-tabular mt-1 text-[11px] text-sky-600 hover:underline dark:text-sky-400">
              Status → Dashboard
            </p>
          </a>
          <div className="glass-inset rounded-2xl p-3.5">
            <div className="font-semibold text-slate-800 dark:text-slate-100">Mini Servers Config</div>
            <p className="font-mono-tabular mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              /etc/dashboard/servers.json
            </p>
          </div>
        </div>
        {backupError && (
          <p className="mt-3 rounded-xl border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs text-rose-600 dark:text-rose-300">
            {backupError}
          </p>
        )}
      </section>
    </div>
  )
}
