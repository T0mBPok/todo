import { AppError, publicMessage } from './errors.js'
import {createOfflineCalendar} from './offlineCalendar.js'
import {offlineStore} from './offlineStore.js'
export { errorMessage } from './errors.js'

export const offlineCalendar = createOfflineCalendar({store:offlineStore,notify:changed => {
  window.dispatchEvent(new Event('impulse:offline-changed'))
  if (changed) window.dispatchEvent(new Event('impulse:data-changed'))
},notifyAccount:user => window.dispatchEvent(new CustomEvent('impulse:account-verified',{detail:user}))})

export async function networkRequest(path, method = 'GET', body) {
  let response
  const controller = method === 'GET' ? new AbortController() : null
  const timeout = controller ? setTimeout(() => controller.abort(),8000) : null
  try {
    response = await fetch('/api' + path, {
      method, headers: { 'Content-Type': 'application/json' },
      signal:controller?.signal,
      body: body === undefined ? undefined : JSON.stringify(body)
    })
  } catch (_) {
    const error = new AppError('Не удалось связаться с сервисом. Проверьте интернет и попробуйте ещё раз.')
    error.network = true
    throw error
  } finally { if (timeout !== null) clearTimeout(timeout) }
  return readApiResponse(response)
}
export function request(path, method = 'GET', body) {
  return offlineCalendar.request(path,method,body,networkRequest)
}
export async function readApiResponse(response, fallback = 'Не удалось выполнить действие. Попробуйте ещё раз.') {
  if (response.status === 204) return null
  if (response.ok) {
    try { return await response.json() }
    catch (_) { throw new AppError('Не удалось прочитать ответ сервиса. Попробуйте ещё раз.', 502) }
  }
  const result = await response.json().catch(() => null)
  throw new AppError(publicMessage(result?.detail, response.status, fallback), response.status)
}
export function localDate(value) {
  const date = new Date(value)
  return new Date(date - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}
export function taskPayload(task) {
  return { is_fixed: !!task.is_fixed, category: task.category || 'important_not_urgent', title: task.title, description: task.description || "", start: new Date(task.start).toISOString(), end: new Date(task.end).toISOString(), recurrence: task.recurrence || (['daily','weekly'].includes(task.repeat) ? {frequency:task.repeat,timezone:Intl.DateTimeFormat().resolvedOptions().timeZone} : null) }
}
