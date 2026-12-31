import { shallowRef } from 'vue'
import type { Me } from './types'

export const me = shallowRef<Me | null>(null)
