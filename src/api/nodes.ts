import { computed, ref, shallowRef, watch } from 'vue'
import { api, ApiError, bases, hubs, socketUrl } from './client'
import {
  isOnline, mergeSnapshot, mergeUpdates, toNode, toProbes,
  type Detail, type LiveSamples, type Settings, type Snapshot, type Update,
} from './cfsm'
import type { Probe } from './ping'
import type { Node } from './types'

/** Live node list, shared by every view. */
export const nodes = shallowRef<Node[] | null>(null)
export const nodesError = ref('')
export const pings = shallowRef(new Map<string, Probe[]>())
export const detailBase = ref('')
export const detailReconnect = ref(0)
export const paused = ref(false)
export const visible = ref(!document.hidden)
document.addEventListener('visibilitychange', () => { visible.value = !document.hidden })
const connected = ref(new Set<string>())
export const live = computed(() => connected.value.size > 0)

/**
 * Throughput per push, for the whole fleet (null) and each group ("" is
 * ungrouped), so the summary above a group tab draws that group's line. Two
 * minutes at the hub's 2 s push interval.
 */
const KEEP = 60
export const speedHistory = shallowRef(new Map<string | null, { rx: number, tx: number }[]>())

function sample(list: Node[]) {
  const totals = new Map<string | null, { rx: number, tx: number }>()
  for (const n of list) {
    for (const key of [null, n.group ?? '']) {
      const t = totals.get(key) ?? { rx: 0, tx: 0 }
      if (n.online && n.metrics) {
        t.rx += n.metrics.net_rx
        t.tx += n.metrics.net_tx
      }
      totals.set(key, t)
    }
  }
  const next = new Map<string | null, { rx: number, tx: number }[]>()
  for (const [key, total] of totals) next.set(key, [...(speedHistory.value.get(key) ?? []), total].slice(-KEEP))
  speedHistory.value = next
}

const owners = new Map<string, string>()
const settings = new Map<string, Settings>()

