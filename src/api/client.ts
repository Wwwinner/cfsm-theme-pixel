import { shallowRef } from 'vue'
import type { Config } from './cfsm'

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export const hubs = new Map<string, Config>()
export const challenge = shallowRef<{ base: string, key: string }>()
const verified = new Map<string, string>()
const configured = globalThis.document?.querySelector<HTMLMetaElement>('meta[name="apiBase"]')?.content
  .split(',').map(s => s.trim()).filter(Boolean).map(s => new URL(s).origin)
export const bases = configured?.length ? [...new Set(configured)] : [globalThis.location?.origin ?? '']
export const primary = bases[0]!

export function jwt(base: string) {
  const key = base === globalThis.location?.origin || bases.length === 1 ? 'jwt_token' : 'jwt_token:' + base
  return globalThis.localStorage?.getItem(key)
}

export async function api<T>(path: string, signal?: AbortSignal, init: RequestInit = {}, base = primary): Promise<T> {
  const headers = new Headers(init.headers)
  const token = jwt(base)
  if (token) headers.set('Authorization', 'Bearer ' + token)
  const credential = verified.get(base)
  if (credential && !headers.has('X-Turnstile-Token')) headers.set('X-Turnstile-Verified', credential)
  const res = await fetch(base + '/api' + path, {
    ...init, headers, credentials: 'same-origin', cache: 'no-store', signal,
  })
  if (res.ok) return res.json()
  if (res.status === 401) throw new ApiError(401, '站点未公开或登录已过期，请先登录后台。')
  if (res.status === 403) {
    // A late response from the previous session cannot revoke its replacement.
    if (!signal?.aborted && verified.get(base) === credential) {
      verified.delete(base)
      const key = hubs.get(base)?.turnstile_site_key
      if (key && challenge.value?.base !== base) challenge.value = { base, key }
    }
    throw new ApiError(403, '人机验证未通过，请重新验证。')
  }
  if (res.status === 404) throw new ApiError(404, '节点不存在或未公开')
  if (res.status === 409) throw new ApiError(409, '站点数据库需要升级')
  throw new ApiError(res.status, '请求失败（HTTP ' + res.status + '）')
}

export async function fetchConfig(base: string, token?: string) {
  const headers = token ? { 'X-Turnstile-Token': token } : undefined
  const site = await api<Config>('/config', undefined, { headers }, base)
  hubs.set(base, site)
  if (site.is_public !== true && site.is_public !== 'true' && !site.authorization)
    throw new ApiError(401, '站点未公开，请先登录后台。')
  if (site.turnstile_enabled && !site.verified) {
    verified.delete(base)
    challenge.value = { base, key: site.turnstile_site_key }
    throw new ApiError(403, '请完成人机验证。')
  }
  if (site.turnstile_verified) verified.set(base, site.turnstile_verified)
  return site
}

export function socketUrl(base: string, id?: string) {
  const url = new URL('/api/ws', base)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.searchParams.set('subscribe', id ?? 'all')
  const token = jwt(base)
  const site = hubs.get(base)!
  if (url.host !== location.host && url.protocol === 'wss:' && token && site.is_public !== true && site.is_public !== 'true')
    url.searchParams.set('token', token)
  return url
}
