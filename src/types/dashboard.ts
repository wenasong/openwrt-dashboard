export type NavSection =
  | 'overview'
  | 'servers'
  | 'cameras'
  | 'network'
  | 'topology'
  | 'system'
  | 'notifications'
  | 'settings'
export type ThemeMode = 'light' | 'dark' | 'auto'

export interface IspInfo {
  publicIp: string
  provider: string
  region: string
  country: string
  asn?: string
  latencyMs: number
}

export interface IspTargetProbe {
  id: string
  label: string
  host: string
  avgMs: number
  minMs: number
  maxMs: number
  jitterMs: number
  lossPercent: number
  status: 'healthy' | 'degraded' | 'down'
}

export interface IspHistoryPoint {
  time: string
  avgMs: number
  lossPercent: number
}

export interface WanEventEntry {
  time: string
  event: 'up' | 'down' | 'ip_changed'
  detail: string
}

export type SpeedtestPhase = 'idle' | 'ping' | 'download' | 'upload' | 'done' | 'cancelled' | 'error'

export interface SpeedtestHistoryItem {
  testedAt: string
  downloadMbps: number
  uploadMbps: number
  pingMs: number
  jitterMs: number
  server: string
  protocol?: 'https' | 'http'
  streams?: number
}

export interface SpeedtestStatus {
  status: 'idle' | 'running' | 'done' | 'cancelled' | 'error'
  phase: SpeedtestPhase
  startedAt?: number
  elapsedSec: number
  downloadMbps: number
  uploadMbps: number
  pingMs: number
  jitterMs: number
  server: string
  protocol?: 'https' | 'http'
  streams?: number
  testedAt: string
  error?: string
  history: SpeedtestHistoryItem[]
}

export interface IspHealthInfo {
  overallStatus: 'healthy' | 'degraded' | 'down'
  avgLatencyMs: number
  avgJitterMs: number
  packetLossPercent: number
  checkedAt: string
  targets: IspTargetProbe[]
  history: IspHistoryPoint[]
  wanEvents: WanEventEntry[]
}

export interface ThermalZone {
  id: string
  label: string
  tempC: number
}

export interface RouterSystemInfo {
  hostname: string
  model: string
  targetPlatform: string
  firmwareVersion: string
  kernelVersion: string
  cpuArch?: string
  cpuModel?: string
  cpuPhysicalCores?: number
  cpuThreads?: number
  cpuFreqMhz?: number
  cpuFeatures?: string[]
  telemetryEngine?: string
  timezone?: string
  localTime: string
  uptimeSeconds: number
  temperatureC: number
  thermalZones?: ThermalZone[]
  cpuUsagePercent: number
  cpuCores: number
  loadAverage: [number, number, number]
  routerIp: string
}

export interface MemoryInfo {
  totalMb: number
  usedMb: number
  freeMb: number
  bufferedMb: number
  cachedMb: number
  availableMb: number
}

export interface StorageMount {
  mount: string
  device: string
  filesystem: string
  totalGb: number
  usedGb: number
  percent: number
}

export interface NetworkInterface {
  id: string
  name: string
  device: string
  protocol: string
  status: 'up' | 'down'
  ipv4: string
  gateway?: string
  rxMbps: number
  txMbps: number
  rxTotalGb: number
  txTotalGb: number
  rxPackets?: number
  txPackets?: number
  uptimeSeconds: number
  mac?: string
  bridgeMembers?: string[]
}

export interface SwitchPortInfo {
  id: number
  label: string
  role: 'WAN' | 'LAN' | string
  connected: boolean
  enabled?: boolean
  speedMbps: number
  duplex?: 'full' | 'half'
  rxBps?: number
  txBps?: number
  rxMbps?: number
  txMbps?: number
}

export interface StaticDhcpLease {
  sectionId: string
  mac: string
  ip: string
  name?: string
}

export type DhcpAclMode = 'disabled' | 'blacklist' | 'whitelist'

export interface DhcpBlacklistEntry {
  sectionId?: string
  mac: string
  name?: string
  note?: string
  addedAt?: string
  enforced?: boolean
}

