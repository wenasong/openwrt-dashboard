import type {
  AlertConfig,
  AlertTemplateConfig,
  AlertTemplateKey,
} from '../types/dashboard'

export type AlertTemplateCategory =
  | 'system'
  | 'servers'
  | 'cameras'
  | 'wan'
  | 'clients'
  | 'layout'

export interface AlertTemplateDefinition {
  key: AlertTemplateKey
  title: string
  description: string
  category: AlertTemplateCategory
  kind: 'alert' | 'recovery' | 'info' | 'layout'
  defaultEnabled: boolean
  defaultBody: string
  variables: string[]
}

export const ALERT_TEMPLATE_CATEGORIES: { id: AlertTemplateCategory | 'all'; label: string }[] = [
  { id: 'all', label: 'All (17)' },
  { id: 'system', label: 'System & Thermal' },
  { id: 'servers', label: 'Mini Servers' },
  { id: 'cameras', label: 'IP Cameras' },
  { id: 'wan', label: 'WAN & ISP' },
  { id: 'clients', label: 'Security & Clients' },
  { id: 'layout', label: 'Header & Footer' },
]

export const ALERT_TEMPLATE_DEFINITIONS: AlertTemplateDefinition[] = [
  {
    key: 'header',
    title: 'Message Header',
    description: 'Prepended once at the top of each alert batch',
    category: 'layout',
    kind: 'layout',
    defaultEnabled: true,
    defaultBody: '<b>{{router_name}}</b> · <code>{{time}}</code>',
    variables: ['router_name', 'router_ip', 'time', 'date'],
  },
  {
    key: 'footer',
    title: 'Message Footer',
    description: 'Optional footer appended below all events in a batch',
    category: 'layout',
    kind: 'layout',
    defaultEnabled: false,
    defaultBody: '— <i>{{date}} · {{router_ip}}</i>',
    variables: ['router_name', 'router_ip', 'time', 'date'],
  },
  {
    key: 'router_temp_alert',
    title: 'Router SoC High Temperature',
    description: 'Triggered when router SoC meets or exceeds thermal threshold',
    category: 'system',
    kind: 'alert',
    defaultEnabled: true,
    defaultBody:
      '🔥 🌡️ <b>Router High Temperature</b>\n• {{router_name}} ({{zone}})\n• Temp: <code>{{temp}}°C</code> (limit {{threshold}}°C)',
    variables: ['router_name', 'router_ip', 'temp', 'threshold', 'zone', 'time'],
  },
  {
    key: 'router_temp_recovery',
    title: 'Router SoC Temperature Normal',
    description: 'Sent when router SoC cools below threshold with live temp',
    category: 'system',
    kind: 'recovery',
    defaultEnabled: true,
    defaultBody:
      '🟢 🌡️ <b>Router Temperature Normal</b>\n• {{router_name}} ({{zone}})\n• Temp: <code>{{temp}}°C</code> · Duration: {{downtime}}',
    variables: ['router_name', 'temp', 'threshold', 'zone', 'downtime', 'time'],
  },
  {
    key: 'server_temp_alert',
    title: 'Mini Server High Temperature',
    description: 'Triggered when a Mini Server agent reports high SoC temperature',
    category: 'servers',
    kind: 'alert',
    defaultEnabled: true,
    defaultBody:
      '🔴 🖥️ <b>Server High Temperature</b>\n• {{name}} (<code>{{ip}}</code>)\n• Temp: <code>{{temp}}°C</code> (limit {{threshold}}°C)',
    variables: ['name', 'hostname', 'ip', 'temp', 'threshold', 'time'],
  },
  {
    key: 'server_temp_recovery',
    title: 'Mini Server Temperature Normal',
    description: 'Sent when Mini Server cools back below threshold',
    category: 'servers',
    kind: 'recovery',
    defaultEnabled: true,
    defaultBody:
      '🟢 🖥️ <b>Server Temperature Normal</b>\n• {{name}} (<code>{{ip}}</code>)\n• Temp: <code>{{temp}}°C</code> · Duration: {{downtime}}',
    variables: ['name', 'hostname', 'ip', 'temp', 'threshold', 'downtime'],
  },
  {
    key: 'server_offline',
    title: 'Mini Server Offline',
    description: 'Triggered when a Mini Server fails agent & ICMP checks',
    category: 'servers',
    kind: 'alert',
    defaultEnabled: true,
    defaultBody: '🔴 🖥️ <b>Mini Server Offline</b>\n• {{name}} (<code>{{ip}}</code>)',
    variables: ['name', 'hostname', 'ip', 'time', 'date'],
  },
  {
    key: 'server_online',
    title: 'Mini Server Back Online',
    description: 'Sent on recovery with live latency and total downtime',
    category: 'servers',
    kind: 'recovery',
    defaultEnabled: true,
    defaultBody:
      '🟢 🖥️ <b>Mini Server Back Online</b>\n• {{name}} (<code>{{ip}}</code>)\n• Latency: <code>{{latency}}ms</code> · Downtime: {{downtime}}',
    variables: ['name', 'hostname', 'ip', 'latency', 'downtime'],
  },
  {
    key: 'camera_offline',
    title: 'IP Camera Offline',
    description: 'Triggered when an IP Camera stops responding to ping',
    category: 'cameras',
    kind: 'alert',
    defaultEnabled: true,
    defaultBody:
      '🔴 📷 <b>IP Camera Offline</b>\n• {{name}} (<code>{{ip}}</code>)\n• Location: {{location}} · RTSP: {{rtsp_status}}',
    variables: ['name', 'ip', 'location', 'rtsp_status', 'time'],
  },
  {
    key: 'camera_online',
    title: 'IP Camera Back Online',
    description: 'Sent when an IP Camera reconnects with live latency',
    category: 'cameras',
    kind: 'recovery',
    defaultEnabled: true,
    defaultBody:
      '🟢 📷 <b>IP Camera Back Online</b>\n• {{name}} (<code>{{ip}}</code>)\n• Latency: <code>{{latency}}ms</code> · Downtime: {{downtime}}',
    variables: ['name', 'ip', 'location', 'latency', 'rtsp_status', 'downtime'],
  },
  {
    key: 'wan_down',
    title: 'WAN Link Disconnected',
    description: 'Triggered when the router WAN / PPPoE interface goes down',
    category: 'wan',
    kind: 'alert',
    defaultEnabled: true,
    defaultBody:
      '🔴 🌐 <b>WAN Link Disconnected</b>\n• Router: {{router_name}} (<code>{{router_ip}}</code>)',
    variables: ['router_name', 'router_ip', 'time', 'date'],
  },
  {
    key: 'wan_up',
    title: 'WAN Link Reconnected',
    description: 'Sent when WAN recovers with active IP and outage duration',
    category: 'wan',
    kind: 'recovery',
    defaultEnabled: true,
    defaultBody: '🟢 🌐 <b>WAN Link Reconnected</b>\n• IP: <code>{{ip}}</code> · Downtime: {{downtime}}',
    variables: ['ip', 'downtime', 'router_name', 'time'],
  },
  {
    key: 'wan_ip_changed',
    title: 'WAN IP Changed',
    description: 'Sent immediately when the router WAN IPv4 address changes',
    category: 'wan',
    kind: 'info',
    defaultEnabled: true,
    defaultBody:
      '🔵 🌐 <b>WAN IP Changed</b>\n• Old: <code>{{old_ip}}</code>\n• New: <code>{{new_ip}}</code>',
    variables: ['old_ip', 'new_ip', 'router_name', 'time'],
  },
  {
    key: 'isp_degraded',
    title: 'ISP High Latency / Packet Loss',
    description: 'Triggered when multi-target ISP probe breaches latency or loss limits',
    category: 'wan',
    kind: 'alert',
    defaultEnabled: true,
    defaultBody:
      '🟡 📶 <b>ISP Health Degraded</b>\n• Latency: <code>{{avg_ms}}ms</code> · Jitter: <code>{{jitter_ms}}ms</code>\n• Packet Loss: <code>{{loss}}%</code>',
    variables: ['avg_ms', 'jitter_ms', 'loss', 'time'],
  },
  {
    key: 'isp_recovered',
    title: 'ISP Health Recovered',
    description: 'Sent when ISP latency and packet loss return to healthy levels',
    category: 'wan',
    kind: 'recovery',
    defaultEnabled: true,
    defaultBody:
      '🟢 📶 <b>ISP Health Recovered</b>\n• Latency: <code>{{avg_ms}}ms</code> · Loss: <code>{{loss}}%</code> · Duration: {{downtime}}',
    variables: ['avg_ms', 'jitter_ms', 'loss', 'downtime'],
  },
  {
    key: 'unknown_device_joined',
    title: 'New / Unknown Device Joined',
    description: 'Triggered when an untrusted MAC connects to LAN or Wi-Fi',
    category: 'clients',
    kind: 'info',
    defaultEnabled: true,
    defaultBody:
      '🔵 🛡️ <b>New Unknown Device</b>\n• Host: {{hostname}}\n• IP: <code>{{ip}}</code> · MAC: <code>{{mac}}</code>\n• Link: {{connection}}',
    variables: ['name', 'hostname', 'ip', 'mac', 'connection', 'band', 'ssid', 'rssi', 'port'],
  },
  {
    key: 'unknown_device_left',
    title: 'Unknown Device Disconnected',
    description: 'Optional notice when an untrusted client goes idle/offline (off by default)',
    category: 'clients',
    kind: 'recovery',
    defaultEnabled: false,
    defaultBody:
      '⚪ 🛡️ <b>Unknown Device Left</b>\n• Host: {{hostname}}\n• IP: <code>{{ip}}</code> · MAC: <code>{{mac}}</code>',
    variables: ['name', 'hostname', 'ip', 'mac', 'connection', 'downtime'],
  },
]

