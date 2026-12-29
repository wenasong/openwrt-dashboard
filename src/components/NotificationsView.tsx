import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowUpRight,
  Bell,
  Camera,
  Check,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Eye,
  EyeOff,
  Globe,
  History,
  LayoutTemplate,
  MessageSquareCode,
  RotateCcw,
  Save,
  Send,
  Server,
  ShieldAlert,
  Sparkles,
  Thermometer,
  Trash2,
} from 'lucide-react'
import type {
  AlertConfig,
  AlertTemplateConfig,
  AlertTemplateKey,
  DashboardSettings,
  NavSection,
} from '../types/dashboard'
import { formatAlertTimestamp, type NotificationHistoryEntry } from '../utils/alertCenter'
import {
  DEFAULT_ALERT_CONFIG,
  fetchAlertConfig,
  saveAlertConfig,
  sendTestAlert,
} from '../services/api'
import {
  ALERT_TEMPLATE_CATEGORIES,
  ALERT_TEMPLATE_DEFINITIONS,
  RECOVERY_TEMPLATE_KEYS,
  buildDefaultTemplates,
  hydrateAlertTemplates,
  renderPreviewLines,
  type AlertTemplateCategory,
  type PreviewToken,
} from '../utils/alertTemplates'

interface NotificationsViewProps {
  settings: DashboardSettings
  activeTab: 'settings' | 'history'
  onTabChange: (tab: 'settings' | 'history') => void
  alertHistory: NotificationHistoryEntry[]
  unreadAlertsCount: number
  onMarkAlertRead: (eventKey: string) => void
  onMarkAllAlertsRead: () => void
  onClearResolvedAlerts: () => void
  onNavigateSection: (section: NavSection) => void
  searchQuery?: string
}

type HistoryFilter = 'all' | 'active' | 'unread' | 'resolved'

const TARGET_LABEL: Record<NavSection, string> = {
  overview: 'Overview',
  servers: 'Mini Servers',
  cameras: 'IP Cameras',
  network: 'Network',
  topology: 'Topology',
  system: 'System',
  notifications: 'Notifications',
  settings: 'Settings',
}

const KIND_BADGE: Record<string, string> = {
  alert: 'bg-rose-500/12 text-rose-700 dark:text-rose-300',
  recovery: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
  info: 'bg-sky-500/12 text-sky-700 dark:text-sky-300',
  layout: 'bg-indigo-500/12 text-indigo-700 dark:text-indigo-300',
}

const CATEGORY_ICON_META: Record<
  AlertTemplateCategory,
  { icon: React.FC<{ className?: string }>; tone: string }
> = {
  system: { icon: Thermometer, tone: 'bg-orange-500/12 text-orange-600 dark:text-orange-400' },
  servers: { icon: Server, tone: 'bg-indigo-500/12 text-indigo-600 dark:text-indigo-400' },
  cameras: { icon: Camera, tone: 'bg-violet-500/12 text-violet-600 dark:text-violet-400' },
  wan: { icon: Globe, tone: 'bg-sky-500/12 text-sky-600 dark:text-sky-400' },
  clients: { icon: ShieldAlert, tone: 'bg-amber-500/12 text-amber-600 dark:text-amber-400' },
  layout: { icon: LayoutTemplate, tone: 'bg-slate-500/12 text-slate-600 dark:text-slate-300' },
}

const PROVIDER_OPTIONS: {
  id: AlertConfig['provider']
  label: string
  subtitle: string
  badgeTone: string
}[] = [
  {
    id: 'telegram',
    label: 'Telegram Bot',
    subtitle: 'Bot API & Forum Topics',
    badgeTone: 'bg-[#229ED9]/12 text-[#229ED9] dark:bg-[#229ED9]/20 dark:text-[#38bdf8]',
  },
  {
    id: 'discord',
    label: 'Discord Webhook',
    subtitle: 'Colored Embeds',
    badgeTone: 'bg-[#5865F2]/12 text-[#5865F2] dark:bg-[#5865F2]/20 dark:text-[#818cf8]',
  },
  {
    id: 'ntfy',
    label: 'ntfy Push',
    subtitle: 'Lightweight Topic Push',
    badgeTone: 'bg-[#317f6f]/12 text-[#2b7a69] dark:bg-[#317f6f]/25 dark:text-[#4fd1b5]',
  },
]

const CHECK_INTERVAL_OPTIONS: { value: number; label: string }[] = [
  { value: 1, label: 'Every 1 min' },
  { value: 2, label: 'Every 2 min' },
  { value: 3, label: 'Every 3 min' },
  { value: 5, label: 'Every 5 min' },
  { value: 10, label: 'Every 10 min' },
  { value: 15, label: 'Every 15 min' },
  { value: 30, label: 'Every 30 min' },
  { value: 60, label: 'Every 60 min (1h)' },
]

function formatCheckInterval(minutes: number): { short: string; long: string } {
  if (minutes === 60) return { short: '1h', long: '1 hour' }
  if (minutes === 1) return { short: '1m', long: '1 minute' }
  return { short: `${minutes}m`, long: `${minutes} minutes` }
}

