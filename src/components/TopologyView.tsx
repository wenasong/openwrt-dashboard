import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Cable,
  Camera,
  Check,
  ChevronRight,
  Copy,
  Cpu,
  Expand,
  ExternalLink,
  GitBranch,
  Globe,
  HardDrive,
  Laptop,
  Layers,
  Maximize2,
  Minimize2,
  Network,
  Radio,
  RotateCw,
  Router,
  Satellite,
  Server,
  ShieldAlert,
  ShieldCheck,
  Signal,
  Smartphone,
  Terminal,
  Users,
  Wifi,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import type {
  ArmMiniServer,
  DashboardSnapshot,
  DhcpClient,
  IpCamera,
  NavSection,
} from '../types/dashboard'
import {
  buildTopologyGraph,
  formatLinkSpeedShort,
  type PositionedTopologyNode,
  type TopologyEdge,
  type TopologyEdgeTone,
  type TopologyFilter,
  type TopologyOrientation,
} from '../utils/topologyLayout'
import {
  formatEdgeRate,
  formatMb,
  formatMbps,
  formatShortUptime,
  formatUptime,
  getUplinkSharePct,
} from '../utils/format'
import { getLinkTarget, resolveRouterLink } from '../services/routerLinks'
import {
  getClientDisplayName,
  getDiscoveryProtoBadgeClass,
  resolveClientIcon,
} from '../utils/deviceIcons'

interface TopologyViewProps {
  snapshot: DashboardSnapshot
  routerUrl?: string
  searchQuery: string
  onSelectSection: (section: NavSection) => void
  onInspectServer: (server: ArmMiniServer) => void
  onInspectCamera: (camera: IpCamera) => void
  onTrustDevice: (client: DhcpClient) => Promise<void>
  onUntrustDevice: (mac: string) => Promise<void>
  onNotify?: (message: string) => void
}

const FILTER_OPTIONS: { id: TopologyFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'online', label: 'Online' },
  { id: 'infra', label: 'Infra Only' },
  { id: 'untrusted', label: 'Untrusted' },
]

function edgeStrokeColor(tone: TopologyEdgeTone): string {
  switch (tone) {
    case 'active':
      return '#10b981' // emerald-500
    case 'standby':
      return '#34d399' // emerald-400
    case 'gigabit':
      return '#0ea5e9' // sky-500
    case 'fast':
      return '#f59e0b' // amber-500
    case 'wifi':
      return '#8b5cf6' // violet-500
    case 'offline':
    default:
      return '#64748b' // slate-500
  }
}

function nodeIconFor(node: PositionedTopologyNode) {
  switch (node.kind) {
    case 'internet':
      return Globe
    case 'wan-uplink':
      if (node.uplinkTransport === 'lte') return Radio
      if (node.uplinkTransport === 'wifi') return Wifi
      return Cable
    case 'gateway':
      return Router
    case 'switch':
      return Network
    case 'wifi-band':
      return Wifi
    case 'server':
      return Server
    case 'camera':
      return Camera
    case 'client-cluster':
      return Users
    case 'unplugged':
      return Cable
    case 'client':
      return node.client ? resolveClientIcon(node.client) : Laptop
    default:
      return Smartphone
  }
}

function buildRtspUrl(cam: IpCamera): string {
  const path = cam.rtspPath
    ? cam.rtspPath.startsWith('/')
      ? cam.rtspPath
      : `/${cam.rtspPath}`
    : '/stream1'
  const auth = cam.username ? `${cam.username}@` : ''
  return `rtsp://${auth}${cam.ip}:${cam.rtspPort || 554}${path}`
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fallback below
  }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.focus()
    area.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(area)
    return ok
  } catch {
    return false
  }
}

const MIN_SCALE = 0.25
const MAX_SCALE = 2.5

