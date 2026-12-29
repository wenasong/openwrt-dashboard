import type { DashboardSnapshot, NavSection } from '../types/dashboard'

export type AlertCategory = 'system' | 'servers' | 'cameras' | 'wan' | 'clients'

export interface ActiveAlertItem {
  id: string
  title: string
  detail: string
  severity: 'warn' | 'crit'
  category: AlertCategory
  target: NavSection
}

export interface NotificationHistoryEntry {
  eventKey: string
  id: string
  title: string
  detail: string
  severity: 'warn' | 'crit'
  category: AlertCategory
  target: NavSection
  status: 'active' | 'resolved'
  read: boolean
  firstSeenAt: string
  lastSeenAt: string
  resolvedAt?: string
  occurrences?: number
}

export const ALERT_HISTORY_STORAGE_KEY = 'ruijie_dashboard_alert_history_v1'
const LEGACY_READ_ALERTS_KEY = 'ruijie_read_alerts_v1'
const MAX_HISTORY_ENTRIES = 100
export const ALERT_DEDUP_WINDOW_MS = 6 * 60 * 60 * 1000 // 6 hours

export function deriveActiveAlerts(snapshot: DashboardSnapshot): ActiveAlertItem[] {
  const list: ActiveAlertItem[] = []

  if (snapshot.system.temperatureC >= 80) {
    list.push({
      id: 'router-temp',
      title: `Router high temp (${snapshot.system.temperatureC}°C)`,
      detail: snapshot.system.model,
      severity: 'crit',
      category: 'system',
      target: 'overview',
    })
  }

  for (const s of snapshot.servers ?? []) {
    if (s.status === 'offline') {
      list.push({
        id: `srv-off-${s.id}`,
        title: `${s.name} is offline`,
        detail: s.ip,
        severity: 'crit',
        category: 'servers',
        target: 'servers',
      })
    } else if (s.tempC >= 75) {
      list.push({
        id: `srv-temp-${s.id}`,
        title: `${s.name} hot (${s.tempC}°C)`,
        detail: `${s.ip} · Check cooling`,
        severity: 'warn',
        category: 'servers',
        target: 'servers',
      })
    }
  }

  for (const c of snapshot.cameras ?? []) {
    if (c.status === 'offline') {
      list.push({
        id: `cam-off-${c.id}`,
        title: `${c.name} is offline`,
        detail: c.ip,
        severity: 'crit',
        category: 'cameras',
        target: 'cameras',
      })
    }
  }

  if (snapshot.ispHealth) {
    if (snapshot.ispHealth.overallStatus === 'down') {
      list.push({
        id: 'isp-down',
        title: 'ISP uplink unreachable (100% loss)',
        detail: snapshot.isp.provider,
        severity: 'crit',
        category: 'wan',
        target: 'network',
      })
    } else if (snapshot.ispHealth.packetLossPercent >= 20) {
      list.push({
        id: 'isp-loss',
        title: `ISP packet loss ${snapshot.ispHealth.packetLossPercent}%`,
        detail: `Avg ${snapshot.ispHealth.avgLatencyMs}ms · Jitter ${snapshot.ispHealth.avgJitterMs}ms`,
        severity: 'warn',
        category: 'wan',
        target: 'network',
      })
    }
  }

  for (const cl of snapshot.clients ?? []) {
    if (cl.active && cl.trusted === false) {
      const displayName = cl.alias?.trim() || cl.hostname || cl.ip
      list.push({
        id: `new-dev-${cl.mac}`,
        title: `New / untrusted device: ${displayName}`,
        detail: `${cl.ip} · ${cl.mac}${cl.band ? ` · WiFi ${cl.band}` : ''}`,
        severity: 'warn',
        category: 'clients',
        target: 'network',
      })
    }
  }

  return list
}

function loadLegacyReadIds(): Set<string> {
  try {
    const raw = localStorage.getItem(LEGACY_READ_ALERTS_KEY)
    const parsed = raw ? (JSON.parse(raw) as unknown) : []
    if (Array.isArray(parsed)) {
      return new Set(parsed.filter((x): x is string => typeof x === 'string'))
    }
  } catch {
    // ignore
  }
  return new Set()
}

function parseTimeMs(iso?: string): number {
  if (!iso) return 0
  const ms = Date.parse(iso)
  return Number.isNaN(ms) ? 0 : ms
}

/**
 * Collapses existing duplicate entries for the same alert ID recorded within 6 hours.
 */
function deduplicateHistory(entries: NotificationHistoryEntry[]): NotificationHistoryEntry[] {
  const result: NotificationHistoryEntry[] = []
  for (const entry of entries) {
    const entryMs = parseTimeMs(entry.firstSeenAt)
    const existingIdx = result.findIndex(
      (kept) =>
        kept.id === entry.id &&
        Math.abs(parseTimeMs(kept.firstSeenAt) - entryMs) < ALERT_DEDUP_WINDOW_MS
    )
    if (existingIdx === -1) {
      result.push(entry)
    } else {
      const kept = result[existingIdx]
      const earliestMs = Math.min(parseTimeMs(kept.firstSeenAt), entryMs)
      const latestMs = Math.max(parseTimeMs(kept.lastSeenAt), parseTimeMs(entry.lastSeenAt))
      result[existingIdx] = {
        ...kept,
        status: kept.status === 'active' || entry.status === 'active' ? 'active' : 'resolved',
        read: kept.read && entry.read,
        firstSeenAt: earliestMs > 0 ? new Date(earliestMs).toISOString() : kept.firstSeenAt,
        lastSeenAt: latestMs > 0 ? new Date(latestMs).toISOString() : kept.lastSeenAt,
        occurrences: (kept.occurrences ?? 1) + (entry.occurrences ?? 1),
      }
    }
  }
  return result.slice(0, MAX_HISTORY_ENTRIES)
}

