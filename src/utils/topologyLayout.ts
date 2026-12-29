import type {
  ArmMiniServer,
  CellularInfo,
  DashboardSnapshot,
  DhcpClient,
  GpsInfo,
  IpCamera,
  L2Neighbor,
  Mwan3InterfaceStatus,
  NetworkInterface,
  NtpInfo,
  SwitchPortInfo,
} from '../types/dashboard'
import { formatEdgeRate, formatWanLabel, getUplinkSharePct, pickActiveWan } from './format'
import { getClientDisplayName } from './deviceIcons'

export type TopologyOrientation = 'LR' | 'TB'
export type TopologyFilter = 'all' | 'online' | 'infra' | 'untrusted'

export type TopologyNodeKind =
  | 'internet'
  | 'wan-uplink'
  | 'gateway'
  | 'switch'
  | 'wifi-band'
  | 'server'
  | 'camera'
  | 'client-cluster'
  | 'client'
  | 'unplugged'

export type TopologyNodeStatus = 'online' | 'degraded' | 'offline' | 'idle'
export type TopologyEdgeTone = 'active' | 'standby' | 'gigabit' | 'fast' | 'wifi' | 'offline'

export interface TopologySwitchChildSummary {
  id: string
  title: string
  subtitle: string
  status: TopologyNodeStatus
}

export interface TopologyInternetSourceMeta {
  wanId: string
  wanLabel: string
  isp: string
  publicIp: string
  asn?: string
  latencyMs?: number | null
  jitterMs?: number | null
  lossPct?: number | null
  policy?: string
  isPrimaryActive?: boolean
  stateLabel: string
  sourceState: 'active' | 'hot-standby' | 'online' | 'degraded' | 'offline' | 'disabled'
  cellular?: CellularInfo
}

export interface TopologyNodeData {
  id: string
  kind: TopologyNodeKind
  title: string
  subtitle: string
  badge?: string
  secondaryBadge?: string
  meta?: string
  status: TopologyNodeStatus
  untrusted?: boolean
  matchedSearch?: boolean
  // Rich entity references for the floating Node Inspector
  internetSource?: TopologyInternetSourceMeta
  uplink?: Mwan3InterfaceStatus
  wanInterface?: NetworkInterface
  cellular?: CellularInfo
  uplinkState?: 'active' | 'hot-standby' | 'online' | 'degraded' | 'offline' | 'disabled'
  uplinkTierLabel?: string
  uplinkMetricLabel?: string
  uplinkTransport?: 'wired' | 'wifi' | 'lte' | 'generic'
  gatewayGps?: GpsInfo
  gatewayNtp?: NtpInfo
  gatewayEngine?: string
  gatewayCpuSummary?: string
  port?: SwitchPortInfo
  neighbor?: L2Neighbor
  discoveryProto?: string
  server?: ArmMiniServer
  camera?: IpCamera
  client?: DhcpClient
  clusterClients?: DhcpClient[]
  clusterExpanded?: boolean
  band?: '6G' | '5G' | '2.4G' | 'Wi-Fi'
  ssid?: string
  avgRssi?: number
  switchDeviceCount?: number
  switchChildren?: TopologySwitchChildSummary[]
}

export interface PositionedTopologyNode extends TopologyNodeData {
  x: number
  y: number
  width: number
  height: number
  depth: number
}

export interface TopologyEdge {
  id: string
  sourceId: string
  targetId: string
  label?: string
  rateLabel?: string
  trafficBps?: number
  tone: TopologyEdgeTone
  animated?: boolean
  slowAnimated?: boolean
  dashed?: boolean
  path: string
  labelX: number
  labelY: number
}

export interface TopologySummary {
  onlineUplinks: number
  totalUplinks: number
  connectedPorts: number
  totalLanPorts: number
  inferredSwitches: number
  onlineServers: number
  totalServers: number
  onlineCameras: number
  totalCameras: number
  activeClients: number
  totalClients: number
  untrustedClients: number
}

export interface TopologyGraphResult {
  nodes: PositionedTopologyNode[]
  edges: TopologyEdge[]
  width: number
  height: number
  summary: TopologySummary
  clusterIds: string[]
}

interface TreeItem {
  node: TopologyNodeData
  edgeLabel?: string
  edgeRateLabel?: string
  edgeTrafficBps?: number
  edgeTone?: TopologyEdgeTone
  edgeAnimated?: boolean
  edgeSlowAnimated?: boolean
  edgeDashed?: boolean
  children: TreeItem[]
}

type PlacedDevice =
  | { kind: 'server'; server: ArmMiniServer; client?: DhcpClient }
  | { kind: 'camera'; camera: IpCamera; client?: DhcpClient }
  | { kind: 'client'; client: DhcpClient }

function getNodeSize(kind: TopologyNodeKind): { width: number; height: number } {
  switch (kind) {
    case 'internet':
      return { width: 244, height: 100 }
    case 'wan-uplink':
      return { width: 244, height: 100 }
    case 'gateway':
      return { width: 262, height: 108 }
    case 'switch':
    case 'wifi-band':
      return { width: 210, height: 80 }
    case 'server':
    case 'camera':
      return { width: 214, height: 82 }
    case 'client-cluster':
      return { width: 202, height: 74 }
    case 'unplugged':
      return { width: 172, height: 64 }
    case 'client':
    default:
      return { width: 200, height: 70 }
  }
}

export function formatLinkSpeedShort(speedMbps?: number): string {
  if (!speedMbps || speedMbps <= 0) return 'Down'
  if (speedMbps >= 1000) {
    const gbps = speedMbps / 1000
    return Number.isInteger(gbps) ? `${gbps}G` : `${gbps.toFixed(1)}G`
  }
  return `${speedMbps}M`
}

function formatCompactRate(mbps: number): string {
  const safe = Number.isFinite(mbps) ? Math.max(0, mbps) : 0
  if (safe < 0.001) return '0'
  if (safe < 1) return `${Math.round(safe * 1000)}k`
  return `${safe.toFixed(1)}M`
}

function getPortBps(port?: SwitchPortInfo): { rxBps: number; txBps: number; hasData: boolean } {
  if (!port) return { rxBps: 0, txBps: 0, hasData: false }
  const hasRaw =
    typeof port.rxBps === 'number' ||
    typeof port.txBps === 'number' ||
    typeof port.rxMbps === 'number' ||
    typeof port.txMbps === 'number'
  const rxBps =
    typeof port.rxBps === 'number' && Number.isFinite(port.rxBps)
      ? Math.max(0, port.rxBps)
      : typeof port.rxMbps === 'number' && Number.isFinite(port.rxMbps)
        ? Math.max(0, port.rxMbps * 125_000)
        : 0
  const txBps =
    typeof port.txBps === 'number' && Number.isFinite(port.txBps)
      ? Math.max(0, port.txBps)
      : typeof port.txMbps === 'number' && Number.isFinite(port.txMbps)
        ? Math.max(0, port.txMbps * 125_000)
        : 0
  return { rxBps, txBps, hasData: hasRaw }
}

function isSwitchClassHost(name?: string, model?: string): boolean {
  const hint = `${name || ''} ${model || ''}`.trim()
  if (!hint) return false
  return /\b(sw|switch|crs\d*|css\d*|usw|es-?\d+\w*|gs-?\d+\w*|sg-?\d+\w*|tl-sg|managed|dgs-|jgs)\b/i.test(hint)
}

function normalizeDiscoveryBadge(proto?: string): string | undefined {
  const p = (proto || '').trim()
  if (!p) return undefined
  const up = p.toUpperCase()
  if (up === 'DHCP') return undefined
  if (up === 'MDNS') return 'mDNS'
  return up
}

function normalizeWifiBand(rawBand?: string): '6G' | '5G' | '2.4G' | 'Wi-Fi' {
  const b = (rawBand || '').toLowerCase()
  if (b.includes('6g') || b.includes('6 ghz')) return '6G'
  if (b.includes('5g') || b.includes('5 ghz')) return '5G'
  if (b.includes('2.4') || b.includes('2g')) return '2.4G'
  return 'Wi-Fi'
}

function classifyUplinkTransport(
  transport?: string,
  device?: string,
  protocol?: string,
  id?: string
): 'wired' | 'wifi' | 'lte' | 'generic' {
  const hint = `${transport || ''} ${device || ''} ${protocol || ''} ${id || ''}`.toLowerCase()
  if (
    hint.includes('lte') ||
    hint.includes('5g') ||
    hint.includes('modem') ||
    hint.includes('wwan') ||
    hint.includes('qmi') ||
    hint.includes('mbim') ||
    hint.includes('cellular')
  ) {
    return 'lte'
  }
  if (
    hint.includes('wi-fi') ||
    hint.includes('wifi') ||
    hint.includes('phy') ||
    hint.includes('wlan') ||
    hint.includes('sta')
  ) {
    return 'wifi'
  }
  if (hint.includes('ge') || hint.includes('eth') || hint.includes('sfp') || hint.includes('wan')) {
    return 'wired'
  }
  return 'generic'
}

