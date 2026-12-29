import React, { useState } from 'react'
import {
  AlertTriangle,
  Check,
  Clock,
  Compass,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  MapPin,
  Radio,
  Satellite,
  Server,
} from 'lucide-react'
import type { GpsInfo, NtpInfo, NtpSourceEntry } from '../types/dashboard'

interface GpsNtpCardProps {
  gps?: GpsInfo
  ntp?: NtpInfo
}

function fixBadgeMeta(gps?: GpsInfo): { label: string; cls: string; dot: string; pulse: boolean } {
  if (!gps) {
    return {
      label: 'Unavailable',
      cls: 'bg-slate-500/12 text-slate-600 ring-slate-500/20 dark:bg-white/[0.06] dark:text-slate-400',
      dot: 'bg-slate-400',
      pulse: false,
    }
  }
  const mode = (gps.fixMode || 'no-fix').toLowerCase()
  if (gps.fix && mode === '3d') {
    return {
      label: '3D Fix',
      cls: 'bg-emerald-500/15 text-emerald-700 ring-emerald-500/30 dark:text-emerald-300',
      dot: 'bg-emerald-500',
      pulse: true,
    }
  }
  if (gps.fix || mode === '2d') {
    return {
      label: '2D Fix',
      cls: 'bg-sky-500/15 text-sky-700 ring-sky-500/30 dark:text-sky-300',
      dot: 'bg-sky-500',
      pulse: true,
    }
  }
  if (gps.nmeaActive) {
    return {
      label: 'Searching',
      cls: 'bg-amber-500/14 text-amber-800 ring-amber-500/30 dark:text-amber-300',
      dot: 'bg-amber-500',
      pulse: true,
    }
  }
  return {
    label: 'No Fix',
    cls: 'bg-slate-500/12 text-slate-600 ring-slate-500/20 dark:bg-white/[0.06] dark:text-slate-400',
    dot: 'bg-slate-400',
    pulse: false,
  }
}

function stratumBadgeMeta(ntp?: NtpInfo): { label: string; cls: string; dot: string; pulse: boolean } {
  if (!ntp || !ntp.present) {
    return {
      label: 'NTP Offline',
      cls: 'bg-slate-500/12 text-slate-600 ring-slate-500/20 dark:bg-white/[0.06] dark:text-slate-400',
      dot: 'bg-slate-400',
      pulse: false,
    }
  }
  if (ntp.isStratum1 || ntp.gpsLocked) {
    return {
      label: 'Stratum 1 · GPS',
      cls: 'bg-emerald-500/15 text-emerald-700 ring-emerald-500/35 dark:text-emerald-300',
      dot: 'bg-emerald-500',
      pulse: true,
    }
  }
  if (ntp.stratum > 0 && ntp.stratum < 16) {
    return {
      label: `Stratum ${ntp.stratum} · ${ntp.refId || 'NTP'}`,
      cls: 'bg-sky-500/14 text-sky-700 ring-sky-500/30 dark:text-sky-300',
      dot: 'bg-sky-500',
      pulse: true,
    }
  }
  return {
    label: 'Unsynced',
    cls: 'bg-amber-500/14 text-amber-800 ring-amber-500/30 dark:text-amber-300',
    dot: 'bg-amber-500',
    pulse: true,
  }
}

function sourceStateMeta(src: NtpSourceEntry): { label: string; cls: string } {
  switch (src.state) {
    case '*':
      return {
        label: 'Selected',
        cls: 'bg-emerald-500/15 text-emerald-700 ring-emerald-500/30 dark:text-emerald-300',
      }
    case '+':
      return {
        label: 'Combined',
        cls: 'bg-sky-500/12 text-sky-700 ring-sky-500/25 dark:text-sky-300',
      }
    case '-':
      return {
        label: 'Standby',
        cls: 'bg-slate-500/12 text-slate-600 ring-slate-500/20 dark:bg-white/[0.06] dark:text-slate-400',
      }
    case 'x':
      return {
        label: 'False',
        cls: 'bg-rose-500/14 text-rose-700 ring-rose-500/30 dark:text-rose-300',
      }
    case '?':
    default:
      return {
        label: src.name === 'GPS' ? 'Awaiting Lock' : 'Unreachable',
        cls: 'bg-amber-500/12 text-amber-800 ring-amber-500/25 dark:text-amber-300',
      }
  }
}