export interface DhcpAccessControl {
  mode: DhcpAclMode
  dynamicDhcp: boolean
  lanDhcpSection: string
  whitelistCount: number
  blacklistCount: number
  blacklist: DhcpBlacklistEntry[]
  adminIp?: string | null
  adminMac?: string | null
}

export type DeviceIconKind =
  | 'laptop'
  | 'smartphone'
  | 'tablet'
  | 'server'
  | 'camera'
  | 'tv'
  | 'router'
  | 'ap'
  | 'switch'
  | 'nas'
  | 'printer'
  | 'gaming'
  | 'iot'

export type ClientBlockMode = 'wan' | 'full'

export interface ClientControlStatus {
  shaperEngine: 'tc-htb' | 'nftables' | 'iptables-hashlimit' | 'none' | string
  wanDevice?: string
  fastPathMode?: string
  appliedRules?: number
  blockedCount: number
  limitedCount: number
  appliedAt?: string
}

export interface DhcpClient {
  hostname: string
  alias?: string
  icon?: DeviceIconKind
  notes?: string
  ip: string
  mac: string
  interface: string
  leaseExpires: string
  expires?: string
  isStatic?: boolean
  leaseType?: 'dhcp' | 'static'
  online?: boolean
  active: boolean
  trusted?: boolean
  blocked?: boolean
  blockMode?: ClientBlockMode
  limitDownKbps?: number
  limitUpKbps?: number
  staticLease?: boolean
  staticLeaseIp?: string
  staticLeaseName?: string
  dhcpBlacklisted?: boolean
  isCurrentAdmin?: boolean
  connectionType?: 'wifi' | 'lan'
  band?: string
  ssid?: string
  rssi?: number
  port?: number
  portLabel?: string
  linkSpeedMbps?: number
  uptimeSeconds?: number
  inactiveSeconds?: number
  rxKbps?: number
  txKbps?: number
  discoveryProto?: 'LLDP' | 'CDP' | 'MNDP' | 'mDNS' | 'NBNS' | 'HTTP' | 'DHCP' | 'OUI' | string
  deviceModel?: string
  vendor?: string
  remotePort?: string
}

export interface L2Neighbor {
  mac: string
  ip?: string
  name?: string
  proto: 'LLDP' | 'CDP' | 'MNDP' | 'mDNS' | 'NBNS' | 'HTTP' | 'OUI' | string
  model?: string
  systemDesc?: string
  remotePort?: string
  localIf?: string
  port?: number
  portLabel?: string
  vendor?: string
  lastSeen?: number | string
}

export interface ProcessItem {
  pid: number
  user: string
  command: string
  cpuPercent: number
  memMb: number
  state: string
}

export interface SystemLogEntry {
  id: string
  timestamp: string
  level: 'info' | 'warn' | 'err'
  daemon: string
  message: string
}

export interface TelemetryPoint {
  time: string
  cpu: number
  temp: number
  rxMbps: number
  txMbps: number
  memPercent: number
}

export interface ServerServiceLink {
  name: string
  port: number
  protocol?: 'http' | 'https'
  path?: string
}

export type ServerProbeMode = 'agent' | 'ssh' | 'ping'

export interface ArmMiniServer {
  id: string
  name: string
  hostname: string
  ip: string
  model: string
  arch: string
  os: string
  kernel: string
  role: string
  status: 'online' | 'degraded' | 'offline'
  probeMode: ServerProbeMode
  agentPort: number
  sshUser: string
  sshPort: number
  latencyMs: number
  uptimeSeconds: number
  cpuPercent: number
  cpuCores: number
  memUsedMb: number
  memTotalMb: number
  diskUsedGb: number
  diskTotalGb: number
  tempC: number
  load1m: number
  containersRunning: number
  containersTotal: number
  services: ServerServiceLink[]
  tags: string[]
  lastSeen: string
  notes?: string
}

export type CameraProtocol = 'rtsp' | 'onvif' | 'http'
export type CameraStatus = 'online' | 'offline'

