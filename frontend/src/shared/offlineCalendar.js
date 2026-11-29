import {AppError} from './errors.js'

const empty = () => ({snapshots:[], todos:null, pending:{}, savedAt:null})
const ordinary = task => task && !task.recurrence && !task.series_parent_id
const overlaps = (task, range) => +new Date(task.end) > range.start && +new Date(task.start) < range.end
function rangeOf(path) {
  const query = new URL(path, 'https://impulse.local').searchParams
  if (!query.has('start') || !query.has('end')) return null
  return {start:+new Date(query.get('start')), end:+new Date(query.get('end'))}
}
const taskKey = task => task.occurrence_id || task.id

export function mergeSnapshots(snapshots) {
  const tasks = new Map()
  for (const snapshot of snapshots) {
    for (const [key, task] of tasks) if (overlaps(task, snapshot.range)) tasks.delete(key)
    for (const task of snapshot.tasks) tasks.set(taskKey(task), task)
  }
  return [...tasks.values()]
}

export function covers(snapshots, range) {
  let covered = range.start
  for (const item of snapshots.map(s => s.range).sort((a,b) => a.start-b.start)) {
    if (item.start > covered) break
    covered = Math.max(covered, item.end)
    if (covered >= range.end) return true
  }
  return false
}

// Injected storage and transport make account isolation and replay testable.
export function createOfflineCalendar({store, notify=()=>{}, notifyAccount=()=>{}, isOnline=()=>navigator.onLine !== false}) {
  let unavailable = false, syncing = false, networkDown = !isOnline(), sessionEmail = null
  const refreshing = new Map()
  let checkingAccount
  const accountKey = user => 'account:' + user.email.toLowerCase()
  async function account() {
    const user = await store.get('active-user')
    // Bind each tab to its authenticated account; never use a different tab's cache.
    if (sessionEmail && user?.email.toLowerCase() !== sessionEmail) return null
    return user
  }
  async function data(user) { return (await store.get(accountKey(user))) || empty() }
  async function update(user, fn) {
    const result = await store.update(accountKey(user), state => fn(state || empty()))
    notify()
    return result
  }
  async function remember(user) {
    sessionEmail = user.email.toLowerCase()
    await store.update('active-user', () => ({email:user.email}))
    notify()
  }
  function projected(state, range) {
    const tasks = new Map(mergeSnapshots(state.snapshots).map(task => [taskKey(task), task]))
    for (const item of Object.values(state.pending)) tasks.set(item.expected.id, {...item.expected,...item.changes})
    return [...tasks.values()].filter(task => !range || overlaps(task, range)).sort((a,b) => +new Date(a.start)-+new Date(b.start))
  }
  async function cached(path, user) {
    if (path === '/auth/me' && user) { sessionEmail = user.email.toLowerCase();return user }
    if (!user) throw new AppError('Для первого входа нужен интернет.')
    const state = await data(user)
    if (path === '/todos' && state.todos !== null) return state.todos
    if (path.startsWith('/tasks?')) {
      const range = rangeOf(path)
      if (range && covers(state.snapshots, range)) return projected(state, range)
      throw new AppError('Этот период ещё не сохранён на устройстве. Откройте его с интернетом.')
    }
    throw new AppError('Для этого действия нужен интернет. Сохранённые события доступны в календаре.')
  }
  async function saveResponse(path, result, user) {
    if (path === '/auth/me' || ['/auth/login','/auth/verify-email'].includes(path) && result?.email) {
      await remember(result)
      return result
    }
    if (!user) return result
    if (path === '/todos') await update(user, state => ({...state,todos:result,savedAt:Date.now()}))
    const range = path.startsWith('/tasks?') && rangeOf(path)
    if (range) {
      const state = await update(user, state => ({...state,
        snapshots:[...state.snapshots.filter(s => s.path !== path),{path,range,tasks:result}].slice(-40),savedAt:Date.now()}))
      return projected(state, range)
    }
    return result
  }
  async function queue(path, body, user) {
    const match = path.match(/^\/tasks\/([^/?]+)$/)
    if (!match || !user) throw new AppError('Для этого действия нужен интернет.')
    const state = await update(user, state => {
      const id = match[1], previous = state.pending[id]
      const expected = previous?.expected || mergeSnapshots(state.snapshots).find(task => task.id === id)
      if (!ordinary(expected) || body.recurrence) throw new AppError('Без интернета можно редактировать обычные события. Для повторяющихся нужен интернет.')
      const start = +new Date(body.start), end = +new Date(body.end)
      if (!body.title?.trim() || body.title.trim().length>200 || (body.description || '').length>5000 || !Number.isFinite(start) || !Number.isFinite(end) || end<=start)
        throw new AppError('Проверьте название и время события: окончание должно быть позже начала.')
      return {...state,pending:{...state.pending,[id]:{expected,changes:body,version:(previous?.version || 0)+1,error:previous?.error || ''}}}
    })
    const item = state.pending[match[1]]
    return {...item.expected,...item.changes}
  }

  async function verifiedAccount(user, send) {
    if (!checkingAccount) checkingAccount = (async () => {
      try {
        const current = await send('/auth/me','GET')
        networkDown = false
        const active = await store.get('active-user')
        if (active?.email.toLowerCase() === user.email.toLowerCase()) {
          await remember(current)
          notifyAccount(current)
        }
        return current
      } catch (error) {
        const active = await store.get('active-user')
        if (error.status === 401 && active?.email.toLowerCase() === user.email.toLowerCase()) notifyAccount(null)
        throw error
      }
    })().finally(() => { checkingAccount = null })
    const current = await checkingAccount
    return current.email.toLowerCase() === user.email.toLowerCase()
  }

  function revalidate(path, user, send) {
    const key = accountKey(user) + ':' + path
    if (refreshing.has(key)) return
    const work = (async () => {
      try {
        if (!(await verifiedAccount(user,send)) || path === '/auth/me') return
        const result = await send(path,'GET')
        const active = await account()
        if (active?.email.toLowerCase() !== user.email.toLowerCase()) return
        const state = await data(user)
        const range = rangeOf(path)
        const previous = path === '/todos' ? state.todos :
          state.snapshots.find(s => s.path === path)?.tasks || mergeSnapshots(state.snapshots).filter(task => overlaps(task,range))
        await saveResponse(path,result,user)
        if (JSON.stringify(previous) !== JSON.stringify(result)) notify(true)
        networkDown = false
      } catch (error) {
        if (error.network) networkDown = true
      } finally { refreshing.delete(key);notify() }
    })()
    refreshing.set(key,work)
  }

  async function request(path, method, body, send) {
    // Online operation must remain usable if the device refuses IndexedDB.
    let user, state = empty()
    try { user = await account() } catch { unavailable = true }
    if (unavailable) return send(path, method, body)
    try { if (user) state = await data(user) }
    catch { unavailable = true;return send(path,method,body) }
    // Render local data before any connection check, even if the OS says online.
    // A captive portal or a stalled mobile connection must never delay the calendar.
    if (method === 'GET' && user && (path === '/auth/me' || path === '/todos' || path.startsWith('/tasks?'))) {
      try {
        const result = await cached(path,user)
        if (isOnline()) revalidate(path,user,send)
        return result
      } catch { /* This range has not been saved yet; use the network below. */ }
    }
    const isEventEdit = method === 'PUT' && /^\/tasks\/[^/?]+$/.test(path)
    const id = path.match(/^\/tasks\/([^/?]+)/)?.[1]
    if (isEventEdit && (!isOnline() || state.pending[id])) {
      const result = await queue(path, body, user)
      if (isOnline()) void sync(send)
      return result
    }
    // No mutation may race with a queued edit of the same event.
    if (method !== 'GET' && id && state.pending[id]) throw new AppError('Сначала отправьте или отмените локальную правку этого события.')
    if (!isOnline()) {
      networkDown = true
      if (method === 'GET') return cached(path, user)
      throw new AppError('Для этого действия нужен интернет. Локальные правки сохранены на устройстве.')
    }
    try {
      const result = await send(path, method, body)
      networkDown = false
      if (path === '/auth/logout') {
        if (user) await store.update(accountKey(user), () => undefined)
        await store.update('active-user', () => undefined)
        sessionEmail = null
        notify()
        return result
      }
      try { return method === 'GET' || path.startsWith('/auth/') ? await saveResponse(path, result, user) : result }
      catch { unavailable = true; return result }
    } catch (error) {
      if (!error.network) throw error
      networkDown = true
      notify()
      if (method === 'GET') return cached(path, user)
      if (isEventEdit) return queue(path, body, user)
      throw error
    }
  }

  async function status() {
    try {
      const user = await account()
      const state = user ? await data(user) : empty()
      return {offline:!isOnline() || networkDown,unavailable,syncing,savedAt:state.savedAt,
        pending:Object.values(state.pending)}
    } catch { return {offline:!isOnline(),unavailable:true,syncing:false,pending:[]} }
  }

  async function sync(send) {
    if (syncing || !isOnline() || unavailable) return
    syncing = true
    notify()
    let changed = false
    try {
      const user = await account()
      if (!user) return
      // Revalidate the cookie before replay: another tab may have changed accounts.
      const current = await send('/auth/me','GET')
      if (current.email.toLowerCase() !== user.email.toLowerCase()) return
      networkDown = false
      const state = await data(user)
      for (const item of Object.values(state.pending)) {
        try {
          const result = await send(`/tasks/${item.expected.id}/offline-edit`,'PUT', {expected:item.expected,changes:item.changes})
          const active = await store.get('active-user')
          if (active?.email.toLowerCase() !== user.email.toLowerCase()) break
          await update(user, state => {
            const pending = {...state.pending}
            const latest = pending[item.expected.id]
            if (latest?.version === item.version) delete pending[item.expected.id]
            else if (latest) pending[item.expected.id] = {...latest,expected:result,error:''}
            // Update all stored copies so a later offline launch sees the result.
            const snapshots = state.snapshots.map(s => ({...s,tasks:[...s.tasks.filter(t => t.id!==result.id),...(overlaps(result,s.range)?[result]:[])]}))
            return {...state,pending,snapshots,savedAt:Date.now()}
          })
          changed = true
        } catch (error) {
          if (error.network) { networkDown = true; break }
          await update(user, state => {
            const pending = {...state.pending}, latest = pending[item.expected.id]
            if (latest) pending[item.expected.id] = {...latest,error:error.message}
            return {...state,pending}
          })
          if (error.status === 401 || error.status === 403) break
        }
      }
    } catch (error) {
      if (error.network) networkDown = true
    } finally { syncing = false; notify(changed) }
  }

  async function discard(id) {
    const user = await account()
    if (!user || syncing) return
    await update(user, state => { const pending={...state.pending};delete pending[id];return {...state,pending} })
    notify(true)
  }
  return {request,status,sync,discard}
}
