import type { History, Node } from './types'
import type { Probe } from './ping'

const lines = ['ct', 'cu', 'cm', 'bd', 'node_1', 'node_2', 'node_3', 'node_4'] as const
type Line = typeof lines[number]
type Reading = number | null | false
type Point = { ts: number } & Partial<Record<Line, Reading>>
type Names = Partial<Record<`custom_${Line}_name` | `${Line}_name`, string>>
export type Settings = Names & {
  show_price?: boolean
  show_expire?: boolean
  show_tf?: boolean
  show_three_net_details?: boolean
}
export type Config = Names & {
  site_title: string
  version: string
  is_public: boolean | 'true' | 'false'
  authorization: boolean
  preferred_theme: 'light' | 'dark' | 'auto'
  theme_options: Record<string, unknown>
  frontend_ws_timeout_minutes: number
  turnstile_enabled: boolean
  turnstile_site_key: string
  verified: boolean
  turnstile_verified: string | null
}

type Report = Partial<Record<`ping_${Line}` | `loss_${Line}`, Reading>> & {
  timestamp: number
  cpu: number
  ram_used: number
  disk_used: number
  swap_used?: number
  net_in_speed: number
  net_out_speed: number
  tcp_conn?: number
  udp_conn?: number
  processes?: number
}
export type Server = Partial<Report> & {
  id: string
  name: string
  server_group?: string
  region?: string
  tags?: string
  sort_order?: number
  is_hidden?: string
  is_online?: boolean
  last_updated?: number
  boot_time?: string
  load_avg?: string
  cpu_info?: string
  cpu_cores?: number
  ram_total?: number
  disk_total?: number
  swap_total?: number
  net_tx?: number
  net_rx?: number
  net_tx_monthly?: number
  net_rx_monthly?: number
  os?: string
  arch?: string
  kernel_version?: string
  agent_version?: string
  traffic_limit?: string | number
  traffic_calc_type?: string
  reset_day?: number
  billing_cycle?: string
  price?: string
  expire_date?: string
  currency?: string
  ping?: Point[]
  loss?: Point[]
  sysConfig?: Settings
}
type Sample = { ts: number } & Partial<Record<'data' | 'payload' | 'metrics', Partial<Server>>>
export type Update = { serverId: string, samples: Sample[] }
export type Snapshot = { servers: Server[], sysConfig: Settings, latestReportUpdates?: Update[] }
export type Detail = Server & { latestReportUpdates?: Update[] }
export type HistoryRow = Partial<Report> & { timestamp: number }

const metricKeys = new Set([
  'timestamp', 'cpu', 'load_avg', 'ram_used', 'ram_total', 'swap_used', 'swap_total',
  'disk_used', 'disk_total', 'disk', 'gpu_info', 'tcp_conn', 'udp_conn', 'processes',
  'net_in_speed', 'net_out_speed', 'net_rx', 'net_tx', 'net_rx_monthly', 'net_tx_monthly',
  'boot_time', 'agent_version', ...lines.flatMap(id => ['ping_' + id, 'loss_' + id]),
])

// Keep only the latest push per field. Partial samples have different timestamps.
type SampleFields = Map<string, { ts: number, value: unknown }>
export type LiveSamples = Map<string, SampleFields>

export function mergeUpdates(servers: Server[], updates: Update[], pending?: LiveSamples) {
  const current = new Map(servers.map(s => [s.id, s]))
  for (const { serverId, samples } of updates) {
    const server = current.get(serverId)
    if (!server) continue
    const next = { ...server }
    for (const sample of [...samples].sort((a, b) => a.ts - b.ts)) {
      const patch = sample.data ?? sample.payload ?? sample.metrics
      if (!patch || sample.ts < (next.last_updated ?? 0)) continue
      const fields: [string, unknown][] = Object.entries(patch).filter(([key]) => metricKeys.has(key))
      fields.push(['last_updated', sample.ts], ['is_online', patch.is_online])
      Object.assign(next, Object.fromEntries(fields))
      if (pending) {
        const latest: SampleFields = pending.get(serverId) ?? new Map()
        for (const [key, value] of fields) latest.set(key, { ts: sample.ts, value })
        pending.set(serverId, latest)
      }
    }
    current.set(serverId, next)
  }
  return [...current.values()]
}

export function mergeSnapshot(state: Snapshot, pending: LiveSamples) {
  const servers = mergeUpdates(state.servers, state.latestReportUpdates ?? [])
  const ids = new Set(servers.map(s => s.id))
  for (const id of pending.keys()) if (!ids.has(id)) pending.delete(id)
  return servers.map(server => {
    const fields = pending.get(server.id)
    if (!fields) return server
    const reported = server.last_updated ?? server.timestamp ?? 0
    for (const [key, sample] of fields) {
      if (sample.ts <= reported) fields.delete(key)
    }
    return { ...server, ...Object.fromEntries([...fields].map(([key, sample]) => [key, sample.value])) }
  })
}

export function isOnline(seen: number, now: number, flag?: boolean) {
  if (!seen) return flag === true
  return flag !== false && now - seen < 300_000
}

const MiB = 1024 ** 2
const billing: Record<string, string> = { month: 'monthly', quarter: 'quarterly', year: 'yearly', half_year: 'semiannual' }

export function trafficLimit(value: Server['traffic_limit']) {
  const match = /^([\d.]+)\s*([kmgtp])?(?:i?b)?$/i.exec(String(value).trim())
  if (!match) return 0
  const amount = Number(match[1])
  const unit = match[2]?.toUpperCase() ?? 'G'
  return Number.isFinite(amount) ? amount * 1024 ** ('KMGTP'.indexOf(unit) + 1) : 0
}