function ProviderIcon({ provider }: { provider: AlertConfig['provider'] }) {
  if (provider === 'telegram') {
    return (
      <svg viewBox="0 0 24 24" className="h-4.5 w-4.5 fill-current" aria-hidden="true">
        <path d="M21.94 4.53c.27-1.15-.43-1.6-1.19-1.31L2.63 10.2c-1.24.49-1.22 1.19-.21 1.5l4.64 1.45 10.76-6.79c.51-.31.97-.14.59.2L9.7 14.43l-.34 4.86c.49 0 .71-.22.98-.49l2.36-2.29 4.9 3.62c.9.5 1.55.24 1.78-.84l2.56-14.76z" />
      </svg>
    )
  }
  if (provider === 'discord') {
    return (
      <svg viewBox="0 0 24 24" className="h-4.5 w-4.5 fill-current" aria-hidden="true">
        <path d="M20.32 4.37a19.8 19.8 0 0 0-4.89-1.52.07.07 0 0 0-.08.04c-.21.38-.44.87-.61 1.25a18.27 18.27 0 0 0-5.49 0c-.17-.39-.41-.87-.62-1.25a.08.08 0 0 0-.08-.04c-1.7.29-3.34.81-4.89 1.52a.07.07 0 0 0-.03.03C.53 9.05-.32 13.58.1 18.06a.08.08 0 0 0 .03.05 19.9 19.9 0 0 0 5.99 3.03.08.08 0 0 0 .08-.03c.46-.63.87-1.3 1.22-2a.08.08 0 0 0-.04-.11 13.1 13.1 0 0 1-1.87-.89.08.08 0 0 1-.01-.13c.13-.09.25-.19.37-.29a.07.07 0 0 1 .08-.01c3.93 1.79 8.18 1.79 12.06 0a.07.07 0 0 1 .08.01c.12.1.24.2.37.29a.08.08 0 0 1-.01.13c-.6.35-1.22.65-1.87.89a.08.08 0 0 0-.04.11c.36.7.77 1.37 1.22 2a.08.08 0 0 0 .08.03 19.83 19.83 0 0 0 6-3.03.08.08 0 0 0 .03-.05c.5-5.18-.84-9.68-3.55-13.66a.06.06 0 0 0-.03-.03zM8.02 15.33c-1.18 0-2.16-1.08-2.16-2.42 0-1.33.96-2.42 2.16-2.42 1.21 0 2.18 1.1 2.16 2.42 0 1.34-.96 2.42-2.16 2.42zm7.97 0c-1.18 0-2.16-1.08-2.16-2.42 0-1.33.96-2.42 2.16-2.42 1.21 0 2.18 1.1 2.16 2.42 0 1.34-.95 2.42-2.16 2.42z" />
      </svg>
    )
  }
  return (
    <svg viewBox="0 0 24 24" className="h-4.5 w-4.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      <polyline points="8 9 11 11.5 8 14" />
      <line x1="13" y1="14" x2="16.5" y2="14" />
    </svg>
  )
}

function renderTokens(tokens: PreviewToken[]) {
  return tokens.map((tok, i) => {
    if (tok.type === 'bold') {
      return (
        <strong key={i} className="font-semibold text-slate-900 dark:text-white">
          {tok.content}
        </strong>
      )
    }
    if (tok.type === 'italic') {
      return (
        <em key={i} className="italic text-slate-600 dark:text-slate-300">
          {tok.content}
        </em>
      )
    }
    if (tok.type === 'code') {
      return (
        <code
          key={i}
          className="font-mono-tabular rounded bg-slate-900/[0.08] px-1 py-0.5 text-[11px] text-sky-700 dark:bg-white/10 dark:text-sky-300"
        >
          {tok.content}
        </code>
      )
    }
    return <React.Fragment key={i}>{tok.content}</React.Fragment>
  })
}