export interface IpCamera {
  id: string
  name: string
  location: string
  ip: string
  brand: string
  model: string
  rtspPort: number
  rtspPath: string
  httpPort: number
  snapshotUrl?: string
  webUrl?: string
  username?: string
  resolution?: string
  protocol: CameraProtocol
  status: CameraStatus
  rtspOpen?: boolean
  latencyMs: number
  lastSeen: string
  tags: string[]
  notes?: string
}

export interface QuickAppLink {
  id: string
  name: string
  subtitle: string
  url: string
  icon: 'clash' | 'adguard' | 'yacd' | 'modem' | 'terminal' | 'files' | 'luci'
  accent: string
  status?: 'active' | 'idle'
}

export interface LuciPaths {
  routes: string
  syslog: string
  mounts: string
  modem?: string
  hasMounts?: boolean
  hasMwan3?: boolean
  hasWireless?: boolean
  hasTtyd?: boolean
  hasModemManager?: boolean
}

export interface CellularInfo {
  present: boolean
  modemIndex: string
  model: string
  manufacturer: string
  firmware: string
  imei: string
  state: string
  powerState: string
  accessTech: string
  band: string
  operatorName: string
  operatorCode: string
  simPresent: boolean
  simState: string
  simIccid: string
  simOperator: string
  signalQuality: number
  rssi: number | null
  rsrp: number | null
  rsrq: number | null
  sinr: number | null
  apn: string
  interfaceName: string
  interfaceUp: boolean
  ipv4: string
  rxMbps: number
  txMbps: number
  rxTotalGb: number
  txTotalGb: number
  mwanRole: string
  statusNote: string
  updatedAt: string
}

export interface Mwan3TrackTarget {
  ip: string
  status: 'up' | 'down' | 'skipped' | 'unknown' | string
  latencyMs: number
  packetLoss: number
}

export interface Mwan3InterfaceStatus {
  id: string
  name: string
  label: string
  transport: string
  device: string
  protocol: string
  family: string
  metric: number
  weight: number
  tier: number
  role?: 'primary' | 'hot-standby' | string
  status: 'online' | 'offline' | 'disabled' | 'connecting' | 'disconnecting' | 'unknown' | string
  tracking: string
  enabled: boolean
  running: boolean
  up: boolean
  active: boolean
  trafficPercent: number
  sharePct?: number
  publicIp?: string
  isp?: string
  asn?: string
  latencyMs?: number | null
  jitterMs?: number | null
  lossPct?: number | null
  ipv4: string
  gateway: string
  rxMbps: number
  txMbps: number
  uptimeSeconds: number
  onlineSeconds: number
  offlineSeconds: number
  score: number
  lost: number
  trackTargets: Mwan3TrackTarget[]
}

export interface Mwan3PolicyMember {
  interface: string
  percent: number
}

export interface Mwan3PolicyEntry {
  name: string
  members: Mwan3PolicyMember[]
}

export interface Mwan3Info {
  present: boolean
  activePolicy: string
  activeInterface: string
  onlineCount: number
  totalCount: number
  interfaces: Mwan3InterfaceStatus[]
  policies: Mwan3PolicyEntry[]
}

export interface GpsConstellations {
  gps: number
  glonass: number
  beidou: number
  galileo: number
}

export interface GpsInfo {
  present: boolean
  fix: boolean
  fixMode: 'no-fix' | '2d' | '3d' | string
  lat: number | null
  lon: number | null
  altitudeM: number | null
  speedKmh: number | null
  courseDeg: number | null
  hdop: number | null
  pdop: number | null
  satellitesUsed: number
  satellitesInView: number
  constellations?: GpsConstellations
  utcTime: string
  nmeaActive: boolean
  sentenceCount: number
  shmActive?: boolean
  shmUpdates?: number
  device: string
  source?: 'serial' | 'mmcli' | 'none' | string
  statusNote: string
  engine?: string
  updatedAt: string
}

export interface NtpSourceEntry {
  mode: string
  state: string
  name: string
  stratum: number
  poll: number
  reach: number
  lastRx: number | null
  offsetMs: number
}

