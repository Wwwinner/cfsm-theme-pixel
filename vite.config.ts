import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { readFileSync } from 'node:fs'
import { Agent } from 'node:https'

const target = process.env.CFSM_HUB || 'http://127.0.0.1:8787'
const agent = target.startsWith('https:') ? new Agent({ keepAlive: true, proxyEnv: process.env }) : undefined
const proxy = {
  '/api/ws': { target, agent, changeOrigin: true, ws: true, rewriteWsOrigin: true },
  '/api': { target, agent, changeOrigin: true },
}

export default defineConfig({
  publicDir: false,
  build: { assetsInlineLimit: 0 },
  plugins: [vue(), {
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
