import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate as settle } from 'node:timers/promises'
import { effectScope, nextTick, ref } from 'vue'
import { createServer } from 'vite'

const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, ws: false },
  optimizeDeps: { noDiscovery: true, include: [] },
  appType: 'custom',
})
const { mergeUpdates, mergeSnapshot, toNode, toHistory, toProbes, trafficLimit, average } = await vite.ssrLoadModule('/src/api/cfsm.ts')
const { expiresIn, trafficUsed } = await vite.ssrLoadModule('/src/lib/format.ts')
const { displayReading } = await vite.ssrLoadModule('/src/api/ping.ts')
globalThis.location = new URL('https://pixel.invalid')
globalThis.document = Object.assign(new EventTarget(), { hidden: false, querySelector: () => null })
globalThis.window = globalThis
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null } })
const { api, challenge, hubs, primary } = await vite.ssrLoadModule('/src/api/client.ts')
const { loadConfig, rebuilding } = await vite.ssrLoadModule('/src/api/config.ts')
const { me } = await vite.ssrLoadModule('/src/api/me.ts')
const { nodes, nodesError, live, paused, watchServers, detailReconnect } = await vite.ssrLoadModule('/src/api/nodes.ts')
await vite.close()

const now = Date.now()
const server = {
  id: 'sg-uuid', name: 'Singapore', server_group: 'Asia', region: 'sg', tags: 'test,edge',
  timestamp: now - 900000, last_updated: now - 1000, boot_time: String(now - 86400000),
  cpu: 0, ram_total: 2048, ram_used: 1024, disk_total: 51200, swap_used: 8,
  net_rx: 190, net_tx: 235, net_in_speed: 3, net_out_speed: 0,
  net_rx_monthly: 100, net_tx_monthly: 150, load_avg: '0.01 0.20 0.03',
  price: '-1', traffic_limit: '1TB', agent_version: 'v1',
}

test('UUID, public tags, MiB, uptime, CPU 0 and separate rates and counters', () => {
  const n = toNode(server, { show_price: true, show_tf: true }, now)
  assert.equal(n.id, server.id)
  assert.equal(n.group, 'Asia')
  assert.equal(n.country, 'SG')
  assert.equal(n.public_remark, 'test;edge')
  assert.equal(n.mem_total, 2 ** 31)
  assert.equal(n.disk_total, 50 * 2 ** 30)
  assert.equal(n.metrics.swap_used, 8 * 2 ** 20)
  assert.equal(n.metrics.cpu, 0)
  assert.equal(n.metrics.uptime, 86400)
  assert.deepEqual(n.metrics.load, [0.01, 0.2, 0.03])
  assert.equal(n.metrics.net_rx, 3)
  assert.equal(n.metrics.net_tx, 0)
  assert.equal(n.total_rx, 190)
  assert.equal(n.free, true)
})

test('online flag, most recent report, five-minute boundary and never reported', () => {
  const online = patch => toNode({ ...server, ...patch }, {}, now).online
  assert.equal(online({}), true)
  assert.equal(online({ is_online: false }), false)
  assert.equal(online({ is_online: true, last_updated: 0 }), true)
  assert.equal(online({ last_updated: now - 300000 }), false)
  assert.equal(online({ last_updated: undefined, timestamp: now - 299999 }), true)
  assert.equal(online({ last_updated: undefined, timestamp: undefined }), false)
})

test('windows join by timestamp, independent false/null/zero and custom names', () => {
  const s = {
    ...server, ping_ct: 0, loss_ct: 0, ping_cu: false, loss_cu: false,
    ping_cm: null, loss_cm: null, ping_node_1: 12, loss_node_4: 0,
    ping: [{ ts: 2, ct: 0, cm: null }, { ts: 1, ct: false, cm: 5 }],
    loss: [{ ts: 1, ct: null }, { ts: 2, ct: 0, cm: false }],
  }
  const names = { custom_ct_name: 'CT', node_1_name: 'Tokyo' }
  const probes = toProbes(s, names, true)
  assert.deepEqual(probes.map(p => p.name), ['CT', '移动', 'Tokyo', 'Node 4'])
  assert.deepEqual(probes[0].recent.map(p => [p.ts, p.latency, p.loss]), [[1, undefined, null], [2, 0, 0]])
  assert.equal(probes[0].avg, 0)
  assert.equal(probes[0].avgLoss, 0)
  assert.equal(probes[1].latest, null)
  assert.equal(probes[1].loss, null)
  assert.equal(probes[2].loss, undefined)
  assert.equal(probes[3].latest, undefined)
  assert.equal(toProbes(s, names, false)[0].recent.length, 0)
  assert.equal(toProbes({ ping: Array.from({ length: 30 }, (_, ts) => ({ ts, bd: 1 })) }, {}, true)[0].recent.length, 24)
  for (const unit of ['%', 'ms']) {
    assert.equal(displayReading(undefined, unit), '')
    assert.equal(displayReading(null, unit), '超时')
    assert.equal(displayReading(0, unit), '0' + unit)
  }
})

