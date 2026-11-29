<script setup>
import {onMounted, onUnmounted, ref} from 'vue'

const supported = ref(false)
const active = ref(false)
const error = ref('')
function update() { active.value = Boolean(document.fullscreenElement) }
onMounted(() => {
  supported.value = Boolean(document.fullscreenEnabled && document.documentElement.requestFullscreen)
  update()
  document.addEventListener('fullscreenchange', update)
})
onUnmounted(() => document.removeEventListener('fullscreenchange', update))

async function toggle() {
  error.value = ''
  try {
    if (document.fullscreenElement) await document.exitFullscreen()
    else await document.documentElement.requestFullscreen()
  } catch {
    error.value = 'Браузер не разрешил полноэкранный режим. Откройте Импульс непосредственно в Chrome и попробуйте снова.'
  }
}
</script>

<template>
  <button v-if="supported" type="button" :aria-pressed="active" @click="toggle">
    {{ active ? 'Выйти из полного экрана' : 'На весь экран' }}
  </button>
  <p v-if="error" class="fullscreen-error" role="alert">{{ error }}</p>
</template>

<style scoped>
.fullscreen-error { max-width:18rem; white-space:normal; font-size:.85rem; }
</style>
