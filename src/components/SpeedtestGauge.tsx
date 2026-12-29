import React, { useEffect, useId, useRef, useState } from 'react'
import type { SpeedtestPhase } from '../types/dashboard'

const SCALE_STOPS = [0, 10, 25, 50, 100, 250, 500, 1000] as const
const SCALE_LABELS = ['0', '10', '25', '50', '100', '250', '500', '1G'] as const

const START_DEG = 150
const SWEEP_DEG = 240

/**
 * Smoothly animates a numeric value using requestAnimationFrame with cubic ease-out.
 */
export function useAnimatedNumber(target: number, durationMs = 520): number {
  const safeTarget = Number.isFinite(target) ? target : 0
  const [display, setDisplay] = useState(safeTarget)
  const currentRef = useRef(safeTarget)

  useEffect(() => {
    const startVal = currentRef.current
    if (Math.abs(safeTarget - startVal) < 0.001) {
      currentRef.current = safeTarget
      setDisplay(safeTarget)
      return
    }

    let rafId = 0
    const startTime = performance.now()

    const tick = (now: number) => {
      const t = Math.min(1, (now - startTime) / durationMs)
      const eased = 1 - Math.pow(1 - t, 3)
      const next = startVal + (safeTarget - startVal) * eased
      currentRef.current = next
      setDisplay(next)
      if (t < 1) {
        rafId = requestAnimationFrame(tick)
      } else {
        currentRef.current = safeTarget
        setDisplay(safeTarget)
      }
    }

    rafId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafId)
  }, [safeTarget, durationMs])

  return display
}

interface AnimatedNumberProps {
  value: number
  decimals?: number
  placeholder?: string
  durationMs?: number
  className?: string
}

export const AnimatedNumber: React.FC<AnimatedNumberProps> = ({
  value,
  decimals = 2,
  placeholder = '—',
  durationMs = 520,
  className = '',
}) => {
  const animated = useAnimatedNumber(value, durationMs)
  const showPlaceholder = value <= 0 && animated < 0.05
  return (
    <span className={className}>
      {showPlaceholder ? placeholder : animated.toFixed(decimals)}
    </span>
  )
}

/**
 * Maps Mbps onto [0, 1] using a piecewise non-linear Ookla-style dial scale
 * so both 25 Mbps and 500 Mbps links have clear visual range.
 */
function mbpsToRatio(mbps: number): number {
  if (mbps <= 0) return 0
  const maxStop = SCALE_STOPS[SCALE_STOPS.length - 1]
  if (mbps >= maxStop) return 1
  const segments = SCALE_STOPS.length - 1
  for (let i = 0; i < segments; i++) {
    const lo = SCALE_STOPS[i]
    const hi = SCALE_STOPS[i + 1]
    if (mbps <= hi) {
      const local = (mbps - lo) / (hi - lo)
      return (i + local) / segments
    }
  }
  return 1
}

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = (angleDeg * Math.PI) / 180
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  }
}

