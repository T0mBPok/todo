<script setup>
import { commandReady, initialChoice, needsScope, executionChoices } from './shared/commandChoices.js'
import { errorMessage } from './shared/errors.js'
const props=defineProps({refreshToken:{type:Number,default:0}})
import { onMounted, nextTick, ref, computed, watch } from 'vue'
import { confirmPlan } from './entities/plans/api'
import { listTasks } from './entities/tasks/api'
import { offlineCalendar, request, localDate } from './shared/api'
import { dateKey, fromKey, addDays, monthDays, moveDate, visibleRange } from './shared/calendar'
import MicIcon from './features/voice/MicIcon.vue'
import { useVoiceInput } from './features/voice/useVoiceInput'
import AssistantDrawer from './features/voice/AssistantDrawer.vue'
import TodoVoicePanel from './entities/todos/TodoVoicePanel.vue'
import {todoCalendarItems} from './entities/todos/calendar.js'
import PlanEditor from './entities/plans/PlanEditor.vue'
import TaskCalendar from './entities/tasks/TaskCalendar.vue'
import CalendarViewPicker from './shared/CalendarViewPicker.vue'
import MenuIcon from './shared/MenuIcon.vue'
import BalanceSuggestions from './features/balance/BalanceSuggestions.vue'
const commandHistory=ref([])
const command=ref(null), choices=ref([]), contextTask=ref(null)
const planEditor = ref(null)
const clearCalendarDraft = ref(null)
const clearScopes = ref({})
const clearExcluded = ref([])
const bulkDelete = computed(() => command.value?.operations?.every(op=>op.instruction.operation==='delete' && op.candidates.length===1 && !op.candidates[0].recurrence && !op.candidates[0].series_parent_id) && (command.value.operations.length>1 || command.value.operations.some(op=>op.bulk_delete)))
function excludeDeletion(index) { choices.value[index].skip=true }
function excludeClear(id) { clearExcluded.value=[...clearExcluded.value,id] }
const clearReady = computed(() => clearCalendarDraft.value && (!clearCalendarDraft.value.items || clearCalendarDraft.value.items.some(item=>!clearExcluded.value.includes(item.id))) &&
  (clearCalendarDraft.value.series || []).every(item => clearScopes.value[item.series_id]))