export interface NtpInfo {
  present: boolean
  serverActive: boolean
  port: number
  stratum: number
  isStratum1: boolean
  gpsLocked: boolean
  refId: string
  refSource: string
  offsetMs: number
  rootDelayMs: number
  rootDispersionMs: number
  lastOffsetMs: number
  leapStatus: string
  sources: NtpSourceEntry[]
  engine?: string
  updatedAt: string
}

export interface DashboardSnapshot {
  source: 'live' | 'fallback'
  fetchedAt: string
  isp: IspInfo
  ispHealth?: IspHealthInfo
  cellular?: CellularInfo
  mwan3?: Mwan3Info
  gps?: GpsInfo
  ntp?: NtpInfo
  system: RouterSystemInfo
  memory: MemoryInfo
  storage: StorageMount[]
  interfaces: NetworkInterface[]
  switchPorts?: SwitchPortInfo[]
  neighbors?: L2Neighbor[]
  clients: DhcpClient[]
  staticLeases?: StaticDhcpLease[]
  dhcpAccessControl?: DhcpAccessControl
  clientControlStatus?: ClientControlStatus | null
  processes: ProcessItem[]
  logs: SystemLogEntry[]
  conntrack: {
    active: number
    max: number
  }
  luciPaths?: LuciPaths
  servers: ArmMiniServer[]
  cameras: IpCamera[]
}

export type AlertTemplateKey =
  | 'header'
  | 'footer'
  | 'router_temp_alert'
  | 'router_temp_recovery'
  | 'server_temp_alert'
  | 'server_temp_recovery'
  | 'server_offline'
  | 'server_online'
  | 'camera_offline'
  | 'camera_online'
  | 'wan_down'
  | 'wan_up'
  | 'wan_ip_changed'
  | 'isp_degraded'
  | 'isp_recovered'
  | 'unknown_device_joined'
  | 'unknown_device_left'

export interface AlertTemplateConfig {
  enabled: boolean
  body: string
}

export interface AlertConfig {
  enabled: boolean
  provider: 'telegram' | 'ntfy' | 'discord'
  parseMode?: 'html' | 'plain'
  checkIntervalMin?: number
  telegramBotToken: string
  telegramChatId: string
  telegramThreadId: string
  webhookUrl: string
  tempThresholdC: number
  routerTempThresholdC: number
  packetLossThreshold: number
  ispLatencyThresholdMs: number
  notifyOfflineServers: boolean
  notifyOfflineCameras: boolean
  notifyWanDown: boolean
  notifyNewDevice: boolean
  notifyIspDegraded: boolean
  templates?: Partial<Record<AlertTemplateKey, AlertTemplateConfig>>
}

export type WifiScheduleBand = '2.4G' | '5G' | 'guest'

export interface RouterSchedulesConfig {
  reboot: {
    enabled: boolean
    days: number[]
    time: string
  }
  led: {
    manualOff: boolean
    nightModeEnabled: boolean
    offTime: string
    onTime: string
  }
  wifi: {
    enabled: boolean
    bands: WifiScheduleBand[]
    days: number[]
    offTime: string
    onTime: string
  }
}

export interface RouterSchedulesResponse {
  schedules: RouterSchedulesConfig
  localTime: string
  ledOff: boolean
  ledCount: number
}

export type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'downloading'
  | 'verifying'
  | 'installing'
  | 'restarting'
  | 'done'
  | 'error'

export interface DashboardUpdateInfo {
  currentVersion: string
  latestVersion: string
  latestTag: string
  releaseName: string
  publishedAt: string
  releaseUrl: string
  releaseNotes?: string
  assetName?: string
  assetUrl?: string
  assetSize?: number
  updateAvailable: boolean
  checkedAt?: string
  source?: 'router' | 'github-direct'
  error?: string
}

export interface DashboardUpdateJobState {
  status: 'idle' | 'running' | 'done' | 'error'
  phase: UpdatePhase
  targetVersion?: string
  message?: string
  error?: string
  startedAt?: number
  elapsedSec?: number
  finishedAt?: string
}

export interface DashboardSettings {
  routerUrl: string
  pollIntervalMs: number
  hidePublicIp: boolean
  quickApps: QuickAppLink[]
}