export const RECOVERY_TEMPLATE_KEYS: AlertTemplateKey[] = ALERT_TEMPLATE_DEFINITIONS.filter(
  (d) => d.kind === 'recovery'
).map((d) => d.key)

export const PREVIEW_MOCK_VARS: Record<string, string> = {
  router_name: 'OpenWrt Router',
  router_ip: '192.168.1.1',
  time: '06:40',
  date: '2026-12-27',
  name: 'STB-111 (Prod)',
  hostname: 'pixel-9-pro',
  ip: '192.168.1.111',
  mac: '96:48:62:21:7D:EB',
  location: 'Front Gate',
  latency: '1.4',
  rtsp_status: 'closed',
  downtime: '~5m',
  temp: '76',
  threshold: '75',
  zone: 'thermal_zone0',
  connection: 'WiFi 5G · Homelab-5G (-52 dBm)',
  band: '5G',
  ssid: 'Homelab-5G',
  rssi: '-52',
  port: '2',
  old_ip: '203.0.113.10',
  new_ip: '203.0.113.42',
  avg_ms: '142.5',
  jitter_ms: '28.3',
  loss: '25',
}

export function buildDefaultTemplates(): Record<AlertTemplateKey, AlertTemplateConfig> {
  const out = {} as Record<AlertTemplateKey, AlertTemplateConfig>
  for (const def of ALERT_TEMPLATE_DEFINITIONS) {
    out[def.key] = {
      enabled: def.defaultEnabled,
      body: def.defaultBody,
    }
  }
  return out
}