export function loadAlertHistory(): NotificationHistoryEntry[] {
  try {
    const raw = localStorage.getItem(ALERT_HISTORY_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const valid = parsed
      .filter(
        (item): item is NotificationHistoryEntry =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof (item as NotificationHistoryEntry).eventKey === 'string' &&
          typeof (item as NotificationHistoryEntry).id === 'string' &&
          typeof (item as NotificationHistoryEntry).title === 'string'
      )
      .slice(0, MAX_HISTORY_ENTRIES)
    const deduped = deduplicateHistory(valid)
    if (deduped.length !== valid.length) {
      saveAlertHistory(deduped)
    }
    return deduped
  } catch {
    return []
  }
}

export function saveAlertHistory(entries: NotificationHistoryEntry[]): void {
  try {
    const trimmed = entries.slice(0, MAX_HISTORY_ENTRIES)
    localStorage.setItem(ALERT_HISTORY_STORAGE_KEY, JSON.stringify(trimmed))
    // Keep legacy key in sync with currently read active alert IDs
    const readActiveIds = trimmed
      .filter((e) => e.status === 'active' && e.read)
      .map((e) => e.id)
    localStorage.setItem(LEGACY_READ_ALERTS_KEY, JSON.stringify(readActiveIds))
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Reconciles live active alerts against persisted notification history.
 * - Preserves `read` status for ongoing active alerts (fixes hard-reload badge reset).
 * - Transitions cleared active alerts to `resolved` while keeping them in history.
 * - Creates fresh unread entries for new alerts or recurrences after resolution.
 */
export function reconcileAlertHistory(
  prev: NotificationHistoryEntry[],
  activeAlerts: ActiveAlertItem[],
  nowIso = new Date().toISOString()
): NotificationHistoryEntry[] {
  const legacyRead = prev.length === 0 ? loadLegacyReadIds() : new Set<string>()
  const activeById = new Map(activeAlerts.map((a) => [a.id, a]))
  const matchedActiveIds = new Set<string>()

  let changed = false
  const updated: NotificationHistoryEntry[] = prev.map((entry) => {
    if (entry.status !== 'active') return entry

    const live = activeById.get(entry.id)
    if (live) {
      matchedActiveIds.add(entry.id)
      if (
        entry.title !== live.title ||
        entry.detail !== live.detail ||
        entry.severity !== live.severity ||
        entry.category !== live.category ||
        entry.target !== live.target
      ) {
        changed = true
        return {
          ...entry,
          title: live.title,
          detail: live.detail,
          severity: live.severity,
          category: live.category,
          target: live.target,
          lastSeenAt: nowIso,
        }
      }
      return entry
    }

    // Condition resolved
    changed = true
    return {
      ...entry,
      status: 'resolved',
      resolvedAt: nowIso,
    }
  })

  const nowMs = parseTimeMs(nowIso) || Date.now()
  const newlyTriggered: NotificationHistoryEntry[] = []
  for (const alert of activeAlerts) {
    if (matchedActiveIds.has(alert.id)) continue

    // Suppress identical alert duplicates within a 6-hour cooldown window
    const recentSameIdx = updated.findIndex(
      (entry) =>
        entry.id === alert.id &&
        nowMs - parseTimeMs(entry.firstSeenAt) < ALERT_DEDUP_WINDOW_MS
    )

    if (recentSameIdx !== -1) {
      const existing = updated[recentSameIdx]
      changed = true
      updated[recentSameIdx] = {
        ...existing,
        title: alert.title,
        detail: alert.detail,
        severity: alert.severity,
        category: alert.category,
        target: alert.target,
        status: 'active',
        resolvedAt: undefined,
        lastSeenAt: nowIso,
        occurrences: (existing.occurrences ?? 1) + 1,
      }
      continue
    }

    changed = true
    newlyTriggered.push({
      eventKey: `${alert.id}@${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      id: alert.id,
      title: alert.title,
      detail: alert.detail,
      severity: alert.severity,
      category: alert.category,
      target: alert.target,
      status: 'active',
      read: legacyRead.has(alert.id),
      firstSeenAt: nowIso,
      lastSeenAt: nowIso,
      occurrences: 1,
    })
  }

  if (!changed) return prev
  return [...newlyTriggered, ...updated].slice(0, MAX_HISTORY_ENTRIES)
}

export function formatAlertTimestamp(iso?: string): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000))
  const timeStr = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  if (diffSec < 60) return `Just now (${timeStr})`
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago · ${timeStr}`
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago · ${timeStr}`
  return `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })} · ${timeStr}`
}
