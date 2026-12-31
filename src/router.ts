import { createRouter, createWebHashHistory } from 'vue-router'
import HomeView from '@/views/HomeView.vue'

export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', name: 'home', component: HomeView },
    { path: '/server/:id', name: 'node', component: () => import('@/views/NodeView.vue'), props: true },
  ],
  scrollBehavior: (_to, _from, saved) => saved ?? { top: 0 },
})