export function hydrateAlertTemplates(
  cfg: Partial<AlertConfig>
): Record<AlertTemplateKey, AlertTemplateConfig> {
  const defaults = buildDefaultTemplates()
  const hasSavedTemplates = Boolean(cfg.templates && Object.keys(cfg.templates).length > 0)

  if (!hasSavedTemplates) {
    if (cfg.notifyOfflineServers === false) {
      defaults.server_offline.enabled = false
      defaults.server_online.enabled = false
    }
    if (cfg.notifyOfflineCameras === false) {
      defaults.camera_offline.enabled = false
      defaults.camera_online.enabled = false
    }
    if (cfg.notifyWanDown === false) {
      defaults.wan_down.enabled = false
      defaults.wan_up.enabled = false
      defaults.wan_ip_changed.enabled = false
    }
    if (cfg.notifyNewDevice === false) {
      defaults.unknown_device_joined.enabled = false
    }
    if (cfg.notifyIspDegraded === false) {
      defaults.isp_degraded.enabled = false
      defaults.isp_recovered.enabled = false
    }
    return defaults
  }

  for (const def of ALERT_TEMPLATE_DEFINITIONS) {
    const saved = cfg.templates?.[def.key]
    if (saved) {
      defaults[def.key] = {
        enabled: saved.enabled ?? def.defaultEnabled,
        body: saved.body || def.defaultBody,
      }
    }
  }
  return defaults
}

export interface PreviewToken {
  type: 'text' | 'bold' | 'italic' | 'code'
  content: string
}

export function renderPreviewLines(
  templateBody: string,
  parseMode: 'html' | 'plain' = 'html',
  vars: Record<string, string> = PREVIEW_MOCK_VARS
): PreviewToken[][] {
  const substituted = templateBody.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (_, key: string) => {
    return vars[key] ?? `{{${key}}}`
  })

  if (parseMode === 'plain') {
    const plain = substituted.replace(/<\/?(?:b|strong|i|em|code)>/gi, '')
    return plain.split('\n').map((line) => [{ type: 'text', content: line }])
  }

  const tagRegex = /<(b|strong|i|em|code)>([\s\S]*?)<\/\1>/gi
  return substituted.split('\n').map((line) => {
    const tokens: PreviewToken[] = []
    let lastIdx = 0
    let match: RegExpExecArray | null
    tagRegex.lastIndex = 0
    while ((match = tagRegex.exec(line)) !== null) {
      if (match.index > lastIdx) {
        tokens.push({ type: 'text', content: line.slice(lastIdx, match.index) })
      }
      const tag = match[1].toLowerCase()
      const type: PreviewToken['type'] =
        tag === 'code' ? 'code' : tag === 'i' || tag === 'em' ? 'italic' : 'bold'
      tokens.push({ type, content: match[2] })
      lastIdx = tagRegex.lastIndex
    }
    if (lastIdx < line.length) {
      tokens.push({ type: 'text', content: line.slice(lastIdx) })
    }
    return tokens.length > 0 ? tokens : [{ type: 'text', content: '' }]
  })
}