test('history preserves gaps, explicit timeouts, probe order and millisecond timestamps', () => {
  const h = toHistory([
    { timestamp: 2050, ping_ct: null, loss_ct: 0, ping_bd: false, ping_node_3: 0, ram_used: 2 },
    { timestamp: 1050, ping_ct: false, loss_ct: null, cpu: 0 },
  ], { node_3_name: 'Edge' })
  assert.deepEqual(h.probes, { ct: '电信', node_3: 'Edge' })
  assert.equal(h.metrics[0].cpu, 0)
  assert.equal(h.metrics[1].mem_used, 2 * 1024 ** 2)
  assert.deepEqual(h.ping.map(p => [p.ts, p.latency, p.loss]), [[1.05, undefined, null], [2.05, null, 0], [2.05, 0, undefined]])
  assert.equal(average([undefined, null]), null)
  assert.equal(average([undefined]), undefined)
  assert.equal(average([null, 0, 10]), 5)
})

test('batchUpdate overlays partial samples in order and ignores stale reports and unknown IDs', () => {
  const before = { ...server, ping_ct: 25, is_online: false }
  const [next] = mergeUpdates([before], [
    { serverId: 'unknown', samples: [{ ts: now, data: { cpu: 99 } }] },
    { serverId: server.id, samples: [
      { ts: now + 2, metrics: { cpu: 0, loss_ct: 0 } },
      { ts: now, data: { cpu: 98, ram_used: 512 } },
      { ts: now + 1, payload: { ping_ct: null, ping_cu: false } },
      { ts: now - 9000, data: { net_tx: 0 } },
    ] },
  ])
  assert.equal(next.ram_used, 512)
  assert.equal(next.cpu, 0)
  assert.equal(next.net_tx, 235)
  assert.equal(next.loss_ct, 0)
  assert.equal(next.ping_ct, null)
  assert.equal(next.ping_cu, false)
  assert.equal(next.last_updated, now + 2)
  assert.equal(toNode(next).online, true)
  assert.equal(before.ping_ct, 25)
})

test('expiry by calendar date, visibility switches and GB, TB and monthly billing modes', () => {
  const original = Date.now
  Date.now = () => new Date(2026, 11, 31, 12).getTime()
  try {
    for (const [expire_date, expected] of [['2026-12-30', -1], ['2026-12-31', 0], ['2027-01-01', 1], ['', null]])
      assert.ok(expiresIn(toNode({ ...server, expire_date }, { show_expire: true })) === expected)
  }
  finally { Date.now = original }
  for (const settings of [{}, { show_expire: false, show_tf: false, show_price: false }]) {
    const hidden = toNode({ ...server, expire_date: '2027-01-01' }, settings)
    assert.equal(hidden.showExpiry, false)
    assert.equal(hidden.expires_at, null)
    assert.equal(hidden.showTraffic, false)
    assert.equal(hidden.traffic_limit, 0)
    assert.equal(hidden.free, false)
    assert.equal(toNode({ ...server, price: '49' }, settings).price, 0)
  }
  assert.equal(trafficLimit('1TB'), 1024 ** 4)
  assert.equal(trafficLimit('1.5'), 1.5 * 1024 ** 3)
  assert.equal(trafficLimit(''), 0)
  for (const [traffic_calc_type, expected] of Object.entries({ total: 250, max: 150, dl: 100, ul: 150 }))
    assert.equal(trafficUsed(toNode({ ...server, traffic_calc_type }, { show_tf: true })), expected)
})