function describeArc(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
  const clampedEnd = Math.max(startDeg + 0.01, endDeg)
  const start = polarToCartesian(cx, cy, r, startDeg)
  const end = polarToCartesian(cx, cy, r, clampedEnd)
  const largeArc = clampedEnd - startDeg > 180 ? 1 : 0
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`
}

interface SpeedtestGaugeProps {
  downloadMbps: number
  uploadMbps: number
  pingMs: number
  phase: SpeedtestPhase
  isRunning: boolean
  elapsedSec: number
  protocol?: 'https' | 'http'
  streams?: number
}

export const SpeedtestGauge: React.FC<SpeedtestGaugeProps> = ({
  downloadMbps,
  uploadMbps,
  pingMs,
  phase,
  isRunning,
  elapsedSec,
  protocol,
  streams,
}) => {
  const uid = useId().replace(/:/g, '')
  const isUpload = isRunning && phase === 'upload'
  const isPing = isRunning && phase === 'ping'

  const targetSpeed = isPing ? 0 : isUpload ? uploadMbps : downloadMbps
  const animatedSpeed = useAnimatedNumber(targetSpeed, 560)
  const ratio = mbpsToRatio(animatedSpeed)
  const activeEndDeg = START_DEG + ratio * SWEEP_DEG

  const cx = 140
  const cy = 118
  const radius = 92
  const trackPath = describeArc(cx, cy, radius, START_DEG, START_DEG + SWEEP_DEG)
  const valuePath = ratio > 0.002 ? describeArc(cx, cy, radius, START_DEG, activeEndDeg) : ''

  const needleTip = polarToCartesian(cx, cy, radius - 14, activeEndDeg)
  const needleTail = polarToCartesian(cx, cy, 16, activeEndDeg + 180)
  const tipGlow = polarToCartesian(cx, cy, radius, activeEndDeg)

  const segments = SCALE_STOPS.length - 1
  const majorTicks = SCALE_STOPS.map((_, idx) => {
    const deg = START_DEG + (idx / segments) * SWEEP_DEG
    return {
      deg,
      label: SCALE_LABELS[idx],
      outer: polarToCartesian(cx, cy, radius - 12, deg),
      inner: polarToCartesian(cx, cy, radius - 20, deg),
      text: polarToCartesian(cx, cy, radius - 32, deg),
      active: ratio >= idx / segments - 0.005 && animatedSpeed > 0,
    }
  })

  const minorTicks: Array<{ outer: { x: number; y: number }; inner: { x: number; y: number } }> = []
  for (let i = 0; i < segments; i++) {
    const midDeg = START_DEG + ((i + 0.5) / segments) * SWEEP_DEG
    minorTicks.push({
      outer: polarToCartesian(cx, cy, radius - 13, midDeg),
      inner: polarToCartesian(cx, cy, radius - 17, midDeg),
    })
  }

  const modeBadge = isPing
    ? { text: 'Measuring Ping', tone: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' }
    : isUpload
      ? { text: 'Upload Live', tone: 'bg-violet-500/15 text-violet-700 dark:text-violet-300' }
      : isRunning
        ? { text: 'Download Live', tone: 'bg-sky-500/15 text-sky-700 dark:text-sky-300' }
        : downloadMbps > 0
          ? { text: 'Download Peak', tone: 'bg-indigo-500/12 text-indigo-700 dark:text-indigo-300' }
          : { text: 'Ready', tone: 'bg-slate-200/80 text-slate-600 dark:bg-white/10 dark:text-slate-300' }

  const gradId = `gauge-grad-${uid}`
  const glowId = `gauge-glow-${uid}`

  return (
    <div className="glass-inset relative flex flex-col items-center justify-center rounded-2xl px-4 py-4">
      <div className="relative w-full max-w-[270px]">
        <svg viewBox="0 0 280 232" className="h-auto w-full overflow-visible">
          <defs>
            <linearGradient id={gradId} x1="0%" y1="100%" x2="100%" y2="0%">
              {isUpload ? (
                <>
                  <stop offset="0%" stopColor="#6366f1" />
                  <stop offset="55%" stopColor="#8b5cf6" />
                  <stop offset="100%" stopColor="#d946ef" />
                </>
              ) : (
                <>
                  <stop offset="0%" stopColor="#0ea5e9" />
                  <stop offset="55%" stopColor="#38bdf8" />
                  <stop offset="100%" stopColor="#6366f1" />
                </>
              )}
            </linearGradient>
            <filter id={glowId} x="-30%" y="-30%" width="160%" height="160%">
              <feGaussianBlur stdDeviation="3.5" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          {/* Outer subtle track */}
          <path
            d={trackPath}
            fill="none"
            className="stroke-slate-200/90 dark:stroke-white/10"
            strokeWidth="12"
            strokeLinecap="round"
          />

          {/* Ping phase pulsing halo */}
          {isPing && (
            <path
              d={trackPath}
              fill="none"
              stroke="#10b981"
              strokeOpacity="0.35"
              strokeWidth="12"
              strokeLinecap="round"
              strokeDasharray="16 14"
              className="animate-pulse"
            />
          )}

          {/* Active speed arc */}
          {valuePath && (
            <path
              d={valuePath}
              fill="none"
              stroke={`url(#${gradId})`}
              strokeWidth="12"
              strokeLinecap="round"
              filter={`url(#${glowId})`}
            />
          )}

          {/* Minor ticks */}
          {minorTicks.map((t, idx) => (
            <line
              key={idx}
              x1={t.outer.x}
              y1={t.outer.y}
              x2={t.inner.x}
              y2={t.inner.y}
              className="stroke-slate-300/80 dark:stroke-white/15"
              strokeWidth="1.25"
              strokeLinecap="round"
            />
          ))}

          {/* Major ticks & scale labels */}
          {majorTicks.map((t) => (
            <g key={t.label}>
              <line
                x1={t.outer.x}
                y1={t.outer.y}
                x2={t.inner.x}
                y2={t.inner.y}
                className={
                  t.active
                    ? isUpload
                      ? 'stroke-violet-500 dark:stroke-violet-400'
                      : 'stroke-sky-500 dark:stroke-sky-400'
                    : 'stroke-slate-400/75 dark:stroke-white/25'
                }
                strokeWidth="2"
                strokeLinecap="round"
              />
              <text
                x={t.text.x}
                y={t.text.y}
                textAnchor="middle"
                dominantBaseline="middle"
                className={`font-mono-tabular text-[9.5px] font-semibold ${
                  t.active
                    ? 'fill-slate-800 dark:fill-white'
                    : 'fill-slate-400 dark:fill-slate-500'
                }`}
              >
                {t.label}
              </text>
            </g>
          ))}

          {/* Speedometer needle */}
          <g className={isPing ? 'opacity-45' : 'opacity-100'}>
            <line
              x1={needleTail.x}
              y1={needleTail.y}
              x2={needleTip.x}
              y2={needleTip.y}
              stroke={isUpload ? '#8b5cf6' : '#0ea5e9'}
              strokeWidth="2.8"
              strokeLinecap="round"
            />
            <circle
              cx={cx}
              cy={cy}
              r="6"
              className="fill-white stroke-slate-300 dark:fill-slate-900 dark:stroke-white/20"
              strokeWidth="2.5"
            />
            <circle
              cx={cx}
              cy={cy}
              r="2.6"
              fill={isUpload ? '#8b5cf6' : '#0ea5e9'}
            />
          </g>

          {/* Glowing arc tip dot */}
          {ratio > 0.01 && (
            <circle
              cx={tipGlow.x}
              cy={tipGlow.y}
              r="4.2"
              fill="#ffffff"
              stroke={isUpload ? '#8b5cf6' : '#0ea5e9'}
              strokeWidth="2.5"
            />
          )}
        </svg>

        {/* Center digital readout positioned neatly in the open bottom dial mouth */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0.5 flex flex-col items-center text-center">
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[9.5px] font-bold uppercase tracking-wider ${modeBadge.tone}`}
          >
            {isRunning && (
              <span
                className={`h-1.5 w-1.5 rounded-full animate-pulse-dot ${
                  isPing ? 'bg-emerald-500' : isUpload ? 'bg-violet-500' : 'bg-sky-500'
                }`}
              />
            )}
            {modeBadge.text}
          </span>
          <div className="font-mono-tabular mt-1 flex items-baseline gap-1">
            <span className="text-3xl font-extrabold tracking-tight text-slate-900 dark:text-white">
              {isPing
                ? pingMs > 0
                  ? pingMs.toFixed(1)
                  : '...'
                : targetSpeed <= 0 && animatedSpeed < 0.05
                  ? '0.00'
                  : animatedSpeed.toFixed(2)}
            </span>
            <span className="text-xs font-semibold text-slate-400">
              {isPing ? 'ms' : 'Mbps'}
            </span>
          </div>
          <div className="font-mono-tabular mt-0.5 text-[10.5px] text-slate-400">
            {isRunning ? (
              <span>Elapsed {elapsedSec}s</span>
            ) : protocol ? (
              <span className="uppercase">
                {protocol}
                {streams ? ` · ${streams} streams` : ''}
              </span>
            ) : (
              <span>0 – 1000 Mbps scale</span>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
