<script setup>
import {onMounted,onUnmounted,ref} from 'vue'
import {offlineCalendar,networkRequest,request} from './api.js'

const state = ref({pending:[],offline:false,syncing:false})
const shellReady = ref(false), expanded = ref(false)
let timer, mounted = false
async function update() { if (mounted) state.value = await offlineCalendar.status() }
async function reconnect(event) {
  const before = await offlineCalendar.status()
  await offlineCalendar.sync(networkRequest)
  await update()
  if ((before.offline || event?.type === 'online') && !state.value.offline) window.dispatchEvent(new Event('impulse:data-changed'))
}
async function warm() {
  if (navigator.onLine === false) return
  const start = new Date(), end = new Date()
  start.setDate(start.getDate()-90)
  end.setDate(end.getDate()+180)
  try {
    await Promise.all([
      request('/tasks?'+new URLSearchParams({start:start.toISOString(),end:end.toISOString()})),
      request('/todos')
    ])
    await navigator.storage?.persist?.()
  } catch { /* The current visible range is still saved by normal requests. */ }
  await update()
}
async function discard(item) {
  if (window.confirm('Отменить локальную правку «'+item.changes.title+'»? Останется версия с сервера.')) {
    await offlineCalendar.discard(item.expected.id)
    await update()
  }
}
function exportChanges() {
  const blob = new Blob([JSON.stringify(state.value.pending,null,2)],{type:'application/json'})
  const url = URL.createObjectURL(blob), link = document.createElement('a')
  link.href=url;link.download='impulse-local-edits.json';link.click()
  setTimeout(()=>URL.revokeObjectURL(url),1000)
}
function shellUnavailable() { shellReady.value=false }
onMounted(async () => {
  mounted = true
  window.addEventListener('online',reconnect)
  window.addEventListener('offline',update)
  window.addEventListener('impulse:offline-changed',update)
  window.addEventListener('impulse:offline-unavailable',shellUnavailable)
  timer = setInterval(reconnect,30000)
  await update()
  if ('serviceWorker' in navigator) navigator.serviceWorker.ready.then(() => { if(mounted)shellReady.value=true })
  await reconnect()
  await warm()
})
onUnmounted(() => {
  mounted=false;clearInterval(timer)
  window.removeEventListener('online',reconnect)
  window.removeEventListener('offline',update)
  window.removeEventListener('impulse:offline-changed',update)
  window.removeEventListener('impulse:offline-unavailable',shellUnavailable)
})
</script>

<template>
  <aside class="offline-status" :class="{warning:state.offline || state.pending.length}">
    <button type="button" class="offline-summary" :aria-expanded="expanded" @click="expanded=!expanded">
      <span v-if="state.unavailable">Локальное хранение недоступно</span>
      <span v-else-if="state.syncing && state.pending.length">Отправляем правки…</span>
      <span v-else-if="state.pending.length">{{ state.offline ? 'Без сети · ' : '' }}Правок на устройстве: {{ state.pending.length }}</span>
      <span v-else-if="state.offline">Без сети · сохранённые события</span>
      <span v-else-if="shellReady && state.savedAt">Доступно без интернета</span>
      <span v-else>Сохраняем для работы без сети…</span>
    </button>
    <div v-if="expanded" class="offline-details">
      <p>Без сети доступны сохранённые события и задачи. Можно редактировать обычные события; создание, удаление, повторения и голосовой помощник требуют интернета.</p>
      <p v-if="state.savedAt">Сохранено: {{ new Date(state.savedAt).toLocaleString('ru-RU') }}</p>
      <p v-if="!shellReady">Для открытия приложения без сети дождитесь завершения сохранения с интернетом.</p>
      <div v-for="item in state.pending" :key="item.expected.id" class="offline-edit">
        <strong>{{ item.changes.title }}</strong>
        <p>{{ item.error || 'Изменение сохранено на этом устройстве и ожидает отправки.' }}</p>
        <button type="button" :disabled="state.syncing" @click="discard(item)">Отменить локальную правку</button>
      </div>
      <div v-if="state.pending.length" class="offline-actions">
        <button type="button" :disabled="state.offline || state.syncing" @click="reconnect">Отправить правки</button>
        <button type="button" @click="exportChanges">Скачать копию правок</button>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.offline-status{position:fixed;bottom:8px;right:8px;z-index:80;max-width:calc(100vw - 16px);font-size:11px;color:#52685b}
.offline-summary{padding:5px 9px;border:1px solid #d5dfd6;border-radius:12px;background:#f2f6ee;box-shadow:0 1px 4px #211b2812;color:inherit;font:inherit}
.warning{color:#8b4422}.warning .offline-summary{background:#fff0d9;border-color:#edcdaa}
.offline-details{position:absolute;bottom:34px;right:0;width:340px;max-width:calc(100vw - 16px);max-height:65dvh;overflow:auto;background:#fffcf5;color:#2a2530;padding:14px;border:1px solid #dfd7ce;border-radius:12px;box-shadow:0 5px 24px #211b2830;font-size:13px}
.offline-details p{margin:0 0 10px;line-height:1.5}.offline-details button{font:inherit;padding:7px 9px;border:1px solid #d8d2c9;border-radius:7px;background:#fffaf3;color:inherit}
.offline-edit{border-top:1px solid #e3dcd4;padding:10px 0;overflow-wrap:anywhere}.offline-edit p{margin-top:5px}.offline-actions{display:flex;gap:8px;flex-wrap:wrap}
</style>