test('a late REST refresh owns metadata and windows, only newer pushed fields survive', () => {
  const pending = new Map()
  const [pushed] = mergeUpdates([server], [{ serverId: server.id, samples: [
    { ts: now, data: { ram_used: 900, cpu: 55 } },
    { ts: now + 100, metrics: { cpu: 0, ping_ct: null, loss_ct: 0, name: 'old', price: '1' } },
  ] }], pending)
  assert.equal(pushed.name, server.name)
  const fresh = {
    ...server, name: 'Renamed', server_group: 'Edge', tags: 'new', price: '99', expire_date: '2027-12-31',
    last_updated: now + 50, ram_used: 800, cpu: 89, ping_ct: 20, loss_ct: 100, ping: [{ ts: now, ct: 5 }],
  }
  const [result] = mergeSnapshot({ servers: [fresh] }, pending)
  assert.deepEqual(result, { ...fresh, cpu: 0, ping_ct: null, loss_ct: 0, is_online: undefined, last_updated: now + 100 })
  const newest = { ...fresh, last_updated: now + 200 }
  assert.deepEqual(mergeSnapshot({ servers: [newest] }, pending), [newest])
  assert.deepEqual(mergeSnapshot({ servers: [] }, pending), [])
  assert.equal(pending.size, 0)
})

const site = { is_public: true, theme_options: {}, frontend_ws_timeout_minutes: 0 }
const list = { servers: [server], sysConfig: { show_price: true, show_expire: true, show_tf: true } }

test('Turnstile renewal blocks remount until config succeeds and ignores delayed 403 responses', async t => {
  const challengeSite = { ...site, turnstile_enabled: true, turnstile_site_key: 'public-key', verified: true }
  const renewal = Promise.withResolvers()
  const stale = Promise.withResolvers()
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, { headers }) => {
    requests.push([new URL(url).pathname, headers.get('X-Turnstile-Token'), headers.get('X-Turnstile-Verified')])
    if (url.endsWith('/config')) {
      if (headers.has('X-Turnstile-Token')) return renewal.promise
      return Response.json({ ...challengeSite, turnstile_verified: 'expired' })
    }
    if (url.endsWith('/delayed')) return stale.promise
    if (headers.get('X-Turnstile-Verified') === 'renewed') return Response.json(list)
    return new Response(null, { status: 403 })
  })
  await loadConfig()
  const late = assert.rejects(api('/delayed'), { status: 403 })
  await assert.rejects(api('/servers'), { status: 403 })
  assert.equal(challenge.value.base, primary)
  const loading = loadConfig('one-use')
  await nextTick()
  assert.equal(rebuilding.value, true)
  assert.equal(me.value, null)
  assert.equal(challenge.value.key, 'public-key')
  assert.deepEqual(requests.at(-1), ['/api/config', 'one-use', null])
  renewal.resolve(Response.json({ ...challengeSite, turnstile_verified: 'renewed' }))
  await loading
  assert.equal(rebuilding.value, false)
  assert.equal(me.value.public_page, true)
  assert.equal(challenge.value, undefined)
  stale.resolve(new Response(null, { status: 403 }))
  await late
  assert.equal(challenge.value, undefined)
  assert.deepEqual(await api('/servers'), list)
  assert.deepEqual(requests.at(-1), ['/api/servers', null, 'renewed'])
})

function session(t, respond, id, timeout = 0) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now })
  const sockets = []
  const requests = []
  const route = ref(id)
  const scope = effectScope()
  const nativeSocket = globalThis.WebSocket
  globalThis.WebSocket = class {
    static OPEN = 1
    constructor(url) {
      this.url = url
      sockets.push(this)
    }
    open() { this.readyState = 1; this.onopen() }
    send(message) { this.subscription = JSON.parse(message) }
    close() { this.readyState = 3; this.onclose?.() }
  }
  t.mock.method(globalThis, 'fetch', async url => {
    const path = url.slice(primary.length)
    requests.push(path)
    const reply = await respond(path, requests.length)
    return typeof reply === 'number' ? new Response(null, { status: reply }) : Response.json(reply)
  })
  hubs.set(primary, { ...site, frontend_ws_timeout_minutes: timeout })
  paused.value = false
  scope.run(() => watchServers(() => route.value))
  t.after(() => {
    scope.stop()
    globalThis.WebSocket = nativeSocket
    document.hidden = false
    document.dispatchEvent(new Event('visibilitychange'))
  })
  return {
    sockets, requests, route,
    async advance(ms) {
      t.mock.timers.tick(ms)
      await settle()
    },
    async hide(hidden) {
      document.hidden = hidden
      document.dispatchEvent(new Event('visibilitychange'))
      await settle()
    },
  }
}