export function toNode(s: Server, settings: Settings = {}, now = Date.now()): Node {
  const seen = s.last_updated ?? s.timestamp ?? 0
  const boot = Number(s.boot_time)
  const load = s.load_avg?.trim().split(/[\s,]+/).map(Number) ?? []
  const totals = {
    mem_total: (s.ram_total ?? 0) * MiB,
    swap_total: (s.swap_total ?? 0) * MiB,
    disk_total: (s.disk_total ?? 0) * MiB,
    total_rx: s.net_rx ?? 0,
    total_tx: s.net_tx ?? 0,
    month_rx: s.net_rx_monthly ?? 0,
    month_tx: s.net_tx_monthly ?? 0,
  }
  const price = settings.show_price === true ? s.price?.trim() : ''
  return {
    ...totals,
    id: s.id,
    name: s.name,
    group: s.server_group,
    public: s.is_hidden !== '1',
    sort: s.sort_order ?? 0,
    country: s.region?.toUpperCase() ?? '',
    online: isOnline(seen, now, s.is_online),
    last_seen: seen / 1000,
    metrics: s.cpu == null ? null : {
      ...totals,
      uptime: boot > 0 ? Math.max(0, Math.floor((now - boot) / 1000)) : 0,
      cpu: s.cpu,
      load: [load[0] || 0, load[1] || 0, load[2] || 0],
      mem_used: (s.ram_used ?? 0) * MiB,
      swap_used: (s.swap_used ?? 0) * MiB,
      disk_used: (s.disk_used ?? 0) * MiB,
      net_rx: s.net_in_speed ?? 0,
      net_tx: s.net_out_speed ?? 0,
      tcp: s.tcp_conn ?? 0,
      udp: s.udp_conn ?? 0,
      procs: s.processes ?? 0,
    },
    os: s.os ?? '',
    kernel: s.kernel_version ?? '',
    arch: s.arch ?? '',
    virt: '',
    cpu_name: s.cpu_info ?? '',
    cpu_cores: s.cpu_cores ?? 0,
    agent_version: s.agent_version ?? '',
    price: Number(price) || 0,
    free: price === '0' || price === '-1',
    currency: s.currency ?? '',
    billing_cycle: billing[s.billing_cycle ?? ''] ?? s.billing_cycle ?? '',
    showExpiry: settings.show_expire === true,
    expires_at: settings.show_expire === true ? s.expire_date || null : null,
    showTraffic: settings.show_tf === true,
    traffic_limit: settings.show_tf === true ? trafficLimit(s.traffic_limit) : 0,
    traffic_mode: s.traffic_calc_type ?? 'total',
    traffic_reset_day: s.reset_day ?? 1,
    public_remark: s.tags?.replaceAll(',', ';'),
  }
}

const defaults = { ct: '电信', cu: '联通', cm: '移动', bd: 'BGP' }
function lineName(id: Line, names: Names) {
  if (id === 'ct' || id === 'cu' || id === 'cm' || id === 'bd')
    return names[`custom_${id}_name`]?.trim() || defaults[id]
  return names[`${id}_name`]?.trim() || 'Node ' + id.slice(-1)
}

function reading(value: Reading | undefined) {
  return value === false ? undefined : value
}

export function average(values: (number | null | undefined)[]) {
  const numbers = values.filter((v): v is number => typeof v === 'number')
  if (!numbers.length) return values.includes(null) ? null : undefined
  return numbers.reduce((sum, v) => sum + v, 0) / numbers.length
}

export function toProbes(s: Server, names: Names, showWindow: boolean): Probe[] {
  const samples = new Map<number, { ping?: Point, loss?: Point }>()
  if (showWindow) {
    for (const ping of s.ping ?? []) samples.set(ping.ts, { ping })
    for (const loss of s.loss ?? []) samples.set(loss.ts, { ...samples.get(loss.ts), loss })
  }
  const window = [...samples].sort(([a], [b]) => a - b).slice(-24)
  return lines.flatMap(id => {
    const latest = reading(s[`ping_${id}`])
    const loss = reading(s[`loss_${id}`])
    const recent = window.map(([ts, point]) => ({
      ts, latency: reading(point.ping?.[id]), loss: reading(point.loss?.[id]),
    }))
    if (latest === undefined && loss === undefined && !recent.some(p => p.latency !== undefined || p.loss !== undefined)) return []
    return [{
      id, name: lineName(id, names), latest, loss, recent,
      avg: average(recent.map(p => p.latency)),
      avgLoss: average(recent.map(p => p.loss)),
    }]
  })
}

export function toHistory(rows: HistoryRow[], names: Names): History {
  const sorted = [...rows].sort((a, b) => a.timestamp - b.timestamp)
  const metrics = sorted.map(row => ({
    ts: row.timestamp / 1000,
    cpu: row.cpu ?? null,
    mem_used: row.ram_used == null ? null : row.ram_used * MiB,
    swap_used: row.swap_used == null ? undefined : row.swap_used * MiB,
    disk_used: row.disk_used == null ? null : row.disk_used * MiB,
    net_rx: row.net_in_speed ?? null,
    net_tx: row.net_out_speed ?? null,
    tcp: row.tcp_conn,
    udp: row.udp_conn,
    procs: row.processes,
  }))
  const probes: History['probes'] = {}
  const ping: History['ping'] = []
  for (const id of lines) {
    for (const row of sorted) {
      const latency = reading(row[`ping_${id}`])
      const loss = reading(row[`loss_${id}`])
      if (latency === undefined && loss === undefined) continue
      probes[id] = lineName(id, names)
      ping.push({ ts: row.timestamp / 1000, task_id: id, latency, loss })
    }
  }
  return { metrics, probes, ping }
}