export const NotificationsView: React.FC<NotificationsViewProps> = ({
  settings,
  activeTab,
  onTabChange,
  alertHistory,
  unreadAlertsCount,
  onMarkAlertRead,
  onMarkAllAlertsRead,
  onClearResolvedAlerts,
  onNavigateSection,
  searchQuery = '',
}) => {
  const [alertCfg, setAlertCfg] = useState<AlertConfig>(DEFAULT_ALERT_CONFIG)
  const [savingAlerts, setSavingAlerts] = useState(false)
  const [testingAlert, setTestingAlert] = useState(false)
  const [testingKey, setTestingKey] = useState<AlertTemplateKey | null>(null)
  const [alertFeedback, setAlertFeedback] = useState<string | null>(null)
  const [showBotToken, setShowBotToken] = useState(false)
  const [activeCategory, setActiveCategory] = useState<AlertTemplateCategory | 'all'>('all')
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>('all')
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({})
  const textareaRefs = useRef<Partial<Record<AlertTemplateKey, HTMLTextAreaElement | null>>>({})

  useEffect(() => {
    void fetchAlertConfig(settings).then(setAlertCfg)
  }, [settings])

  const templates = hydrateAlertTemplates(alertCfg)

  const syncLegacyFlags = (
    nextTemplates: Record<AlertTemplateKey, AlertTemplateConfig>,
    base: AlertConfig
  ): AlertConfig => ({
    ...base,
    notifyOfflineServers: nextTemplates.server_offline.enabled || nextTemplates.server_online.enabled,
    notifyOfflineCameras: nextTemplates.camera_offline.enabled || nextTemplates.camera_online.enabled,
    notifyWanDown:
      nextTemplates.wan_down.enabled ||
      nextTemplates.wan_up.enabled ||
      nextTemplates.wan_ip_changed.enabled,
    notifyNewDevice: nextTemplates.unknown_device_joined.enabled,
    notifyIspDegraded: nextTemplates.isp_degraded.enabled || nextTemplates.isp_recovered.enabled,
    templates: nextTemplates,
  })

  const updateTemplate = (key: AlertTemplateKey, patch: Partial<AlertTemplateConfig>) => {
    const nextTemplates: Record<AlertTemplateKey, AlertTemplateConfig> = {
      ...templates,
      [key]: { ...templates[key], ...patch },
    }
    setAlertCfg((prev) => syncLegacyFlags(nextTemplates, prev))
  }

  const handleResetSingle = (key: AlertTemplateKey) => {
    const def = ALERT_TEMPLATE_DEFINITIONS.find((d) => d.key === key)
    if (!def) return
    updateTemplate(key, { enabled: def.defaultEnabled, body: def.defaultBody })
  }

  const handleResetAll = () => {
    const defaults = buildDefaultTemplates()
    setAlertCfg((prev) => syncLegacyFlags(defaults, prev))
    setAlertFeedback('All templates reset to defaults (click Save Notifications to apply).')
  }

  const handleBulkToggle = (mode: 'enable_all' | 'disable_recovery') => {
    const next = { ...templates }
    if (mode === 'enable_all') {
      for (const def of ALERT_TEMPLATE_DEFINITIONS) {
        next[def.key] = { ...next[def.key], enabled: true }
      }
    } else {
      for (const key of RECOVERY_TEMPLATE_KEYS) {
        next[key] = { ...next[key], enabled: false }
      }
    }
    setAlertCfg((prev) => syncLegacyFlags(next, prev))
  }

  const handleInsertVariable = (key: AlertTemplateKey, varName: string) => {
    const token = `{{${varName}}}`
    const el = textareaRefs.current[key]
    const current = templates[key].body
    if (!el) {
      updateTemplate(key, { body: `${current}${token}` })
      return
    }
    const start = el.selectionStart ?? current.length
    const end = el.selectionEnd ?? current.length
    const updated = `${current.slice(0, start)}${token}${current.slice(end)}`
    updateTemplate(key, { body: updated })
    requestAnimationFrame(() => {
      el.focus()
      const caret = start + token.length
      el.setSelectionRange(caret, caret)
    })
  }

  const checkIntervalMin = alertCfg.checkIntervalMin ?? 5
  const intervalLabel = formatCheckInterval(checkIntervalMin)

  const handleSaveAlerts = async (e?: React.FormEvent) => {
    e?.preventDefault()
    setSavingAlerts(true)
    setAlertFeedback(null)
    const payload = syncLegacyFlags(templates, alertCfg)
    const res = await saveAlertConfig(settings, payload)
    setAlertFeedback(
      res.ok
        ? payload.enabled
          ? `Notifications & templates saved — 24/7 cron monitor active (every ${intervalLabel.long}).`
          : 'Notifications & templates saved (cron monitor paused).'
        : 'Failed to save notification settings.'
    )
    setSavingAlerts(false)
  }

  const handleToggleMonitorEnabled = async () => {
    const prevCfg = alertCfg
    const nextEnabled = !prevCfg.enabled
    const nextCfg = syncLegacyFlags(templates, { ...prevCfg, enabled: nextEnabled })
    setAlertCfg(nextCfg)
    setSavingAlerts(true)
    setAlertFeedback(null)
    const res = await saveAlertConfig(settings, nextCfg)
    if (!res.ok) {
      setAlertCfg(prevCfg)
      setAlertFeedback('Failed to update 24/7 monitor state.')
    } else {
      setAlertFeedback(
        nextEnabled
          ? `24/7 cron monitor enabled (every ${intervalLabel.long}).`
          : '24/7 cron monitor paused.'
      )
    }
    setSavingAlerts(false)
  }

  const handleTestAlert = async (templateKey?: AlertTemplateKey) => {
    if (templateKey) {
      setTestingKey(templateKey)
    } else {
      setTestingAlert(true)
    }
    setAlertFeedback(null)
    const payload = syncLegacyFlags(templates, alertCfg)
    await saveAlertConfig(settings, payload)
    const res = await sendTestAlert(settings, templateKey)
    setAlertFeedback(
      res.ok
        ? templateKey
          ? `Sent "${templateKey}" test preview: ${res.message}`
          : `Test sent: ${res.message}`
        : `Error: ${res.message}`
    )
    setTestingAlert(false)
    setTestingKey(null)
  }

  const enabledTemplateCount = ALERT_TEMPLATE_DEFINITIONS.filter(
    (d) => templates[d.key].enabled
  ).length

  const visibleDefinitions = ALERT_TEMPLATE_DEFINITIONS.filter(
    (d) => activeCategory === 'all' || d.category === activeCategory
  )

  const parseMode = alertCfg.parseMode === 'plain' ? 'plain' : 'html'

  const activeAlertsCount = useMemo(
    () => alertHistory.filter((e) => e.status === 'active').length,
    [alertHistory]
  )
  const resolvedAlertsCount = alertHistory.length - activeAlertsCount

  const filteredHistory = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return alertHistory.filter((entry) => {
      if (historyFilter === 'active' && entry.status !== 'active') return false
      if (historyFilter === 'unread' && entry.read) return false
      if (historyFilter === 'resolved' && entry.status !== 'resolved') return false
      if (q) {
        const hay = `${entry.title} ${entry.detail} ${entry.category} ${entry.status}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [alertHistory, historyFilter, searchQuery])

  return (
    <div className="space-y-5">
      {/* Compact Workspace Sub-Navigation Bar (2 Tabs) */}
      <div className="glass-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl px-3.5 py-2.5 sm:px-4">
        <div className="flex flex-wrap items-center gap-1 rounded-xl bg-slate-900/[0.05] p-1 dark:bg-white/[0.06]">
          <button
            type="button"
            onClick={() => onTabChange('settings')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
              activeTab === 'settings'
                ? 'bg-white text-slate-900 shadow-xs dark:bg-white/15 dark:text-white'
                : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            <Bell className="h-3.5 w-3.5" />
            Bot &amp; Templates
            <span
              className={`h-2 w-2 rounded-full ${
                alertCfg.enabled ? 'bg-emerald-500' : 'bg-slate-400'
              }`}
            />
          </button>
          <button
            type="button"
            onClick={() => onTabChange('history')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
              activeTab === 'history'
                ? 'bg-white text-slate-900 shadow-xs dark:bg-white/15 dark:text-white'
                : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            <History className="h-3.5 w-3.5" />
            Alert History
            {unreadAlertsCount > 0 ? (
              <span className="font-mono-tabular rounded-md bg-rose-500 px-1.5 py-0.5 text-[10px] font-bold text-white">
                {unreadAlertsCount}
              </span>
            ) : null}
          </button>
        </div>

        {/* Quick Status Glance */}
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500 dark:text-slate-400">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <span
              className={`h-2 w-2 rounded-full ${
                activeAlertsCount > 0 ? 'bg-amber-500 animate-pulse-dot' : 'bg-emerald-500'
              }`}
            />
            {activeAlertsCount > 0
              ? `${activeAlertsCount} active alert${activeAlertsCount === 1 ? '' : 's'}`
              : 'All sensors healthy'}
          </span>
          <span className="hidden text-slate-300 sm:inline dark:text-slate-600">·</span>
          <span className="font-mono-tabular hidden sm:inline">
            {alertCfg.enabled ? `Cron every ${intervalLabel.short}` : 'Monitor paused'}
          </span>
        </div>
      </div>

      {/* TAB 1: Alert History (Synced with Navbar Bell) */}
      {activeTab === 'history' && (
        <div className="space-y-5">
          {/* History Summary Strip */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="glass-panel rounded-3xl p-4 sm:p-5">
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span>Active Health Alerts</span>
                <AlertTriangle
                  className={`h-4 w-4 ${activeAlertsCount > 0 ? 'text-amber-500' : 'text-emerald-500'}`}
                />
              </div>
              <div className="mt-2 flex items-center gap-2">
                <span
                  className={`h-2.5 w-2.5 rounded-full ${
                    activeAlertsCount > 0 ? 'bg-amber-500 animate-pulse-dot' : 'bg-emerald-500'
                  }`}
                />
                <span className="font-mono-tabular text-xl font-bold text-slate-900 dark:text-white">
                  {activeAlertsCount}
                </span>
                <span className="text-xs text-slate-400">
                  {activeAlertsCount === 0 ? 'All Clear' : 'ongoing'}
                </span>
              </div>
              <p className="mt-1 text-[11px] text-slate-400">
                Automatically transitions to resolved when health recovers
              </p>
            </div>

            <div className="glass-panel rounded-3xl p-4 sm:p-5">
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span>Unread Notifications</span>
                <Bell
                  className={`h-4 w-4 ${unreadAlertsCount > 0 ? 'text-rose-500' : 'text-slate-400'}`}
                />
              </div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="font-mono-tabular text-xl font-bold text-slate-900 dark:text-white">
                  {unreadAlertsCount}
                </span>
                <span className="text-xs text-slate-400">
                  {unreadAlertsCount === 0 ? 'All caught up' : 'pending review'}
                </span>
              </div>
              <p className="mt-1 text-[11px] text-slate-400">
                Synced with top-bar bell badge &amp; persisted across reloads
              </p>
            </div>

            <div className="glass-panel rounded-3xl p-4 sm:p-5">
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span>Recorded Events</span>
                <History className="h-4 w-4 text-sky-500" />
              </div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="font-mono-tabular text-xl font-bold text-slate-900 dark:text-white">
                  {alertHistory.length}
                </span>
                <span className="text-xs text-slate-400">
                  {resolvedAlertsCount} resolved
                </span>
              </div>
              <p className="mt-1 text-[11px] text-slate-400">
                Recent dashboard health alerts stored locally (up to 100 events)
              </p>
            </div>
          </div>

          {/* Alert History Timeline Card */}
          <section className="glass-panel rounded-3xl p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-sky-500/12 text-sky-600 dark:text-sky-400">
                  <History className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                    Notification History
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Real-time alert log synced with the navbar bell · identical alerts deduplicated for 6 hours
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={unreadAlertsCount === 0}
                  onClick={onMarkAllAlertsRead}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/80 bg-white/75 px-3 py-1.5 text-[11px] font-semibold text-slate-700 transition-colors hover:border-sky-400/50 hover:text-sky-600 disabled:cursor-not-allowed disabled:opacity-45 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-200"
                >
                  <CheckCheck className="h-3.5 w-3.5" />
                  Mark All Read
                </button>
                <button
                  type="button"
                  disabled={resolvedAlertsCount === 0}
                  onClick={onClearResolvedAlerts}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/80 bg-white/75 px-3 py-1.5 text-[11px] font-semibold text-slate-600 transition-colors hover:border-rose-400/50 hover:text-rose-600 disabled:cursor-not-allowed disabled:opacity-45 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-300"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Clear Resolved
                </button>
              </div>
            </div>

            {/* Filter Pills */}
            <div className="mt-4 flex flex-wrap items-center gap-1 rounded-2xl bg-slate-900/[0.05] p-1 dark:bg-white/[0.06]">
              {(
                [
                  { id: 'all', label: `All (${alertHistory.length})` },
                  { id: 'active', label: `Active (${activeAlertsCount})` },
                  { id: 'unread', label: `Unread (${unreadAlertsCount})` },
                  { id: 'resolved', label: `Resolved (${resolvedAlertsCount})` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setHistoryFilter(tab.id)}
                  className={`rounded-xl px-3 py-1.5 text-[11px] font-semibold transition-colors ${
                    historyFilter === tab.id
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-white/15 dark:text-white'
                      : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {/* History List */}
            {filteredHistory.length === 0 ? (
              <div className="glass-inset mt-4 flex flex-col items-center justify-center rounded-2xl px-6 py-10 text-center">
                <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-emerald-500/12 text-emerald-600 dark:text-emerald-400">
                  <CheckCircle2 className="h-5 w-5" />
                </div>
                <p className="mt-3 text-sm font-semibold text-slate-800 dark:text-slate-100">
                  {alertHistory.length === 0
                    ? 'No health alerts recorded yet'
                    : 'No notifications match this filter'}
                </p>
                <p className="mt-1 max-w-md text-xs text-slate-500 dark:text-slate-400">
                  {alertHistory.length === 0
                    ? 'Router sensors, mini servers, IP cameras, and WAN uplinks look healthy. New alerts will appear here automatically.'
                    : 'Try switching filter tabs or clearing the top search bar.'}
                </p>
              </div>
            ) : (
              <div className="mt-4 space-y-2.5">
                {filteredHistory.map((entry) => {
                  const catMeta = CATEGORY_ICON_META[entry.category] ?? CATEGORY_ICON_META.system
                  const CatIcon = catMeta.icon
                  const isActive = entry.status === 'active'
                  return (
                    <div
                      key={entry.eventKey}
                      className={`glass-inset flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3.5 transition-colors ${
                        !entry.read
                          ? 'border-sky-400/40 bg-sky-500/[0.04] dark:border-sky-400/25 dark:bg-sky-500/[0.06]'
                          : 'border-slate-200/70 dark:border-white/10'
                      }`}
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-3">
                        <div
                          className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${catMeta.tone}`}
                        >
                          <CatIcon className="h-4 w-4" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            {!entry.read && (
                              <span
                                className="h-2 w-2 shrink-0 rounded-full bg-rose-500"
                                title="Unread"
                              />
                            )}
                            <span className="text-xs font-semibold text-slate-900 dark:text-white">
                              {entry.title}
                            </span>
                            <span
                              className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
                                entry.severity === 'crit'
                                  ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300'
                                  : 'bg-amber-500/12 text-amber-700 dark:text-amber-300'
                              }`}
                            >
                              {entry.severity === 'crit' ? 'Critical' : 'Warning'}
                            </span>
                            <span
                              className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
                                isActive
                                  ? 'bg-amber-500/12 text-amber-700 dark:text-amber-300'
                                  : 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                              }`}
                            >
                              {isActive && (
                                <span className="h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse-dot" />
                              )}
                              {isActive ? 'Active' : 'Resolved'}
                            </span>
                            {(entry.occurrences ?? 1) > 1 && (
                              <span
                                className="font-mono-tabular rounded-md bg-slate-900/[0.06] px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 dark:bg-white/10 dark:text-slate-300"
                                title={`Triggered ${entry.occurrences} times within 6h cooldown`}
                              >
                                ×{entry.occurrences}
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                            {entry.detail}
                          </p>
                          <div className="font-mono-tabular mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10.5px] text-slate-400">
                            <span>Triggered: {formatAlertTimestamp(entry.firstSeenAt)}</span>
                            {entry.resolvedAt && (
                              <span className="text-emerald-600 dark:text-emerald-400">
                                Resolved: {formatAlertTimestamp(entry.resolvedAt)}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {!entry.read && (
                          <button
                            type="button"
                            onClick={() => onMarkAlertRead(entry.eventKey)}
                            className="inline-flex items-center gap-1 rounded-xl border border-slate-200/80 bg-white/80 px-2.5 py-1.5 text-[11px] font-semibold text-slate-600 hover:border-sky-400/50 hover:text-sky-600 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-300"
                          >
                            <Check className="h-3 w-3" />
                            Mark Read
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            onMarkAlertRead(entry.eventKey)
                            onNavigateSection(entry.target)
                          }}
                          className="inline-flex items-center gap-1 rounded-xl border border-slate-200/80 bg-white/80 px-2.5 py-1.5 text-[11px] font-semibold text-sky-700 hover:border-sky-400/50 hover:bg-sky-500/10 dark:border-white/10 dark:bg-white/[0.06] dark:text-sky-300"
                        >
                          {TARGET_LABEL[entry.target]}
                          <ArrowUpRight className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 2: Bot & Templates (Uncluttered Configuration Workspace) */}
      {activeTab === 'settings' && (
        <>
      {/* Status Overview Strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="glass-panel rounded-3xl p-4 sm:p-5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Monitor Status</span>
            <CheckCircle2
              className={`h-4 w-4 ${alertCfg.enabled ? 'text-emerald-500' : 'text-slate-400'}`}
            />
          </div>
          <div className="mt-2 flex items-center gap-2">
            <span
              className={`h-2.5 w-2.5 rounded-full ${
                alertCfg.enabled ? 'bg-emerald-500 animate-pulse-dot' : 'bg-slate-400'
              }`}
            />
            <span className="text-base font-semibold text-slate-900 dark:text-white">
              {alertCfg.enabled ? 'Active (24/7 Cron)' : 'Paused'}
            </span>
          </div>
          <p className="mt-1 text-[11px] text-slate-400">
            Runs natively on router even when browser is closed
          </p>
        </div>

        <div className="glass-panel rounded-3xl p-4 sm:p-5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Delivery Channel</span>
            <Bell className="h-4 w-4 text-amber-500" />
          </div>
          <div className="mt-2 text-base font-semibold text-slate-900 dark:text-white">
            {alertCfg.provider === 'telegram'
              ? 'Telegram Bot'
              : alertCfg.provider === 'discord'
                ? 'Discord Webhook'
                : 'ntfy Push'}
          </div>
          <p className="mt-1 text-[11px] text-slate-400">
            {alertCfg.provider === 'telegram' && alertCfg.telegramThreadId
              ? `Forum Topic #${alertCfg.telegramThreadId} · ${parseMode === 'html' ? 'Rich HTML' : 'Plain'}`
              : parseMode === 'html'
                ? 'Provider-aware rich formatting enabled'
                : 'Plain text formatting'}
          </p>
        </div>

        <div className="glass-panel rounded-3xl p-4 sm:p-5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Active Templates</span>
            <Clock className="h-4 w-4 text-sky-500" />
          </div>
          <div className="mt-2 flex items-baseline gap-1.5">
            <span className="font-mono-tabular text-xl font-bold text-slate-900 dark:text-white">
              {enabledTemplateCount}
            </span>
            <span className="text-xs text-slate-400">
              / {ALERT_TEMPLATE_DEFINITIONS.length} enabled · every {intervalLabel.short}
            </span>
          </div>
          <p className="mt-1 text-[11px] text-slate-400">
            Per-event triggers & custom wording
          </p>
        </div>
      </div>

      {/* Main Webhook, Thresholds & Bot Settings Form */}
      <form onSubmit={handleSaveAlerts} className="glass-panel rounded-3xl p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-amber-500/12 text-amber-600 dark:text-amber-400">
              <Bell className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                Bot &amp; Webhook Notifications
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {alertCfg.enabled
                  ? `Background Lua monitor (/usr/sbin/dashboard-alert-monitor) checking health every ${intervalLabel.long}`
                  : 'Monitor paused — enable 24/7 Monitor to configure webhook delivery & thresholds'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5 rounded-2xl border border-slate-200/80 bg-white/75 px-3.5 py-2 dark:border-white/10 dark:bg-white/[0.05]">
            <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
              24/7 Monitor
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={alertCfg.enabled}
              aria-label="Enable 24/7 Monitor"
              disabled={savingAlerts}
              onClick={() => void handleToggleMonitorEnabled()}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:opacity-60 ${
                alertCfg.enabled ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-slate-700'
              }`}
            >
              <span
                className={`inline-block h-4.5 w-4.5 transform rounded-full bg-white shadow-xs transition-transform ${
                  alertCfg.enabled ? 'translate-x-5.5' : 'translate-x-1'
                }`}
              />
            </button>
          </div>
        </div>

        {alertCfg.enabled && (
          <>
        {/* Step 1: Delivery Channel & Formatting */}
        <div className="glass-inset mt-5 rounded-2xl p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h4 className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                Delivery Channel &amp; Message Style
              </h4>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Choose where notifications are sent and how text is styled
              </p>
            </div>

            {/* Clean 2-pill Format Toggle */}
            <div className="flex items-center gap-0.5 rounded-xl bg-slate-900/[0.05] p-1 text-[11px] dark:bg-white/[0.06]">
              <button
                type="button"
                onClick={() => setAlertCfg({ ...alertCfg, parseMode: 'html' })}
                className={`rounded-lg px-2.5 py-1 font-semibold transition-colors ${
                  parseMode === 'html'
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-white/15 dark:text-white'
                    : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
                }`}
              >
                Rich Format
              </button>
              <button
                type="button"
                onClick={() => setAlertCfg({ ...alertCfg, parseMode: 'plain' })}
                className={`rounded-lg px-2.5 py-1 font-semibold transition-colors ${
                  parseMode === 'plain'
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-white/15 dark:text-white'
                    : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
                }`}
              >
                Plain Text
              </button>
            </div>
          </div>

          {/* Provider Selector Cards */}
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
            {PROVIDER_OPTIONS.map((opt) => {
              const selected = alertCfg.provider === opt.id
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setAlertCfg({ ...alertCfg, provider: opt.id })}
                  className={`flex items-center justify-between rounded-xl border px-3 py-2.5 text-left transition-all ${
                    selected
                      ? 'border-sky-400/70 bg-sky-500/[0.08] ring-1 ring-sky-500/20 dark:border-sky-400/50 dark:bg-sky-500/12'
                      : 'border-slate-200/80 bg-white/70 hover:border-slate-300 hover:bg-white dark:border-white/10 dark:bg-white/[0.03] dark:hover:bg-white/[0.06]'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <div
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${opt.badgeTone}`}
                    >
                      <ProviderIcon provider={opt.id} />
                    </div>
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-slate-900 dark:text-white">
                        {opt.label}
                      </div>
                      <div className="truncate text-[10.5px] text-slate-500 dark:text-slate-400">
                        {opt.subtitle}
                      </div>
                    </div>
                  </div>
                  <span
                    className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                      selected
                        ? 'border-sky-500 bg-sky-500/15'
                        : 'border-slate-300 dark:border-slate-600'
                    }`}
                  >
                    {selected && <span className="h-2 w-2 rounded-full bg-sky-500" />}
                  </span>
                </button>
              )
            })}
          </div>

          {/* Provider Credentials */}
          <div className="mt-3.5 grid grid-cols-1 gap-3 md:grid-cols-3">
            {alertCfg.provider === 'telegram' ? (
              <>
                <label className="block text-xs">
                  <span className="flex items-center justify-between font-semibold text-slate-600 dark:text-slate-300">
                    <span>Bot Token</span>
                    <span className="text-[10px] font-normal text-slate-400">from @BotFather</span>
                  </span>
                  <div className="relative mt-1.5">
                    <input
                      type={showBotToken ? 'text' : 'password'}
                      value={alertCfg.telegramBotToken}
                      onChange={(e) =>
                        setAlertCfg({ ...alertCfg, telegramBotToken: e.target.value })
                      }
                      placeholder="123456:ABC-DEF..."
                      className="font-mono-tabular w-full rounded-xl border border-slate-200 bg-white/85 py-2 pr-9 pl-3 text-xs outline-none focus:border-sky-400 dark:border-white/10 dark:bg-white/[0.06]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowBotToken((v) => !v)}
                      title={showBotToken ? 'Hide Bot Token' : 'Show Bot Token'}
                      aria-label={showBotToken ? 'Hide Bot Token' : 'Show Bot Token'}
                      className="absolute top-1/2 right-2 -translate-y-1/2 rounded-lg p-1 text-slate-400 hover:bg-slate-900/5 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-slate-200"
                    >
                      {showBotToken ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </label>

                <label className="block text-xs">
                  <span className="flex items-center justify-between font-semibold text-slate-600 dark:text-slate-300">
                    <span>Chat ID</span>
                    <span className="text-[10px] font-normal text-slate-400">User or -100… group</span>
                  </span>
                  <input
                    value={alertCfg.telegramChatId}
                    onChange={(e) =>
                      setAlertCfg({ ...alertCfg, telegramChatId: e.target.value })
                    }
                    placeholder="-100123456789"
                    className="font-mono-tabular mt-1.5 w-full rounded-xl border border-slate-200 bg-white/85 px-3 py-2 text-xs outline-none focus:border-sky-400 dark:border-white/10 dark:bg-white/[0.06]"
                  />
                </label>

                <label className="block text-xs">
                  <span className="flex items-center justify-between font-semibold text-slate-600 dark:text-slate-300">
                    <span>
                      Topic / Thread ID{' '}
                      <span className="font-normal text-slate-400">(optional)</span>
                    </span>
                    <span className="text-[10px] font-normal text-slate-400">Forum group</span>
                  </span>
                  <input
                    value={alertCfg.telegramThreadId}
                    onChange={(e) =>
                      setAlertCfg({ ...alertCfg, telegramThreadId: e.target.value })
                    }
                    placeholder="e.g. 42"
                    className="font-mono-tabular mt-1.5 w-full rounded-xl border border-slate-200 bg-white/85 px-3 py-2 text-xs outline-none focus:border-sky-400 dark:border-white/10 dark:bg-white/[0.06]"
                  />
                </label>
              </>
            ) : (
              <label className="block text-xs md:col-span-3">
                <span className="flex items-center justify-between font-semibold text-slate-600 dark:text-slate-300">
                  <span>
                    {alertCfg.provider === 'discord' ? 'Discord Webhook URL' : 'ntfy Topic URL'}
                  </span>
                  <span className="text-[10px] font-normal text-slate-400">
                    {alertCfg.provider === 'discord'
                      ? 'Server Settings → Integrations → Webhooks'
                      : 'Public ntfy.sh or self-hosted endpoint'}
                  </span>
                </span>
                <input
                  value={alertCfg.webhookUrl}
                  onChange={(e) => setAlertCfg({ ...alertCfg, webhookUrl: e.target.value })}
                  placeholder={
                    alertCfg.provider === 'discord'
                      ? 'https://discord.com/api/webhooks/...'
                      : 'https://ntfy.sh/openwrt-homelab-alerts'
                  }
                  className="font-mono-tabular mt-1.5 w-full rounded-xl border border-slate-200 bg-white/85 px-3 py-2 text-xs outline-none focus:border-sky-400 dark:border-white/10 dark:bg-white/[0.06]"
                />
              </label>
            )}
          </div>
        </div>

        {/* Step 2: Check Interval & Alert Thresholds */}
        <div className="glass-inset mt-3.5 rounded-2xl p-4">
          <div className="mb-3 flex items-center gap-2">
            <h4 className="text-xs font-semibold text-slate-800 dark:text-slate-100">
              Health Check Interval &amp; Alert Thresholds
            </h4>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            <label className="col-span-2 block text-xs sm:col-span-1">
              <span className="font-medium text-slate-600 dark:text-slate-300">
                Cron Check Interval
              </span>
              <select
                value={checkIntervalMin}
                onChange={(e) =>
                  setAlertCfg({ ...alertCfg, checkIntervalMin: Number(e.target.value) })
                }
                className="font-mono-tabular mt-1 w-full rounded-xl border border-slate-200 bg-white/85 px-3 py-2 text-xs text-slate-800 outline-none focus:border-sky-400 dark:border-white/10 dark:bg-slate-900/80 dark:text-slate-100"
              >
                {CHECK_INTERVAL_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-xs">
              <span className="font-medium text-slate-600 dark:text-slate-300">Router SoC Temp</span>
              <div className="relative mt-1">
                <input
                  type="number"
                  min={60}
                  max={100}
                  value={alertCfg.routerTempThresholdC}
                  onChange={(e) =>
                    setAlertCfg({ ...alertCfg, routerTempThresholdC: Number(e.target.value) })
                  }
                  className="font-mono-tabular w-full rounded-xl border border-slate-200 bg-white/85 py-2 pr-9 pl-3 text-xs outline-none focus:border-sky-400 dark:border-white/10 dark:bg-white/[0.06]"
                />
                <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-[11px] font-semibold text-slate-400">
                  °C
                </span>
              </div>
            </label>

            <label className="block text-xs">
              <span className="font-medium text-slate-600 dark:text-slate-300">Mini Server Temp</span>
              <div className="relative mt-1">
                <input
                  type="number"
                  min={50}
                  max={95}
                  value={alertCfg.tempThresholdC}
                  onChange={(e) =>
                    setAlertCfg({ ...alertCfg, tempThresholdC: Number(e.target.value) })
                  }
                  className="font-mono-tabular w-full rounded-xl border border-slate-200 bg-white/85 py-2 pr-9 pl-3 text-xs outline-none focus:border-sky-400 dark:border-white/10 dark:bg-white/[0.06]"
                />
                <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-[11px] font-semibold text-slate-400">
                  °C
                </span>
              </div>
            </label>

            <label className="block text-xs">
              <span className="font-medium text-slate-600 dark:text-slate-300">ISP Packet Loss</span>
              <div className="relative mt-1">
                <input
                  type="number"
                  min={5}
                  max={100}
                  value={alertCfg.packetLossThreshold}
                  onChange={(e) =>
                    setAlertCfg({ ...alertCfg, packetLossThreshold: Number(e.target.value) })
                  }
                  className="font-mono-tabular w-full rounded-xl border border-slate-200 bg-white/85 py-2 pr-8 pl-3 text-xs outline-none focus:border-sky-400 dark:border-white/10 dark:bg-white/[0.06]"
                />
                <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-[11px] font-semibold text-slate-400">
                  %
                </span>
              </div>
            </label>

            <label className="block text-xs">
              <span className="font-medium text-slate-600 dark:text-slate-300">ISP High Latency</span>
              <div className="relative mt-1">
                <input
                  type="number"
                  min={30}
                  max={1000}
                  value={alertCfg.ispLatencyThresholdMs}
                  onChange={(e) =>
                    setAlertCfg({ ...alertCfg, ispLatencyThresholdMs: Number(e.target.value) })
                  }
                  className="font-mono-tabular w-full rounded-xl border border-slate-200 bg-white/85 py-2 pr-10 pl-3 text-xs outline-none focus:border-sky-400 dark:border-white/10 dark:bg-white/[0.06]"
                />
                <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-[11px] font-semibold text-slate-400">
                  ms
                </span>
              </div>
            </label>
          </div>
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200/70 pt-4 dark:border-white/10">
          <div className="text-xs text-slate-500 dark:text-slate-400">
            {alertFeedback || 'Deduplicated: alerts once on trigger and once on recovery with live metrics.'}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={testingAlert || testingKey !== null}
              onClick={() => void handleTestAlert()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white/80 px-3.5 py-2 text-xs font-semibold text-slate-700 hover:border-sky-400/50 hover:text-sky-600 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-200"
            >
              <Send className="h-3.5 w-3.5" />
              {testingAlert ? 'Sending...' : 'Send Test'}
            </button>
            <button
              type="submit"
              disabled={savingAlerts}
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:bg-amber-500"
            >
              <Save className="h-3.5 w-3.5" />
              {savingAlerts ? 'Saving...' : 'Save Notifications'}
            </button>
          </div>
        </div>
          </>
        )}
      </form>

      {/* Bot Message Template Manager */}
      <section className="glass-panel rounded-3xl p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-sky-500/12 text-sky-600 dark:text-sky-400">
              <MessageSquareCode className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                Bot Message Templates
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {alertCfg.enabled
                  ? 'Toggle individual alerts On/Off and customize templates'
                  : 'Enable 24/7 Monitor above to customize and preview bot message templates'}
              </p>
            </div>
          </div>

          {alertCfg.enabled ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => handleBulkToggle('enable_all')}
                className="rounded-xl border border-slate-200/80 bg-white/75 px-2.5 py-1.5 text-[11px] font-semibold text-slate-600 hover:border-sky-400/50 hover:text-sky-600 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-300"
              >
                Enable All
              </button>
              <button
                type="button"
                onClick={() => handleBulkToggle('disable_recovery')}
                className="rounded-xl border border-slate-200/80 bg-white/75 px-2.5 py-1.5 text-[11px] font-semibold text-slate-600 hover:border-amber-400/50 hover:text-amber-600 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-300"
              >
                Mute Recovery
              </button>
              <button
                type="button"
                onClick={handleResetAll}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-200/80 bg-white/75 px-2.5 py-1.5 text-[11px] font-semibold text-slate-600 hover:border-rose-400/50 hover:text-rose-600 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-300"
              >
                <RotateCcw className="h-3 w-3" />
                Reset All
              </button>
            </div>
          ) : (
            <span className="rounded-xl border border-slate-200/80 bg-white/70 px-3 py-1.5 text-[11px] font-semibold text-slate-500 dark:border-white/10 dark:bg-white/[0.05] dark:text-slate-400">
              Paused · {enabledTemplateCount}/{ALERT_TEMPLATE_DEFINITIONS.length} enabled
            </span>
          )}
        </div>

        {alertCfg.enabled && (
          <>
        {/* Category Filter Tabs */}
        <div className="mt-4 flex flex-wrap items-center gap-1 rounded-2xl bg-slate-900/[0.05] p-1 dark:bg-white/[0.06]">
          {ALERT_TEMPLATE_CATEGORIES.map((cat) => (
            <button
              key={cat.id}
              type="button"
              onClick={() => setActiveCategory(cat.id)}
              className={`rounded-xl px-3 py-1.5 text-[11px] font-semibold transition-colors ${
                activeCategory === cat.id
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-white/15 dark:text-white'
                  : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              {cat.label}
            </button>
          ))}
        </div>

        {/* Template Cards */}
        <div className="mt-4 space-y-3">
          {visibleDefinitions.map((def) => {
            const tpl = templates[def.key]
            const isExpanded = Boolean(expandedKeys[def.key])
            const previewLines = renderPreviewLines(tpl.body, parseMode)
            const isTestingThis = testingKey === def.key
            const catMeta = CATEGORY_ICON_META[def.category]
            const CatIcon = catMeta.icon

            return (
              <div
                key={def.key}
                className={`glass-inset rounded-2xl border transition-opacity ${
                  tpl.enabled
                    ? 'border-slate-200/70 dark:border-white/10'
                    : 'border-slate-200/40 opacity-65 dark:border-white/[0.05]'
                }`}
              >
                {/* Card Header */}
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedKeys((prev) => ({ ...prev, [def.key]: !prev[def.key] }))
                    }
                    className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                  >
                    <span className="text-slate-400">
                      {isExpanded ? (
                        <ChevronUp className="h-4 w-4" />
                      ) : (
                        <ChevronDown className="h-4 w-4" />
                      )}
                    </span>
                    <div
                      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-xl ${catMeta.tone}`}
                    >
                      <CatIcon className="h-3.5 w-3.5" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-semibold text-slate-900 dark:text-white">
                          {def.title}
                        </span>
                        <span
                          className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold capitalize ${KIND_BADGE[def.kind]}`}
                        >
                          {def.kind}
                        </span>
                        <code className="font-mono-tabular hidden text-[10px] text-slate-400 sm:inline">
                          {def.key}
                        </code>
                      </div>
                      <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                        {def.description}
                      </p>
                    </div>
                  </button>

                  {/* On/Off Toggle Switch */}
                  <button
                    type="button"
                    role="switch"
                    aria-checked={tpl.enabled}
                    aria-label={`Toggle ${def.title}`}
                    onClick={() => updateTemplate(def.key, { enabled: !tpl.enabled })}
                    className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
                      tpl.enabled
                        ? 'bg-emerald-500'
                        : 'bg-slate-300 dark:bg-slate-700'
                    }`}
                  >
                    <span
                      className={`inline-block h-4.5 w-4.5 transform rounded-full bg-white shadow-xs transition-transform ${
                        tpl.enabled ? 'translate-x-5.5' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                {/* Expandable Editor & Live Preview */}
                {isExpanded && (
                  <div className="grid grid-cols-1 gap-4 border-t border-slate-200/70 p-4 lg:grid-cols-12 dark:border-white/10">
                    {/* Left: Editor + Clickable Placeholder Chips */}
                    <div className="space-y-2.5 lg:col-span-7">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-semibold text-slate-600 dark:text-slate-300">
                          Message Template
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleResetSingle(def.key)}
                            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[10.5px] font-semibold text-slate-500 hover:bg-slate-900/5 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-slate-200"
                          >
                            <RotateCcw className="h-3 w-3" />
                            Reset
                          </button>
                          <button
                            type="button"
                            disabled={isTestingThis || testingAlert}
                            onClick={() => void handleTestAlert(def.key)}
                            className="inline-flex items-center gap-1 rounded-lg border border-sky-500/30 bg-sky-500/10 px-2.5 py-1 text-[10.5px] font-semibold text-sky-700 hover:bg-sky-500/15 disabled:opacity-60 dark:text-sky-300"
                          >
                            <Send className="h-3 w-3" />
                            {isTestingThis ? 'Sending...' : 'Send Test'}
                          </button>
                        </div>
                      </div>

                      <textarea
                        ref={(el) => {
                          textareaRefs.current[def.key] = el
                        }}
                        rows={3}
                        value={tpl.body}
                        onChange={(e) => updateTemplate(def.key, { body: e.target.value })}
                        className="font-mono-tabular w-full rounded-xl border border-slate-200 bg-white/85 px-3 py-2 text-xs leading-relaxed text-slate-800 outline-none focus:border-sky-400 dark:border-white/10 dark:bg-slate-950/50 dark:text-slate-100"
                      />

                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center gap-1 text-[10.5px] font-medium text-slate-400">
                          <Sparkles className="h-3 w-3" />
                          Insert:
                        </span>
                        {def.variables.map((v) => (
                          <button
                            key={v}
                            type="button"
                            onClick={() => handleInsertVariable(def.key, v)}
                            className="font-mono-tabular rounded-lg border border-slate-200/80 bg-white/75 px-2 py-0.5 text-[10.5px] font-medium text-sky-700 transition-colors hover:border-sky-400 hover:bg-sky-500/10 dark:border-white/10 dark:bg-white/[0.06] dark:text-sky-300"
                          >
                            {`{{${v}}}`}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Right: Live Preview Bubble */}
                    <div className="lg:col-span-5">
                      <div className="mb-1.5 flex items-center justify-between text-[11px]">
                        <span className="inline-flex items-center gap-1 font-semibold text-slate-600 dark:text-slate-300">
                          <Eye className="h-3.5 w-3.5 text-sky-500" />
                          Live Preview
                        </span>
                        <span className="text-[10px] capitalize text-slate-400">
                          {alertCfg.provider} · {parseMode === 'html' ? 'Rich' : 'Plain'}
                        </span>
                      </div>
                      <div
                        className={`rounded-2xl border p-3 text-xs leading-relaxed shadow-xs ${
                          alertCfg.provider === 'discord'
                            ? 'border-l-4 border-slate-200 border-l-sky-500 bg-slate-100/80 text-slate-700 dark:border-white/10 dark:border-l-sky-400 dark:bg-slate-900/80 dark:text-slate-200'
                            : 'border-sky-200/70 bg-sky-50/70 text-slate-700 dark:border-sky-400/20 dark:bg-slate-900/75 dark:text-slate-200'
                        }`}
                      >
                        {previewLines.map((lineTokens, lineIdx) => (
                          <div key={lineIdx} className="min-h-[1.2em] break-words">
                            {renderTokens(lineTokens)}
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>

        {/* Footer Save Bar inside Template Manager */}
        <div className="mt-5 flex items-center justify-end border-t border-slate-200/70 pt-4 dark:border-white/10">
          <button
            type="button"
            disabled={savingAlerts}
            onClick={() => void handleSaveAlerts()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-amber-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-amber-500"
          >
            <Save className="h-3.5 w-3.5" />
            {savingAlerts ? 'Saving...' : 'Save Templates'}
          </button>
        </div>
          </>
        )}
      </section>
        </>
      )}
    </div>
  )
}
