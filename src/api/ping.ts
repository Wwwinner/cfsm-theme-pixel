export type Probe = {
  id: string
  name: string
  latest: number | null | undefined
  avg: number | null | undefined
  loss: number | null | undefined
  avgLoss: number | null | undefined
  recent: { ts: number, latency?: number | null, loss?: number | null }[]
}

export function pickProbes(probes: Probe[], names: string, limit: number): Probe[] {
  const wanted = names.split(/[,，]/).map(s => s.trim().toLowerCase()).filter(Boolean)
  if (!wanted.length) return probes.slice(0, limit)
  return wanted.flatMap(w => probes.filter(p => p.name.trim().toLowerCase() === w))
}

export function latencyColor(ms: number | null): string {
  if (ms === null) return 'var(--red)'
  return ms < 100 ? 'var(--green)' : ms < 200 ? 'var(--yellow)' : 'var(--red)'
}

export function displayReading(value: number | null | undefined, unit: 'ms' | '%') {
  if (value === undefined) return ''
  if (value === null) return '超时'
  return (unit === 'ms' ? Math.round(value) : Number(value.toFixed(2))) + unit
}