function getUplinkTierLabel(
  iface: Mwan3InterfaceStatus,
  all: Mwan3InterfaceStatus[]
): string {
  const role = (iface.role || '').toLowerCase()
  if (role === 'hot-standby') return `Tier ${iface.tier} · Hot-Standby`
  const sameTier = all.filter((item) => item.tier === iface.tier).length
  if (role === 'primary' || iface.tier === 1) {
    return sameTier > 1 ? `Tier ${iface.tier} · Balance` : `Tier ${iface.tier} · Primary`
  }
  return `Tier ${iface.tier}`
}

function portEdgeTone(port?: SwitchPortInfo, childStatus?: TopologyNodeStatus): TopologyEdgeTone {
  if (!port || !port.connected || childStatus === 'offline') return 'offline'
  if (childStatus === 'degraded' || (port.speedMbps > 0 && port.speedMbps < 1000)) return 'fast'
  return 'gigabit'
}

function shortenCpuModel(cpuModel?: string): string {
  if (!cpuModel) return ''
  return cpuModel
    .replace(/\(R\)|\(TM\)|CPU\s*/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function matchesSearchQuery(node: TopologyNodeData, query: string): boolean {
  if (!query) return false
  const q = query.toLowerCase()
  if (
    node.title.toLowerCase().includes(q) ||
    node.subtitle.toLowerCase().includes(q) ||
    (node.meta && node.meta.toLowerCase().includes(q)) ||
    (node.badge && node.badge.toLowerCase().includes(q)) ||
    (node.secondaryBadge && node.secondaryBadge.toLowerCase().includes(q)) ||
    (node.uplinkTierLabel && node.uplinkTierLabel.toLowerCase().includes(q))
  ) {
    return true
  }
  if (node.internetSource) {
    if (
      node.internetSource.isp.toLowerCase().includes(q) ||
      node.internetSource.publicIp.toLowerCase().includes(q) ||
      (node.internetSource.asn && node.internetSource.asn.toLowerCase().includes(q)) ||
      node.internetSource.wanLabel.toLowerCase().includes(q)
    ) {
      return true
    }
  }
  if (node.uplink) {
    if (
      node.uplink.id.toLowerCase().includes(q) ||
      node.uplink.device.toLowerCase().includes(q) ||
      node.uplink.ipv4.toLowerCase().includes(q) ||
      node.uplink.transport.toLowerCase().includes(q) ||
      (node.uplink.isp && node.uplink.isp.toLowerCase().includes(q)) ||
      (node.uplink.publicIp && node.uplink.publicIp.toLowerCase().includes(q))
    ) {
      return true
    }
  }
  if (node.cellular) {
    if (
      node.cellular.model.toLowerCase().includes(q) ||
      node.cellular.operatorName.toLowerCase().includes(q) ||
      node.cellular.accessTech.toLowerCase().includes(q)
    ) {
      return true
    }
  }
  if (node.server) {
    const services = Array.isArray(node.server.services) ? node.server.services : []
    if (
      node.server.ip.toLowerCase().includes(q) ||
      node.server.hostname.toLowerCase().includes(q) ||
      node.server.model.toLowerCase().includes(q) ||
      services.some(
        (s) => s.name.toLowerCase().includes(q) || String(s.port).includes(q)
      )
    ) {
      return true
    }
  }
  if (node.camera) {
    if (
      node.camera.ip.toLowerCase().includes(q) ||
      node.camera.location.toLowerCase().includes(q) ||
      node.camera.brand.toLowerCase().includes(q) ||
      node.camera.model.toLowerCase().includes(q)
    ) {
      return true
    }
  }
  if (node.client) {
    if (
      node.client.ip.toLowerCase().includes(q) ||
      node.client.mac.toLowerCase().includes(q) ||
      node.client.hostname.toLowerCase().includes(q) ||
      (node.client.alias && node.client.alias.toLowerCase().includes(q)) ||
      (node.client.portLabel && node.client.portLabel.toLowerCase().includes(q)) ||
      (node.client.vendor && node.client.vendor.toLowerCase().includes(q)) ||
      (node.client.deviceModel && node.client.deviceModel.toLowerCase().includes(q)) ||
      (node.client.discoveryProto && node.client.discoveryProto.toLowerCase().includes(q))
    ) {
      return true
    }
  }
  if (node.neighbor) {
    if (
      (node.neighbor.name && node.neighbor.name.toLowerCase().includes(q)) ||
      (node.neighbor.model && node.neighbor.model.toLowerCase().includes(q)) ||
      (node.neighbor.vendor && node.neighbor.vendor.toLowerCase().includes(q)) ||
      (node.neighbor.proto && node.neighbor.proto.toLowerCase().includes(q))
    ) {
      return true
    }
  }
  if (node.clusterClients) {
    return node.clusterClients.some(
      (c) =>
        c.hostname.toLowerCase().includes(q) ||
        (c.alias && c.alias.toLowerCase().includes(q)) ||
        c.ip.toLowerCase().includes(q) ||
        c.mac.toLowerCase().includes(q)
    )
  }
  return false
}

function buildBezierEdge(
  source: PositionedTopologyNode,
  target: PositionedTopologyNode,
  orientation: TopologyOrientation
): { path: string; labelX: number; labelY: number } {
  if (orientation === 'LR') {
    const x1 = source.x + source.width
    const y1 = source.y + source.height / 2
    const x2 = target.x
    const y2 = target.y + target.height / 2
    const dx = Math.max(36, (x2 - x1) * 0.5)
    const cx1 = x1 + dx
    const cy1 = y1
    const cx2 = x2 - dx
    const cy2 = y2
    const labelX = 0.125 * x1 + 0.375 * cx1 + 0.375 * cx2 + 0.125 * x2
    const labelY = 0.125 * y1 + 0.375 * cy1 + 0.375 * cy2 + 0.125 * y2
    return {
      path: `M ${x1} ${y1} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${x2} ${y2}`,
      labelX,
      labelY,
    }
  }

  const x1 = source.x + source.width / 2
  const y1 = source.y + source.height
  const x2 = target.x + target.width / 2
  const y2 = target.y
  const dy = Math.max(32, (y2 - y1) * 0.5)
  const cx1 = x1
  const cy1 = y1 + dy
  const cx2 = x2
  const cy2 = y2 - dy
  const labelX = 0.125 * x1 + 0.375 * cx1 + 0.375 * cx2 + 0.125 * x2
  const labelY = 0.125 * y1 + 0.375 * cy1 + 0.375 * cy2 + 0.125 * y2
  return {
    path: `M ${x1} ${y1} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${x2} ${y2}`,
    labelX,
    labelY,
  }
}

export function buildTopologyGraph(
  snapshot: DashboardSnapshot,
  options: {
    orientation: TopologyOrientation
    filter: TopologyFilter
    expandedClusters: Set<string>
    searchQuery: string
  }
): TopologyGraphResult {
  const { orientation, filter, expandedClusters, searchQuery } = options
  const q = searchQuery.trim().toLowerCase()

  const rawClients = Array.isArray(snapshot.clients) ? snapshot.clients : []
  // Deduplicate clients by IP (or MAC) so static ARP + DHCP entries never render twice
  const seenClientKey = new Set<string>()
  const clients: DhcpClient[] = []
  for (const c of rawClients) {
    const key = (c.ip || c.mac || '').trim().toLowerCase()
    if (!key || seenClientKey.has(key)) continue
    seenClientKey.add(key)
    clients.push(c)
  }

  const servers = Array.isArray(snapshot.servers) ? snapshot.servers : []
  const cameras = Array.isArray(snapshot.cameras) ? snapshot.cameras : []
  const neighbors = Array.isArray(snapshot.neighbors) ? snapshot.neighbors : []
  const netInterfaces = Array.isArray(snapshot.interfaces) ? snapshot.interfaces : []
  const rawSwitchPorts = Array.isArray(snapshot.switchPorts) ? snapshot.switchPorts : []
  const switchPorts = [...rawSwitchPorts].sort((a, b) => a.id - b.id)

  const wanPorts = switchPorts.filter((p) => p.role.toUpperCase().startsWith('WAN'))
  const lanPorts = switchPorts.filter((p) => !p.role.toUpperCase().startsWith('WAN'))

  // Map physical switch ports by id and uppercase label for fast FDB lookup
  const lanPortById = new Map<number, SwitchPortInfo>()
  const lanPortByLabel = new Map<string, SwitchPortInfo>()
  for (const p of lanPorts) {
    lanPortById.set(p.id, p)
    lanPortByLabel.set(p.label.toUpperCase(), p)
  }

  // Correlate registered servers & cameras with live clients by IP
  const clientByIp = new Map<string, DhcpClient>()
  for (const c of clients) {
    if (c.ip) clientByIp.set(c.ip.trim().toLowerCase(), c)
  }

  const matchedClientIps = new Set<string>()
  const serverDevices: PlacedDevice[] = servers.map((srv) => {
    const ipKey = srv.ip.trim().toLowerCase()
    const client = clientByIp.get(ipKey)
    if (client) matchedClientIps.add(ipKey)
    return { kind: 'server', server: srv, client }
  })

  const cameraDevices: PlacedDevice[] = cameras.map((cam) => {
    const ipKey = cam.ip.trim().toLowerCase()
    const client = clientByIp.get(ipKey)
    if (client) matchedClientIps.add(ipKey)
    return { kind: 'camera', camera: cam, client }
  })

  const standaloneClients: PlacedDevice[] = clients
    .filter((c) => !matchedClientIps.has(c.ip.trim().toLowerCase()))
    .map((c) => ({ kind: 'client', client: c }))

  // Apply filter to downstream devices
  const passesDeviceFilter = (dev: PlacedDevice): boolean => {
    if (filter === 'all') return true
    if (filter === 'infra') {
      return dev.kind === 'server' || dev.kind === 'camera'
    }
    if (filter === 'untrusted') {
      if (dev.kind === 'client') return dev.client.trusted === false
      return dev.client ? dev.client.trusted === false : false
    }
    // filter === 'online'
    if (dev.kind === 'server') return dev.server.status !== 'offline'
    if (dev.kind === 'camera') return dev.camera.status === 'online'
    return Boolean(dev.client.active || dev.client.online)
  }

  const allPlaced: PlacedDevice[] = [
    ...serverDevices,
    ...cameraDevices,
    ...standaloneClients,
  ].filter(passesDeviceFilter)

  // Partition downstream devices into: physical LAN port buckets, Wi-Fi band buckets, and unmapped LAN
  const portBuckets = new Map<number, PlacedDevice[]>()
  for (const p of lanPorts) portBuckets.set(p.id, [])

  const connectedLanPorts = lanPorts.filter((p) => p.connected)
  const soleActiveLanPort = connectedLanPorts.length === 1 ? connectedLanPorts[0] : undefined

  const wifiBuckets = new Map<'6G' | '5G' | '2.4G' | 'Wi-Fi', PlacedDevice[]>([
    ['6G', []],
    ['5G', []],
    ['2.4G', []],
    ['Wi-Fi', []],
  ])
  const unmappedDevices: PlacedDevice[] = []

  for (const dev of allPlaced) {
    const client = dev.client
    if (client && client.connectionType === 'wifi') {
      const band = normalizeWifiBand(client.band)
      wifiBuckets.get(band)!.push(dev)
      continue
    }

    let matchedPort: SwitchPortInfo | undefined
    if (client?.port !== undefined && lanPortById.has(client.port)) {
      matchedPort = lanPortById.get(client.port)
    } else if (client?.portLabel) {
      matchedPort = lanPortByLabel.get(client.portLabel.toUpperCase())
    }

    // Only bind directly to a physical port when that port currently has link UP
    if (matchedPort && matchedPort.connected) {
      portBuckets.get(matchedPort.id)!.push(dev)
      continue
    }

    if (dev.kind === 'client') {
      const isLiveClient = Boolean(dev.client.active || dev.client.online)
      // Drop offline/idle unmapped leases from live Topology (remain visible in Network & Clients)
      if (!isLiveClient) {
        continue
      }
      // Single-active-LAN-port fallback for live wired clients whose FDB entry aged out
      if (soleActiveLanPort) {
        portBuckets.get(soleActiveLanPort.id)!.push(dev)
      } else {
        // Keep br-lan fallback only when 2+ LAN ports are UP and port ownership is ambiguous
        unmappedDevices.push(dev)
      }
      continue
    }

    // Registered servers & cameras: place live unmapped infra on sole active LAN port when available
    const isInfraOnline =
      dev.kind === 'server' ? dev.server.status !== 'offline' : dev.camera.status === 'online'
    if (isInfraOnline && soleActiveLanPort) {
      portBuckets.get(soleActiveLanPort.id)!.push(dev)
    } else {
      unmappedDevices.push(dev)
    }
  }

  const clusterIds: string[] = []
  let inferredSwitches = 0

  const makeServerItem = (
    server: ArmMiniServer,
    client?: DhcpClient,
    edgeLabel?: string,
    edgeTone?: TopologyEdgeTone,
    edgeAnimated?: boolean,
    edgeRateLabel?: string,
    edgeTrafficBps?: number
  ): TreeItem => {
    const status: TopologyNodeStatus =
      server.status === 'online'
        ? 'online'
        : server.status === 'degraded'
          ? 'degraded'
          : 'offline'
    const node: TopologyNodeData = {
      id: `server-${server.id}`,
      kind: 'server',
      title: server.name,
      subtitle: server.ip,
      badge: `${Math.round(server.cpuPercent)}% CPU`,
      secondaryBadge: server.tempC > 0 ? `${Math.round(server.tempC)}°C` : undefined,
      meta: `${server.model || server.arch} · ${server.containersRunning}/${server.containersTotal} svc`,
      status,
      untrusted: client?.trusted === false,
      discoveryProto: normalizeDiscoveryBadge(client?.discoveryProto),
      server,
      client,
    }
    node.matchedSearch = matchesSearchQuery(node, q)
    return {
      node,
      edgeLabel,
      edgeRateLabel,
      edgeTrafficBps,
      edgeTone: edgeTone ?? (status === 'offline' ? 'offline' : 'gigabit'),
      edgeAnimated: edgeAnimated ?? status === 'online',
      children: [],
    }
  }

  const makeCameraItem = (
    camera: IpCamera,
    client?: DhcpClient,
    edgeLabel?: string,
    edgeTone?: TopologyEdgeTone,
    edgeAnimated?: boolean,
    edgeRateLabel?: string,
    edgeTrafficBps?: number
  ): TreeItem => {
    const status: TopologyNodeStatus = camera.status === 'online' ? 'online' : 'offline'
    const node: TopologyNodeData = {
      id: `camera-${camera.id}`,
      kind: 'camera',
      title: camera.name,
      subtitle: camera.ip,
      badge: camera.protocol.toUpperCase(),
      secondaryBadge: camera.resolution || undefined,
      meta: `${camera.location || camera.brand}${camera.latencyMs > 0 ? ` · ${Math.round(camera.latencyMs)}ms` : ''}`,
      status,
      untrusted: client?.trusted === false,
      discoveryProto: normalizeDiscoveryBadge(client?.discoveryProto),
      camera,
      client,
    }
    node.matchedSearch = matchesSearchQuery(node, q)
    return {
      node,
      edgeLabel,
      edgeRateLabel,
      edgeTrafficBps,
      edgeTone: edgeTone ?? (status === 'offline' ? 'offline' : 'fast'),
      edgeAnimated: edgeAnimated ?? false,
      children: [],
    }
  }

  const makeClientItem = (
    client: DhcpClient,
    edgeLabel?: string,
    edgeTone?: TopologyEdgeTone,
    edgeAnimated?: boolean,
    edgeRateLabel?: string,
    edgeTrafficBps?: number
  ): TreeItem => {
    const isLive = Boolean(client.active || client.online)
    const status: TopologyNodeStatus = isLive ? 'online' : 'idle'
    const displayName = getClientDisplayName(client)
    const isStaticClient = Boolean(
      client.isStatic ||
        client.leaseType === 'static' ||
        client.staticLease ||
        client.leaseExpires === 'Static' ||
        client.leaseExpires === 'Static Lease'
    )
    const discoveryProto = normalizeDiscoveryBadge(client.discoveryProto)
    const rateHint =
      (client.rxKbps ?? 0) > 0 || (client.txKbps ?? 0) > 0
        ? `↓${Math.round(client.rxKbps ?? 0)}k ↑${Math.round(client.txKbps ?? 0)}k`
        : client.rssi !== undefined
          ? `${client.rssi} dBm`
          : client.deviceModel || client.vendor || client.mac
    const node: TopologyNodeData = {
      id: `client-${client.mac || client.ip}`,
      kind: 'client',
      title: displayName,
      subtitle: client.ip,
      badge: client.portLabel || (client.connectionType === 'wifi' ? client.band || 'Wi-Fi' : 'LAN'),
      secondaryBadge: client.blocked ? 'Blocked' : isStaticClient ? 'Static' : undefined,
      discoveryProto,
      meta: rateHint,
      status,
      untrusted: client.trusted === false,
      client,
    }
    node.matchedSearch = matchesSearchQuery(node, q)
    return {
      node,
      edgeLabel,
      edgeRateLabel,
      edgeTrafficBps,
      edgeTone: edgeTone ?? (client.active ? 'fast' : 'offline'),
      edgeAnimated: edgeAnimated ?? false,
      children: [],
    }
  }

  const makeClusterOrClients = (
    clusterId: string,
    clusterTitle: string,
    clusterClients: DhcpClient[],
    edgeTone: TopologyEdgeTone
  ): TreeItem[] => {
    if (clusterClients.length === 0) return []
    const shouldCluster = clusterClients.length > 3
    if (!shouldCluster) {
      return clusterClients.map((c) => makeClientItem(c, undefined, edgeTone))
    }

    clusterIds.push(clusterId)
    const isExpanded = expandedClusters.has(clusterId)
    const activeCount = clusterClients.filter((c) => c.active).length
    const untrustedCount = clusterClients.filter((c) => c.trusted === false).length
    const staticCount = clusterClients.filter(
      (c) => c.isStatic || c.leaseType === 'static' || c.staticLease
    ).length
    const clusterNode: TopologyNodeData = {
      id: clusterId,
      kind: 'client-cluster',
      title: clusterTitle,
      subtitle: `${activeCount} active · ${clusterClients.length} total`,
      badge: isExpanded ? 'Collapse' : `+${clusterClients.length}`,
      secondaryBadge:
        untrustedCount > 0
          ? `${untrustedCount} new`
          : staticCount > 0
            ? `${staticCount} static`
            : undefined,
      meta: isExpanded ? 'Click to collapse' : 'Click to expand',
      status: activeCount > 0 ? 'online' : 'idle',
      untrusted: untrustedCount > 0,
      clusterClients,
      clusterExpanded: isExpanded,
    }
    clusterNode.matchedSearch = matchesSearchQuery(clusterNode, q)

    return [
      {
        node: clusterNode,
        edgeTone: activeCount > 0 ? edgeTone : 'offline',
        children: isExpanded
          ? clusterClients.map((c) => makeClientItem(c, undefined, edgeTone))
          : [],
      },
    ]
  }

  const gatewayChildren: TreeItem[] = []

  // 1. Physical LAN Switch Ports (dynamic from snapshot.switchPorts + FTLC brforward FDB + L2 Neighbors)
  for (const port of lanPorts) {
    const devices = portBuckets.get(port.id) ?? []
    const speedShort = formatLinkSpeedShort(port.speedMbps)
    const portEdgeLabel = port.connected ? `${port.label} · ${speedShort}` : `${port.label} · Down`
    const { rxBps, txBps, hasData: hasPortRate } = getPortBps(port)
    const portTrafficBps = rxBps + txBps
    const portRateLabel =
      port.connected && hasPortRate ? formatEdgeRate(rxBps, txBps) : undefined

    const portNeighbors = neighbors.filter(
      (n) =>
        n.port === port.id ||
        (n.portLabel && n.portLabel.toUpperCase() === port.label.toUpperCase())
    )
    const l2SwitchNeighbor =
      portNeighbors.find((n) =>
        ['LLDP', 'CDP', 'MNDP'].includes((n.proto || '').toUpperCase())
      ) ?? portNeighbors[0]

    if (devices.length === 0) {
      const showEmptyPort =
        (port.connected && filter !== 'untrusted') || (!port.connected && filter === 'all')
      if (!showEmptyPort) continue

      if (port.connected && l2SwitchNeighbor) {
        inferredSwitches += 1
        const swProto = normalizeDiscoveryBadge(l2SwitchNeighbor.proto)
        const swNode: TopologyNodeData = {
          id: `switch-port-${port.id}`,
          kind: 'switch',
          title: l2SwitchNeighbor.name || l2SwitchNeighbor.model || `L2 Switch (${port.label})`,
          subtitle: l2SwitchNeighbor.ip || `${port.label} · ${speedShort}`,
          badge: swProto || speedShort,
          meta: l2SwitchNeighbor.model || l2SwitchNeighbor.vendor || `Discovered on ${port.label}`,
          status: 'online',
          port,
          neighbor: l2SwitchNeighbor,
          discoveryProto: swProto,
        }
        swNode.matchedSearch = matchesSearchQuery(swNode, q)
        gatewayChildren.push({
          node: swNode,
          edgeLabel: portEdgeLabel,
          edgeRateLabel: portRateLabel,
          edgeTrafficBps: portTrafficBps,
          edgeTone: port.speedMbps >= 1000 ? 'gigabit' : 'fast',
          edgeAnimated: portTrafficBps > 2048 || port.speedMbps >= 1000,
          children: [],
        })
        continue
      }

      const portNode: TopologyNodeData = {
        id: `port-${port.id}`,
        kind: 'unplugged',
        title: port.label,
        subtitle: port.connected ? `${port.role} · Linked` : `${port.role} · Disconnected`,
        badge: port.connected ? speedShort : 'No Link',
        meta: port.connected
          ? `${port.duplex ? `${port.duplex}-duplex` : 'Active link'}`
          : 'Unplugged RJ45',
        status: port.connected ? 'online' : 'idle',
        port,
      }
      portNode.matchedSearch = matchesSearchQuery(portNode, q)

      gatewayChildren.push({
        node: portNode,
        edgeLabel: portEdgeLabel,
        edgeRateLabel: portRateLabel,
        edgeTrafficBps: portTrafficBps,
        edgeTone: port.connected ? (port.speedMbps >= 1000 ? 'gigabit' : 'fast') : 'offline',
        edgeAnimated: false,
        children: [],
      })
      continue
    }

    if (devices.length === 1 && !l2SwitchNeighbor) {
      const only = devices[0]
      const tone = portEdgeTone(port)
      const animated = port.connected && (port.speedMbps >= 1000 || portTrafficBps > 2048)
      if (only.kind === 'server') {
        gatewayChildren.push(
          makeServerItem(only.server, only.client, portEdgeLabel, tone, animated, portRateLabel, portTrafficBps)
        )
      } else if (only.kind === 'camera') {
        gatewayChildren.push(
          makeCameraItem(only.camera, only.client, portEdgeLabel, tone, animated, portRateLabel, portTrafficBps)
        )
      } else {
        gatewayChildren.push(
          makeClientItem(only.client, portEdgeLabel, tone, animated, portRateLabel, portTrafficBps)
        )
      }
      continue
    }

    // >1 wired devices on a single physical RJ45 port (or explicit L2 neighbor) -> L2 Switch node!
    inferredSwitches += 1
    const portServers = devices.filter(
      (d): d is Extract<PlacedDevice, { kind: 'server' }> => d.kind === 'server'
    )
    const portCameras = devices.filter(
      (d): d is Extract<PlacedDevice, { kind: 'camera' }> => d.kind === 'camera'
    )
    const portClients = devices
      .filter((d): d is Extract<PlacedDevice, { kind: 'client' }> => d.kind === 'client')
      .map((d) => d.client)

    const switchClassClient = portClients.find(
      (c) =>
        ['LLDP', 'CDP', 'MNDP'].includes((c.discoveryProto || '').toUpperCase()) ||
        isSwitchClassHost(c.alias || c.hostname, c.deviceModel)
    )

    const swOnlineCount =
      portServers.filter((d) => d.server.status !== 'offline').length +
      portCameras.filter((d) => d.camera.status === 'online').length +
      portClients.filter((c) => c.active).length

    const swStatus: TopologyNodeStatus = !port.connected
      ? 'offline'
      : swOnlineCount > 0
        ? 'online'
        : 'idle'
    const swChildTone: TopologyEdgeTone = port.connected ? 'gigabit' : 'offline'

    const swChildren: TreeItem[] = [
      ...portServers.map((d) => makeServerItem(d.server, d.client, undefined, swChildTone)),
      ...portCameras.map((d) => makeCameraItem(d.camera, d.client, undefined, swChildTone)),
      ...makeClusterOrClients(
        `cluster-port-${port.id}`,
        `${port.label} Wired Clients`,
        portClients,
        swChildTone
      ),
    ]

    const switchChildrenSummaries: TopologySwitchChildSummary[] = [
      ...portServers.map((d) => ({
        id: `server-${d.server.id}`,
        title: d.server.name,
        subtitle: d.server.ip,
        status: (d.server.status === 'online'
          ? 'online'
          : d.server.status === 'degraded'
            ? 'degraded'
            : 'offline') as TopologyNodeStatus,
      })),
      ...portCameras.map((d) => ({
        id: `camera-${d.camera.id}`,
        title: d.camera.name,
        subtitle: d.camera.ip,
        status: (d.camera.status === 'online' ? 'online' : 'offline') as TopologyNodeStatus,
      })),
      ...portClients.map((c) => ({
        id: `client-${c.mac || c.ip}`,
        title: getClientDisplayName(c),
        subtitle: c.ip,
        status: (c.active ? 'online' : 'idle') as TopologyNodeStatus,
      })),
    ]

    const discoveredSwitchName =
      l2SwitchNeighbor?.name?.trim() ||
      l2SwitchNeighbor?.model?.trim() ||
      (switchClassClient ? getClientDisplayName(switchClassClient) : '') ||
      `L2 Switch (${port.label})`
    const discoveredSwitchProto = normalizeDiscoveryBadge(
      l2SwitchNeighbor?.proto || switchClassClient?.discoveryProto
    )
    const switchSubtitle = l2SwitchNeighbor?.ip
      ? `${l2SwitchNeighbor.ip} · ${devices.length} hosts`
      : `${devices.length} wired hosts · ${speedShort}`
    const switchMeta =
      l2SwitchNeighbor?.model ||
      l2SwitchNeighbor?.vendor ||
      switchClassClient?.deviceModel ||
      `FDB on ${port.label}`

    const switchNode: TopologyNodeData = {
      id: `switch-port-${port.id}`,
      kind: 'switch',
      title: discoveredSwitchName,
      subtitle: switchSubtitle,
      badge: `${swOnlineCount}/${devices.length}`,
      discoveryProto: discoveredSwitchProto,
      meta: switchMeta,
      status: swStatus,
      untrusted: devices.some((d) => d.client?.trusted === false),
      port,
      neighbor: l2SwitchNeighbor,
      switchDeviceCount: devices.length,
      switchChildren: switchChildrenSummaries,
    }
    switchNode.matchedSearch = matchesSearchQuery(switchNode, q)

    gatewayChildren.push({
      node: switchNode,
      edgeLabel: portEdgeLabel,
      edgeRateLabel: portRateLabel,
      edgeTrafficBps: portTrafficBps,
      edgeTone: portEdgeTone(port, swStatus),
      edgeAnimated: port.connected && (port.speedMbps >= 1000 || portTrafficBps > 2048),
      children: swChildren,
    })
  }

  // 2. Wi-Fi Radio Branches (6 GHz, 5 GHz, 2.4 GHz, generic Wi-Fi)
  for (const band of ['6G', '5G', '2.4G', 'Wi-Fi'] as const) {
    const items = wifiBuckets.get(band) ?? []
    if (items.length === 0) continue

    const bandServers = items.filter(
      (d): d is Extract<PlacedDevice, { kind: 'server' }> => d.kind === 'server'
    )
    const bandCameras = items.filter(
      (d): d is Extract<PlacedDevice, { kind: 'camera' }> => d.kind === 'camera'
    )
    const bandClients = items
      .filter((d): d is Extract<PlacedDevice, { kind: 'client' }> => d.kind === 'client')
      .map((d) => d.client)

    const allLinked = items
      .map((d) => d.client)
      .filter((c): c is DhcpClient => Boolean(c))
    const ssid = allLinked.find((c) => c.ssid)?.ssid || `Wi-Fi ${band}`
    const rssiVals = allLinked.map((c) => c.rssi).filter((r): r is number => typeof r === 'number')
    const avgRssi =
      rssiVals.length > 0
        ? Math.round(rssiVals.reduce((acc, r) => acc + r, 0) / rssiVals.length)
        : undefined

    const activeInBand =
      bandServers.filter((d) => d.server.status !== 'offline').length +
      bandCameras.filter((d) => d.camera.status === 'online').length +
      bandClients.filter((c) => c.active).length

    const bandDisplay = band === 'Wi-Fi' ? 'Wi-Fi' : `${band.replace('G', ' GHz')}`
    const bandChildren: TreeItem[] = [
      ...bandServers.map((d) => makeServerItem(d.server, d.client, undefined, 'wifi')),
      ...bandCameras.map((d) => makeCameraItem(d.camera, d.client, undefined, 'wifi')),
      ...makeClusterOrClients(`cluster-wifi-${band}`, `${bandDisplay} Clients`, bandClients, 'wifi'),
    ]
    if (bandChildren.length === 0) continue

    const bandNode: TopologyNodeData = {
      id: `wifi-${band}`,
      kind: 'wifi-band',
      title: `Wi-Fi ${bandDisplay}`,
      subtitle: ssid,
      badge: `${activeInBand}/${items.length}`,
      meta: avgRssi !== undefined ? `Avg ${avgRssi} dBm` : `${bandDisplay} Radio`,
      status: activeInBand > 0 ? 'online' : 'idle',
      untrusted: allLinked.some((c) => c.trusted === false),
      band,
      ssid,
      avgRssi,
    }
    bandNode.matchedSearch = matchesSearchQuery(bandNode, q)

    const bandRxBps = allLinked.reduce((sum, c) => sum + Math.max(0, (c.rxKbps ?? 0) * 125), 0)
    const bandTxBps = allLinked.reduce((sum, c) => sum + Math.max(0, (c.txKbps ?? 0) * 125), 0)
    const bandTrafficBps = bandRxBps + bandTxBps

    gatewayChildren.push({
      node: bandNode,
      edgeLabel: `Wi-Fi ${band}`,
      edgeRateLabel: activeInBand > 0 && bandTrafficBps > 0 ? formatEdgeRate(bandRxBps, bandTxBps) : undefined,
      edgeTrafficBps: bandTrafficBps,
      edgeTone: activeInBand > 0 ? 'wifi' : 'offline',
      edgeSlowAnimated: activeInBand > 0,
      children: bandChildren,
    })
  }

  // 3. Unmapped LAN devices (e.g., offline servers/cameras or non-FDB LAN clients)
  if (unmappedDevices.length > 0) {
    const uServers = unmappedDevices.filter(
      (d): d is Extract<PlacedDevice, { kind: 'server' }> => d.kind === 'server'
    )
    const uCameras = unmappedDevices.filter(
      (d): d is Extract<PlacedDevice, { kind: 'camera' }> => d.kind === 'camera'
    )
    const uClients = unmappedDevices
      .filter((d): d is Extract<PlacedDevice, { kind: 'client' }> => d.kind === 'client')
      .map((d) => d.client)

    for (const d of uServers) {
      gatewayChildren.push(makeServerItem(d.server, d.client, 'LAN Bridge', 'fast'))
    }
    for (const d of uCameras) {
      gatewayChildren.push(makeCameraItem(d.camera, d.client, 'LAN Bridge', 'fast'))
    }
    for (const item of makeClusterOrClients('cluster-lan-bridge', 'LAN Bridge Clients', uClients, 'fast')) {
      gatewayChildren.push({
        ...item,
        edgeLabel: item.edgeLabel || 'br-lan',
      })
    }
  }

  // =========================================================================
  // Upstream 1-to-1 Aligned Internet Sources -> Multi-WAN Uplinks -> Gateway
  // =========================================================================
  const uplinkPairs: {
    sourceNode: TopologyNodeData
    uplinkNode: TopologyNodeData
    srcEdgeTone: TopologyEdgeTone
    srcEdgeAnimated: boolean
    srcEdgeDashed: boolean
    gwEdgeLabel: string
    gwEdgeRateLabel?: string
    trafficBps: number
    gwEdgeTone: TopologyEdgeTone
    gwEdgeAnimated: boolean
    gwEdgeDashed: boolean
  }[] = []

  const cellular = snapshot.cellular?.present ? snapshot.cellular : undefined

  if (
    snapshot.mwan3?.present &&
    Array.isArray(snapshot.mwan3.interfaces) &&
    snapshot.mwan3.interfaces.length > 0
  ) {
    const allMwan = [...snapshot.mwan3.interfaces].sort(
      (a, b) => a.tier - b.tier || a.metric - b.metric || a.id.localeCompare(b.id)
    )
    const filteredMwan =
      filter === 'online'
        ? (() => {
            const onlineOnly = allMwan.filter((m) => (m.status || '').toLowerCase() === 'online')
            return onlineOnly.length > 0 ? onlineOnly : allMwan.slice(0, 1)
          })()
        : allMwan

    const primaryActiveId =
      filteredMwan.find((m) => Boolean(m.active) && (m.status || '').toLowerCase() === 'online')
        ?.id ?? filteredMwan[0]?.id

    for (const mwan of filteredMwan) {
      const norm = (mwan.status || 'unknown').toLowerCase()
      const isOnline = norm === 'online'
      const sharePct = getUplinkSharePct(mwan)
      const isActive = Boolean(mwan.active) && isOnline
      const isHotStandby =
        !isActive && isOnline && (mwan.role || '').toLowerCase() === 'hot-standby'
      const transport = classifyUplinkTransport(mwan.transport, mwan.device, mwan.protocol, mwan.id)
      const attachedCellular = transport === 'lte' ? cellular : undefined
      const wanLabel = formatWanLabel(mwan)
      const isPrimaryFallback = mwan.id === primaryActiveId && isActive

      const matchingWanPort =
        transport === 'wired'
          ? wanPorts.find(
              (p) =>
                mwan.name.toUpperCase().includes(p.label.toUpperCase()) ||
                mwan.transport.toUpperCase().includes(p.label.toUpperCase()) ||
                (mwan.id === 'wan' && p.id === 1) ||
                ((mwan.id === 'wanb' || mwan.id === 'wan2') && p.id === 2)
            )
          : undefined

      const tierLabel = getUplinkTierLabel(mwan, allMwan)
      const metricLabel = `M${mwan.metric} · W${mwan.weight}`

      const uplinkState: TopologyNodeData['uplinkState'] = isActive
        ? 'active'
        : isHotStandby
          ? 'hot-standby'
          : isOnline
            ? 'online'
            : norm === 'connecting' || norm === 'disconnecting'
              ? 'degraded'
              : norm === 'disabled'
                ? 'disabled'
                : 'offline'

      const status: TopologyNodeStatus = isOnline
        ? 'online'
        : norm === 'connecting' || norm === 'disconnecting'
          ? 'degraded'
          : 'offline'

      // Per-WAN Internet Source Resolution (per-member telemetry -> intelligent fallback)
      const resolvedIsp =
        mwan.isp?.trim() ||
        (attachedCellular?.operatorName?.trim() || '') ||
        (isPrimaryFallback ? snapshot.isp.provider?.trim() || '' : '') ||
        (transport === 'wifi'
          ? 'Wi-Fi Uplink'
          : transport === 'lte'
            ? 'Cellular Carrier'
            : isOnline
              ? `${wanLabel} ISP`
              : `${wanLabel} Offline`)

      const resolvedPublicIp =
        mwan.publicIp?.trim() ||
        (isPrimaryFallback ? snapshot.isp.publicIp?.trim() || '' : '') ||
        (attachedCellular?.ipv4?.trim() || '') ||
        (isOnline ? mwan.ipv4 || 'Probing ISP...' : norm === 'disabled' ? 'Disabled' : 'Offline')

      const resolvedAsn =
        mwan.asn?.trim() || (isPrimaryFallback ? snapshot.isp.asn?.trim() || undefined : undefined)

      const resolvedLatency =
        typeof mwan.latencyMs === 'number' && Number.isFinite(mwan.latencyMs) && mwan.latencyMs > 0
          ? mwan.latencyMs
          : isPrimaryFallback
            ? snapshot.ispHealth?.avgLatencyMs ?? (snapshot.isp.latencyMs > 0 ? snapshot.isp.latencyMs : null)
            : null

      const resolvedJitter =
        typeof mwan.jitterMs === 'number' && Number.isFinite(mwan.jitterMs)
          ? mwan.jitterMs
          : isPrimaryFallback
            ? snapshot.ispHealth?.avgJitterMs ?? null
            : null

      const resolvedLoss =
        typeof mwan.lossPct === 'number' && Number.isFinite(mwan.lossPct)
          ? mwan.lossPct
          : isPrimaryFallback
            ? snapshot.ispHealth?.packetLossPercent ?? null
            : null

      const sourceStateLabel = isActive
        ? resolvedLatency !== null
          ? `${Math.round(resolvedLatency)} ms`
          : 'Online'
        : isHotStandby
          ? 'Hot-Standby'
          : isOnline
            ? 'Online'
            : norm === 'disabled'
              ? 'Disabled'
              : 'Offline'

      const sourceMetricsLine =
        resolvedLoss !== null || resolvedJitter !== null
          ? `Loss ${resolvedLoss ?? 0}% · Jitter ${resolvedJitter !== null ? resolvedJitter.toFixed(1) : '0.0'}ms`
          : attachedCellular
            ? `${attachedCellular.accessTech || 'LTE'} · ${attachedCellular.signalQuality}%${attachedCellular.rsrp !== null ? ` · ${attachedCellular.rsrp} dBm` : ''}`
            : isOnline
              ? `${wanLabel} upstream link`
              : norm === 'disabled'
                ? 'Uplink paused in mwan3'
                : 'No upstream carrier'

      const sourceNode: TopologyNodeData = {
        id: `internet-source-${mwan.id}`,
        kind: 'internet',
        title: resolvedIsp,
        subtitle: resolvedPublicIp,
        badge: sourceStateLabel,
        secondaryBadge: resolvedAsn || (isActive ? snapshot.mwan3.activePolicy : wanLabel),
        meta: sourceMetricsLine,
        status,
        uplink: mwan,
        cellular: attachedCellular,
        internetSource: {
          wanId: mwan.id,
          wanLabel,
          isp: resolvedIsp,
          publicIp: resolvedPublicIp,
          asn: resolvedAsn,
          latencyMs: resolvedLatency,
          jitterMs: resolvedJitter,
          lossPct: resolvedLoss,
          policy: snapshot.mwan3.activePolicy,
          isPrimaryActive: isPrimaryFallback,
          stateLabel: sourceStateLabel,
          sourceState: uplinkState,
          cellular: attachedCellular,
        },
      }
      sourceNode.matchedSearch = matchesSearchQuery(sourceNode, q)

      // WAN Uplink Card (Row 4 cleanly separates status pill & device/rate — zero overlap!)
      const badge = isActive
        ? sharePct > 0
          ? `Active · ${sharePct}%`
          : 'Active'
        : isHotStandby
          ? 'Hot-Standby'
          : isOnline
            ? 'Online'
            : norm === 'disabled'
              ? 'Disabled'
              : norm === 'offline'
                ? 'Offline'
                : mwan.status || 'Unknown'

      let secondaryBadge: string | undefined
      if (attachedCellular) {
        const sig = Number.isFinite(attachedCellular.signalQuality)
          ? `${attachedCellular.signalQuality}%`
          : undefined
        const rsrp =
          attachedCellular.rsrp !== null && Number.isFinite(attachedCellular.rsrp)
            ? `${attachedCellular.rsrp} dBm`
            : undefined
        secondaryBadge = [sig, rsrp].filter(Boolean).join(' · ') || attachedCellular.accessTech || 'LTE'
      } else if (matchingWanPort?.connected) {
        secondaryBadge = `${matchingWanPort.label} · ${formatLinkSpeedShort(matchingWanPort.speedMbps)}`
      } else if (mwan.transport) {
        secondaryBadge = mwan.transport
      }

      const compactRate =
        isOnline && (mwan.rxMbps > 0 || mwan.txMbps > 0)
          ? `${mwan.device || wanLabel} · ↓${formatCompactRate(mwan.rxMbps)} ↑${formatCompactRate(mwan.txMbps)}`
          : attachedCellular?.model || mwan.device || mwan.protocol || '—'

      const uplinkNode: TopologyNodeData = {
        id: `uplink-${mwan.id}`,
        kind: 'wan-uplink',
        title: wanLabel,
        subtitle: mwan.ipv4 || (attachedCellular?.operatorName || mwan.protocol || 'No IPv4'),
        badge,
        secondaryBadge,
        meta: compactRate,
        status,
        uplink: mwan,
        cellular: attachedCellular,
        port: matchingWanPort,
        uplinkState,
        uplinkTierLabel: tierLabel,
        uplinkMetricLabel: metricLabel,
        uplinkTransport: transport,
      }
      uplinkNode.matchedSearch = matchesSearchQuery(uplinkNode, q)

      const edgeTone: TopologyEdgeTone = isActive
        ? 'active'
        : isOnline
          ? 'standby'
          : status === 'degraded'
            ? 'fast'
            : 'offline'

      const isDashedStandby = isHotStandby || (!isActive && isOnline)

      const gwEdgeLabel = isActive
        ? sharePct > 0
          ? `T${mwan.tier} · ${sharePct}%`
          : `T${mwan.tier} · Active`
        : isHotStandby
          ? `T${mwan.tier} · Standby`
          : isOnline
            ? `T${mwan.tier} · Online`
            : `T${mwan.tier} · ${norm === 'disabled' ? 'Paused' : 'Down'}`

      const portBps = getPortBps(matchingWanPort)
      const wanRxBps = portBps.hasData ? portBps.rxBps : Math.max(0, Number(mwan.rxMbps || 0) * 125_000)
      const wanTxBps = portBps.hasData ? portBps.txBps : Math.max(0, Number(mwan.txMbps || 0) * 125_000)
      const wanTrafficBps = wanRxBps + wanTxBps
      const gwEdgeRateLabel = isOnline ? formatEdgeRate(wanRxBps, wanTxBps) : undefined

      uplinkPairs.push({
        sourceNode,
        uplinkNode,
        srcEdgeTone: edgeTone,
        srcEdgeAnimated: isActive,
        srcEdgeDashed: isDashedStandby || edgeTone === 'offline',
        gwEdgeLabel,
        gwEdgeRateLabel,
        trafficBps: wanTrafficBps,
        gwEdgeTone: edgeTone,
        gwEdgeAnimated: isActive,
        gwEdgeDashed: isDashedStandby || edgeTone === 'offline',
      })
    }
  } else {
    // Non-mwan3 generic OpenWrt fallback: 1-to-1 Source -> WAN interface(s)
    const wanIfaces = netInterfaces.filter(
      (i) => i.id.toLowerCase().startsWith('wan') || i.id.toLowerCase() === 'wwan'
    )
    const activeWan = pickActiveWan(netInterfaces)
    const chosenWans = wanIfaces.length > 0 ? wanIfaces : activeWan ? [activeWan] : []

    for (let idx = 0; idx < chosenWans.length; idx++) {
      const iface = chosenWans[idx]
      const isUp = iface.status === 'up'
      const transport = classifyUplinkTransport(iface.name, iface.device, iface.protocol, iface.id)
      const attachedCellular = transport === 'lte' ? cellular : undefined
      const wanLabel = formatWanLabel(iface)
      const matchingWanPort = idx === 0 ? wanPorts[0] : wanPorts[idx]
      const isPrimary = idx === 0

      const sourceIsp =
        (isPrimary && snapshot.isp.provider) ||
        attachedCellular?.operatorName ||
        (isUp ? `${wanLabel} ISP` : `${wanLabel} Offline`)
      const sourceIp =
        (isPrimary && snapshot.isp.publicIp) || iface.ipv4 || (isUp ? 'WAN Uplink' : 'Offline')
      const sourceLat = isPrimary
        ? snapshot.ispHealth?.avgLatencyMs ?? (snapshot.isp.latencyMs > 0 ? snapshot.isp.latencyMs : null)
        : null

      const sourceNode: TopologyNodeData = {
        id: `internet-source-${iface.id}`,
        kind: 'internet',
        title: sourceIsp,
        subtitle: sourceIp,
        badge: !isUp ? 'Offline' : sourceLat !== null ? `${Math.round(sourceLat)} ms` : 'Online',
        secondaryBadge: isPrimary ? snapshot.isp.asn || wanLabel : wanLabel,
        meta:
          isPrimary && snapshot.ispHealth
            ? `Loss ${snapshot.ispHealth.packetLossPercent}% · Jitter ${snapshot.ispHealth.avgJitterMs}ms`
            : isUp
              ? `${wanLabel} upstream`
              : 'Disconnected',
        status: isUp ? 'online' : 'offline',
        cellular: attachedCellular,
        internetSource: {
          wanId: iface.id,
          wanLabel,
          isp: sourceIsp,
          publicIp: sourceIp,
          asn: isPrimary ? snapshot.isp.asn : undefined,
          latencyMs: sourceLat,
          jitterMs: isPrimary ? snapshot.ispHealth?.avgJitterMs ?? null : null,
          lossPct: isPrimary ? snapshot.ispHealth?.packetLossPercent ?? null : null,
          isPrimaryActive: isPrimary,
          stateLabel: isUp ? 'Online' : 'Offline',
          sourceState: isUp ? 'active' : 'offline',
          cellular: attachedCellular,
        },
      }
      sourceNode.matchedSearch = matchesSearchQuery(sourceNode, q)

      const uplinkNode: TopologyNodeData = {
        id: `uplink-${iface.id}`,
        kind: 'wan-uplink',
        title: wanLabel,
        subtitle: iface.ipv4 || iface.protocol || 'WAN',
        badge: isUp ? 'Active' : 'Down',
        secondaryBadge: attachedCellular
          ? `${attachedCellular.signalQuality}%${attachedCellular.rsrp !== null ? ` · ${attachedCellular.rsrp} dBm` : ''}`
          : matchingWanPort?.connected
            ? `${matchingWanPort.label} · ${formatLinkSpeedShort(matchingWanPort.speedMbps)}`
            : iface.device,
        meta: isUp
          ? `${iface.device || wanLabel} · ↓${formatCompactRate(iface.rxMbps)} ↑${formatCompactRate(iface.txMbps)}`
          : iface.device || 'Disconnected',
        status: isUp ? 'online' : 'offline',
        wanInterface: iface,
        cellular: attachedCellular,
        port: matchingWanPort,
        uplinkState: isUp ? 'active' : 'offline',
        uplinkTierLabel: idx === 0 ? 'Primary WAN' : 'Secondary WAN',
        uplinkTransport: transport,
      }
      uplinkNode.matchedSearch = matchesSearchQuery(uplinkNode, q)

      const portBps = getPortBps(matchingWanPort)
      const wanRxBps = portBps.hasData ? portBps.rxBps : Math.max(0, Number(iface.rxMbps || 0) * 125_000)
      const wanTxBps = portBps.hasData ? portBps.txBps : Math.max(0, Number(iface.txMbps || 0) * 125_000)
      const wanTrafficBps = wanRxBps + wanTxBps

      uplinkPairs.push({
        sourceNode,
        uplinkNode,
        srcEdgeTone: isUp ? 'active' : 'offline',
        srcEdgeAnimated: isUp,
        srcEdgeDashed: !isUp,
        gwEdgeLabel: isUp
          ? `${wanLabel} · ${formatLinkSpeedShort(matchingWanPort?.speedMbps || 1000)}`
          : `${wanLabel} · Down`,
        gwEdgeRateLabel: isUp ? formatEdgeRate(wanRxBps, wanTxBps) : undefined,
        trafficBps: wanTrafficBps,
        gwEdgeTone: isUp ? 'active' : 'offline',
        gwEdgeAnimated: isUp,
        gwEdgeDashed: !isUp,
      })
    }
  }

  // =========================================================================
  // Gateway Router Hub Node (100% Dynamic Model, CPU, FTLC Engine, GPS/NTP)
  // =========================================================================
  const memPct = Math.round((snapshot.memory.usedMb / Math.max(snapshot.memory.totalMb, 1)) * 100)
  const cpuShort = shortenCpuModel(snapshot.system.cpuModel)
  const cpuTopology = `${snapshot.system.cpuCores}C/${snapshot.system.cpuThreads || snapshot.system.cpuCores}T`
  const cpuSummary = cpuShort
    ? `${cpuShort} · ${cpuTopology}`
    : `${snapshot.system.cpuArch || 'OpenWrt'} · ${cpuTopology}`
  const ntpBadge = snapshot.ntp?.present
    ? snapshot.ntp.isStratum1
      ? 'GNSS S1'
      : `NTP S${snapshot.ntp.stratum}`
    : snapshot.gps?.present
      ? snapshot.gps.fix
        ? 'GPS Lock'
        : 'GNSS Ready'
      : undefined

  const gatewayNode: TopologyNodeData = {
    id: 'gateway-router',
    kind: 'gateway',
    title: snapshot.system.model || snapshot.system.hostname || 'OpenWrt Gateway',
    subtitle: `${snapshot.system.hostname || 'OpenWrt'} · ${snapshot.system.routerIp}`,
    badge: snapshot.system.telemetryEngine || 'OpenWrt',
    secondaryBadge: ntpBadge,
    meta: `CPU ${Math.round(snapshot.system.cpuUsagePercent)}% · RAM ${memPct}% · ${Math.round(snapshot.system.temperatureC)}°C`,
    status: snapshot.system.temperatureC >= 80 ? 'degraded' : 'online',
    gatewayGps: snapshot.gps,
    gatewayNtp: snapshot.ntp,
    gatewayEngine: snapshot.system.telemetryEngine,
    gatewayCpuSummary: cpuSummary,
  }
  gatewayNode.matchedSearch = matchesSearchQuery(gatewayNode, q)

  // =========================================================================
  // Deterministic 3-Zone Paired Sources -> Uplinks -> Gateway -> Downstream Tree
  // =========================================================================
  const LEVEL_GAP = orientation === 'LR' ? 138 : 102
  const SOURCE_GAP = orientation === 'LR' ? 68 : 62
  const SIBLING_GAP = orientation === 'LR' ? 18 : 22
  const UPLINK_GAP = orientation === 'LR' ? 20 : 24
  const PADDING = 48

  const subtreeSpan = new Map<string, number>()

  function measureDownstream(item: TreeItem): number {
    const sz = getNodeSize(item.node.kind)
    const ownSpan = orientation === 'LR' ? sz.height : sz.width
    if (item.children.length === 0) {
      subtreeSpan.set(item.node.id, ownSpan)
      return ownSpan
    }
    let childrenTotal = 0
    for (let i = 0; i < item.children.length; i++) {
      childrenTotal += measureDownstream(item.children[i])
      if (i > 0) childrenTotal += SIBLING_GAP
    }
    const span = Math.max(ownSpan, childrenTotal)
    subtreeSpan.set(item.node.id, span)
    return span
  }

  let downstreamChildrenSpan = 0
  for (let i = 0; i < gatewayChildren.length; i++) {
    downstreamChildrenSpan += measureDownstream(gatewayChildren[i])
    if (i > 0) downstreamChildrenSpan += SIBLING_GAP
  }

  const ispSize = getNodeSize('internet')
  const uplinkSize = getNodeSize('wan-uplink')
  const gwSize = getNodeSize('gateway')

  const pairItemCross = Math.max(
    orientation === 'LR' ? ispSize.height : ispSize.width,
    orientation === 'LR' ? uplinkSize.height : uplinkSize.width
  )
  const upstreamSpan =
    uplinkPairs.length > 0
      ? uplinkPairs.length * pairItemCross + (uplinkPairs.length - 1) * UPLINK_GAP
      : pairItemCross

  const gwOwnSpan = orientation === 'LR' ? gwSize.height : gwSize.width
  const totalCrossSpan = Math.max(upstreamSpan, gwOwnSpan, downstreamChildrenSpan)

  const hasUplinks = uplinkPairs.length > 0
  const gwDepth = hasUplinks ? 2 : 0
  const maxDimByDepth = new Map<number, number>()
  if (hasUplinks) {
    maxDimByDepth.set(0, orientation === 'LR' ? ispSize.width : ispSize.height)
    maxDimByDepth.set(1, orientation === 'LR' ? uplinkSize.width : uplinkSize.height)
  }
  maxDimByDepth.set(gwDepth, orientation === 'LR' ? gwSize.width : gwSize.height)

  function collectDownstreamDepthDims(item: TreeItem, depth: number) {
    const sz = getNodeSize(item.node.kind)
    const primary = orientation === 'LR' ? sz.width : sz.height
    maxDimByDepth.set(depth, Math.max(maxDimByDepth.get(depth) ?? 0, primary))
    for (const ch of item.children) collectDownstreamDepthDims(ch, depth + 1)
  }
  for (const ch of gatewayChildren) {
    collectDownstreamDepthDims(ch, gwDepth + 1)
  }

  const depthOffsets = new Map<number, number>()
  let cursor = PADDING
  const maxDepth = Math.max(...Array.from(maxDimByDepth.keys()), gwDepth)
  for (let d = 0; d <= maxDepth; d++) {
    depthOffsets.set(d, cursor)
    const gap = d === 0 && hasUplinks ? SOURCE_GAP : LEVEL_GAP
    cursor += (maxDimByDepth.get(d) ?? 190) + gap
  }
  const lastGap = maxDepth === 0 && hasUplinks ? SOURCE_GAP : LEVEL_GAP
  const totalPrimary = cursor - lastGap + PADDING

  const positionedNodes: PositionedTopologyNode[] = []
  const nodeById = new Map<string, PositionedTopologyNode>()
  const rawEdges: {
    sourceId: string
    targetId: string
    label?: string
    rateLabel?: string
    trafficBps?: number
    tone: TopologyEdgeTone
    animated?: boolean
    slowAnimated?: boolean
    dashed?: boolean
  }[] = []

  const placeSingle = (
    node: TopologyNodeData,
    depth: number,
    crossCenter: number
  ): PositionedTopologyNode => {
    const sz = getNodeSize(node.kind)
    const colStart = depthOffsets.get(depth) ?? PADDING
    const colPrimary = maxDimByDepth.get(depth) ?? (orientation === 'LR' ? sz.width : sz.height)

    const x =
      orientation === 'LR'
        ? colStart + (colPrimary - sz.width) / 2
        : PADDING + crossCenter - sz.width / 2
    const y =
      orientation === 'LR'
        ? PADDING + crossCenter - sz.height / 2
        : colStart + (colPrimary - sz.height) / 2

    const positioned: PositionedTopologyNode = {
      ...node,
      x,
      y,
      width: sz.width,
      height: sz.height,
      depth,
    }
    positionedNodes.push(positioned)
    nodeById.set(positioned.id, positioned)
    return positioned
  }

  const midCross = totalCrossSpan / 2

  // Depth 0 (Internet Sources) + Depth 1 (Multi-WAN Uplinks), aligned 1-to-1!
  if (hasUplinks) {
    let pairCursor = midCross - upstreamSpan / 2
    for (const pair of uplinkPairs) {
      const center = pairCursor + pairItemCross / 2
      placeSingle(pair.sourceNode, 0, center)
      placeSingle(pair.uplinkNode, 1, center)
      rawEdges.push({
        sourceId: pair.sourceNode.id,
        targetId: pair.uplinkNode.id,
        trafficBps: pair.trafficBps,
        tone: pair.srcEdgeTone,
        animated: pair.srcEdgeAnimated,
        dashed: pair.srcEdgeDashed,
      })
      rawEdges.push({
        sourceId: pair.uplinkNode.id,
        targetId: gatewayNode.id,
        label: pair.gwEdgeLabel,
        rateLabel: pair.gwEdgeRateLabel,
        trafficBps: pair.trafficBps,
        tone: pair.gwEdgeTone,
        animated: pair.gwEdgeAnimated,
        dashed: pair.gwEdgeDashed,
      })
      pairCursor += pairItemCross + UPLINK_GAP
    }
  }

  // Depth 2: Router Gateway Hub
  placeSingle(gatewayNode, gwDepth, midCross)

  // Depth 3+: Downstream recursive tree
  function placeDownstreamTree(item: TreeItem, depth: number, spanStart: number) {
    const sz = getNodeSize(item.node.kind)
    const span = subtreeSpan.get(item.node.id) ?? (orientation === 'LR' ? sz.height : sz.width)
    placeSingle(item.node, depth, spanStart + span / 2)

    if (item.children.length > 0) {
      let childrenTotal = 0
      for (let i = 0; i < item.children.length; i++) {
        childrenTotal += subtreeSpan.get(item.children[i].node.id) ?? 0
        if (i > 0) childrenTotal += SIBLING_GAP
      }
      let childOffset = spanStart + (span - childrenTotal) / 2
      for (const ch of item.children) {
        const chSpan = subtreeSpan.get(ch.node.id) ?? 0
        rawEdges.push({
          sourceId: item.node.id,
          targetId: ch.node.id,
          label: ch.edgeLabel,
          rateLabel: ch.edgeRateLabel,
          trafficBps: ch.edgeTrafficBps,
          tone: ch.edgeTone ?? 'gigabit',
          animated: ch.edgeAnimated,
          slowAnimated: ch.edgeSlowAnimated,
          dashed: ch.edgeDashed,
        })
        placeDownstreamTree(ch, depth + 1, childOffset)
        childOffset += chSpan + SIBLING_GAP
      }
    }
  }

  let downOffset = midCross - downstreamChildrenSpan / 2
  for (const ch of gatewayChildren) {
    const chSpan = subtreeSpan.get(ch.node.id) ?? 0
    rawEdges.push({
      sourceId: gatewayNode.id,
      targetId: ch.node.id,
      label: ch.edgeLabel,
      rateLabel: ch.edgeRateLabel,
      trafficBps: ch.edgeTrafficBps,
      tone: ch.edgeTone ?? 'gigabit',
      animated: ch.edgeAnimated,
      slowAnimated: ch.edgeSlowAnimated,
      dashed: ch.edgeDashed,
    })
    placeDownstreamTree(ch, gwDepth + 1, downOffset)
    downOffset += chSpan + SIBLING_GAP
  }

  // Convert raw edges to Bézier paths
  const edges: TopologyEdge[] = []
  for (const raw of rawEdges) {
    const src = nodeById.get(raw.sourceId)
    const dst = nodeById.get(raw.targetId)
    if (!src || !dst) continue
    const geom = buildBezierEdge(src, dst, orientation)
    edges.push({
      id: `${raw.sourceId}__${raw.targetId}`,
      sourceId: raw.sourceId,
      targetId: raw.targetId,
      label: raw.label,
      rateLabel: raw.rateLabel,
      trafficBps: raw.trafficBps,
      tone: raw.tone,
      animated: raw.animated,
      slowAnimated: raw.slowAnimated,
      dashed: raw.dashed,
      path: geom.path,
      labelX: geom.labelX,
      labelY: geom.labelY,
    })
  }

  const width = orientation === 'LR' ? totalPrimary : totalCrossSpan + PADDING * 2
  const height = orientation === 'LR' ? totalCrossSpan + PADDING * 2 : totalPrimary

  const summary: TopologySummary = {
    onlineUplinks: snapshot.mwan3?.present
      ? snapshot.mwan3.onlineCount
      : uplinkPairs.filter((u) => u.uplinkNode.status === 'online').length,
    totalUplinks: snapshot.mwan3?.present ? snapshot.mwan3.totalCount : uplinkPairs.length,
    connectedPorts: lanPorts.filter((p) => p.connected).length,
    totalLanPorts: lanPorts.length,
    inferredSwitches,
    onlineServers: servers.filter((s) => s.status !== 'offline').length,
    totalServers: servers.length,
    onlineCameras: cameras.filter((c) => c.status === 'online').length,
    totalCameras: cameras.length,
    activeClients: clients.filter((c) => Boolean(c.active || c.online)).length,
    totalClients: clients.length,
    untrustedClients: clients.filter((c) => c.trusted === false).length,
  }

  return {
    nodes: positionedNodes,
    edges,
    width: Math.max(width, 480),
    height: Math.max(height, 360),
    summary,
    clusterIds,
  }
}