test('direct detail waits for list permissions, caches them and subscribes to one ID', async t => {
  const permissions = Promise.withResolvers()
  const detail = { ...server, price: '99', expire_date: '2027-10-01', sysConfig: { long_history_points: 120 } }
  const s = session(t, path => path === '/api/servers' ? permissions.promise : detail, server.id)
  await settle()
  assert.deepEqual(s.requests, ['/api/server?id=sg-uuid', '/api/servers'])
  assert.equal(nodes.value, null)
  permissions.resolve({ servers: [server], sysConfig: { show_tf: true, show_price: false } })
  await settle()
  const [node] = nodes.value
  assert.equal(node.price, 0)
  assert.equal(node.expires_at, null)
  assert.equal(node.showTraffic, true)
  assert.equal(node.traffic_limit, 1024 ** 4)
  const [ws] = s.sockets
  ws.open()
  assert.equal(ws.url.searchParams.get('subscribe'), server.id)
  assert.deepEqual(ws.subscription.ids, [server.id])
  const revision = detailReconnect.value
  await s.advance(65_000)
  assert.equal(s.requests.length, 2)
  assert.equal(detailReconnect.value, revision)
  ws.close()
  await s.advance(5000)
  s.sockets[1].open()
  assert.equal(detailReconnect.value, revision + 1)
  assert.deepEqual(s.requests.slice(2), ['/api/server?id=sg-uuid'])
})

test('initial REST and foreground recovery back off, then resume WS and clear errors', async t => {
  const s = session(t, (_, attempt) => {
    if (attempt === 1) throw new TypeError('offline')
    if (attempt === 2) return 502
    if (attempt === 4) return 503
    return list
  })
  await settle()
  assert.equal(nodesError.value, 'offline')
  await s.advance(4999)
  assert.equal(s.requests.length, 1)
  await s.advance(1)
  assert.match(nodesError.value, /502/)
  await s.advance(9999)
  assert.equal(s.requests.length, 2)
  await s.advance(1)
  s.sockets[0].open()
  assert.equal(live.value, true)
  assert.equal(nodesError.value, '')
  await s.hide(true)
  assert.equal(live.value, false)
  await s.advance(60_000)
  assert.equal(s.requests.length, 3)
  await s.hide(false)
  assert.match(nodesError.value, /503/)
  await s.advance(5000)
  s.sockets[1].open()
  assert.equal(live.value, true)
  assert.equal(nodesError.value, '')
  assert.deepEqual(s.sockets[1].subscription, { type: 'subscribe', scope: 'all', ids: [server.id] })
})

test('failed fallback polling doubles to one minute and cancels while hidden', async t => {
  const s = session(t, (_, attempt) => attempt === 1 ? list : 503)
  await settle()
  s.sockets[0].open()
  s.sockets[0].close()
  for (const delay of [5000, 5000, 10000, 20000, 40000, 60000, 60000]) {
    const calls = s.requests.length
    await s.advance(delay - 1)
    assert.equal(s.requests.length, calls)
    await s.advance(1)
    assert.equal(s.requests.length, calls + 1)
  }
  await s.hide(true)
  await s.advance(120_000)
  assert.equal(s.requests.length, 8)
})

for (const status of [401, 403]) {
  test('REST ' + status + ' stops polling and does not open a socket', async t => {
    const s = session(t, () => status)
    await settle()
    await s.advance(120_000)
    assert.equal(s.requests.length, 1)
    assert.equal(s.sockets.length, 0)
    assert.equal(nodes.value, null)
  })
}

test('silent nodes expire locally while the socket stays open and recover on a push', async t => {
  const s = session(t, () => ({ ...list, servers: [{ ...server, last_updated: now - 281000, is_online: true }] }))
  await settle()
  const [ws] = s.sockets
  ws.open()
  assert.equal(nodes.value[0].online, true)
  await s.advance(20_000)
  assert.equal(nodes.value[0].online, false)
  assert.equal(live.value, true)
  assert.equal(s.requests.length, 1)
  ws.onmessage({ data: JSON.stringify({ type: 'batchUpdate', updates: [
    { serverId: server.id, samples: [{ ts: Date.now(), data: { cpu: 10 } }] },
  ] }) })
  assert.equal(nodes.value[0].online, true)
})

test('connection timeout survives routing and visibility changes until explicit resume', async t => {
  const s = session(t, path => path === '/api/servers' ? list : server, undefined, 1)
  await settle()
  s.sockets[0].open()
  await s.advance(60_000)
  assert.equal(paused.value, true)
  assert.equal(live.value, false)
  s.route.value = server.id
  await nextTick()
  await s.hide(true)
  await s.hide(false)
  await s.advance(60_000)
  assert.equal(paused.value, true)
  assert.equal(s.requests.length, 1)
  assert.equal(s.sockets.length, 1)
  paused.value = false
  await settle()
  assert.equal(s.requests[1], '/api/server?id=sg-uuid')
  s.sockets[1].open()
  assert.equal(live.value, true)
})