export const TopologyView: React.FC<TopologyViewProps> = ({
  snapshot,
  routerUrl,
  searchQuery,
  onSelectSection,
  onInspectServer,
  onInspectCamera,
  onTrustDevice,
  onUntrustDevice,
  onNotify,
}) => {
  const [orientation, setOrientation] = useState<TopologyOrientation>('LR')
  const [filter, setFilter] = useState<TopologyFilter>('all')
  const [expandedClusters, setExpandedClusters] = useState<Set<string>>(() => new Set())
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [trustBusyMac, setTrustBusyMac] = useState<string | null>(null)

  const [viewport, setViewport] = useState<{ x: number; y: number; scale: number }>({
    x: 24,
    y: 24,
    scale: 0.9,
  })
  const viewportRef = useRef(viewport)
  viewportRef.current = viewport

  const canvasRef = useRef<HTMLDivElement>(null)
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map())
  const dragOriginRef = useRef<{
    x: number
    y: number
    vx: number
    vy: number
    moved: boolean
    captured: boolean
  } | null>(null)
  const pinchOriginRef = useRef<{
    dist: number
    scale: number
    midX: number
    midY: number
    vx: number
    vy: number
  } | null>(null)
  const didInitialFitRef = useRef(false)
  const suppressClickRef = useRef(false)
  const [isDragging, setIsDragging] = useState(false)

  const graph = useMemo(
    () =>
      buildTopologyGraph(snapshot, {
        orientation,
        filter,
        expandedClusters,
        searchQuery,
      }),
    [snapshot, orientation, filter, expandedClusters, searchQuery]
  )

  const graphSizeRef = useRef({ width: graph.width, height: graph.height })
  graphSizeRef.current = { width: graph.width, height: graph.height }

  const selectedNode = useMemo(
    () => (selectedNodeId ? graph.nodes.find((n) => n.id === selectedNodeId) ?? null : null),
    [graph.nodes, selectedNodeId]
  )

  // Clear selection if selected node disappeared due to filter/collapse
  useEffect(() => {
    if (selectedNodeId && !selectedNode) {
      setSelectedNodeId(null)
    }
  }, [selectedNodeId, selectedNode])

  const clampViewport = useCallback(
    (next: { x: number; y: number; scale: number }) => {
      const prev = viewportRef.current
      if (
        !Number.isFinite(next.x) ||
        !Number.isFinite(next.y) ||
        !Number.isFinite(next.scale)
      ) {
        return prev
      }
      const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, next.scale))
      const el = canvasRef.current
      if (!el) return { x: next.x, y: next.y, scale }
      const rect = el.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) {
        return { x: next.x, y: next.y, scale }
      }
      const { width: gw, height: gh } = graphSizeRef.current
      const scaledW = Math.max(1, gw) * scale
      const scaledH = Math.max(1, gh) * scale
      const minVisibleX = Math.min(120, rect.width * 0.35)
      const minVisibleY = Math.min(120, rect.height * 0.35)
      const minX = minVisibleX - scaledW
      const maxX = rect.width - minVisibleX
      const minY = minVisibleY - scaledH
      const maxY = rect.height - minVisibleY
      const x = Math.min(maxX, Math.max(minX, next.x))
      const y = Math.min(maxY, Math.max(minY, next.y))
      return { x, y, scale }
    },
    []
  )

  const applyViewport = useCallback(
    (next: { x: number; y: number; scale: number }) => {
      const clamped = clampViewport(next)
      viewportRef.current = clamped
      setViewport(clamped)
    },
    [clampViewport]
  )

  const fitToView = useCallback(() => {
    const el = canvasRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return

    const { width: gw, height: gh } = graphSizeRef.current
    const pad = rect.width < 520 ? 16 : 28
    const availW = Math.max(180, rect.width - pad * 2)
    const availH = Math.max(180, rect.height - pad * 2)
    const scaleX = availW / Math.max(gw, 1)
    const scaleY = availH / Math.max(gh, 1)
    const nextScale = Math.min(1.06, Math.max(MIN_SCALE, Math.min(scaleX, scaleY)))
    const nextX = (rect.width - gw * nextScale) / 2
    const nextY = (rect.height - gh * nextScale) / 2
    didInitialFitRef.current = true
    applyViewport({ x: nextX, y: nextY, scale: nextScale })
  }, [applyViewport])

  // Auto-fit ONLY on mount or explicit layout controls (orientation/filter/clusters), NEVER on 3s telemetry polls
  const layoutSig = `${orientation}:${filter}:${expandedClusters.size}`
  useEffect(() => {
    const id = requestAnimationFrame(() => fitToView())
    return () => cancelAnimationFrame(id)
  }, [layoutSig, fitToView])

  // Guarded ResizeObserver: ignore 0x0 transitions (mobile URL bar/tab hide), never reset user pan/zoom
  useEffect(() => {
    const el = canvasRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (!entry) return
      const { width, height } = entry.contentRect
      if (width <= 0 || height <= 0) return
      if (!didInitialFitRef.current) {
        fitToView()
      } else {
        setViewport((cur) => {
          const clamped = clampViewport(cur)
          if (
            Math.abs(clamped.x - cur.x) < 0.5 &&
            Math.abs(clamped.y - cur.y) < 0.5 &&
            Math.abs(clamped.scale - cur.scale) < 0.0005
          ) {
            return cur
          }
          viewportRef.current = clamped
          return clamped
        })
      }
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [fitToView, clampViewport])

  // Mouse-wheel zoom centered at cursor + mobile Safari/Chrome pinch gesture guards
  useEffect(() => {
    const el = canvasRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      const target = e.target as HTMLElement | null
      if (target?.closest('[data-topology-ui="true"]')) return
      e.preventDefault()
      const rect = el.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      const cx = e.clientX - rect.left
      const cy = e.clientY - rect.top
      const cur = viewportRef.current
      const factor = e.deltaY < 0 ? 1.12 : 0.89
      const nextScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, cur.scale * factor))
      const ratio = nextScale / cur.scale
      const nextX = cx - (cx - cur.x) * ratio
      const nextY = cy - (cy - cur.y) * ratio
      applyViewport({ x: nextX, y: nextY, scale: nextScale })
    }
    const onTouchMove = (e: TouchEvent) => {
      const target = e.target as HTMLElement | null
      if (target?.closest('[data-topology-ui="true"]')) return
      // Prevent mobile browser page scroll / pull-to-refresh / native pinch zoom while interacting with canvas
      if (e.cancelable) e.preventDefault()
    }
    const onGesture = (e: Event) => {
      const target = e.target as HTMLElement | null
      if (target?.closest('[data-topology-ui="true"]')) return
      e.preventDefault()
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    el.addEventListener('touchmove', onTouchMove, { passive: false })
    el.addEventListener('gesturestart', onGesture, { passive: false })
    el.addEventListener('gesturechange', onGesture, { passive: false })
    const onWindowPointerEnd = (e: PointerEvent) => {
      if (!pointersRef.current.has(e.pointerId)) return
      pointersRef.current.delete(e.pointerId)
      if (pointersRef.current.size === 1) {
        const [remaining] = Array.from(pointersRef.current.values())
        pinchOriginRef.current = null
        dragOriginRef.current = {
          x: remaining.x,
          y: remaining.y,
          vx: viewportRef.current.x,
          vy: viewportRef.current.y,
          moved: true,
          captured: false,
        }
        suppressClickRef.current = true
      } else if (pointersRef.current.size === 0) {
        pinchOriginRef.current = null
        dragOriginRef.current = null
        setIsDragging(false)
      }
    }
    window.addEventListener('pointerup', onWindowPointerEnd)
    window.addEventListener('pointercancel', onWindowPointerEnd)
    return () => {
      el.removeEventListener('wheel', onWheel)
      el.removeEventListener('touchmove', onTouchMove)
      el.removeEventListener('gesturestart', onGesture)
      el.removeEventListener('gesturechange', onGesture)
      window.removeEventListener('pointerup', onWindowPointerEnd)
      window.removeEventListener('pointercancel', onWindowPointerEnd)
    }
  }, [applyViewport])

  // Keyboard Escape closes Inspector
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedNodeId(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const zoomBy = useCallback(
    (factor: number) => {
      const el = canvasRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      const cx = rect.width / 2
      const cy = rect.height / 2
      const cur = viewportRef.current
      const nextScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, cur.scale * factor))
      const ratio = nextScale / cur.scale
      applyViewport({
        x: cx - (cx - cur.x) * ratio,
        y: cy - (cy - cur.y) * ratio,
        scale: nextScale,
      })
    },
    [applyViewport]
  )

  const anchorSinglePointerDrag = useCallback((pt: { x: number; y: number }, alreadyMoved: boolean) => {
    dragOriginRef.current = {
      x: pt.x,
      y: pt.y,
      vx: viewportRef.current.x,
      vy: viewportRef.current.y,
      moved: alreadyMoved,
      captured: false,
    }
  }, [])

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    // Ignore pointer starts inside inspector or toolbar overlays
    const target = e.target as HTMLElement
    if (target.closest('[data-topology-ui="true"]')) return
    if (e.pointerType === 'mouse' && e.button !== 0) return

    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })

    if (pointersRef.current.size === 1) {
      suppressClickRef.current = false
      anchorSinglePointerDrag({ x: e.clientX, y: e.clientY }, false)
      pinchOriginRef.current = null
    } else if (pointersRef.current.size === 2) {
      suppressClickRef.current = true
      const pts = Array.from(pointersRef.current.values())
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y)
      const rect = e.currentTarget.getBoundingClientRect()
      const midX = (pts[0].x + pts[1].x) / 2 - rect.left
      const midY = (pts[0].y + pts[1].y) / 2 - rect.top
      pinchOriginRef.current =
        dist >= 4
          ? {
              dist,
              scale: viewportRef.current.scale,
              midX,
              midY,
              vx: viewportRef.current.x,
              vy: viewportRef.current.y,
            }
          : null
      dragOriginRef.current = null
      setIsDragging(true)
    }
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.has(e.pointerId)) return
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })

    if (pointersRef.current.size >= 2) {
      const pts = Array.from(pointersRef.current.values()).slice(0, 2)
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y)
      const rect = e.currentTarget.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0 || dist < 4) return

      const currMidX = (pts[0].x + pts[1].x) / 2 - rect.left
      const currMidY = (pts[0].y + pts[1].y) / 2 - rect.top

      if (!pinchOriginRef.current || pinchOriginRef.current.dist < 4) {
        pinchOriginRef.current = {
          dist,
          scale: viewportRef.current.scale,
          midX: currMidX,
          midY: currMidY,
          vx: viewportRef.current.x,
          vy: viewportRef.current.y,
        }
        return
      }

      const p = pinchOriginRef.current
      const rawScale = p.scale * (dist / p.dist)
      if (!Number.isFinite(rawScale)) return
      const nextScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, rawScale))
      const ratio = nextScale / p.scale
      const nextX = currMidX - (p.midX - p.vx) * ratio
      const nextY = currMidY - (p.midY - p.vy) * ratio
      applyViewport({ x: nextX, y: nextY, scale: nextScale })
      return
    }

    if (pointersRef.current.size === 1) {
      if (!dragOriginRef.current) {
        anchorSinglePointerDrag({ x: e.clientX, y: e.clientY }, true)
        return
      }
      const dx = e.clientX - dragOriginRef.current.x
      const dy = e.clientY - dragOriginRef.current.y
      if (!dragOriginRef.current.moved && Math.hypot(dx, dy) > 6) {
        dragOriginRef.current.moved = true
        suppressClickRef.current = true
        setIsDragging(true)
        if (!dragOriginRef.current.captured && e.pointerType === 'mouse') {
          try {
            e.currentTarget.setPointerCapture(e.pointerId)
            dragOriginRef.current.captured = true
          } catch {
            // Ignore capture errors on synthetic events
          }
        }
      }
      if (dragOriginRef.current.moved) {
        applyViewport({
          x: dragOriginRef.current.vx + dx,
          y: dragOriginRef.current.vy + dy,
          scale: viewportRef.current.scale,
        })
      }
    }
  }

  const releasePointer = (e: React.PointerEvent<HTMLDivElement>, allowCanvasDeselect: boolean) => {
    if (!pointersRef.current.has(e.pointerId)) return
    const wasMoved = dragOriginRef.current?.moved ?? suppressClickRef.current
    pointersRef.current.delete(e.pointerId)

    // Transitioning 2 fingers -> 1 finger: smoothly re-anchor remaining finger to prevent pan jumps!
    if (pointersRef.current.size === 1) {
      const [remaining] = Array.from(pointersRef.current.values())
      pinchOriginRef.current = null
      anchorSinglePointerDrag(remaining, true)
      suppressClickRef.current = true
      return
    }

    if (pointersRef.current.size < 2) {
      pinchOriginRef.current = null
    }

    if (pointersRef.current.size === 0) {
      dragOriginRef.current = null
      setIsDragging(false)
      if (allowCanvasDeselect && !wasMoved) {
        const target = e.target as HTMLElement
        if (!target.closest('[data-topology-node="true"]') && !target.closest('[data-topology-ui="true"]')) {
          setSelectedNodeId(null)
        }
      }
    }
  }

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    releasePointer(e, true)
  }

  const handlePointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    releasePointer(e, false)
  }

  const handleLostPointerCapture = (e: React.PointerEvent<HTMLDivElement>) => {
    releasePointer(e, false)
  }

  const toggleCluster = useCallback((clusterId: string) => {
    setExpandedClusters((prev) => {
      const next = new Set(prev)
      if (next.has(clusterId)) next.delete(clusterId)
      else next.add(clusterId)
      return next
    })
  }, [])

  const allClustersExpanded =
    graph.clusterIds.length > 0 && graph.clusterIds.every((id) => expandedClusters.has(id))

  const handleToggleAllClusters = () => {
    if (allClustersExpanded) {
      setExpandedClusters(new Set())
    } else {
      setExpandedClusters(new Set(graph.clusterIds))
    }
  }

  const handleCopy = async (key: string, text: string, label: string) => {
    const ok = await copyTextToClipboard(text)
    if (ok) {
      setCopiedKey(key)
      onNotify?.(`Copied ${label} to clipboard.`)
      setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 2000)
    }
  }

  const handleTrustToggle = async (client: DhcpClient) => {
    setTrustBusyMac(client.mac)
    try {
      if (client.trusted === false) {
        await onTrustDevice(client)
      } else {
        await onUntrustDevice(client.mac)
      }
    } finally {
      setTrustBusyMac(null)
    }
  }

  // Highlight edges directly connected to selected node
  const connectedNodeIds = useMemo(() => {
    const set = new Set<string>()
    if (!selectedNodeId) return set
    set.add(selectedNodeId)
    for (const edge of graph.edges) {
      if (edge.sourceId === selectedNodeId) set.add(edge.targetId)
      if (edge.targetId === selectedNodeId) set.add(edge.sourceId)
    }
    return set
  }, [selectedNodeId, graph.edges])

  const hasSearchMatch = useMemo(
    () => searchQuery.trim().length > 0 && graph.nodes.some((n) => n.matchedSearch),
    [searchQuery, graph.nodes]
  )

  const renderEdge = (edge: TopologyEdge) => {
    const color = edgeStrokeColor(edge.tone)
    const isHighlighted =
      selectedNodeId !== null &&
      (edge.sourceId === selectedNodeId || edge.targetId === selectedNodeId)
    const isDimmed = selectedNodeId !== null && !isHighlighted
    const isHighTraffic = (edge.trafficBps ?? 0) > 2048
    const strokeWidth =
      isHighlighted
        ? 3.1
        : edge.tone === 'active'
          ? isHighTraffic
            ? 3.0
            : 2.5
          : edge.tone === 'gigabit' || edge.tone === 'standby'
            ? isHighTraffic
              ? 2.5
              : 2.0
            : 1.75
    const isDashedOffline = edge.tone === 'offline'
    const isDashedStandby = Boolean(edge.dashed) && !isDashedOffline
    const hasTwoLines = Boolean(edge.label && edge.rateLabel)
    const maxLineChars = Math.max(edge.label?.length ?? 0, edge.rateLabel?.length ?? 0)
    const pillWidth = Math.max(66, Math.round(maxLineChars * 6.45 + 18))
    const pillHeight = hasTwoLines ? 30 : 20

    return (
      <g key={edge.id} style={{ opacity: isDimmed ? 0.25 : 1, transition: 'opacity 180ms ease' }}>
        {/* Base subtle track */}
        <path
          d={edge.path}
          fill="none"
          stroke={color}
          strokeWidth={strokeWidth}
          strokeOpacity={
            isDashedOffline
              ? 0.4
              : isDashedStandby
                ? 0.72
                : isHighTraffic
                  ? 0.68
                  : edge.tone === 'active'
                    ? 0.52
                    : 0.42
          }
          strokeDasharray={isDashedOffline ? '5 5' : isDashedStandby ? '6 4' : undefined}
          strokeLinecap="round"
        />
        {/* Animated traffic flow overlay for active links (paused during active touch drag/pinch to prevent mobile GPU tile drops) */}
        {!isDragging && (edge.animated || edge.slowAnimated) && !isDashedOffline && !isDashedStandby && (
          <path
            d={edge.path}
            fill="none"
            stroke={color}
            strokeWidth={strokeWidth + (isHighTraffic ? 0.55 : 0.35)}
            strokeOpacity={isHighTraffic ? 1 : 0.92}
            strokeLinecap="round"
            className={edge.animated ? 'topology-edge-flow' : 'topology-edge-flow-slow'}
          />
        )}
        {/* Edge label pill (1-line or 2-line with live TX/RX speed) */}
        {edge.label && (
          <g transform={`translate(${edge.labelX}, ${edge.labelY})`}>
            <rect
              x={-pillWidth / 2}
              y={-pillHeight / 2}
              width={pillWidth}
              height={pillHeight}
              rx={7}
              className="fill-white/92 stroke-slate-200/90 dark:fill-slate-900/94 dark:stroke-white/15"
              strokeWidth={1}
            />
            {hasTwoLines ? (
              <>
                <text
                  y={-5.5}
                  textAnchor="middle"
                  dominantBaseline="central"
                  className="font-mono-tabular fill-slate-700 text-[9.5px] font-semibold dark:fill-slate-100"
                >
                  {edge.label}
                </text>
                <text
                  y={6.5}
                  textAnchor="middle"
                  dominantBaseline="central"
                  className={`font-mono-tabular text-[9px] font-medium ${
                    edge.tone === 'active'
                      ? 'fill-emerald-600 dark:fill-emerald-400'
                      : edge.tone === 'wifi'
                        ? 'fill-violet-600 dark:fill-violet-300'
                        : 'fill-sky-600 dark:fill-sky-300'
                  }`}
                >
                  {edge.rateLabel}
                </text>
              </>
            ) : (
              <text
                textAnchor="middle"
                dominantBaseline="central"
                className="font-mono-tabular fill-slate-700 text-[10px] font-semibold dark:fill-slate-200"
              >
                {edge.label}
              </text>
            )}
          </g>
        )}
      </g>
    )
  }

  const renderNodeCard = (node: PositionedTopologyNode) => {
    const Icon = nodeIconFor(node)
    const isSelected = selectedNodeId === node.id
    const isConnected = selectedNodeId !== null && connectedNodeIds.has(node.id)
    const isDimmedBySelection = selectedNodeId !== null && !isConnected
    const isDimmedBySearch = hasSearchMatch && !node.matchedSearch && !isSelected

    const isActiveUplink = node.kind === 'wan-uplink' && node.uplinkState === 'active'
    const isHotStandbyUplink =
      node.kind === 'wan-uplink' &&
      (node.uplinkState === 'hot-standby' || node.uplinkState === 'online')
    const isActiveSource =
      node.kind === 'internet' && node.internetSource?.sourceState === 'active'
    const isStandbySource =
      node.kind === 'internet' &&
      (node.internetSource?.sourceState === 'hot-standby' ||
        node.internetSource?.sourceState === 'online')
    const isDisconnectedPort = node.kind === 'unplugged' && node.status !== 'online'

    // Border & Surface Accents
    let cardSurface =
      'border-slate-200/90 bg-white/92 text-slate-900 shadow-sm dark:border-white/12 dark:bg-slate-900/88 dark:text-slate-100'
    if (isSelected) {
      cardSurface =
        'border-sky-500 bg-white text-slate-900 shadow-lg shadow-sky-500/20 ring-2 ring-sky-400/50 dark:border-sky-400 dark:bg-slate-900/95 dark:text-white'
    } else if (node.matchedSearch) {
      cardSurface =
        'border-amber-400 bg-amber-50/90 text-slate-900 shadow-md shadow-amber-500/15 ring-2 ring-amber-400/50 dark:border-amber-400/80 dark:bg-amber-950/55 dark:text-white'
    } else if (node.kind === 'gateway') {
      cardSurface =
        'border-sky-400/55 bg-gradient-to-br from-white via-sky-50/80 to-indigo-50/70 text-slate-900 shadow-md shadow-sky-500/10 dark:border-sky-400/40 dark:from-slate-900/95 dark:via-sky-950/45 dark:to-indigo-950/45 dark:text-white'
    } else if (isActiveUplink || isActiveSource) {
      cardSurface =
        'border-emerald-500/55 bg-gradient-to-br from-emerald-50/90 to-white text-slate-900 shadow-sm shadow-emerald-500/15 ring-1 ring-emerald-500/20 dark:border-emerald-400/50 dark:from-emerald-950/55 dark:to-slate-900/92 dark:text-white'
    } else if (isHotStandbyUplink || isStandbySource) {
      cardSurface =
        'border-emerald-500/35 bg-emerald-50/45 text-slate-900 dark:border-emerald-400/35 dark:bg-emerald-950/30 dark:text-slate-100'
    } else if (isDisconnectedPort) {
      cardSurface =
        'border-slate-200/75 bg-slate-100/80 text-slate-500 dark:border-white/8 dark:bg-slate-900/55 dark:text-slate-400'
    } else if (node.status === 'offline') {
      cardSurface =
        'border-slate-200/80 bg-slate-100/85 text-slate-600 dark:border-white/10 dark:bg-slate-900/65 dark:text-slate-400'
    }

    // Icon badge color
    let iconStyle =
      'bg-sky-500/14 text-sky-600 ring-sky-500/25 dark:text-sky-300'
    if (isActiveUplink || isHotStandbyUplink || isActiveSource || isStandbySource) {
      iconStyle = 'bg-emerald-500/16 text-emerald-600 ring-emerald-500/30 dark:text-emerald-300'
    } else if (node.kind === 'internet') {
      iconStyle =
        node.status === 'offline'
          ? 'bg-slate-500/14 text-slate-500 ring-slate-500/20 dark:text-slate-400'
          : 'bg-sky-500/16 text-sky-600 ring-sky-500/30 dark:text-sky-300'
    } else if (node.kind === 'gateway') {
      iconStyle =
        'bg-gradient-to-br from-sky-500 to-indigo-600 text-white ring-white/20 shadow-sm shadow-sky-500/25'
    } else if (node.kind === 'wifi-band') {
      iconStyle = 'bg-violet-500/16 text-violet-600 ring-violet-500/25 dark:text-violet-300'
    } else if (node.kind === 'switch') {
      iconStyle = 'bg-indigo-500/15 text-indigo-600 ring-indigo-500/25 dark:text-indigo-300'
    } else if (node.kind === 'server') {
      iconStyle = 'bg-cyan-500/15 text-cyan-700 ring-cyan-500/25 dark:text-cyan-300'
    } else if (node.kind === 'camera') {
      iconStyle = 'bg-amber-500/15 text-amber-700 ring-amber-500/25 dark:text-amber-300'
    } else if (isDisconnectedPort || node.status === 'offline' || node.status === 'idle') {
      iconStyle = 'bg-slate-500/12 text-slate-500 ring-slate-500/20 dark:text-slate-400'
    }

    // Status pill color
    let badgeStyle =
      'bg-slate-900/[0.06] text-slate-700 dark:bg-white/[0.09] dark:text-slate-200'
    if (isActiveUplink || isHotStandbyUplink || isActiveSource || isStandbySource) {
      badgeStyle =
        'bg-emerald-500/16 text-emerald-700 ring-1 ring-emerald-500/30 dark:text-emerald-300'
    } else if (node.status === 'offline') {
      badgeStyle = 'bg-rose-500/14 text-rose-700 dark:text-rose-300'
    } else if (node.status === 'degraded') {
      badgeStyle = 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
    } else if (node.kind === 'gateway') {
      badgeStyle = 'bg-sky-500/15 text-sky-700 ring-1 ring-sky-500/25 dark:text-sky-300'
    } else if (node.kind === 'unplugged' && node.status === 'online') {
      badgeStyle = 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
    }

    const dotClass =
      isActiveUplink || isHotStandbyUplink || isActiveSource || isStandbySource
        ? 'bg-emerald-500 animate-pulse-dot'
        : node.status === 'online'
          ? 'bg-emerald-500'
          : node.status === 'degraded'
            ? 'bg-amber-500'
            : node.status === 'offline'
              ? 'bg-rose-500'
              : 'bg-slate-400 dark:bg-slate-500'

    const handleNodeClick = (e: React.MouseEvent) => {
      e.stopPropagation()
      if (suppressClickRef.current || dragOriginRef.current?.moved) return
      if (node.kind === 'client-cluster') {
        toggleCluster(node.id)
      }
      setSelectedNodeId(node.id)
    }

    return (
      <div
        key={node.id}
        data-topology-node="true"
        role="button"
        tabIndex={0}
        onClick={handleNodeClick}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            if (node.kind === 'client-cluster') toggleCluster(node.id)
            setSelectedNodeId(node.id)
          }
        }}
        style={{
          position: 'absolute',
          left: node.x,
          top: node.y,
          width: node.width,
          height: node.height,
          opacity: isDimmedBySelection || isDimmedBySearch ? 0.34 : 1,
          transition: isDragging ? 'none' : 'opacity 180ms ease, border-color 150ms ease',
        }}
        className={`pointer-events-auto group box-border flex cursor-pointer flex-col justify-between rounded-2xl border px-3 py-2 text-left hover:border-sky-400/60 ${cardSurface}`}
      >
          {/* Top Row: Icon + Title/Subtitle + Status Dot */}
          <div className="flex min-w-0 items-start gap-2">
            <div
              className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl ring-1 ${iconStyle}`}
            >
              <Icon className="h-3.5 w-3.5" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center justify-between gap-1.5">
                <span className="min-w-0 flex-1 truncate text-[11.5px] font-semibold leading-tight">
                  {node.title}
                </span>
                <span className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`} />
              </div>
              <div className="mt-0.5 flex min-w-0 items-center justify-between gap-1.5">
                <span className="font-mono-tabular min-w-0 flex-1 truncate text-[10px] text-slate-500 dark:text-slate-400">
                  {node.subtitle}
                </span>
                {node.kind === 'wan-uplink' && node.secondaryBadge && (
                  <span className="font-mono-tabular shrink-0 rounded bg-sky-500/12 px-1.5 py-0.5 text-[9px] font-semibold leading-none text-sky-700 dark:text-sky-300">
                    {node.secondaryBadge}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Dedicated Mid Row for Internet Source Metrics (prevents badge overlap!) */}
          {node.kind === 'internet' && node.meta && (
            <div className="font-mono-tabular truncate text-[9.5px] text-slate-600 dark:text-slate-300">
              {node.meta}
            </div>
          )}

          {/* Dedicated Mid Row for Gateway CPU */}
          {node.kind === 'gateway' && node.gatewayCpuSummary && (
            <div className="font-mono-tabular truncate text-[9.5px] text-slate-600 dark:text-slate-300">
              {node.gatewayCpuSummary}
            </div>
          )}

          {/* Dedicated Mid Row for WAN Tier + Metric/Weight */}
          {node.kind === 'wan-uplink' && node.uplinkTierLabel && (
            <div className="flex min-w-0 items-center justify-between gap-2 text-[9.5px]">
              <span className="font-mono-tabular min-w-0 truncate font-medium text-slate-600 dark:text-slate-300">
                {node.uplinkTierLabel}
              </span>
              {node.uplinkMetricLabel && (
                <span className="font-mono-tabular shrink-0 text-[9px] font-medium text-slate-500 dark:text-slate-400">
                  {node.uplinkMetricLabel}
                </span>
              )}
            </div>
          )}

          {/* Dedicated Bottom Row: Zero-Overlap Badges & Right-Aligned Meta */}
          <div className="flex min-w-0 items-center justify-between gap-2 overflow-hidden">
            <div className="flex min-w-0 shrink-0 items-center gap-1">
              {node.badge && (
                <span
                  className={`font-mono-tabular shrink-0 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[9.5px] font-semibold leading-none ${badgeStyle}`}
                >
                  {node.badge}
                </span>
              )}
              {node.kind !== 'wan-uplink' && node.kind !== 'internet' && node.secondaryBadge && (
                <span className="font-mono-tabular shrink-0 whitespace-nowrap rounded-md bg-indigo-500/14 px-1.5 py-0.5 text-[9.5px] font-semibold leading-none text-indigo-700 dark:text-indigo-300">
                  {node.secondaryBadge}
                </span>
              )}
              {(node.kind === 'switch' || node.kind === 'client') && node.discoveryProto && (
                <span
                  className={`font-mono-tabular shrink-0 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[9px] font-semibold leading-none ${getDiscoveryProtoBadgeClass(node.discoveryProto)}`}
                >
                  {node.discoveryProto}
                </span>
              )}
              {node.untrusted && (
                <span className="shrink-0 whitespace-nowrap rounded-md bg-amber-500/18 px-1 py-0.5 text-[9px] font-bold leading-none text-amber-700 dark:text-amber-300">
                  New
                </span>
              )}
            </div>
            {node.kind === 'internet' ? (
              node.secondaryBadge ? (
                <span className="font-mono-tabular min-w-0 max-w-[116px] truncate rounded-md bg-indigo-500/14 px-1.5 py-0.5 text-[9px] font-semibold leading-none text-indigo-700 dark:text-indigo-300">
                  {node.secondaryBadge}
                </span>
              ) : null
            ) : (
              node.meta && (
                <span className="font-mono-tabular min-w-0 flex-1 truncate text-right text-[9.5px] text-slate-500 dark:text-slate-400">
                  {node.meta}
                </span>
              )
            )}
          </div>
      </div>
    )
  }

  // =========================================================================
  // Floating Glassmorphic Node Inspector Content
  // =========================================================================
  const renderInspectorBody = (node: PositionedTopologyNode) => {
    const mwanHref = resolveRouterLink('/cgi-bin/luci/admin/status/mwan3', routerUrl, snapshot.luciPaths)
    const overviewHref = resolveRouterLink('/cgi-bin/luci/admin/status/overview', routerUrl, snapshot.luciPaths)
    const interfacesHref = resolveRouterLink('/cgi-bin/luci/admin/network/network', routerUrl, snapshot.luciPaths)
    const wirelessHref = resolveRouterLink('/cgi-bin/luci/admin/network/wireless', routerUrl, snapshot.luciPaths)
    const routesHref = resolveRouterLink(
      snapshot.luciPaths?.routes || '/cgi-bin/luci/admin/status/routesj',
      routerUrl,
      snapshot.luciPaths
    )

    if (node.kind === 'internet') {
      const src = node.internetSource
      const targets = src?.isPrimaryActive ? snapshot.ispHealth?.targets ?? [] : []
      const showLat =
        src?.latencyMs !== undefined && src.latencyMs !== null && src.latencyMs > 0
          ? `${Math.round(src.latencyMs)} ms`
          : src?.stateLabel || '—'
      const showLoss =
        src?.lossPct !== undefined && src.lossPct !== null
          ? `${src.lossPct}% · Jitter ${src.jitterMs !== null && src.jitterMs !== undefined ? src.jitterMs.toFixed(1) : '0.0'}ms`
          : src?.cellular
            ? `${src.cellular.accessTech || 'LTE'} · ${src.cellular.signalQuality}%`
            : '—'
      return (
        <div className="space-y-3">
          {src && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="rounded-lg bg-emerald-500/15 px-2 py-0.5 font-mono-tabular text-[10.5px] font-semibold text-emerald-700 ring-1 ring-emerald-500/25 dark:text-emerald-300">
                {src.wanLabel} Source
              </span>
              {src.policy && (
                <span className="rounded-lg bg-indigo-500/12 px-2 py-0.5 font-mono-tabular text-[10.5px] font-semibold text-indigo-700 dark:text-indigo-300">
                  {src.policy}
                </span>
              )}
            </div>
          )}

          <div className="grid grid-cols-2 gap-2">
            <div className="glass-inset rounded-xl p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Public IP
              </div>
              <div className="font-mono-tabular mt-0.5 truncate text-xs font-semibold text-slate-900 dark:text-white">
                {src?.publicIp || snapshot.isp.publicIp || '—'}
              </div>
            </div>
            <div className="glass-inset rounded-xl p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Latency / State
              </div>
              <div className="font-mono-tabular mt-0.5 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                {showLat}
              </div>
            </div>
            <div className="glass-inset rounded-xl p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                ISP / ASN
              </div>
              <div className="mt-0.5 truncate text-xs font-medium text-slate-800 dark:text-slate-200">
                {src?.asn || [snapshot.isp.region, snapshot.isp.country].filter(Boolean).join(', ') || '—'}
              </div>
            </div>
            <div className="glass-inset rounded-xl p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Packet Loss
              </div>
              <div className="font-mono-tabular mt-0.5 text-xs font-semibold text-slate-800 dark:text-slate-200">
                {showLoss}
              </div>
            </div>
          </div>

          {targets.length > 0 && (
            <div>
              <div className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                ISP Health Probes
              </div>
              <div className="space-y-1.5">
                {targets.map((t) => (
                  <div
                    key={t.id}
                    className="glass-inset flex items-center justify-between rounded-xl px-2.5 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900 dark:text-white">{t.label}</div>
                      <div className="font-mono-tabular text-[10.5px] text-slate-500 dark:text-slate-400">
                        {t.host}
                      </div>
                    </div>
                    <div className="font-mono-tabular text-right text-[11px]">
                      <div
                        className={`font-semibold ${
                          t.status === 'healthy'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : t.status === 'degraded'
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {t.avgMs > 0 ? `${t.avgMs.toFixed(1)} ms` : 'Down'}
                      </div>
                      <div className="text-[10px] text-slate-500 dark:text-slate-400">
                        {t.lossPercent}% loss
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex flex-wrap gap-2 pt-1">
            <a
              href={mwanHref}
              target={getLinkTarget(mwanHref)}
              rel={getLinkTarget(mwanHref) === '_blank' ? 'noreferrer' : undefined}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-slate-800 dark:bg-white/12 dark:hover:bg-white/20"
            >
              Multi-WAN LuCI
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>
        </div>
      )
    }

    if (node.kind === 'wan-uplink') {
      const m = node.uplink
      const iface = node.wanInterface
      const cell = node.cellular
      const sharePct = m ? getUplinkSharePct(m) : iface?.status === 'up' ? 100 : 0

      return (
        <div className="space-y-3">
          {node.uplinkTierLabel && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="rounded-lg bg-emerald-500/15 px-2 py-0.5 font-mono-tabular text-[10.5px] font-semibold text-emerald-700 ring-1 ring-emerald-500/25 dark:text-emerald-300">
                {node.uplinkTierLabel}
              </span>
              {m && (
                <span className="rounded-lg bg-slate-900/[0.06] px-2 py-0.5 font-mono-tabular text-[10.5px] font-semibold text-slate-700 dark:bg-white/[0.08] dark:text-slate-300">
                  M{m.metric} · W{m.weight}
                </span>
              )}
              {node.port && (
                <span className="rounded-lg bg-sky-500/12 px-2 py-0.5 font-mono-tabular text-[10.5px] font-semibold text-sky-700 dark:text-sky-300">
                  {node.port.label} · {formatLinkSpeedShort(node.port.speedMbps)}
                </span>
              )}
            </div>
          )}

          {/* Traffic Share Bar */}
          <div className="glass-inset rounded-xl p-2.5">
            <div className="mb-1 flex items-center justify-between text-[11px]">
              <span className="font-medium text-slate-500 dark:text-slate-400">Routing Traffic Share</span>
              <span className="font-mono-tabular font-semibold text-emerald-600 dark:text-emerald-400">
                {sharePct}%
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200/80 dark:bg-white/10">
              <div
                className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-teal-400 transition-all duration-500"
                style={{ width: `${sharePct}%` }}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="glass-inset rounded-xl p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                IPv4
              </div>
              <div className="font-mono-tabular mt-0.5 truncate font-semibold text-slate-900 dark:text-white">
                {m?.ipv4 || iface?.ipv4 || cell?.ipv4 || 'No IPv4'}
              </div>
            </div>
            <div className="glass-inset rounded-xl p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Device / Proto
              </div>
              <div className="font-mono-tabular mt-0.5 truncate font-semibold text-slate-800 dark:text-slate-200">
                {m?.device || iface?.device || '—'} · {m?.protocol || iface?.protocol || '—'}
              </div>
            </div>
            <div className="glass-inset rounded-xl p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Download
              </div>
              <div className="font-mono-tabular mt-0.5 flex items-center gap-1 font-semibold text-sky-600 dark:text-sky-400">
                <ArrowDown className="h-3 w-3" />
                {formatMbps(m?.rxMbps ?? iface?.rxMbps ?? 0)}
              </div>
            </div>
            <div className="glass-inset rounded-xl p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Upload
              </div>
              <div className="font-mono-tabular mt-0.5 flex items-center gap-1 font-semibold text-indigo-600 dark:text-indigo-400">
                <ArrowUp className="h-3 w-3" />
                {formatMbps(m?.txMbps ?? iface?.txMbps ?? 0)}
              </div>
            </div>
          </div>

          {/* LTE Cellular Modem Telemetry */}
          {cell && (
            <div className="rounded-2xl border border-sky-500/25 bg-sky-500/[0.06] p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-white">
                  <Signal className="h-3.5 w-3.5 text-sky-500" />
                  {cell.model || 'Cellular Modem'}
                </span>
                <span className="font-mono-tabular rounded-md bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700 dark:text-sky-300">
                  {cell.accessTech || 'LTE'} · {cell.signalQuality}%
                </span>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-1.5 font-mono-tabular text-[11px]">
                <div className="text-slate-600 dark:text-slate-300">
                  Carrier: <strong className="text-slate-900 dark:text-white">{cell.operatorName || '—'}</strong>
                </div>
                <div className="text-slate-600 dark:text-slate-300">
                  State: <strong className="text-slate-900 dark:text-white">{cell.state || '—'}</strong>
                </div>
                <div className="text-slate-600 dark:text-slate-300">
                  RSRP: <strong className="text-slate-900 dark:text-white">{cell.rsrp !== null ? `${cell.rsrp} dBm` : '—'}</strong>
                </div>
                <div className="text-slate-600 dark:text-slate-300">
                  SINR: <strong className="text-slate-900 dark:text-white">{cell.sinr !== null ? `${cell.sinr} dB` : '—'}</strong>
                </div>
                <div className="col-span-2 text-[10.5px] text-slate-500 dark:text-slate-400">
                  SIM: {cell.simState || (cell.simPresent ? 'Present' : 'Not detected')} · Role: {cell.mwanRole || 'Hot-Standby'}
                </div>
              </div>
            </div>
          )}

          {m && m.trackTargets.length > 0 && (
            <div>
              <div className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Reachability Probes (Score {m.score} · Lost {m.lost})
              </div>
              <div className="flex flex-wrap gap-1.5">
                {m.trackTargets.map((t) => (
                  <span
                    key={t.ip}
                    className="inline-flex items-center gap-1 rounded-lg bg-slate-900/[0.05] px-2 py-1 font-mono-tabular text-[10.5px] text-slate-700 dark:bg-white/[0.07] dark:text-slate-200"
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        t.status === 'up' || t.status === 'online'
                          ? 'bg-emerald-500'
                          : t.status === 'down' || t.status === 'offline'
                            ? 'bg-rose-500'
                            : 'bg-slate-400'
                      }`}
                    />
                    {t.ip}
                    {t.latencyMs > 0 ? ` · ${Math.round(t.latencyMs)}ms` : ''}
                  </span>
                ))}
              </div>
            </div>
          )}

          <div className="flex gap-2 pt-1">
            <a
              href={mwanHref}
              target={getLinkTarget(mwanHref)}
              rel={getLinkTarget(mwanHref) === '_blank' ? 'noreferrer' : undefined}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-white/12 dark:hover:bg-white/20"
            >
              Multi-WAN LuCI
              <ExternalLink className="h-3 w-3" />
            </a>
            <a
              href={interfacesHref}
              target={getLinkTarget(interfacesHref)}
              rel={getLinkTarget(interfacesHref) === '_blank' ? 'noreferrer' : undefined}
              className="inline-flex items-center justify-center gap-1 rounded-xl border border-slate-200/90 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-white/12 dark:text-slate-200 dark:hover:bg-white/10"
            >
              Interfaces
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>
        </div>
      )
    }

    if (node.kind === 'gateway') {
      const sys = snapshot.system
      const memPct = Math.round((snapshot.memory.usedMb / Math.max(snapshot.memory.totalMb, 1)) * 100)
      return (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-1.5">
            {sys.telemetryEngine && (
              <span className="rounded-lg bg-emerald-500/15 px-2 py-0.5 font-mono-tabular text-[10.5px] font-semibold text-emerald-700 ring-1 ring-emerald-500/25 dark:text-emerald-300">
                Engine: {sys.telemetryEngine}
              </span>
            )}
            <span className="rounded-lg bg-sky-500/12 px-2 py-0.5 font-mono-tabular text-[10.5px] font-semibold text-sky-700 dark:text-sky-300">
              {sys.targetPlatform}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="glass-inset rounded-xl p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                CPU / Temp
              </div>
              <div className="font-mono-tabular mt-0.5 font-semibold text-slate-900 dark:text-white">
                {Math.round(sys.cpuUsagePercent)}% · {Math.round(sys.temperatureC)}°C
              </div>
            </div>
            <div className="glass-inset rounded-xl p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Memory
              </div>
              <div className="font-mono-tabular mt-0.5 font-semibold text-slate-900 dark:text-white">
                {memPct}% ({formatMb(snapshot.memory.usedMb)})
              </div>
            </div>
            <div className="glass-inset rounded-xl p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Kernel
              </div>
              <div className="font-mono-tabular mt-0.5 truncate font-semibold text-slate-800 dark:text-slate-200">
                {sys.kernelVersion}
              </div>
            </div>
            <div className="glass-inset rounded-xl p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Uptime
              </div>
              <div className="font-mono-tabular mt-0.5 truncate font-semibold text-emerald-600 dark:text-emerald-400">
                {formatUptime(sys.uptimeSeconds)}
              </div>
            </div>
          </div>

          <div className="glass-inset rounded-xl p-2.5 text-xs">
            <div className="flex items-center gap-1.5 text-[10.5px] font-semibold text-slate-500 dark:text-slate-400">
              <Cpu className="h-3.5 w-3.5 text-sky-500" />
              Processor
            </div>
            <div className="mt-1 font-medium text-slate-900 dark:text-white">
              {sys.cpuModel || sys.cpuArch || 'OpenWrt CPU'}
            </div>
            <div className="font-mono-tabular mt-0.5 text-[10.5px] text-slate-500 dark:text-slate-400">
              {sys.cpuCores}C/{sys.cpuThreads || sys.cpuCores}T
              {sys.cpuFreqMhz ? ` · ${sys.cpuFreqMhz} MHz` : ''} · Conntrack {snapshot.conntrack.active}/{snapshot.conntrack.max}
            </div>
          </div>

          {(snapshot.gps?.present || snapshot.ntp?.present) && (
            <div className="glass-inset rounded-xl p-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[10.5px] font-semibold text-slate-700 dark:text-slate-200">
                  <Satellite className="h-3.5 w-3.5 text-emerald-500" />
                  GNSS &amp; NTP Time Server
                </span>
                {snapshot.ntp?.present && (
                  <span className="font-mono-tabular rounded-md bg-emerald-500/14 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                    Stratum {snapshot.ntp.stratum}
                  </span>
                )}
              </div>
              <div className="font-mono-tabular mt-1 text-[10.5px] text-slate-500 dark:text-slate-400">
                {snapshot.ntp?.present
                  ? `Ref ${snapshot.ntp.refSource || snapshot.ntp.refId} · Offset ${snapshot.ntp.offsetMs.toFixed(2)}ms · UDP :${snapshot.ntp.port}`
                  : ''}
                {snapshot.gps?.present
                  ? `${snapshot.ntp?.present ? ' | ' : ''}GPS: ${snapshot.gps.fix ? `${snapshot.gps.satellitesUsed} sats` : snapshot.gps.fixMode}`
                  : ''}
              </div>
            </div>
          )}

          <div className="grid grid-cols-3 gap-1.5 pt-1">
            <a
              href={overviewHref}
              target={getLinkTarget(overviewHref)}
              rel={getLinkTarget(overviewHref) === '_blank' ? 'noreferrer' : undefined}
              className="inline-flex items-center justify-center gap-1 rounded-xl bg-slate-900 px-2 py-2 text-[11px] font-semibold text-white hover:bg-slate-800 dark:bg-white/12 dark:hover:bg-white/20"
            >
              LuCI <ExternalLink className="h-3 w-3" />
            </a>
            <a
              href={interfacesHref}
              target={getLinkTarget(interfacesHref)}
              rel={getLinkTarget(interfacesHref) === '_blank' ? 'noreferrer' : undefined}
              className="inline-flex items-center justify-center gap-1 rounded-xl border border-slate-200/90 px-2 py-2 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 dark:border-white/12 dark:text-slate-200 dark:hover:bg-white/10"
            >
              Ifaces <ExternalLink className="h-3 w-3" />
            </a>
            <a
              href={routesHref}
              target={getLinkTarget(routesHref)}
              rel={getLinkTarget(routesHref) === '_blank' ? 'noreferrer' : undefined}
              className="inline-flex items-center justify-center gap-1 rounded-xl border border-slate-200/90 px-2 py-2 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 dark:border-white/12 dark:text-slate-200 dark:hover:bg-white/10"
            >
              Routes <ExternalLink className="h-3 w-3" />
            </a>
          </div>
        </div>
      )
    }

    if (node.kind === 'unplugged' && node.port) {
      const p = node.port
      return (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="glass-inset rounded-xl p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Physical Port
              </div>
              <div className="font-mono-tabular mt-0.5 font-semibold text-slate-900 dark:text-white">
                {p.label} ({p.role})
              </div>
            </div>
            <div className="glass-inset rounded-xl p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Link State
              </div>
              <div
                className={`font-mono-tabular mt-0.5 font-semibold ${
                  p.connected
                    ? 'text-sky-600 dark:text-sky-400'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                {p.connected ? `${formatLinkSpeedShort(p.speedMbps)} ${p.duplex || ''}` : 'Disconnected'}
              </div>
            </div>
          </div>
          <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
            {p.connected
              ? 'Carrier detected on this RJ45 port. Active hosts learned in the Linux bridge FDB (brforward) will appear here automatically.'
              : 'No Ethernet link detected on this physical switch port.'}
          </p>
          <button
            type="button"
            onClick={() => onSelectSection('network')}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-white/12 dark:hover:bg-white/20"
          >
            Open Switch &amp; Network View
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      )
    }

    if (node.kind === 'switch') {
      const children = node.switchChildren ?? []
      const nb = node.neighbor
      const portRate =
        node.port && (node.port.rxBps !== undefined || node.port.txBps !== undefined)
          ? formatEdgeRate(node.port.rxBps, node.port.txBps)
          : undefined
      return (
        <div className="space-y-3">
          {nb ? (
            <div className="glass-inset space-y-1.5 rounded-xl p-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="font-semibold text-slate-900 dark:text-white">
                  L2 Discovered Switch / Device
                </span>
                <span
                  className={`font-mono-tabular rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${getDiscoveryProtoBadgeClass(nb.proto)}`}
                >
                  {nb.proto}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1.5 font-mono-tabular text-[11px]">
                {nb.model && (
                  <div className="text-slate-600 dark:text-slate-300">
                    Model: <strong className="text-slate-900 dark:text-white">{nb.model}</strong>
                  </div>
                )}
                {nb.vendor && (
                  <div className="text-slate-600 dark:text-slate-300">
                    Vendor: <strong className="text-slate-900 dark:text-white">{nb.vendor}</strong>
                  </div>
                )}
                {nb.remotePort && (
                  <div className="text-slate-600 dark:text-slate-300">
                    Remote Port: <strong className="text-slate-900 dark:text-white">{nb.remotePort}</strong>
                  </div>
                )}
                {nb.ip && (
                  <div className="text-slate-600 dark:text-slate-300">
                    Mgmt IP: <strong className="text-slate-900 dark:text-white">{nb.ip}</strong>
                  </div>
                )}
              </div>
              {nb.systemDesc && (
                <p className="text-[10.5px] leading-relaxed text-slate-500 dark:text-slate-400">
                  {nb.systemDesc}
                </p>
              )}
            </div>
          ) : (
            <div className="glass-inset rounded-xl p-2.5 text-xs">
              <div className="font-medium text-slate-700 dark:text-slate-200">
                Auto-Inferred Unmanaged L2 Switch
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                Multiple wired MAC addresses were learned on{' '}
                <strong className="font-mono-tabular text-slate-800 dark:text-slate-200">
                  {node.port?.label || 'this port'}
                </strong>{' '}
                via the kernel bridge FDB.
              </p>
            </div>
          )}
          {portRate && (
            <div className="glass-inset flex items-center justify-between rounded-xl px-2.5 py-2 text-xs">
              <span className="text-slate-500 dark:text-slate-400">
                Live Uplink Rate ({node.port?.label})
              </span>
              <span className="font-mono-tabular font-semibold text-sky-600 dark:text-sky-400">
                {portRate}
              </span>
            </div>
          )}
          <div className="space-y-1.5">
            <div className="text-[10.5px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Connected Hosts ({children.length})
            </div>
            {children.map((ch) => (
              <button
                key={ch.id}
                type="button"
                onClick={() => {
                  const targetExists = graph.nodes.some((n) => n.id === ch.id)
                  if (targetExists) setSelectedNodeId(ch.id)
                  else if (node.port) {
                    setExpandedClusters((prev) => new Set(prev).add(`cluster-port-${node.port!.id}`))
                    setTimeout(() => setSelectedNodeId(ch.id), 60)
                  }
                }}
                className="glass-inset flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-xs transition-colors hover:border-sky-400/50"
              >
                <div className="min-w-0">
                  <div className="truncate font-semibold text-slate-900 dark:text-white">{ch.title}</div>
                  <div className="font-mono-tabular text-[10.5px] text-slate-500 dark:text-slate-400">
                    {ch.subtitle}
                  </div>
                </div>
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${
                    ch.status === 'online'
                      ? 'bg-emerald-500'
                      : ch.status === 'degraded'
                        ? 'bg-amber-500'
                        : 'bg-slate-400'
                  }`}
                />
              </button>
            ))}
          </div>
        </div>
      )
    }

    if (node.kind === 'wifi-band') {
      const clusterId = `cluster-wifi-${node.band}`
      const hasCluster = graph.clusterIds.includes(clusterId)
      return (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="glass-inset rounded-xl p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                SSID
              </div>
              <div className="mt-0.5 truncate font-semibold text-slate-900 dark:text-white">
                {node.ssid || '—'}
              </div>
            </div>
            <div className="glass-inset rounded-xl p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Avg Signal
              </div>
              <div className="font-mono-tabular mt-0.5 font-semibold text-violet-600 dark:text-violet-300">
                {node.avgRssi !== undefined ? `${node.avgRssi} dBm` : 'N/A'}
              </div>
            </div>
          </div>
          <div className="flex gap-2">
            {hasCluster && (
              <button
                type="button"
                onClick={() => toggleCluster(clusterId)}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-200/90 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-white/12 dark:text-slate-200 dark:hover:bg-white/10"
              >
                {expandedClusters.has(clusterId) ? 'Collapse Clients' : 'Expand Clients'}
              </button>
            )}
            <a
              href={wirelessHref}
              target={getLinkTarget(wirelessHref)}
              rel={getLinkTarget(wirelessHref) === '_blank' ? 'noreferrer' : undefined}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-white/12 dark:hover:bg-white/20"
            >
              Wireless LuCI
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>
        </div>
      )
    }

    if (node.kind === 'server' && node.server) {
      const s = node.server
      const services = Array.isArray(s.services) ? s.services : []
      return (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="glass-inset rounded-xl p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Host / IP
              </div>
              <div className="font-mono-tabular mt-0.5 truncate font-semibold text-slate-900 dark:text-white">
                {s.ip}
              </div>
            </div>
            <div className="glass-inset rounded-xl p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                CPU / Temp
              </div>
              <div className="font-mono-tabular mt-0.5 font-semibold text-slate-900 dark:text-white">
                {Math.round(s.cpuPercent)}% · {Math.round(s.tempC)}°C
              </div>
            </div>
            <div className="glass-inset rounded-xl p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Memory
              </div>
              <div className="font-mono-tabular mt-0.5 font-semibold text-slate-800 dark:text-slate-200">
                {formatMb(s.memUsedMb)} / {formatMb(s.memTotalMb)}
              </div>
            </div>
            <div className="glass-inset rounded-xl p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Disk / Ping
              </div>
              <div className="font-mono-tabular mt-0.5 font-semibold text-slate-800 dark:text-slate-200">
                {s.diskUsedGb.toFixed(0)}/{s.diskTotalGb.toFixed(0)}G · {Math.round(s.latencyMs)}ms
              </div>
            </div>
          </div>

          {node.client?.portLabel && (
            <div className="glass-inset flex items-center justify-between rounded-xl px-2.5 py-2 text-xs">
              <span className="text-slate-500 dark:text-slate-400">Physical Port</span>
              <span className="font-mono-tabular font-semibold text-sky-600 dark:text-sky-400">
                {node.client.portLabel}
              </span>
            </div>
          )}

          {services.length > 0 && (
            <div>
              <div className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Web Services ({services.length})
              </div>
              <div className="flex flex-wrap gap-1.5">
                {services.map((svc) => {
                  const proto = svc.protocol || 'http'
                  const path = svc.path ? (svc.path.startsWith('/') ? svc.path : `/${svc.path}`) : ''
                  const href = `${proto}://${s.ip}:${svc.port}${path}`
                  return (
                    <a
                      key={`${svc.name}-${svc.port}`}
                      href={href}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded-xl border border-sky-500/25 bg-sky-500/10 px-2.5 py-1.5 text-[11px] font-semibold text-sky-700 transition-colors hover:bg-sky-500/20 dark:text-sky-300"
                    >
                      {svc.name}
                      <span className="font-mono-tabular text-[10px] opacity-80">:{svc.port}</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )
                })}
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={() => onInspectServer(s)}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-white/12 dark:hover:bg-white/20"
          >
            Inspect Mini Server
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      )
    }

    if (node.kind === 'camera' && node.camera) {
      const cam = node.camera
      const rtspUrl = buildRtspUrl(cam)
      const ffplayCmd = `ffplay -rtsp_transport tcp "${rtspUrl}"`
      const webHref = cam.webUrl || `http://${cam.ip}:${cam.httpPort || 80}`

      return (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="glass-inset rounded-xl p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                IP / Protocol
              </div>
              <div className="font-mono-tabular mt-0.5 truncate font-semibold text-slate-900 dark:text-white">
                {cam.ip} · {cam.protocol.toUpperCase()}
              </div>
            </div>
            <div className="glass-inset rounded-xl p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Location
              </div>
              <div className="mt-0.5 truncate font-semibold text-slate-800 dark:text-slate-200">
                {cam.location || cam.brand || '—'}
              </div>
            </div>
          </div>

          <div className="glass-inset rounded-xl p-2.5 text-[11px]">
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              RTSP Stream URL
            </div>
            <div className="font-mono-tabular break-all text-slate-700 dark:text-slate-200">
              {rtspUrl}
            </div>
            <div className="mt-2 flex gap-1.5">
              <button
                type="button"
                onClick={() => void handleCopy(`rtsp-${cam.id}`, rtspUrl, 'RTSP URL')}
                className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-sky-500/14 px-2 py-1.5 text-[11px] font-semibold text-sky-700 hover:bg-sky-500/22 dark:text-sky-300"
              >
                {copiedKey === `rtsp-${cam.id}` ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                Copy RTSP
              </button>
              <button
                type="button"
                onClick={() => void handleCopy(`ffplay-${cam.id}`, ffplayCmd, 'ffplay command')}
                className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-indigo-500/14 px-2 py-1.5 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-500/22 dark:text-indigo-300"
              >
                {copiedKey === `ffplay-${cam.id}` ? <Check className="h-3 w-3" /> : <Terminal className="h-3 w-3" />}
                Copy ffplay
              </button>
            </div>
          </div>

          <div className="flex gap-2">
            <a
              href={webHref}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center justify-center gap-1 rounded-xl border border-slate-200/90 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-white/12 dark:text-slate-200 dark:hover:bg-white/10"
            >
              Web UI
              <ExternalLink className="h-3 w-3" />
            </a>
            <button
              type="button"
              onClick={() => onInspectCamera(cam)}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-white/12 dark:hover:bg-white/20"
            >
              Inspect Camera
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )
    }

    if (node.kind === 'client' && node.client) {
      const c = node.client
      const isUntrusted = c.trusted === false
      const busy = trustBusyMac === c.mac

      return (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="glass-inset rounded-xl p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                IP Address
              </div>
              <div className="font-mono-tabular mt-0.5 truncate font-semibold text-slate-900 dark:text-white">
                {c.ip}
              </div>
            </div>
            <div className="glass-inset rounded-xl p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                MAC Address
              </div>
              <div className="font-mono-tabular mt-0.5 truncate text-[11px] font-semibold text-slate-800 dark:text-slate-200">
                {c.mac}
              </div>
            </div>
            <div className="glass-inset rounded-xl p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Attachment
              </div>
              <div className="font-mono-tabular mt-0.5 truncate font-semibold text-sky-600 dark:text-sky-400">
                {c.portLabel
                  ? `${c.portLabel} (Wired)`
                  : c.connectionType === 'wifi'
                    ? `${c.band || 'Wi-Fi'}${c.rssi !== undefined ? ` · ${c.rssi} dBm` : ''}`
                    : c.interface || 'br-lan'}
              </div>
            </div>
            <div className="glass-inset rounded-xl p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Status / Lease
              </div>
              <div className="font-mono-tabular mt-0.5 truncate font-semibold text-slate-800 dark:text-slate-200">
                {c.active ? 'Active' : 'Idle'} ·{' '}
                {c.isStatic || c.leaseType === 'static'
                  ? 'Static IP'
                  : c.staticLease
                    ? 'Static Lease'
                    : c.leaseExpires || 'DHCP'}
              </div>
            </div>
          </div>

          {(c.discoveryProto || c.vendor || c.deviceModel || c.remotePort) && (
            <div className="glass-inset grid grid-cols-2 gap-2 rounded-xl p-2.5 text-xs">
              {c.discoveryProto && (
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Discovery
                  </div>
                  <div className="mt-0.5">
                    <span
                      className={`font-mono-tabular inline-flex rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${getDiscoveryProtoBadgeClass(c.discoveryProto)}`}
                    >
                      {c.discoveryProto.toUpperCase() === 'MDNS'
                        ? 'mDNS'
                        : c.discoveryProto.toUpperCase()}
                    </span>
                  </div>
                </div>
              )}
              {c.vendor && (
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Vendor
                  </div>
                  <div className="mt-0.5 truncate font-semibold text-slate-800 dark:text-slate-200">
                    {c.vendor}
                  </div>
                </div>
              )}
              {c.deviceModel && (
                <div className="col-span-2">
                  <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Device Model
                  </div>
                  <div className="mt-0.5 truncate font-semibold text-slate-800 dark:text-slate-200">
                    {c.deviceModel}
                  </div>
                </div>
              )}
              {c.remotePort && (
                <div className="col-span-2">
                  <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Remote Port
                  </div>
                  <div className="font-mono-tabular mt-0.5 truncate font-semibold text-violet-600 dark:text-violet-300">
                    {c.remotePort}
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap gap-1.5">
            <span
              className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10.5px] font-semibold ${
                isUntrusted
                  ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                  : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
              }`}
            >
              {isUntrusted ? <ShieldAlert className="h-3 w-3" /> : <ShieldCheck className="h-3 w-3" />}
              {isUntrusted ? 'Untrusted Device' : 'Trusted Device'}
            </span>
            {c.blocked && (
              <span className="rounded-lg bg-rose-500/15 px-2 py-0.5 text-[10.5px] font-semibold text-rose-700 dark:text-rose-300">
                Blocked ({c.blockMode || 'wan'})
              </span>
            )}
            {c.uptimeSeconds !== undefined && c.uptimeSeconds > 0 && (
              <span className="rounded-lg bg-slate-900/[0.06] px-2 py-0.5 font-mono-tabular text-[10.5px] text-slate-600 dark:bg-white/[0.08] dark:text-slate-300">
                Up {formatShortUptime(c.uptimeSeconds)}
              </span>
            )}
          </div>

          <div className="flex gap-2 pt-1">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleTrustToggle(c)}
              className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition-colors disabled:opacity-60 ${
                isUntrusted
                  ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                  : 'border border-amber-500/35 bg-amber-500/10 text-amber-700 hover:bg-amber-500/20 dark:text-amber-300'
              }`}
            >
              {isUntrusted ? <ShieldCheck className="h-3.5 w-3.5" /> : <ShieldAlert className="h-3.5 w-3.5" />}
              {busy ? 'Saving...' : isUntrusted ? 'Trust Device' : 'Mark Untrusted'}
            </button>
            <button
              type="button"
              onClick={() => onSelectSection('network')}
              className="inline-flex items-center justify-center gap-1 rounded-xl bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-white/12 dark:hover:bg-white/20"
            >
              Network
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )
    }

    if (node.kind === 'client-cluster' && node.clusterClients) {
      const list = node.clusterClients
      return (
        <div className="space-y-3">
          <button
            type="button"
            onClick={() => toggleCluster(node.id)}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-sky-500/14 px-3 py-2 text-xs font-semibold text-sky-700 hover:bg-sky-500/22 dark:text-sky-300"
          >
            {node.clusterExpanded ? <Minimize2 className="h-3.5 w-3.5" /> : <Expand className="h-3.5 w-3.5" />}
            {node.clusterExpanded ? 'Collapse Cluster on Canvas' : `Expand All ${list.length} Clients on Canvas`}
          </button>

          <div className="max-h-64 space-y-1.5 overflow-y-auto pr-0.5">
            {list.map((c) => {
              const isUntrusted = c.trusted === false
              return (
                <div
                  key={`${c.ip}-${c.mac}`}
                  className="glass-inset flex items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                          c.active ? 'bg-emerald-500' : 'bg-slate-400'
                        }`}
                      />
                      <span className="truncate font-semibold text-slate-900 dark:text-white">
                        {getClientDisplayName(c)}
                      </span>
                    </div>
                    <div className="font-mono-tabular truncate text-[10.5px] text-slate-500 dark:text-slate-400">
                      {c.ip} · {c.mac}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={trustBusyMac === c.mac}
                    onClick={() => void handleTrustToggle(c)}
                    className={`shrink-0 rounded-lg px-2 py-1 text-[10.5px] font-semibold ${
                      isUntrusted
                        ? 'bg-emerald-500/15 text-emerald-700 hover:bg-emerald-500/25 dark:text-emerald-300'
                        : 'bg-slate-200/80 text-slate-600 hover:bg-amber-500/15 hover:text-amber-700 dark:bg-white/10 dark:text-slate-300 dark:hover:text-amber-300'
                    }`}
                  >
                    {isUntrusted ? 'Trust' : 'Trusted'}
                  </button>
                </div>
              )
            })}
          </div>
        </div>
      )
    }

    return null
  }

  const dotStep = Math.max(12, Math.min(48, 24 * viewport.scale))
  const bgPosX = ((viewport.x % dotStep) + dotStep) % dotStep
  const bgPosY = ((viewport.y % dotStep) + dotStep) % dotStep

  return (
    <div className="space-y-4">
      {/* Top Toolbar: Live Summary Pills + Filter + Canvas Controls */}
      <section className="glass-panel rounded-3xl p-3.5 sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Summary Pills */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500/12 px-2.5 py-1.5 font-mono-tabular text-[11px] font-semibold text-emerald-700 ring-1 ring-emerald-500/25 dark:text-emerald-300">
              <GitBranch className="h-3.5 w-3.5" />
              Uplinks {graph.summary.onlineUplinks}/{graph.summary.totalUplinks}
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-xl bg-sky-500/12 px-2.5 py-1.5 font-mono-tabular text-[11px] font-semibold text-sky-700 ring-1 ring-sky-500/20 dark:text-sky-300">
              <Cable className="h-3.5 w-3.5" />
              LAN {graph.summary.connectedPorts}/{graph.summary.totalLanPorts}
            </span>
            {graph.summary.inferredSwitches > 0 && (
              <span className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-500/12 px-2.5 py-1.5 font-mono-tabular text-[11px] font-semibold text-indigo-700 ring-1 ring-indigo-500/20 dark:text-indigo-300">
                <Network className="h-3.5 w-3.5" />
                Switches {graph.summary.inferredSwitches}
              </span>
            )}
            <span className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900/[0.05] px-2.5 py-1.5 font-mono-tabular text-[11px] font-semibold text-slate-700 dark:bg-white/[0.07] dark:text-slate-200">
              <HardDrive className="h-3.5 w-3.5 text-cyan-500" />
              Servers {graph.summary.onlineServers}/{graph.summary.totalServers}
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900/[0.05] px-2.5 py-1.5 font-mono-tabular text-[11px] font-semibold text-slate-700 dark:bg-white/[0.07] dark:text-slate-200">
              <Users className="h-3.5 w-3.5 text-violet-500" />
              Clients {graph.summary.activeClients}/{graph.summary.totalClients}
            </span>
            {graph.summary.untrustedClients > 0 && (
              <span className="inline-flex items-center gap-1 rounded-xl bg-amber-500/15 px-2.5 py-1.5 font-mono-tabular text-[11px] font-semibold text-amber-700 ring-1 ring-amber-500/25 dark:text-amber-300">
                <ShieldAlert className="h-3.5 w-3.5" />
                {graph.summary.untrustedClients} Untrusted
              </span>
            )}
          </div>

          {/* Filter Pills & Canvas Action Buttons */}
          <div className="flex flex-wrap items-center gap-2">
            {/* Filter Segmented Control */}
            <div
              role="group"
              aria-label="Filter topology nodes"
              className="glass-inset inline-flex items-center rounded-xl p-0.5"
            >
              {FILTER_OPTIONS.map((opt) => {
                const active = filter === opt.id
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setFilter(opt.id)}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition-all ${
                      active
                        ? 'bg-sky-500 text-white shadow-xs'
                        : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                )
              })}
            </div>

            {/* Rotate LR <-> TB */}
            <button
              type="button"
              onClick={() => setOrientation((prev) => (prev === 'LR' ? 'TB' : 'LR'))}
              title={`Switch to ${orientation === 'LR' ? 'Vertical (Top → Bottom)' : 'Horizontal (Left → Right)'} layout`}
              className="glass-inset inline-flex h-8 items-center gap-1.5 rounded-xl px-2.5 text-[11px] font-semibold text-slate-700 transition-colors hover:border-sky-400/50 hover:text-sky-600 dark:text-slate-200 dark:hover:text-sky-300"
            >
              <RotateCw className="h-3.5 w-3.5" />
              {orientation === 'LR' ? 'LR' : 'TB'}
            </button>

            {/* Expand / Collapse Clusters */}
            {graph.clusterIds.length > 0 && (
              <button
                type="button"
                onClick={handleToggleAllClusters}
                className="glass-inset inline-flex h-8 items-center gap-1.5 rounded-xl px-2.5 text-[11px] font-semibold text-slate-700 transition-colors hover:border-sky-400/50 hover:text-sky-600 dark:text-slate-200 dark:hover:text-sky-300"
              >
                <Layers className="h-3.5 w-3.5" />
                {allClustersExpanded ? 'Collapse' : 'Expand'}
              </button>
            )}

            {/* Zoom Controls */}
            <div className="glass-inset inline-flex h-8 items-center rounded-xl px-1">
              <button
                type="button"
                onClick={() => zoomBy(0.85)}
                aria-label="Zoom out"
                title="Zoom out"
                className="flex h-6 w-6 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white"
              >
                <ZoomOut className="h-3.5 w-3.5" />
              </button>
              <span className="font-mono-tabular min-w-[40px] text-center text-[10.5px] font-semibold text-slate-700 dark:text-slate-200">
                {Math.round(viewport.scale * 100)}%
              </span>
              <button
                type="button"
                onClick={() => zoomBy(1.18)}
                aria-label="Zoom in"
                title="Zoom in"
                className="flex h-6 w-6 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white"
              >
                <ZoomIn className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={fitToView}
                aria-label="Fit topology to screen"
                title="Fit to screen"
                className="ml-0.5 inline-flex h-6 items-center gap-1 rounded-lg px-2 text-[10.5px] font-semibold text-sky-700 hover:bg-sky-500/12 dark:text-sky-300"
              >
                <Maximize2 className="h-3 w-3" />
                Fit
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Interactive Canvas (Separated SVG Edges + HTML Nodes — zero foreignObject / backdrop-filter mobile blanking) */}
      <section className="relative overflow-hidden rounded-3xl border border-slate-200/85 bg-white/85 shadow-sm dark:border-white/10 dark:bg-[#0c1220]/92">
        <div
          ref={canvasRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          onLostPointerCapture={handleLostPointerCapture}
          style={{
            touchAction: 'none',
            overscrollBehavior: 'contain',
            backgroundImage: 'radial-gradient(circle, rgba(148, 163, 184, 0.28) 1.15px, transparent 1.15px)',
            backgroundSize: `${dotStep.toFixed(1)}px ${dotStep.toFixed(1)}px`,
            backgroundPosition: `${bgPosX.toFixed(1)}px ${bgPosY.toFixed(1)}px`,
          }}
          className={`relative h-[68vh] min-h-[480px] w-full select-none touch-none overflow-hidden sm:min-h-[520px] ${
            isDragging ? 'cursor-grabbing' : 'cursor-grab'
          }`}
        >
          {/* Layer 1: Pure Vector SVG Bézier Edges (no foreignObject, no filters, no SVG pattern) */}
          <svg
            className="pointer-events-none absolute inset-0 h-full w-full touch-none"
            style={{ touchAction: 'none' }}
            role="img"
            aria-label="Interactive OpenWrt physical network topology map"
          >
            <g
              data-topology-stage="edges"
              transform={`translate(${viewport.x.toFixed(2)}, ${viewport.y.toFixed(2)}) scale(${viewport.scale.toFixed(4)})`}
            >
              {graph.edges.map(renderEdge)}
            </g>
          </svg>

          {/* Layer 2: Synchronized GPU-Composited HTML Node Layer */}
          <div
            data-topology-stage="nodes"
            className="pointer-events-none absolute top-0 left-0 origin-top-left"
            style={{
              width: graph.width,
              height: graph.height,
              transform: `translate3d(${viewport.x.toFixed(2)}px, ${viewport.y.toFixed(2)}px, 0) scale(${viewport.scale.toFixed(4)})`,
              transformOrigin: '0 0',
              willChange: isDragging ? 'transform' : undefined,
            }}
          >
            {graph.nodes.map(renderNodeCard)}
          </div>

          {/* Bottom-Left Compact Legend Strip */}
          <div
            data-topology-ui="true"
            className="glass-panel-strong pointer-events-auto absolute bottom-3 left-3 z-10 hidden flex-wrap items-center gap-3 rounded-2xl px-3 py-1.5 text-[10.5px] font-medium text-slate-600 dark:text-slate-300 sm:flex"
          >
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-emerald-500" />
              Active / Hot-Standby
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-sky-500" />
              Gigabit LAN
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-violet-500" />
              Wi-Fi
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-amber-500" />
              Fast / Degraded
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-slate-400 dark:bg-slate-500" />
              Disconnected
            </span>
            <span className="border-l border-slate-300/70 pl-2.5 text-[10px] text-slate-500 dark:border-white/12 dark:text-slate-400">
              Drag to pan · Scroll/pinch to zoom · Click any node to inspect
            </span>
          </div>

          {/* Floating Glassmorphic Node Inspector */}
          {selectedNode && (
            <aside
              data-topology-ui="true"
              aria-label="Selected node inspector"
              className="glass-panel-strong absolute top-3 right-3 bottom-3 z-20 flex w-[340px] max-w-[calc(100%-1.5rem)] flex-col overflow-hidden rounded-2xl shadow-2xl"
            >
              <div className="flex items-start justify-between gap-2 border-b border-slate-200/75 px-4 py-3 dark:border-white/10">
                <div className="flex min-w-0 items-center gap-2.5">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sky-500/15 text-sky-600 ring-1 ring-sky-500/25 dark:text-sky-300">
                    {React.createElement(nodeIconFor(selectedNode), { className: 'h-4.5 w-4.5' })}
                  </div>
                  <div className="min-w-0">
                    <h3 className="truncate text-sm font-semibold text-slate-900 dark:text-white">
                      {selectedNode.title}
                    </h3>
                    <p className="font-mono-tabular truncate text-[11px] text-slate-500 dark:text-slate-400">
                      {selectedNode.subtitle}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedNodeId(null)}
                  aria-label="Close inspector"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto p-4">
                {renderInspectorBody(selectedNode)}
              </div>

              <div className="flex items-center justify-between border-t border-slate-200/70 px-4 py-2 text-[10.5px] text-slate-500 dark:border-white/10 dark:text-slate-400">
                <span className="inline-flex items-center gap-1">
                  <Activity className="h-3 w-3 text-sky-500" />
                  Live Telemetry
                </span>
                <span className="font-mono-tabular">
                  {snapshot.system.telemetryEngine || 'openwrt-cgi'}
                </span>
              </div>
            </aside>
          )}
        </div>
      </section>
    </div>
  )
}
