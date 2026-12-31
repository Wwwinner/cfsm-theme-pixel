<script setup lang="ts">
import { computed, onMounted, ref, watchEffect } from 'vue'
import { challenge } from '@/api/client'
import { config, loadConfig, rebuilding } from '@/api/config'
import { me } from '@/api/me'
import { live, nodesError, paused } from '@/api/nodes'
import PixelIcon from '@/components/PixelIcon.vue'
import PixelGuardian from '@/components/PixelGuardian.vue'
import PixelBackdrop from '@/components/PixelBackdrop.vue'
import ThemeConfigTransfer from '@/components/ThemeConfigTransfer.vue'
import { loadFonts } from '@/lib/fonts'
import { dark, toggleTheme } from '@/lib/theme'

const error = ref('')
const showConfigTransfer = ref(false)
const logoFailed = ref(false)
const motion = ref(localStorage.getItem('pixel.motion'))
const animated = computed(() => motion.value === null ? config.value.animatedBackground : motion.value === 'on')
const customBackground = ref(false)
const verification = ref<HTMLElement>()

function toggleMotion() {
  motion.value = animated.value ? 'off' : 'on'
  localStorage.setItem('pixel.motion', motion.value)
}

async function boot(token?: string) {
  if (rebuilding.value) return
  error.value = ''
  try {
    const cfg = await loadConfig(token)
    nodesError.value = ''
    loadFonts(cfg.pixelFont)
  }
  catch (e) { error.value = (e as Error).message }
}

type Turnstile = {
  render(element: HTMLElement, options: { sitekey: string, callback: (token: string) => void }): string
  remove(id: string): void
}
watchEffect(cleanup => {
  const prompt = challenge.value
  const element = verification.value
  if (rebuilding.value || !prompt || !element) return
  const host = window as Window & { turnstile?: Turnstile }
  let widget: string | undefined
  const render = () => {
    widget = host.turnstile!.render(element, {
      sitekey: prompt.key,
      callback: token => {
        if (challenge.value === prompt) void boot(token)
      },
    })
  }
  const script = document.createElement('script')
  cleanup(() => {
    script.onload = null
    script.onerror = null
    if (widget) host.turnstile?.remove(widget)
  })
  if (host.turnstile) return render()
  script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
  script.onload = render
  script.onerror = () => { error.value = '人机验证组件加载失败，请重新加载。' }
  document.head.append(script)
})

onMounted(() => {
  const detectBackground = () => {
    customBackground.value = [null, '::after'].some(part => getComputedStyle(document.body, part).backgroundImage !== 'none')
  }
  detectBackground()
  matchMedia('(max-width: 767px)').addEventListener('change', detectBackground)
  void boot()
})
watchEffect(() => document.documentElement.classList.toggle('dark', dark.value))
</script>

<template>
  <div v-if="rebuilding || !me || challenge || error" class="boot">
    <template v-if="!rebuilding && (error || challenge)">
      <p role="alert">{{ error || '请完成人机验证。' }}</p>
      <div v-if="challenge" ref="verification" />
      <a class="btn" href="/admin#/admin">登录后台</a>
      <button class="btn" @click="boot()">重试</button>
    </template>
    <p v-else class="display">LOADING<span class="caret">_</span></p>
  </div>

  <template v-else-if="me.public_page || me.authed">
    <PixelBackdrop v-if="!customBackground" :animated="animated" />
    <header class="top">
      <div class="wrap bar">
        <RouterLink to="/" class="brand">
          <img
            v-if="config.logoUrl && !logoFailed" :src="config.logoUrl"
            class="site-logo" width="32" height="32" alt=""
            @error="logoFailed = true"
          >
          <PixelGuardian v-else :size="32" aria-hidden="true" />
          <span>{{ me.site_name || 'CF-Server-Monitor' }}</span>
        </RouterLink>
        <span v-if="!paused" class="live" :title="live ? '实时推送中' : '轮询中'">
          <i class="dot" :class="{ on: live }" />
          <span class="display">{{ live ? 'LIVE' : 'POLL' }}</span>
        </span>
        <div class="grow" />
        <button v-if="me.authed" class="btn config-button" type="button" @click="showConfigTransfer = true">主题配置</button>
        <a class="btn" href="/admin#/admin">
          <PixelIcon name="key" :size="14" />
          <span>{{ me.authed ? '后台' : '登录' }}</span>
        </a>
        <button v-if="!customBackground" class="btn icon" :title="animated ? '暂停背景动效' : '开启背景动效'" :aria-pressed="animated" @click="toggleMotion">
          {{ animated ? 'Ⅱ' : '▶' }}
        </button>
        <button class="btn icon" :title="dark ? '切换到亮色' : '切换到暗色'" @click="toggleTheme">
          <PixelIcon :name="dark ? 'sun' : 'moon'" :size="16" />
        </button>
      </div>
    </header>

    <ThemeConfigTransfer v-if="me.authed && showConfigTransfer" @close="showConfigTransfer = false" />

    <main class="wrap content">
      <p v-if="paused" class="box status">实时连接已暂停 <button class="btn" @click="paused = false">继续连接</button></p>
      <p v-if="nodesError" class="box status" role="alert">{{ nodesError }} <a href="/admin#/admin">登录后台</a></p>
      <RouterView :key="$route.path" />
      <footer class="credits">
        <a href="https://github.com/huilang-me/CF-Server-Monitor/" :title="me.version">Powered by CF-Server-Monitor {{ me.version }}</a>
        · <a href="https://github.com/Gongsc/Theme-Pixel">Theme-Pixel (MIT)</a> © Gongsc
      </footer>
    </main>
  </template>
</template>

<style scoped>
.credits { width: fit-content; margin: 28px auto 0; background: var(--bg); padding: 4px 8px; text-align: center; }
.status { padding: 12px; }
.boot {
  display: grid;
  place-items: center;
  align-content: center;
  gap: 12px;
  min-height: 100svh;
  font-size: 24px;
}

.boot p {
  margin: 0;
  font-size: var(--fs);
}

.boot .display {
  font-size: 24px;
}

.caret {
  animation: caret 1s steps(1) infinite;
}

@keyframes caret {
  50% {
    opacity: 0;
  }
}

.top {
  position: sticky;
  top: 0;
  z-index: 10;
  background: var(--bg);
  border-bottom: var(--b) solid var(--ink);
}

.bar {
  display: flex;
  align-items: center;
  gap: 12px;
  height: 56px;
}

.brand {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  font-size: 24px;
  line-height: 1;
  text-decoration: none;
}

.site-logo {
  display: block;
  width: 32px;
  height: 32px;
  object-fit: contain;
  image-rendering: auto;
}

.brand > img,
.brand > svg {
  flex-shrink: 0;
}

.brand span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.live {
  display: none;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}

@media (min-width: 560px) {
  .live {
    display: flex;
  }
}

.grow {
  flex: 1;
}

.content {
  position: relative;
  z-index: 1;
  padding-bottom: calc(clamp(48px, 8svh, 80px) + env(safe-area-inset-bottom, 0px));
}

</style>

<style>
.wrap {
  width: 100%;
  max-width: 1400px;
  margin: 0 auto;
  padding: 0 16px;
}

@media (min-width: 640px) {
  .wrap {
    padding: 0 24px;
  }
}
</style>
