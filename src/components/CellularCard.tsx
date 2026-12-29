import React, { useState } from 'react'
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Cpu,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  Radio,
  RefreshCw,
  RotateCw,
  Shield,
  Signal,
  Smartphone,
} from 'lucide-react'
import type { CellularInfo, LuciPaths } from '../types/dashboard'
import { formatMbps } from '../utils/format'
import { getLinkTarget, resolveRouterLink } from '../services/routerLinks'

interface CellularCardProps {
  cellular: CellularInfo
  routerUrl?: string
  luciPaths?: LuciPaths
  onRefresh?: () => void
  isRefreshing?: boolean
  onReconnectLte?: () => Promise<void>
  reconnecting?: boolean
}

type QualityTone = 'emerald' | 'sky' | 'amber' | 'rose' | 'slate'

interface RfMetricEval {
  label: string
  tone: QualityTone
  segments: number
}

function toSegments(val: number, min: number, max: number): number {
  const ratio = (val - min) / (max - min)
  return Math.max(1, Math.min(5, Math.round(ratio * 5)))
}

function evalRsrp(val: number | null): RfMetricEval {
  if (val === null || !Number.isFinite(val)) return { label: 'N/A', tone: 'slate', segments: 0 }
  const segments = toSegments(val, -120, -65)
  if (val >= -80) return { label: 'Excellent', tone: 'emerald', segments }
  if (val >= -90) return { label: 'Good', tone: 'sky', segments }
  if (val >= -100) return { label: 'Fair', tone: 'amber', segments }
  return { label: 'Poor', tone: 'rose', segments }
}

function evalRsrq(val: number | null): RfMetricEval {
  if (val === null || !Number.isFinite(val)) return { label: 'N/A', tone: 'slate', segments: 0 }
  const segments = toSegments(val, -22, -3)
  if (val >= -10) return { label: 'Excellent', tone: 'emerald', segments }
  if (val >= -15) return { label: 'Good', tone: 'sky', segments }
  if (val >= -20) return { label: 'Fair', tone: 'amber', segments }
  return { label: 'Poor', tone: 'rose', segments }
}

function evalSinr(val: number | null): RfMetricEval {
  if (val === null || !Number.isFinite(val)) return { label: 'N/A', tone: 'slate', segments: 0 }
  const segments = toSegments(val, -10, 30)
  if (val >= 20) return { label: 'Excellent', tone: 'emerald', segments }
  if (val >= 13) return { label: 'Good', tone: 'sky', segments }
  if (val >= 0) return { label: 'Fair', tone: 'amber', segments }
  return { label: 'Poor', tone: 'rose', segments }
}

function evalRssi(val: number | null): RfMetricEval {
  if (val === null || !Number.isFinite(val)) return { label: 'N/A', tone: 'slate', segments: 0 }
  const segments = toSegments(val, -110, -50)
  if (val >= -65) return { label: 'Excellent', tone: 'emerald', segments }
  if (val >= -75) return { label: 'Good', tone: 'sky', segments }
  if (val >= -85) return { label: 'Fair', tone: 'amber', segments }
  return { label: 'Poor', tone: 'rose', segments }
}

function evalSignalQuality(pct: number): { label: string; tone: QualityTone; bars: number } {
  const safe = Number.isFinite(pct) ? Math.max(0, Math.min(100, Math.round(pct))) : 0
  if (safe === 0) return { label: 'No Signal', tone: 'rose', bars: 0 }
  if (safe >= 80) return { label: 'Excellent', tone: 'emerald', bars: 5 }
  if (safe >= 60) return { label: 'Good', tone: 'sky', bars: 4 }
  if (safe >= 40) return { label: 'Fair', tone: 'amber', bars: 3 }
  if (safe >= 20) return { label: 'Weak', tone: 'amber', bars: 2 }
  return { label: 'Poor', tone: 'rose', bars: 1 }
}

function stateBadgeInfo(state: string): { label: string; tone: QualityTone; pulse: boolean } {
  const norm = (state || 'unknown').toLowerCase()
  if (norm === 'connected') return { label: 'Connected', tone: 'emerald', pulse: true }
  if (norm === 'registered') return { label: 'Registered', tone: 'sky', pulse: true }
  if (norm === 'searching' || norm === 'connecting' || norm === 'enabling') {
    const label = norm.charAt(0).toUpperCase() + norm.slice(1)
    return { label, tone: 'amber', pulse: true }
  }
  if (norm === 'enabled') return { label: 'Enabled', tone: 'sky', pulse: false }
  if (norm === 'disabled' || norm === 'failed' || norm === 'absent') {
    const label = norm.charAt(0).toUpperCase() + norm.slice(1)
    return { label, tone: 'rose', pulse: false }
  }
  return { label: state || 'Unknown', tone: 'slate', pulse: false }
}