const text = ref(''), message = ref(''), plan = ref(null), tasks = ref([]), busy = ref(false), aiReady = ref(null)
const lastTranscript = ref(''), normalizedText = ref(''), savedTasks = ref([])
const autoSave = ref(true), modelName = ref('qwen3.5:4b'), aiProvider=ref(null)
const voiceOpen=ref(false), view=ref(window.innerWidth < 760 ? 'day' : 'week'), calendar=ref(null), sidebarOpen=ref(false)
const assistantTab = ref('voice')
const quickMode=ref(false)
const calendarSurface=ref(null)
let calendarMotion, sidebarMotionVersion=0
watch(sidebarOpen, async () => {
  const version=++sidebarMotionVersion
  if (!calendarSurface.value || window.innerWidth<=760) return
  calendarMotion?.cancel()
  const before=calendarSurface.value.getBoundingClientRect().left
  await nextTick()
  if (!calendarSurface.value || version!==sidebarMotionVersion) return
  const offset=before-calendarSurface.value.getBoundingClientRect().left
  if (!offset || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  calendarMotion=calendarSurface.value.animate([
    {transform:'translate3d('+offset+'px,0,0)'},{transform:'translate3d(0,0,0)'}
  ],{duration:220,easing:'cubic-bezier(.2,.8,.2,1)'})
})

const voiceTrigger=ref(null)
const day = ref(localDate(new Date()).slice(0,10))
const monthLabel=computed(()=>fromKey(day.value).toLocaleDateString('ru-RU',{month:'long',year:'numeric'}))
const shortMonthLabel=computed(()=>fromKey(day.value).toLocaleDateString('ru-RU',{month:'short',year:'numeric'}).replace(' г.',''))
const miniDays=computed(()=>monthDays(fromKey(day.value)))
const todayKey=dateKey(new Date())
function navigate(amount) { day.value=moveDate(day.value,amount,view.value) }
function miniMonth(amount) { day.value=moveDate(day.value,amount,'month') }
function selectCalendarDay(value) {
  day.value = value
  if (window.innerWidth < 760) sidebarOpen.value = false
}
function createCalendarEvent() {
  calendar.value?.add()
  if (window.innerWidth < 760) sidebarOpen.value = false
}
function closeVoice() { quickMode.value=true; voiceOpen.value=false }
const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
const { supported, listening, processing, starting, toggle, cancel, audioUrl, rawTranscript, engineName, elapsed, recordSeconds } = useVoiceInput({ text, onComplete: transcriptReady, onError: showVoiceError })
async function transcriptReady({ commandText } = {}) {
  lastTranscript.value = rawTranscript.value
  normalizedText.value = text.value
  assistantTab.value = 'voice'
  voiceOpen.value = true
  quickMode.value = false
  await generate(true, commandText)
}
function showVoiceError(value) { message.value=value; assistantTab.value='voice'; voiceOpen.value=true }
async function quickMic() {
  if(busy.value || processing.value || starting.value) return
  if(!supported) {showVoiceError('Запись недоступна в этом браузере. Можно ввести текст.');return}
  quickMode.value=true
  if(!listening.value) {text.value='';savedTasks.value=[];message.value=''}
  await toggle()
}
function cancelQuick() { cancel();text.value='';message.value='Запись отменена. Задачи не добавлены.' }
async function recordWithCalendar() {
  await quickMic()
  if (listening.value) voiceOpen.value = false
}
const todos=ref([])
const calendarItems=computed(()=>[...tasks.value,...todoCalendarItems(todos.value)])
async function todosChanged(changed=[]) {
  const scheduled=changed.find(todo=>todo.scheduled_date)
  if(scheduled)day.value=scheduled.scheduled_at?localDate(scheduled.scheduled_at).slice(0,10):scheduled.scheduled_date
  await nextTick()
  await refreshSafely()
}
const taskRange = ref(null)
function updateTaskRange(range) { taskRange.value = range }
let refreshVersion=0
async function refresh() {
  const version=++refreshVersion
  await Promise.all([
    listTasks(taskRange.value || visibleRange(day.value,view.value)).then(result=>{if(version===refreshVersion)tasks.value=result}),
    request('/todos').then(result=>{if(version===refreshVersion)todos.value=result})
  ])
}
watch(taskRange,()=>refreshSafely())
async function refreshSafely() { try { await refresh() } catch (error) { message.value = errorMessage(error) } }
function readyCommand() {
  return commandReady(command.value, choices.value)
}
async function executeCommand() {
  if(!readyCommand()) { message.value='Выбери задачу и область изменения.'; return }
  busy.value=true
  try {
    const result=await request(`/commands/${command.value.id}/execute`,'POST',{choices:executionChoices(command.value, choices.value)})
    message.value=result.note; savedTasks.value=result.tasks; command.value=null
    if(result.tasks.length) {contextTask.value=result.tasks[0];day.value=localDate(result.tasks[0].start).slice(0,10)}
    await refreshSafely()
  } catch(error) { showVoiceError(errorMessage(error)) }
  finally {busy.value=false;if(quickMode.value && (command.value || plan.value)) voiceOpen.value=true}
}
function cancelCalendarClear() {
  clearCalendarDraft.value = null
  clearScopes.value = {}
  text.value = ''
  message.value = 'Очистка отменена.'
}

function chooseClearScopes(scope) {
  clearScopes.value = Object.fromEntries((clearCalendarDraft.value.series || [])
    .filter(item => scope === 'series' || item.occurrence_start)
    .map(item => [item.series_id, scope]))
}

async function confirmCalendarClear() {
  if (busy.value || !clearReady.value) return
  busy.value = true
  try {
    const choices = (clearCalendarDraft.value.series || []).map(item => ({
      series_id: item.series_id, scope: clearScopes.value[item.series_id]
    }))
    const result = await request(`/commands/${clearCalendarDraft.value.id}/clear-calendar`, 'POST', { choices, exclude_ids:clearExcluded.value })
    clearCalendarDraft.value = null
    savedTasks.value = []
    contextTask.value = null
    message.value = result.note
    await refreshSafely()
  } catch (error) {
    if (error.status === 409) clearCalendarDraft.value = null
    showVoiceError(errorMessage(error))
  } finally {
    busy.value = false
  }
}

async function generate(fromVoice = false, voiceCommand = '') {
  if(busy.value || !text.value.trim()) return
  const utterance=(fromVoice && voiceCommand ? voiceCommand : text.value).trim(), lower=utterance.toLowerCase()
  lastTranscript.value=fromVoice?rawTranscript.value:utterance
  if (clearCalendarDraft.value) {
    if (/^(отмена|отмени|не надо)[.! ]*$/.test(lower)) {
      cancelCalendarClear()
      return
    }
    if (/^(?:все|всё) серии целиком[.! ]*$/.test(lower) || /^по одному повторению[.! ]*$/.test(lower)) {
      chooseClearScopes(lower.startsWith('по одному') ? 'occurrence' : 'series')
      text.value = ''
      message.value = clearReady.value ? 'Область удаления выбрана. Подтверди очистку.' : 'Укажи область удаления для оставшихся серий.'
      return
    }
    if (/^подтверждаю очистку календаря[.! ]*$/.test(lower)) {
      if (!clearReady.value) {
        text.value = ''
        message.value = 'Выбери одно повторение или всю серию для каждого события.'
        return
      }
      await confirmCalendarClear()
      return
    }
    if (/^(да|подтверждаю|подтверди|сохрани|выполни)[.! ]*$/.test(lower)) {
      text.value = ''
      message.value = 'Нажми «Подтвердить удаление» или скажи «подтверждаю очистку календаря».'
      voiceOpen.value = true
      return
    }
    clearCalendarDraft.value = null
  }
  if(command.value) {
    if(/^(отмена|отмени|не надо|отменить)[.! ]*$/.test(lower)) {command.value=null;text.value='';message.value='Команда отменена.';return}
    const reply = lower.replace(/[.!? ]+$/, '')
    const scopeReply = reply.replace(/^подтверждаю\s+/, '')
    const ordinal = reply.match(/^(?:(?:выбери|вариант)\s+)?([1-9]|первый|второй|третий|четв[её]ртый|пятый)(?:\s+вариант)?$/)
    const scope = /^(?:с (?:этого|выбранного|завтрашнего) дня(?: и дальше)?|это и последующие(?: события| повторения)?)$/.test(scopeReply) ? 'future' : /^(?:всю серию|вся серия|вс[её] повторения|вс[её] события)$/.test(scopeReply)
      ? 'series'
      : /^(?:только )?(?:это событие|одно событие|это повторение|одно повторение)$/.test(scopeReply) ? 'occurrence' : null
    const confirmed = /^(?:подтверждаю|подтверди|выполни|примени|сохрани)$/.test(reply) ||
      (scope && reply.startsWith('подтверждаю '))
    const selectAll = /^(?:(?:выбери|удали) )?(?:оба|обе|оба события|обе пары|все варианты|все найденные(?: события)?)$/.test(reply)
    if (ordinal || scope || confirmed || selectAll) {
      if(selectAll) command.value.operations.forEach((op,i)=>{if(op.instruction.operation==='delete') choices.value[i].candidates=op.candidates.map((_,n)=>n)})
      const pending=choices.value.findIndex(c=>c.candidate===null)
      if(ordinal && pending>=0) {
        const selected = ordinal[1]
        const index = /^\d$/.test(selected) ? Number(selected) - 1 : ['перв','втор','трет','четв','пят'].findIndex(word => selected.startsWith(word))
        if(index>=0 && index<command.value.operations[pending].candidates.length) { choices.value[pending].candidate=index; if(command.value.operations[pending].instruction.operation==='delete') choices.value[pending].candidates=[index] }
      }
      if(scope) choices.value.forEach((c,i)=>{if(scope!=='future' || command.value.operations[i].instruction.operation==='delete') c.scope=scope})
      text.value=''
      if(readyCommand() && ((autoSave.value && !command.value.operations.some(o=>o.requires_confirmation)) || confirmed)) await executeCommand();else {message.value='Выбери вариант и область изменения, затем скажи «подтверждаю».';voiceOpen.value=true}
      return
    }
    command.value=null
  }
  if(plan.value && /^(подтверждаю|сохрани|сохранить|добавь в календарь)[.! ]*$/.test(lower)) {
    await planEditor.value?.save()
    return
  }
  if(plan.value && /^(отмена|отмени|не надо)[.! ]*$/.test(lower)) {plan.value=null;text.value='';message.value='План отменён.';return}
  normalizedText.value='';savedTasks.value=[];busy.value=true;plan.value=null;message.value='Разбираю команду…'
  try {
    const range=calendar.value?.getVisibleRange() || visibleRange(day.value,view.value)
    const response=await request('/commands','POST',{text:utterance,timezone,context_task_id:contextTask.value?.id||null,context_occurrence_start:contextTask.value?.occurrence_start||null,calendar_start:range.start,calendar_end:range.end,history:commandHistory.value})
    commandHistory.value=[...commandHistory.value,{role:'user',text:utterance.slice(0,1500)},{role:'assistant',text:(response.note||response.plan?.note||'').slice(0,1500)}].slice(-8)
    if (response.kind === 'calendar_clear') {
      clearCalendarDraft.value = response
      clearExcluded.value=[]
      clearScopes.value = Object.fromEntries((response.items ? response.series||[] : []).map(item=>[item.series_id,'series']))
      message.value = ''
      voiceOpen.value = true
    } else if(response.kind==='command') {
      command.value=response
      choices.value=response.operations.map(o=>initialChoice(o,o.instruction.scope==='unspecified'?(response.operations.every(op=>op.instruction.operation==='delete' && op.candidates.length===1) && response.operations.length>1?'occurrence':null):o.instruction.scope))
      message.value=response.note
      busy.value=false
      if(autoSave.value && readyCommand() && !response.operations.some(o=>o.requires_confirmation)) await executeCommand()
    } else {
      const result=response.plan;plan.value=result;normalizedText.value=result.normalized_text||''
      if (normalizedText.value.trim()) text.value = normalizedText.value
      if(autoSave.value && result.tasks.length > 0 && !result.review?.length) {savedTasks.value=await confirmPlan(result.id,result.tasks);contextTask.value=savedTasks.value.length===1?savedTasks.value[0]:null;await saved(localDate(result.tasks[0].start).slice(0,10))}
      else {message.value='Проверь предложенные события перед сохранением.';voiceOpen.value=true}
    }
  } catch(error) {commandHistory.value=[...commandHistory.value,{role:'user',text:utterance.slice(0,1500)},{role:'assistant',text:errorMessage(error).slice(0,1500)}].slice(-8);showVoiceError(errorMessage(error))}
  finally {busy.value=false;if(quickMode.value && (command.value || plan.value)) voiceOpen.value=true}
}
function submitText() { cancel(); generate(false) }
function mic() { quickMode.value=false; if (!listening.value) message.value = 'Говори, затем нажми «Завершить запись».'; toggle() }
function retryTranscript() { text.value = normalizedText.value || rawTranscript.value || lastTranscript.value; message.value = 'Исправь текст и отправь снова. Уже добавленные задачи можно изменить в календаре.' }
const displayTime = value => new Date(value).toLocaleString('ru-RU', { weekday:'short', day:'numeric', month:'short', hour:'2-digit', minute:'2-digit' })
async function saved(date) {
  day.value = date; plan.value = null; message.value = 'Задачи добавлены в календарь: ' + (savedTasks.value.length || 1) + '.'
  await refreshSafely()
}
async function savedFromPreview(date, events) {
  savedTasks.value = events
  contextTask.value = events.length === 1 ? events[0] : null
  await saved(date)
}

onMounted(async () => {
  await refreshSafely()
  try { const state = await request('/health'); aiReady.value = state.ai_configured; modelName.value = state.ai_model; aiProvider.value = state.ai_provider }
  catch (error) { if (!(await offlineCalendar.status()).offline) message.value = errorMessage(error) }
})
watch(()=>props.refreshToken,()=>refreshSafely())
</script>
<template>
  <div class="calendar-app">
    <Teleport defer to="#calendar-toolbar-host">
    <div class="app-toolbar" role="group" aria-label="Управление календарём">
      <button class="icon-button menu-button" aria-label="Показать или скрыть боковую панель" :aria-expanded="sidebarOpen" aria-controls="calendar-sidebar" @click="sidebarOpen=!sidebarOpen"><MenuIcon :open="sidebarOpen" /></button>
      <div class="calendar-section-label">ТВОЁ ВРЕМЯ</div>
      <button class="outline-button today-button" aria-label="Сегодня" title="Сегодня" @click="day=todayKey"><span class="today-label">Сегодня</span><span class="today-number" aria-hidden="true">{{ new Date().getDate() }}</span></button>
      <div class="navigation-arrows"><button class="icon-button" aria-label="Предыдущий период" @click="navigate(-1)">‹</button><button class="icon-button" aria-label="Следующий период" @click="navigate(1)">›</button></div>
      <h1 class="period-title" :aria-label="monthLabel"><span class="full-month" aria-hidden="true">{{ monthLabel }}</span><span class="short-month" aria-hidden="true">{{ shortMonthLabel }}</span></h1>
      <div class="toolbar-spacer"></div>
      <button ref="voiceTrigger" class="assistant-trigger" aria-label="Открыть меню ИИ" :aria-expanded="voiceOpen" @click="voiceOpen=!voiceOpen"><MenuIcon :open="voiceOpen" /><span>Помощник</span><i></i></button>
      <CalendarViewPicker v-model="view" />
    </div>
    </Teleport>
    <div :class="['app-content',{'sidebar-collapsed':!sidebarOpen}]">
      <Transition name="sidebar"><aside v-if="sidebarOpen" id="calendar-sidebar" class="calendar-sidebar" @keydown.esc="sidebarOpen=false">
        <p class="sidebar-kicker">РАБОЧАЯ ОБЛАСТЬ</p><button class="create-button" @click="createCalendarEvent"><span>＋</span>Событие</button>
        <section class="mini-calendar"><div class="mini-heading"><b>{{ monthLabel }}</b><div><button class="icon-button" aria-label="Предыдущий месяц" @click="miniMonth(-1)">‹</button><button class="icon-button" aria-label="Следующий месяц" @click="miniMonth(1)">›</button></div></div><div class="mini-weekdays"><span v-for="(w,i) in ['П','В','С','Ч','П','С','В']" :key="i">{{ w }}</span></div><div class="mini-days"><button v-for="d in miniDays" :key="dateKey(d)" :class="{'muted':d.getMonth()!==fromKey(day).getMonth(),'selected':dateKey(d)===day,'today':dateKey(d)===todayKey}" @click="selectCalendarDay(dateKey(d))">{{ d.getDate() }}</button></div></section>
        <div class="sidebar-section"><h2>Мои календари <span>⌃</span></h2><div class="calendar-label"><span class="calendar-checkbox">✓</span>Мои задачи</div></div>

      </aside></Transition>
      <Transition name="sidebar-shade"><button v-if="sidebarOpen" class="sidebar-scrim" aria-label="Закрыть боковую панель" @click="sidebarOpen=false"></button></Transition>
      <div ref="calendarSurface" class="calendar-with-suggestions"><TaskCalendar ref="calendar" :tasks="calendarItems" v-model:day="day" :view="view" @range-change="updateTaskRange" @select-task="contextTask=$event.entity==='todo'?null:$event" @view-day="view='day'" @refresh="refreshSafely" @error="message=$event;voiceOpen=true" /></div>
    </div>
    <div v-if="message && !voiceOpen && !listening && !processing && !starting && !busy" class="calendar-toast" role="status"><span>{{ message }}</span><button aria-label="Закрыть сообщение" @click="message=''">×</button></div>
    <div v-if="!voiceOpen && (listening||starting||processing||busy)" class="quick-voice-bar" role="status" aria-live="polite"><span :class="['quick-status-dot',{'recording':listening}]"></span><div><strong>{{ listening?'Идёт запись · '+recordSeconds+' с':starting?'Подключаю микрофон…':processing?'Распознаю речь…':'Обрабатываю команду…' }}</strong><small>{{ listening?'Календарь перед глазами. Нажми «Стоп», когда закончишь.':'Можно продолжать смотреть календарь' }}</small></div><button v-if="listening" class="quick-finish" @click="quickMic">Стоп</button><button v-if="listening||starting" class="icon-button" aria-label="Отменить быструю запись" @click="cancelQuick">×</button><button class="quick-details" @click="voiceOpen=true">Панель</button></div>
    <AssistantDrawer :open="voiceOpen" title="Помощник" @close="closeVoice">
      <nav class="assistant-tabs" aria-label="Действия с ИИ">
        <button :class="{active:assistantTab==='voice'}" @click="assistantTab='voice'">События</button>
        <button :class="{active:assistantTab==='todos'}" @click="assistantTab='todos'">Задачи</button>
        <button :class="{active:assistantTab==='balance'}" @click="assistantTab='balance'">Разгрузить день</button>
      </nav>
      <button v-if="assistantTab==='todos'" class="outline-button" @click="calendar?.addTodo()">Добавить задачу вручную</button>
      <TodoVoicePanel v-if="assistantTab==='todos'" @changed="todosChanged"/>
      <BalanceSuggestions v-if="voiceOpen && assistantTab==='balance'" :tasks="tasks" @applied="message=$event;refreshSafely()" />
      <div v-show="assistantTab==='voice'" class="voice-window-body">
        <div class="assistant-quick-actions">
          <button class="primary-button" :disabled="busy||processing||starting" @click="recordWithCalendar"><MicIcon />Записать, глядя на календарь</button>
        </div>
        <div v-if="aiReady===false" class="notice">ИИ не настроен или недоступен. Проверь настройки выбранного провайдера.</div>
        <button :class="['record-main-button',{'recording':listening}]" :disabled="!supported||busy||processing||starting" @click="mic"><span class="mic-symbol"><template v-if="listening">■</template><MicIcon v-else /></span><b>{{ processing?'Распознаю речь…':starting?'Подключаю микрофон…':listening?'Завершить запись':'Нажми и говори' }}</b><small>{{ listening?recordSeconds+' с · до 90 секунд':'Например: «Каждый вторник в 18:00 тренировка»' }}</small></button>
        <button v-if="listening||starting||processing" class="cancel-record-button panel-cancel-record" @click="cancelQuick">× Отменить запись</button>
        <form @submit.prevent="submitText"><label>Что нужно сделать?<textarea class="voice-command-text" v-model="text" :disabled="busy||listening||processing||starting" required maxlength="6000" placeholder="Можно продиктовать или написать здесь…"></textarea></label><label class="auto-save"><input v-model="autoSave" type="checkbox" :disabled="busy||listening||processing||starting">Автоматически выполнять однозначные команды</label><button class="primary-button voice-submit" :disabled="busy||listening||processing||starting||!text.trim()">{{ busy?'Составляю расписание…':autoSave?'Выполнить команду':'Показать результат' }}</button></form>
        <p v-if="!supported" class="notice">Запись недоступна в этом браузере. Можно ввести текст.</p>
        <p v-if="message||processing" class="voice-status" role="status" aria-live="polite">{{ processing?'Распознаю запись локально…':message }}</p>
        <section v-if="clearCalendarDraft" class="preview calendar-clear-review" aria-labelledby="calendar-clear-title">
          <h3 id="calendar-clear-title">{{ clearCalendarDraft.note }}</h3>
          <div v-if="clearCalendarDraft.items" class="delete-list"><p>Удалить все перечисленные дела? Повторяющиеся серии будут удалены целиком.</p><article v-for="item in clearCalendarDraft.items.filter(item=>!clearExcluded.includes(item.id))" :key="item.id" class="delete-chip"><div><strong>{{ item.title }}</strong><small>{{ displayTime(item.start) }}{{ item.series?' · Вся серия':'' }}</small></div><button type="button" :aria-label="'Исключить '+item.title" @click="excludeClear(item.id)" :disabled="busy">×</button></article></div>
          <template v-else><p>Разовых событий к удалению: {{ clearCalendarDraft.ordinary }}.</p>
          <div v-if="clearCalendarDraft.series?.length > 1">
            <button type="button" class="link" :disabled="busy" @click="chooseClearScopes('occurrence')">По одному повторению</button>
            <button type="button" class="link" :disabled="busy" @click="chooseClearScopes('series')">Все серии целиком</button>
          </div>
          <fieldset v-for="item in clearCalendarDraft.series" :key="item.series_id" :disabled="busy">
            <legend>{{ item.title }}</legend>
            <label v-if="item.occurrence_start">
              <input type="radio" :name="'clear-' + item.series_id" v-model="clearScopes[item.series_id]" value="occurrence">
              Только {{ displayTime(item.occurrence_start) }}
            </label>
            <label>
              <input type="radio" :name="'clear-' + item.series_id" v-model="clearScopes[item.series_id]" value="series">
              Вся серия
            </label>
          </fieldset>
          </template><p>Можно сказать «подтверждаю очистку календаря».</p>
          <div>
            <button type="button" class="outline-button" :disabled="busy" @click="cancelCalendarClear">Отмена</button>
            <button type="button" class="calendar-clear-button" :disabled="busy || !clearReady" @click="confirmCalendarClear">Подтвердить удаление</button>
          </div>
        </section>
        <section v-if="audioUrl||lastTranscript" class="speech-result"><div class="result-heading"><h3>{{ audioUrl?'Твоя запись':'Исходный текст' }}</h3><span v-if="engineName" class="engine-badge">{{ engineName }}<template v-if="elapsed"> · {{ elapsed }} с</template></span></div><audio v-if="audioUrl" :src="audioUrl" controls preload="metadata" aria-label="Прослушать последнюю запись"></audio><details v-if="rawTranscript||lastTranscript"><summary>Расшифровка и исправления</summary><h4>Распознано из аудио</h4><p>{{ rawTranscript||lastTranscript }}</p><button class="link" :disabled="busy" @click="retryTranscript">Исправить текст</button></details></section>
        <section v-if="savedTasks.length" class="saved-results"><h3>Результат: {{ savedTasks.length }}</h3><article v-for="task in savedTasks" :key="task.id" class="saved-event"><span class="saved-check">✓</span><div><strong>{{ task.title }}<span v-if="task.recurrence" class="repeat-badge"> ↻ {{ task.recurrence.frequency==='weekly'?'Каждую неделю':'Каждый день' }}</span></strong><small>{{ displayTime(task.start) }} — {{ displayTime(task.end) }}</small><p v-if="task.description">{{ task.description }}</p></div></article><button class="outline-button" @click="closeVoice">Посмотреть в календаре</button></section>
        <section v-if="command" class="preview command-review"><h3>Подтверждение команды</h3><p>{{ command.note }}</p><div v-if="bulkDelete" class="delete-list"><p>Удалить все перечисленные дела? Крестик исключает событие из удаления.</p><template v-for="(op,i) in command.operations" :key="i"><article v-if="!choices[i].skip" class="delete-chip"><div><strong>{{ op.candidates[0].title }}</strong><small>{{ displayTime(op.candidates[0].start) }}{{ op.candidates[0].recurrence?' · Только это повторение':'' }}</small></div><button type="button" :disabled="busy" :aria-label="'Исключить '+op.candidates[0].title" @click="excludeDeletion(i)">×</button></article></template></div><template v-else><p>Для удаления можно отметить несколько событий. Голосом: «оба события», «с этого дня и дальше», «всю серию», «подтверждаю» или «отмена».</p><article v-for="(op,i) in command.operations" :key="i" class="draft"><h4>{{ op.instruction.operation==='create'?'Добавить':op.instruction.operation==='delete'?'Удалить':'Изменить' }}: {{ op.instruction.target || 'Выбранная задача' }}</h4><button v-if="op.instruction.operation==='delete' && op.candidates.length>1" type="button" class="outline-button" :disabled="busy" @click="choices[i].candidates=op.candidates.map((_,n)=>n)">Выбрать все</button><label v-for="(candidate,n) in op.candidates" :key="candidate.occurrence_id||candidate.id"><input v-if="op.instruction.operation==='delete'" type="checkbox" v-model="choices[i].candidates" :value="n" :disabled="busy"><input v-else type="radio" :name="'candidate-'+i" v-model="choices[i].candidate" :value="n" :disabled="busy">{{ n+1 }}. {{ candidate.title }} · {{ displayTime(candidate.start) }}</label><p v-if="op.instruction.new_recurrence">Повторение: {{ op.instruction.new_recurrence==='weekly'?'каждую неделю':'каждый день' }} · без окончания. Дата, время и описание сохраняются.</p><p v-if="op.instruction.new_title">Название: {{ op.instruction.new_title }}</p><p v-if="op.instruction.new_time || op.instruction.new_date_reference">Новое время: {{ op.instruction.new_date_reference }} {{ op.instruction.new_time }}</p><p v-if="op.instruction.description!==null">{{ op.instruction.append_description?'Добавить в описание':'Описание' }}: {{ op.instruction.description }}</p><fieldset v-if="needsScope(op, choices[i])"><legend>Какие повторения?</legend><label><input type="radio" v-model="choices[i].scope" value="occurrence">Только выбранные повторения</label><label v-if="op.instruction.operation==='delete'"><input type="radio" v-model="choices[i].scope" value="future">С выбранного дня и дальше · предыдущие сохранить</label><label><input type="radio" v-model="choices[i].scope" value="series">Все повторения выбранных событий</label></fieldset></article></template><button class="primary-button" :disabled="busy || !readyCommand()" @click="executeCommand">Подтвердить</button><button class="outline-button" :disabled="busy" @click="command=null;text='';message='Команда отменена.'">Отмена</button></section>
        <PlanEditor v-if="plan&&!busy" ref="planEditor" :key="plan.id" :plan="plan" @saved="savedFromPreview" @error="message=$event" />
      </div></AssistantDrawer>
  </div>
</template>

<style scoped>
.delete-list { display:grid; gap:8px; margin:12px 0; }
.delete-chip { display:flex; align-items:center; gap:12px; padding:12px 14px; border:1px solid #eaded5; border-radius:12px; background:#fff9f3; }
.delete-chip>div { flex:1; min-width:0; }
.delete-chip strong,.delete-chip small { display:block; overflow-wrap:anywhere; }
.delete-chip small { color:var(--muted); margin-top:4px; }
.delete-chip button { width:32px; height:32px; flex-shrink:0; border-radius:50%; font-size:24px; color:#a94a22; }
.voice-window-body .voice-command-text {
  height: 300px;
  min-height: 240px;
  line-height: 1.55;
  resize: vertical;
}
@media (max-width: 760px) {
  .voice-window-body .voice-command-text { height: 260px; min-height: 210px; }
}

.calendar-clear-review { margin: 12px 0 16px; padding: 12px; border: 1px solid #e9c9bd; border-radius: 8px; background: #fff6f1; }
.calendar-clear-review p { margin: 5px 0 10px; color: var(--muted); font-size: 12px; }
.calendar-clear-review > div { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: 8px; }
.calendar-clear-review fieldset { margin: 10px 0; padding: 4px 10px 7px; min-width: 0; border: 1px solid #e9c9bd; border-radius: 7px; }
.calendar-clear-review fieldset label { display: flex; align-items: center; gap: 8px; margin: 6px 0 0; font-weight: 400; }
.calendar-clear-review fieldset input { width: auto; margin: 0; }
.calendar-clear-button { padding: 8px 12px; border-radius: 7px; background: #a03226; color: white; font-weight: 600; }
</style>
