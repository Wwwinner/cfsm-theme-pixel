import { defineConfig, type HtmlTagDescriptor } from 'vite'
import vue from '@vitejs/plugin-vue'
import { readFileSync } from 'node:fs'
import { Agent } from 'node:https'

const target = process.env.CFSM_HUB || 'http://127.0.0.1:8787'
const agent = target.startsWith('https:') ? new Agent({ keepAlive: true, proxyEnv: process.env }) : undefined
const proxy = {
  '/api/ws': { target, agent, changeOrigin: true, ws: true, rewriteWsOrigin: true },
  '/api': { target, agent, changeOrigin: true },
}

function origins(value = '') {
  return value.split(',').map(s => s.trim()).filter(Boolean).map(source => {
    const url = URL.parse(source)
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
        url.pathname !== '/' || url.search || url.hash) {
      throw new Error('Expected comma-separated HTTP or HTTPS origins without credentials or paths')
    }
    return url.origin
  })
}

const apiBases = origins(process.env.API_BASE)
const title = process.env.TITLE?.trim()
const background = process.env.BACKGROUND_IMAGE?.trim()
const apiSources = origins(process.env.CSP_API)
const staticSources = origins(process.env.CSP_STATIC)
const pages = apiBases.length || title || background || apiSources.length || staticSources.length

export default defineConfig({
  base: pages ? './' : '/',
  publicDir: false,
  build: { assetsInlineLimit: 0 },
  plugins: [vue(), {
    name: 'pixel-pages',
    apply: 'build',
    transformIndexHtml() {
      if (!pages) return
      const tags: HtmlTagDescriptor[] = []
      const image = background ? URL.parse(background) : null
      if (apiBases.length) tags.push({ tag: 'meta', attrs: { name: 'apiBase', content: apiBases.join(',') } })
      if (title) {
        const text = title.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
        tags.push({ tag: 'title', children: text })
      }
      if (background) {
        if (!image || !['https:', 'http:'].includes(image.protocol) || image.username || image.password)
          throw new Error('BACKGROUND_IMAGE must be an HTTP or HTTPS image URL without credentials')
        tags.push({ tag: 'style', children: `body{background-image:url("${image.href}");background-size:cover;background-position:center;background-attachment:fixed}` })
      }
      if (apiSources.length || staticSources.length) {
        const api = [...new Set([...apiBases, ...apiSources])]
        const connect = api.flatMap(origin => [origin, origin.replace(/^http/, 'ws')]).join(' ')
        const assets = staticSources.join(' ')
        const turnstile = 'https://challenges.cloudflare.com'
        const content = [
          "default-src 'self'",
          `connect-src 'self' ${turnstile} ${connect}`,
          `script-src 'self' ${turnstile} ${assets}`,
          `style-src 'self' 'unsafe-inline' ${assets}`,
          `img-src 'self' data: ${assets} ${image?.origin ?? ''}`,
          `font-src 'self' ${assets}`,
          `frame-src ${turnstile}`,
          "object-src 'none'",
        ].join('; ')
        tags.unshift({ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content }, injectTo: 'head-prepend' })
      }
      return tags
    },
  }, {
    name: 'pixel-licenses',
    generateBundle() {
      for (const path of ['LICENSE', 'public/licenses/devicon.txt', 'public/licenses/komari-glassmorphism.txt']) {
        this.emitFile({ type: 'asset', fileName: 'assets/licenses/' + path.split('/').pop(), source: readFileSync(path) })
      }
    },
  }],
  resolve: { alias: { '@': `${import.meta.dirname}/src` } },
  server: {
    host: '127.0.0.1',
    proxy,
  },
  preview: { host: '127.0.0.1', proxy },
})