const TONE_BADGE: Record<QualityTone, string> = {
  emerald: 'bg-emerald-500/14 text-emerald-700 ring-emerald-500/30 dark:text-emerald-300',
  sky: 'bg-sky-500/14 text-sky-700 ring-sky-500/30 dark:text-sky-300',
  amber: 'bg-amber-500/14 text-amber-800 ring-amber-500/30 dark:text-amber-300',
  rose: 'bg-rose-500/14 text-rose-700 ring-rose-500/30 dark:text-rose-300',
  slate:
    'bg-slate-500/12 text-slate-600 ring-slate-500/20 dark:bg-white/[0.06] dark:text-slate-400 dark:ring-white/10',
}

const TONE_BAR_LEVELS: Record<QualityTone, readonly string[]> = {
  emerald: [
    'bg-emerald-500/60',
    'bg-emerald-500/72',
    'bg-emerald-500/84',
    'bg-emerald-500/95',
    'bg-emerald-400',
  ],
  sky: ['bg-sky-500/60', 'bg-sky-500/72', 'bg-sky-500/84', 'bg-sky-500/95', 'bg-sky-400'],
  amber: [
    'bg-amber-500/65',
    'bg-amber-500/78',
    'bg-amber-500/88',
    'bg-amber-500',
    'bg-amber-400',
  ],
  rose: ['bg-rose-500/65', 'bg-rose-500/78', 'bg-rose-500/88', 'bg-rose-500', 'bg-rose-400'],
  slate: [
    'bg-slate-400/70',
    'bg-slate-400/75',
    'bg-slate-400/80',
    'bg-slate-400/85',
    'bg-slate-400',
  ],
}

const TONE_DOT: Record<QualityTone, string> = {
  emerald: 'bg-emerald-500',
  sky: 'bg-sky-500',
  amber: 'bg-amber-500',
  rose: 'bg-rose-500',
  slate: 'bg-slate-400',
}

function maskIdentity(value: string): string {
  const clean = (value || '').trim()
  if (!clean) return '—'
  if (clean.length <= 8) return '••••••••'
  return `${clean.slice(0, 6)}••••••${clean.slice(-4)}`
}