function formatOffsetMs(val: number): string {
  const safe = Number.isFinite(val) ? val : 0
  const sign = safe > 0 ? '+' : ''
  return `${sign}${safe.toFixed(3)} ms`
}

function formatLastRx(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec)) return '—'
  if (sec < 60) return `${Math.round(sec)}s`
  if (sec < 3600) return `${Math.round(sec / 60)}m`
  return `${Math.round(sec / 3600)}h`
}

export const GpsNtpCard: React.FC<GpsNtpCardProps> = ({ gps, ntp }) => {
  const [revealCoords, setRevealCoords] = useState(false)
  const [copiedCoords, setCopiedCoords] = useState(false)

  const stratum = stratumBadgeMeta(ntp)
  const fixMeta = fixBadgeMeta(gps)
  const engineLabel = gps?.engine || ntp?.engine || 'ftlc-c23'

  const hasCoords =
    gps !== undefined &&
    gps.lat !== null &&
    gps.lon !== null &&
    Number.isFinite(gps.lat) &&
    Number.isFinite(gps.lon)

  const coordText =
    hasCoords && gps
      ? `${(gps.lat as number).toFixed(5)}, ${(gps.lon as number).toFixed(5)}`
      : ''

  const osmUrl =
    hasCoords && gps
      ? `https://www.openstreetmap.org/?mlat=${gps.lat}&mlon=${gps.lon}#map=16/${gps.lat}/${gps.lon}`
      : ''

  const handleCopyCoords = () => {
    if (!coordText) return
    navigator.clipboard?.writeText(coordText)
    setCopiedCoords(true)
    setTimeout(() => setCopiedCoords(false), 1600)
  }

  const sources = Array.isArray(ntp?.sources) ? ntp.sources : []
  const constellations = gps?.constellations ?? { gps: 0, glonass: 0, beidou: 0, galileo: 0 }

  return (
    <section className="glass-panel rounded-3xl p-4 sm:p-5">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-500/18 via-teal-500/15 to-sky-500/18 text-emerald-600 ring-1 ring-emerald-500/25 dark:text-emerald-400">
            <Satellite className="h-4.5 w-4.5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
              <h3 className="text-sm font-semibold tracking-tight text-slate-900 dark:text-white sm:text-base">
                GNSS Location &amp; Stratum 1 NTP Server
              </h3>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-mono-tabular text-[10.5px] font-semibold ring-1 ${stratum.cls}`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${stratum.dot} ${
                    stratum.pulse ? 'animate-pulse-dot' : ''
                  }`}
                />
                {stratum.label}
              </span>
              <span className="rounded-md bg-slate-900/[0.06] px-1.5 py-0.5 font-mono-tabular text-[10px] font-semibold text-slate-600 dark:bg-white/[0.08] dark:text-slate-300">
                {engineLabel}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Realtime modem GNSS receiver feeding chrony SHM 0 refclock &amp; LAN NTP server
            </p>
          </div>
        </div>

        {/* Privacy Coordinate Toggle */}
        <button
          type="button"
          onClick={() => setRevealCoords((v) => !v)}
          title={revealCoords ? 'Mask GPS coordinates' : 'Reveal GPS coordinates'}
          aria-label={revealCoords ? 'Mask GPS coordinates' : 'Reveal GPS coordinates'}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xl border border-slate-200/80 bg-white/80 px-2.5 text-xs font-semibold text-slate-700 transition-colors hover:border-sky-400/50 hover:text-sky-600 dark:border-white/10 dark:bg-white/[0.06] dark:text-slate-200 dark:hover:bg-white/10 dark:hover:text-sky-400"
        >
          {revealCoords ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
          <span>{revealCoords ? 'Hide Coords' : 'Show Coords'}</span>
        </button>
      </div>

      {/* Two-Column Body: Left = GPS Receiver | Right = Chrony Stratum 1 NTP Server */}
      <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-12">
        {/* LEFT: Realtime GPS Location & Satellites */}
        {gps?.present && (
          <div className="glass-inset flex flex-col justify-between rounded-2xl p-4 xl:col-span-6">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Compass className="h-4 w-4 text-teal-500" />
                  <span className="text-xs font-semibold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                    GPS / GNSS Receiver
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ${fixMeta.cls}`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${fixMeta.dot} ${
                        fixMeta.pulse ? 'animate-pulse-dot' : ''
                      }`}
                    />
                    {fixMeta.label}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 font-mono-tabular text-[10px]">
                  {gps.source && (
                    <span className="rounded-md bg-slate-900/[0.05] px-1.5 py-0.5 text-slate-600 dark:bg-white/[0.07] dark:text-slate-300">
                      {gps.source} · {gps.device || 'GNSS'}
                    </span>
                  )}
                  {gps.shmActive && (
                    <span className="rounded-md bg-emerald-500/12 px-1.5 py-0.5 font-semibold text-emerald-700 dark:text-emerald-300">
                      SHM 0
                    </span>
                  )}
                </div>
              </div>

              {/* Coordinates Highlight Box */}
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-900/[0.035] px-3.5 py-2.5 dark:bg-white/[0.04]">
                <div className="min-w-0">
                  <div className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    <MapPin className="h-3 w-3 text-teal-500" />
                    Coordinates (Lat, Lon)
                  </div>
                  <div className="font-mono-tabular mt-0.5 text-sm font-semibold text-slate-900 dark:text-white sm:text-base">
                    {hasCoords
                      ? revealCoords
                        ? `${(gps.lat as number).toFixed(5)}°, ${(gps.lon as number).toFixed(5)}°`
                        : '••.••••°, •••.••••°'
                      : 'Awaiting satellite lock'}
                  </div>
                </div>

                {hasCoords && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={handleCopyCoords}
                      title="Copy coordinates"
                      className="inline-flex h-7 items-center gap-1 rounded-lg bg-white/80 px-2 text-[11px] font-semibold text-slate-700 transition-colors hover:text-sky-600 dark:bg-white/[0.07] dark:text-slate-200 dark:hover:bg-white/12"
                    >
                      {copiedCoords ? (
                        <Check className="h-3 w-3 text-emerald-500" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      {copiedCoords ? 'Copied' : 'Copy'}
                    </button>
                    <a
                      href={osmUrl}
                      target="_blank"
                      rel="noreferrer"
                      title="Open in OpenStreetMap"
                      className="inline-flex h-7 items-center gap-1 rounded-lg bg-sky-500/12 px-2 text-[11px] font-semibold text-sky-700 transition-colors hover:bg-sky-500/20 dark:text-sky-300"
                    >
                      Map
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                )}
              </div>

              {/* 4-Tile Motion & Precision Grid */}
              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="rounded-xl bg-slate-900/[0.03] px-2.5 py-2 dark:bg-white/[0.035]">
                  <div className="text-[10px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Altitude
                  </div>
                  <div className="font-mono-tabular mt-0.5 text-xs font-semibold text-slate-900 dark:text-white">
                    {gps.altitudeM !== null && Number.isFinite(gps.altitudeM)
                      ? `${gps.altitudeM.toFixed(1)} m`
                      : '—'}
                  </div>
                </div>
                <div className="rounded-xl bg-slate-900/[0.03] px-2.5 py-2 dark:bg-white/[0.035]">
                  <div className="text-[10px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Speed
                  </div>
                  <div className="font-mono-tabular mt-0.5 text-xs font-semibold text-slate-900 dark:text-white">
                    {gps.speedKmh !== null && Number.isFinite(gps.speedKmh)
                      ? `${gps.speedKmh.toFixed(1)} km/h`
                      : '—'}
                  </div>
                </div>
                <div className="rounded-xl bg-slate-900/[0.03] px-2.5 py-2 dark:bg-white/[0.035]">
                  <div className="text-[10px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Heading
                  </div>
                  <div className="font-mono-tabular mt-0.5 text-xs font-semibold text-slate-900 dark:text-white">
                    {gps.courseDeg !== null && Number.isFinite(gps.courseDeg)
                      ? `${Math.round(gps.courseDeg)}°`
                      : '—'}
                  </div>
                </div>
                <div className="rounded-xl bg-slate-900/[0.03] px-2.5 py-2 dark:bg-white/[0.035]">
                  <div className="text-[10px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    HDOP
                  </div>
                  <div className="font-mono-tabular mt-0.5 text-xs font-semibold text-slate-900 dark:text-white">
                    {gps.hdop !== null && Number.isFinite(gps.hdop) ? gps.hdop.toFixed(2) : '—'}
                  </div>
                </div>
              </div>

              {/* Satellites & Constellations */}
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono-tabular font-semibold text-slate-800 dark:text-slate-100">
                    Sats: {gps.satellitesUsed}/{gps.satellitesInView}
                  </span>
                  <span className="rounded-md bg-slate-900/[0.045] px-1.5 py-0.5 font-mono-tabular text-[10px] text-slate-600 dark:bg-white/[0.06] dark:text-slate-300">
                    GPS {constellations.gps}
                  </span>
                  <span className="rounded-md bg-slate-900/[0.045] px-1.5 py-0.5 font-mono-tabular text-[10px] text-slate-600 dark:bg-white/[0.06] dark:text-slate-300">
                    GLO {constellations.glonass}
                  </span>
                  <span className="rounded-md bg-slate-900/[0.045] px-1.5 py-0.5 font-mono-tabular text-[10px] text-slate-600 dark:bg-white/[0.06] dark:text-slate-300">
                    BDS {constellations.beidou}
                  </span>
                  <span className="rounded-md bg-slate-900/[0.045] px-1.5 py-0.5 font-mono-tabular text-[10px] text-slate-600 dark:bg-white/[0.06] dark:text-slate-300">
                    GAL {constellations.galileo}
                  </span>
                </div>

                <div className="flex items-center gap-2 font-mono-tabular text-[10.5px] text-slate-500 dark:text-slate-400">
                  <span className="inline-flex items-center gap-1">
                    <Radio
                      className={`h-3 w-3 ${gps.nmeaActive ? 'text-emerald-500' : 'text-slate-400'}`}
                    />
                    {gps.sentenceCount} NMEA
                  </span>
                  <span>·</span>
                  <span>{gps.utcTime || `Updated ${gps.updatedAt}`}</span>
                </div>
              </div>
            </div>

            {/* Diagnostic Status Note */}
            {gps.statusNote && (
              <div
                className={`mt-3 flex items-start gap-2 rounded-xl border px-3 py-2 text-[11.5px] leading-relaxed ${
                  gps.fix
                    ? 'border-emerald-500/25 bg-emerald-500/[0.08] text-emerald-800 dark:text-emerald-200'
                    : 'border-amber-500/25 bg-amber-500/[0.08] text-amber-900 dark:border-amber-400/25 dark:bg-amber-500/[0.10] dark:text-amber-200'
                }`}
              >
                <AlertTriangle
                  className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                    gps.fix ? 'text-emerald-500' : 'text-amber-500'
                  }`}
                />
                <span>{gps.statusNote}</span>
              </div>
            )}
          </div>
        )}

        {/* RIGHT: Stratum 1 NTP Server (chrony) */}
        {ntp?.present && (
          <div
            className={`glass-inset flex flex-col justify-between rounded-2xl p-4 ${
              gps?.present ? 'xl:col-span-6' : 'xl:col-span-12'
            }`}
          >
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Clock className="h-4 w-4 text-sky-500" />
                  <span className="text-xs font-semibold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                    NTP Server (chrony)
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono-tabular text-[10px] font-semibold ring-1 ${
                      ntp.serverActive
                        ? 'bg-emerald-500/15 text-emerald-700 ring-emerald-500/30 dark:text-emerald-300'
                        : 'bg-rose-500/14 text-rose-700 ring-rose-500/30 dark:text-rose-300'
                    }`}
                  >
                    <Server className="h-2.5 w-2.5" />
                    {ntp.serverActive ? `UDP :${ntp.port || 123} · LAN` : 'Stopped'}
                  </span>
                </div>

                <div className="flex items-center gap-1.5 font-mono-tabular text-[10.5px] text-slate-500 dark:text-slate-400">
                  <span>Leap: {ntp.leapStatus || 'Normal'}</span>
                  {ntp.updatedAt && (
                    <>
                      <span>·</span>
                      <span>{ntp.updatedAt}</span>
                    </>
                  )}
                </div>
              </div>

              {/* 4-Tile Chrony Tracking Grid */}
              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="rounded-xl bg-slate-900/[0.03] px-2.5 py-2 dark:bg-white/[0.035]">
                  <div className="text-[10px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    RefID
                  </div>
                  <div
                    className="font-mono-tabular mt-0.5 truncate text-xs font-semibold text-slate-900 dark:text-white"
                    title={ntp.refSource || ntp.refId}
                  >
                    {ntp.refId || '—'}
                  </div>
                  {ntp.refSource && (
                    <div className="font-mono-tabular truncate text-[9.5px] text-slate-500 dark:text-slate-400">
                      {ntp.refSource}
                    </div>
                  )}
                </div>

                <div className="rounded-xl bg-slate-900/[0.03] px-2.5 py-2 dark:bg-white/[0.035]">
                  <div className="text-[10px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Offset
                  </div>
                  <div className="font-mono-tabular mt-0.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                    {formatOffsetMs(ntp.offsetMs)}
                  </div>
                  <div className="font-mono-tabular text-[9.5px] text-slate-500 dark:text-slate-400">
                    Last {formatOffsetMs(ntp.lastOffsetMs)}
                  </div>
                </div>

                <div className="rounded-xl bg-slate-900/[0.03] px-2.5 py-2 dark:bg-white/[0.035]">
                  <div className="text-[10px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Root Delay
                  </div>
                  <div className="font-mono-tabular mt-0.5 text-xs font-semibold text-slate-900 dark:text-white">
                    {Number(ntp.rootDelayMs || 0).toFixed(2)} ms
                  </div>
                  <div className="text-[9.5px] text-slate-500 dark:text-slate-400">Stratum {ntp.stratum}</div>
                </div>

                <div className="rounded-xl bg-slate-900/[0.03] px-2.5 py-2 dark:bg-white/[0.035]">
                  <div className="text-[10px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Dispersion
                  </div>
                  <div className="font-mono-tabular mt-0.5 text-xs font-semibold text-slate-900 dark:text-white">
                    {Number(ntp.rootDispersionMs || 0).toFixed(2)} ms
                  </div>
                  <div className="text-[9.5px] text-slate-500 dark:text-slate-400">Clock bound</div>
                </div>
              </div>

              {/* Chrony Sources Table */}
              {sources.length > 0 && (
                <div className="mt-3 overflow-x-auto">
                  <table className="w-full text-left text-[11px]">
                    <thead>
                      <tr className="border-b border-slate-200/70 text-[10px] uppercase tracking-wider text-slate-500 dark:border-white/10 dark:text-slate-400">
                        <th className="pb-1.5 font-semibold">Source</th>
                        <th className="pb-1.5 font-semibold">State</th>
                        <th className="pb-1.5 text-right font-semibold">Str</th>
                        <th className="pb-1.5 text-right font-semibold">Reach</th>
                        <th className="pb-1.5 text-right font-semibold">Rx</th>
                        <th className="pb-1.5 text-right font-semibold">Offset</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200/50 dark:divide-white/[0.06]">
                      {sources.map((src) => {
                        const st = sourceStateMeta(src)
                        const isGps = src.name === 'GPS' || src.mode === '#'
                        return (
                          <tr key={`${src.mode}-${src.name}`}>
                            <td className="py-1.5 pr-2 font-mono-tabular font-semibold text-slate-800 dark:text-slate-100">
                              <span className="inline-flex items-center gap-1">
                                <span>{src.name}</span>
                                {isGps && (
                                  <span className="rounded bg-teal-500/12 px-1 py-0.5 text-[9px] font-semibold text-teal-700 dark:text-teal-300">
                                    SHM 0
                                  </span>
                                )}
                              </span>
                            </td>
                            <td className="py-1.5 pr-2">
                              <span
                                className={`inline-block rounded-full px-1.5 py-0.5 text-[9.5px] font-semibold ring-1 ${st.cls}`}
                              >
                                {st.label}
                              </span>
                            </td>
                            <td className="py-1.5 pr-2 text-right font-mono-tabular text-slate-600 dark:text-slate-300">
                              {src.stratum}
                            </td>
                            <td className="py-1.5 pr-2 text-right font-mono-tabular text-slate-600 dark:text-slate-300">
                              {src.reach}
                            </td>
                            <td className="py-1.5 pr-2 text-right font-mono-tabular text-slate-500 dark:text-slate-400">
                              {formatLastRx(src.lastRx)}
                            </td>
                            <td className="py-1.5 text-right font-mono-tabular text-slate-700 dark:text-slate-200">
                              {formatOffsetMs(src.offsetMs)}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  )
}