export function watchServers(serverId: () => string | undefined) {
  watch(serverId, () => {
    nodes.value = null
    nodesError.value = ''
    detailBase.value = ''
    pings.value = new Map()
  }, { flush: 'sync', immediate: true })

  watch([serverId, visible, paused], ([id, active, stopped], _, cleanup) => {
    if (!active || stopped) return
    const controller = new AbortController()
    const signal = controller.signal
    cleanup(() => controller.abort())
    const snapshots = new Map<string, Snapshot>()
    const errors = new Map<string, string>()
    const expiryCheck = window.setInterval(() => {
      const now = Date.now()
      const list = nodes.value
      if (!list) return
      const expired = (n: Node) => n.online && !isOnline(n.last_seen * 1000, now, n.online)
      if (list.some(expired)) nodes.value = list.map(n => expired(n) ? { ...n, online: false } : n)
    }, 20_000)
    signal.addEventListener('abort', () => {
      window.clearInterval(expiryCheck)
      if (id) detailBase.value = ''
    })

    function publish() {
      const list: Node[] = []
      const routes = new Map<string, Probe[]>()
      for (const base of bases) {
        const state = snapshots.get(base)
        if (!state) continue
        const names = { ...hubs.get(base), ...state.sysConfig }
        for (const s of state.servers) {
          owners.set(s.id, base)
          list.push(toNode(s, state.sysConfig))
          routes.set(s.id, toProbes(s, names, state.sysConfig.show_three_net_details === true))
        }
      }
      if (!id) sample(list)
      nodes.value = list
      pings.value = routes
    }

    function start(candidates: string[]) {
      const pending: LiveSamples = new Map()
      let candidate = 0
      let base = candidates[candidate]!
      let socket: WebSocket | undefined
      let deadline: number | undefined
      let handshake: number | undefined
      let nextAttempt = 0
      let socketDelay = 5000
      let restDelay = 5000
      let timer: number
      let opened = false
      let refreshed = 0
      const ids = () => snapshots.get(base)!.servers.map(s => s.id)
      function sendSubscription() {
        if (socket?.readyState === WebSocket.OPEN)
          socket.send(JSON.stringify({ type: 'subscribe', scope: id ?? 'all', ids: ids() }))
      }
      function connect() {
        const ws = new WebSocket(socketUrl(base, id))
        socket = ws
        handshake = window.setTimeout(() => ws.close(), 15_000)
        ws.onopen = () => {
          window.clearTimeout(handshake)
          connected.value.add(base)
          sendSubscription()
          if (id && opened) detailReconnect.value++
          opened = true
          const timeout = hubs.get(base)!.frontend_ws_timeout_minutes
          if (timeout > 0) deadline = window.setTimeout(() => { paused.value = true }, timeout * 60_000)
        }
        ws.onmessage = event => {
          const msg = JSON.parse(event.data) as { type: string, updates: Update[] }
          if (msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }))
          if (msg.type !== 'batchUpdate') return
          socketDelay = 5000
          const state = snapshots.get(base)!
          state.servers = mergeUpdates(state.servers, msg.updates, pending)
          publish()
        }
        ws.onclose = () => {
          window.clearTimeout(handshake)
          connected.value.delete(base)
          window.clearTimeout(deadline)
          socket = undefined
          nextAttempt = Date.now() + socketDelay
          socketDelay = Math.min(60_000, socketDelay * 2)
        }
      }
      async function refresh() {
        if (connected.value.has(base) && Date.now() - refreshed < 300_000) {
          timer = window.setTimeout(refresh, 5000)
          return
        }
        try {
          const state = await snapshot(base, id, signal)
          if (signal.aborted) return
          const previous = snapshots.has(base) ? ids().join() : ''
          state.servers = mergeSnapshot(state, pending)
          snapshots.set(base, state)
          if (id) detailBase.value = base
          errors.delete(base)
          nodesError.value = [...errors.values()].join(' · ')
          publish()
          refreshed = Date.now()
          restDelay = 5000
          if (!socket && Date.now() >= nextAttempt) connect()
          if (!id && previous !== ids().join()) sendSubscription()
        }
        catch (error) {
          if (signal.aborted) return
          if (error instanceof ApiError && error.status === 404 && !snapshots.has(base) && candidate + 1 < candidates.length) {
            errors.delete(base)
            base = candidates[++candidate]!
            void refresh()
            return
          }
          errors.set(base, (error as Error).message)
          nodesError.value = [...errors.values()].join(' · ')
          if (error instanceof ApiError && [401, 403].includes(error.status)) {
            nodes.value = null
            controller.abort()
            return
          }
          if (error instanceof ApiError && error.status < 500 && ![408, 429].includes(error.status)) return
          timer = window.setTimeout(refresh, restDelay)
          restDelay = Math.min(60_000, restDelay * 2)
          return
        }
        timer = window.setTimeout(refresh, 5000)
      }
      signal.addEventListener('abort', () => {
        window.clearTimeout(timer)
        window.clearTimeout(handshake)
        window.clearTimeout(deadline)
        connected.value.delete(base)
        if (!socket) return
        socket.onclose = socket.onmessage = socket.onopen = null
        socket.close()
      })
      void refresh()
    }
    if (id) {
      const owner = owners.get(id)
      start(owner ? [owner] : bases)
      return
    }
    for (const base of bases) start([base])
  }, { immediate: true })
}

async function snapshot(base: string, id: string | undefined, signal: AbortSignal): Promise<Snapshot> {
  if (!id) {
    const data = await api<Snapshot>('/servers', signal, {}, base)
    data.sysConfig ??= {}
    settings.set(base, data.sysConfig)
    return data
  }
  const { latestReportUpdates, ...server } = await api<Detail>(
    '/server?' + new URLSearchParams({ id }), signal, {}, base,
  )
  // Only the list endpoint supplies the site's display permissions.
  if (!settings.has(base)) {
    const list = await api<Snapshot>('/servers', signal, {}, base)
    settings.set(base, list.sysConfig ?? {})
  }
  return { servers: [server], latestReportUpdates, sysConfig: settings.get(base)! }
}
