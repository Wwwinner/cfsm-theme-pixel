import assert from 'node:assert/strict'
import { createServer } from 'vite'

const server = await createServer({
  configFile: false,
  server: { middlewareMode: true, ws: false },
  optimizeDeps: { noDiscovery: true, include: [] },
  appType: 'custom',
})
const originalFetch = globalThis.fetch
try {
  const { me } = await server.ssrLoadModule('/src/api/me.ts')
  const { configDefaults, config, loadConfig } = await server.ssrLoadModule('/src/api/config.ts')
  const { exportThemeSettings, importThemeSettings, readThemeSettings, saveThemeSettings } = await server.ssrLoadModule('/src/lib/config-transfer.ts')
  const saved = { notice: '公告\n第二行', showPrice: true, hidePriceForGuests: true, pingProbes: 4, animatedBackground: false }
  const original = structuredClone(saved)
  const contents = exportThemeSettings(saved)
  const parsed = JSON.parse(contents)
  assert.equal(configDefaults.animatedBackground, true, 'Existing sites keep animated backgrounds by default')
  assert.equal(parsed.config.animatedBackground, false, 'Exports preserve static mode')
  assert.deepEqual(importThemeSettings(contents).values, { ...configDefaults, ...saved })
  assert.deepEqual(saved, original)
  const file = config => JSON.stringify({ ...parsed, config })
  assert.throws(() => importThemeSettings(JSON.stringify({ ...parsed, theme: { short: 'other' } })), /其他主题/)
  assert.throws(() => importThemeSettings(JSON.stringify({ ...parsed, version: 2 })), /导出配置/)
  for (const value of ['bad json', 'null', '[]']) assert.throws(() => importThemeSettings(value))
  for (const config of [null, [], { showPrice: 'false' }, { animatedBackground: 'false' }, { pingProbes: 0 }, { pingProbes: 9 }, { defaultRange: 'bogus' }, { logoUrl: 42 }]) {
    assert.throws(() => importThemeSettings(file(config)))
  }
  assert.throws(() => importThemeSettings(' '.repeat(256 * 1024 + 1)), /256 KiB/)
  const older = importThemeSettings('\uFEFF' + file({ notice: '旧备份', retired: 42 }))
  assert.deepEqual(older.values, { ...configDefaults, notice: '旧备份' })
  assert.equal(older.ignored, 1)
  assert.equal(importThemeSettings(file(JSON.parse('{"__proto__":{"polluted":true}}'))).ignored, 1)
  assert.equal({}.polluted, undefined)

  const site = theme_options => Response.json({ is_public: true, theme_options })
  for (const [preferred_theme, theme_options, expected] of [
    ['dark', {}, 'dark'], ['light', {}, 'light'], ['auto', {}, 'system'],
    ['dark', { defaultTheme: 'system' }, 'system'], ['light', { defaultTheme: 'dark' }, 'dark'],
  ]) {
    globalThis.fetch = async () => Response.json({ is_public: true, authorization: true, preferred_theme, theme_options })
    await loadConfig()
    assert.equal(config.value.defaultTheme, expected)
    const backup = exportThemeSettings(await readThemeSettings())
    assert.equal(importThemeSettings(backup).values.defaultTheme, config.value.defaultTheme)
  }
  globalThis.fetch = async () => site({ animatedBackground: false })
  await loadConfig()
  assert.equal(config.value.animatedBackground, false, 'Saved false must not be replaced with the default')
  for (const legacy of [{}, { animatedBackground: 'false' }]) {
    globalThis.fetch = async () => site(legacy)
    await loadConfig()
    assert.equal(config.value.animatedBackground, true, 'Missing or invalid settings use the default')
  }

  let calls = []
  globalThis.fetch = async (path, init) => {
    calls.push({ path, ...init })
    return init?.method === 'POST' ? Response.json({ success: true }) : site({ ...saved, futureOption: 'preserve' })
  }
  me.value = { authed: false }
  await assert.rejects(readThemeSettings, /登录/)
  await assert.rejects(() => saveThemeSettings(older.values), /登录/)
  assert.equal(calls.length, 0)
  me.value = { authed: true }
  Object.defineProperty(globalThis, 'localStorage', { value: { getItem: key => key === 'jwt_token' ? 'test-only' : null }, configurable: true })
  await saveThemeSettings(older.values)
  assert.deepEqual(JSON.parse(calls[1].body), { theme_options: { ...older.values, futureOption: 'preserve' } })
  assert.equal(calls[1].credentials, 'same-origin')
  assert.equal(calls[1].headers.get('content-type'), 'application/json')
  assert.equal(calls[1].headers.get('Authorization'), 'Bearer test-only')
  assert.equal(calls[0].path, '/api/config')
  assert.equal(calls[1].method, 'POST')
  assert.equal(calls[1].path, '/api/theme_options')

  calls = []
  await saveThemeSettings({ ...configDefaults, animatedBackground: false })
  assert.equal(JSON.parse(calls[1].body).theme_options.animatedBackground, false, 'Saves preserve static mode')

  calls = []
  globalThis.fetch = async (path, init) => { calls.push(init?.method || 'GET'); return new Response('denied', { status: 401 }) }
  await assert.rejects(() => saveThemeSettings(older.values))
  assert.deepEqual(calls, ['GET'], 'Failed reads must never become a defaults-only write')
  globalThis.fetch = async () => Response.json([])
  await assert.rejects(readThemeSettings, /响应无效/)
  calls = []
  globalThis.fetch = async (path, init) => { calls.push(init?.method || 'GET'); return site({}) }
  await assert.rejects(() => saveThemeSettings({ ...older.values, notice: '界'.repeat(23000) }), /64 KiB/)
  assert.deepEqual(calls, ['GET'])
  globalThis.fetch = async (path, init) => init?.method === 'POST' ? new Response('denied', { status: 403 }) : site(saved)
  await assert.rejects(() => saveThemeSettings(older.values))
  console.log('Config transfer passed: round-trip, validation, defaults, auth, safe writes, future fields, size limits and failures')
}
finally {
  globalThis.fetch = originalFetch
  await server.close()
}