export const CellularCard: React.FC<CellularCardProps> = ({
  cellular,
  routerUrl,
  luciPaths,
  onRefresh,
  isRefreshing = false,
  onReconnectLte,
  reconnecting = false,
}) => {
  const [revealIds, setRevealIds] = useState(false)

  const stateInfo = stateBadgeInfo(cellular.state)
  const quality = evalSignalQuality(cellular.signalQuality)
  const signalPct = Number.isFinite(cellular.signalQuality)
    ? Math.max(0, Math.min(100, Math.round(cellular.signalQuality)))
    : 0

  const modemLuciHref = resolveRouterLink(
    luciPaths?.modem || '/cgi-bin/luci/admin/status/modemmanager',
    routerUrl,
    luciPaths
  )
  const modemLuciTarget = getLinkTarget(modemLuciHref)

  const rfTiles = [
    {
      id: 'rsrp',
      name: 'RSRP',
      sub: 'Reference Power',
      value: cellular.rsrp !== null && Number.isFinite(cellular.rsrp) ? `${cellular.rsrp}` : '—',
      unit: cellular.rsrp !== null ? 'dBm' : '',
      eval: evalRsrp(cellular.rsrp),
    },
    {
      id: 'rsrq',
      name: 'RSRQ',
      sub: 'Signal Quality',
      value: cellular.rsrq !== null && Number.isFinite(cellular.rsrq) ? `${cellular.rsrq}` : '—',
      unit: cellular.rsrq !== null ? 'dB' : '',
      eval: evalRsrq(cellular.rsrq),
    },
    {
      id: 'sinr',
      name: 'SINR',
      sub: 'Signal / Noise',
      value:
        cellular.sinr !== null && Number.isFinite(cellular.sinr)
          ? Number.isInteger(cellular.sinr)
            ? `${cellular.sinr}`
            : cellular.sinr.toFixed(1)
          : '—',
      unit: cellular.sinr !== null ? 'dB' : '',
      eval: evalSinr(cellular.sinr),
    },
    {
      id: 'rssi',
      name: 'RSSI',
      sub: 'Received Power',
      value: cellular.rssi !== null && Number.isFinite(cellular.rssi) ? `${cellular.rssi}` : '—',
      unit: cellular.rssi !== null ? 'dBm' : '',
      eval: evalRssi(cellular.rssi),
    },
  ]

  const simTone: QualityTone = !cellular.simPresent
    ? 'rose'
    : /ready/i.test(cellular.simState)
      ? 'emerald'
      : /pin|puk/i.test(cellular.simState)
        ? 'amber'
        : 'sky'

  const isErrorNote =
    !cellular.simPresent ||
    stateInfo.tone === 'rose' ||
    /fail|reject|absent|error/i.test(cellular.statusNote || '')

  const carrierDisplay = cellular.operatorName || cellular.simOperator || 'No Carrier'
  const ifaceLabel = (cellular.interfaceName || 'wan4').toUpperCase()

  return (
    <section className="glass-panel rounded-3xl p-4 sm:p-5">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-cyan-500/18 via-sky-500/15 to-indigo-500/18 text-cyan-600 ring-1 ring-cyan-500/25 dark:text-cyan-400">
            <Radio className="h-4.5 w-4.5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
              <h3 className="text-sm font-semibold tracking-tight text-slate-900 dark:text-white sm:text-base">
                {cellular.model || 'Cellular Modem'}
              </h3>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold ring-1 ${TONE_BADGE[stateInfo.tone]}`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${TONE_DOT[stateInfo.tone]} ${
                    stateInfo.pulse ? 'animate-pulse-dot' : ''
                  }`}
                />
                {stateInfo.label}
              </span>
              {cellular.mwanRole && (
                <span className="rounded-full bg-indigo-500/12 px-2.5 py-0.5 font-mono-tabular text-[10px] font-semibold text-indigo-700 ring-1 ring-indigo-500/20 dark:text-indigo-300">
                  {ifaceLabel} · {cellular.mwanRole}
                </span>
              )}
            </div>
            <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
              {[cellular.manufacturer, cellular.firmware].filter(Boolean).join(' · ') ||
                'LTE / 4G-5G Cellular Uplink'}
            </p>
          </div>
        </div>

        {/* Aligned Action Controls */}
        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              disabled={isRefreshing}
              title="Force refresh modem telemetry"
              className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-slate-200/80 bg-white/80 px-2.5 text-xs font-semibold text-slate-700 transition-colors hover:border-sky-400/50 hover:text-sky-600 disabled:cursor-not-allowed disabled:opacity-55 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-200 dark:hover:bg-white/10 dark:hover:text-sky-400"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin text-sky-500' : ''}`} />
              <span className="hidden sm:inline">Refresh</span>
            </button>
          )}
          {onReconnectLte && (
            <button
              type="button"
              onClick={() => void onReconnectLte()}
              disabled={reconnecting}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 text-xs font-semibold text-amber-800 transition-colors hover:bg-amber-500/18 disabled:cursor-not-allowed disabled:opacity-55 dark:text-amber-300"
            >
              <RotateCw className={`h-3.5 w-3.5 ${reconnecting ? 'animate-spin' : ''}`} />
              {reconnecting ? 'Reconnecting...' : 'Reconnect LTE'}
            </button>
          )}
          {luciPaths?.hasModemManager !== false && (
            <a
              href={modemLuciHref}
              target={modemLuciTarget}
              rel={modemLuciTarget === '_blank' ? 'noreferrer' : undefined}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-slate-900 px-3 text-xs font-semibold text-white transition-colors hover:bg-slate-800 dark:bg-white/12 dark:text-slate-100 dark:hover:bg-white/20"
            >
              ModemManager
              <ExternalLink className="h-3 w-3 opacity-80" />
            </a>
          )}
        </div>
      </div>

      {/* Semantic Diagnostic Status Banner */}
      {cellular.statusNote && (
        <div
          className={`mt-3.5 flex items-start gap-2.5 rounded-2xl border px-3.5 py-2.5 text-xs ${
            isErrorNote
              ? 'border-amber-500/30 bg-amber-500/[0.09] text-amber-900 dark:border-amber-400/25 dark:bg-amber-500/[0.11] dark:text-amber-200'
              : 'border-sky-500/25 bg-sky-500/[0.08] text-sky-900 dark:border-sky-400/25 dark:bg-sky-500/[0.10] dark:text-sky-200'
          }`}
        >
          <AlertTriangle
            className={`mt-0.5 h-4 w-4 shrink-0 ${
              isErrorNote ? 'text-amber-500' : 'text-sky-500'
            }`}
          />
          <span className="leading-relaxed">{cellular.statusNote}</span>
        </div>
      )}

      {/* Signal Meter + Access Tech / Band / Carrier Strip */}
      <div className="glass-inset mt-3.5 flex flex-col justify-between gap-3 rounded-2xl px-4 py-3.5 sm:flex-row sm:items-center">
        <div className="flex items-center gap-3.5">
          {/* 5-Bar Visual Signal Strength Meter with Graduated Shading */}
          <div
            className="flex h-10 items-end gap-1 rounded-xl bg-slate-900/[0.045] px-2.5 py-2 dark:bg-white/[0.05]"
            role="img"
            aria-label={`Signal strength ${signalPct}% (${quality.label})`}
          >
            {[0, 1, 2, 3, 4].map((idx) => {
              const barNum = idx + 1
              const lit = barNum <= quality.bars
              const heightPct = 26 + barNum * 14
              return (
                <span
                  key={barNum}
                  style={{ height: `${heightPct}%` }}
                  className={`w-1.5 rounded-full transition-all duration-300 ${
                    lit
                      ? TONE_BAR_LEVELS[quality.tone][idx]
                      : 'bg-slate-300/75 dark:bg-white/12'
                  }`}
                />
              )
            })}
          </div>

          <div>
            <div className="flex items-baseline gap-2">
              <span className="font-mono-tabular text-2xl font-bold leading-none text-slate-900 dark:text-white">
                {signalPct}%
              </span>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ${TONE_BADGE[quality.tone]}`}
              >
                {quality.label}
              </span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
              <span className="inline-flex items-center gap-1 font-semibold text-slate-800 dark:text-slate-100">
                <Signal className="h-3.5 w-3.5 text-cyan-500" />
                {carrierDisplay}
              </span>
              {cellular.operatorCode && (
                <span className="font-mono-tabular text-[11px] text-slate-500 dark:text-slate-400">
                  PLMN {cellular.operatorCode}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Access Tech, Band & Updated Pills */}
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="inline-flex items-center gap-1 rounded-xl bg-cyan-500/12 px-2.5 py-1 font-mono-tabular font-semibold text-cyan-700 ring-1 ring-cyan-500/20 dark:text-cyan-300">
            <Cpu className="h-3 w-3" />
            {cellular.accessTech || 'Unknown'}
          </span>
          {cellular.band && (
            <span className="rounded-xl bg-slate-900/[0.045] px-2.5 py-1 font-mono-tabular text-slate-700 dark:bg-white/[0.06] dark:text-slate-300">
              {cellular.band}
            </span>
          )}
          {cellular.updatedAt && (
            <span className="rounded-xl bg-slate-900/[0.045] px-2 py-1 font-mono-tabular text-[10.5px] text-slate-500 dark:bg-white/[0.05] dark:text-slate-400">
              {cellular.updatedAt}
            </span>
          )}
        </div>
      </div>

      {/* 4-Tile QManager RF Metrics Grid with Segmented Quality Bars */}
      <div className="mt-3.5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {rfTiles.map((tile) => (
          <div key={tile.id} className="glass-inset flex flex-col justify-between rounded-2xl p-3.5">
            <div className="flex items-start justify-between gap-1.5">
              <div>
                <div className="text-xs font-bold tracking-wide text-slate-800 dark:text-slate-100">
                  {tile.name}
                </div>
                <div className="text-[10.5px] text-slate-500 dark:text-slate-400">{tile.sub}</div>
              </div>
              <span
                className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ${TONE_BADGE[tile.eval.tone]}`}
              >
                {tile.eval.label}
              </span>
            </div>

            <div className="font-mono-tabular mt-2.5 flex items-baseline gap-1">
              <span className="text-xl font-bold tracking-tight text-slate-900 dark:text-white sm:text-2xl">
                {tile.value}
              </span>
              {tile.unit && (
                <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  {tile.unit}
                </span>
              )}
            </div>

            {/* 5-Segment Quality Bar */}
            <div className="mt-2.5 grid grid-cols-5 gap-1" aria-hidden="true">
              {[0, 1, 2, 3, 4].map((segIdx) => {
                const active = segIdx < tile.eval.segments
                return (
                  <span
                    key={segIdx}
                    className={`h-1.5 rounded-full transition-colors duration-300 ${
                      active
                        ? TONE_BAR_LEVELS[tile.eval.tone][segIdx]
                        : 'bg-slate-200/80 dark:bg-white/10'
                    }`}
                  />
                )
              })}
            </div>
          </div>
        ))}
      </div>

      {/* SIM, Identity, Session & Live Data Details */}
      <div className="mt-3.5 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {/* SIM & Carrier */}
        <div className="glass-inset rounded-2xl p-3.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <Smartphone className="h-3.5 w-3.5 text-sky-500" /> SIM Card
            </span>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ${TONE_BADGE[simTone]}`}
            >
              {cellular.simPresent ? cellular.simState || 'Ready' : 'No SIM'}
            </span>
          </div>
          <div className="mt-2 truncate font-semibold text-slate-900 dark:text-white">
            {cellular.simOperator || cellular.operatorName || '—'}
          </div>
          <div className="font-mono-tabular mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            Modem #{cellular.modemIndex || '0'} · Power {cellular.powerState || 'unknown'}
          </div>
        </div>

        {/* ICCID & IMEI (Masked / Toggleable) */}
        <div className="glass-inset rounded-2xl p-3.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <Shield className="h-3.5 w-3.5 text-indigo-500" /> ICCID &amp; IMEI
            </span>
            <button
              type="button"
              onClick={() => setRevealIds((v) => !v)}
              title={revealIds ? 'Mask ICCID & IMEI' : 'Reveal ICCID & IMEI'}
              aria-label={revealIds ? 'Mask ICCID and IMEI' : 'Reveal ICCID and IMEI'}
              className="rounded-lg p-1 text-slate-500 transition-colors hover:bg-slate-900/5 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-slate-100"
            >
              {revealIds ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            </button>
          </div>
          <div className="font-mono-tabular mt-1.5 truncate text-[11px] font-medium text-slate-800 dark:text-slate-100">
            <span className="text-slate-500 dark:text-slate-400">SIM </span>
            {revealIds ? cellular.simIccid || '—' : maskIdentity(cellular.simIccid)}
          </div>
          <div className="font-mono-tabular mt-0.5 truncate text-[11px] text-slate-600 dark:text-slate-300">
            <span className="text-slate-500 dark:text-slate-400">IMEI </span>
            {revealIds ? cellular.imei || '—' : maskIdentity(cellular.imei)}
          </div>
        </div>

        {/* Interface, APN & IPv4 */}
        <div className="glass-inset rounded-2xl p-3.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <Globe className="h-3.5 w-3.5 text-emerald-500" /> {ifaceLabel} Session
            </span>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ${
                cellular.interfaceUp ? TONE_BADGE.emerald : TONE_BADGE.slate
              }`}
            >
              {cellular.interfaceUp ? 'UP' : 'DOWN'}
            </span>
          </div>
          <div className="font-mono-tabular mt-2 truncate font-semibold text-slate-900 dark:text-white">
            {cellular.ipv4 || 'No IPv4 assigned'}
          </div>
          <div className="font-mono-tabular mt-0.5 truncate text-[11px] text-slate-500 dark:text-slate-400">
            APN:{' '}
            <span className="font-medium text-slate-700 dark:text-slate-200">
              {cellular.apn || 'auto'}
            </span>
          </div>
        </div>

        {/* Live Throughput & Data Counters */}
        <div className="glass-inset rounded-2xl p-3.5 text-xs">
          <div className="text-[10.5px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Cellular Traffic
          </div>
          <div className="mt-2 flex items-center gap-3 font-mono-tabular font-semibold">
            <span className="inline-flex items-center gap-0.5 text-sky-600 dark:text-sky-400">
              <ArrowDown className="h-3.5 w-3.5" />
              {formatMbps(cellular.rxMbps)}
            </span>
            <span className="inline-flex items-center gap-0.5 text-indigo-600 dark:text-indigo-400">
              <ArrowUp className="h-3.5 w-3.5" />
              {formatMbps(cellular.txMbps)}
            </span>
          </div>
          <div className="font-mono-tabular mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            Rx {Number(cellular.rxTotalGb || 0).toFixed(2)} GB · Tx{' '}
            {Number(cellular.txTotalGb || 0).toFixed(2)} GB
          </div>
        </div>
      </div>
    </section>
  )
}
