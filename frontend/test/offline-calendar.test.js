import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createOfflineCalendar} from '../src/shared/offlineCalendar.js'

const path='/tasks?start=2026-11-01T00%3A00%3A00Z&end=2026-12-01T00%3A00%3A00Z'
const event={id:'event-a',title:'Встреча',description:'',category:'important_not_urgent',is_fixed:false,
  start:'2026-11-20T10:00:00Z',end:'2026-11-20T11:00:00Z',recurrence:null,series_parent_id:null}
const input=task=>Object.fromEntries(['title','description','category','is_fixed','start','end','recurrence'].map(k=>[k,task[k]]))
function setup() {
  const records=new Map(), calls=[]
  let online=true, account='alice@example.com', remote=structuredClone(event), failure=null
  const store={get:async key=>structuredClone(records.get(key)),update:async(key,fn)=>{
    const result=fn(structuredClone(records.get(key)))
    if(result===undefined)records.delete(key);else records.set(key,structuredClone(result))
    return structuredClone(result)
  }}
  const send=async(p,m,b)=>{
    calls.push({p,m,b})
    if(!online)throw Object.assign(Error('network'),{network:true})
    if(p==='/auth/me')return {email:account}
    if(p==='/auth/logout')return null
    if(p.startsWith('/tasks?'))return remote?[structuredClone(remote)]:[]
    if(p==='/todos')return [{id:'todo',title:'Задача'}]
    if(p.endsWith('/offline-edit')){
      if(failure)throw failure
      if(JSON.stringify(input(remote))!==JSON.stringify(b.expected)&& remote.title!==b.expected.title && remote.title!==b.changes.title)
        throw Object.assign(Error('Конфликт: событие изменено'),{status:409})
      remote={...remote,...b.changes};return structuredClone(remote)
    }
    return {...remote,...b}
  }
  const make=()=>createOfflineCalendar({store,isOnline:()=>online})
  const engine=make()
  return {engine,make,store,send,calls,records,
    offline:()=>online=false,online:()=>online=true,setAccount:value=>account=value,
    setRemote:value=>remote=value,setFailure:value=>failure=value,
    request:(p,m='GET',b)=>engine.request(p,m,b,send)}
}
async function seed(s){await s.request('/auth/me');await s.request(path);await s.request('/todos')}

test('saved account, events and todos survive an offline application restart',async()=>{
  const s=setup();await seed(s);s.offline()
  const restarted=s.make()
  assert.equal((await restarted.request('/auth/me','GET',undefined,s.send)).email,'alice@example.com')
  assert.equal((await restarted.request(path,'GET',undefined,s.send))[0].title,'Встреча')
  assert.equal((await restarted.request('/todos','GET',undefined,s.send)).length,1)
  assert.equal(s.calls.length,3)
})
test('unvisited periods do not silently appear empty offline',async()=>{
  const s=setup();await seed(s);s.offline()
  await assert.rejects(s.request('/tasks?start=2030-01-01&end=2030-02-01'),/период.*не сохранён/)
})
test('offline edits survive reload, move between ranges, and sync once',async()=>{
  const s=setup();await seed(s);s.offline()
  await s.request('/tasks/event-a','PUT',input({...event,title:'Перенесено',start:'2026-11-22T15:00:00Z',end:'2026-11-22T16:00:00Z'}))
  assert.equal((await s.make().request(path,'GET',undefined,s.send))[0].title,'Перенесено')
  assert.equal((await s.engine.status()).pending.length,1)
  s.online();await s.engine.sync(s.send);await s.engine.sync(s.send)
  assert.equal(s.calls.filter(c=>c.p.endsWith('/offline-edit')).length,1)
  assert.equal((await s.engine.status()).pending.length,0)
  s.offline();assert.equal((await s.request(path))[0].title,'Перенесено')
})
test('server conflicts preserve local edits across retries',async()=>{
  const s=setup();await seed(s);s.offline()
  await s.request('/tasks/event-a','PUT',input({...event,title:'Моя правка'}))
  s.setFailure(Object.assign(Error('Событие изменено'),{status:409}));s.online()
  await s.engine.sync(s.send)
  const state=await s.engine.status()
  assert.equal(state.pending[0].changes.title,'Моя правка');assert.match(state.pending[0].error,/изменено/)
  assert.equal((await s.request(path))[0].title,'Моя правка')
})
test('account switches never replay another account edits',async()=>{
  const s=setup();await seed(s);s.offline()
  await s.request('/tasks/event-a','PUT',input({...event,title:'Личное'}))
  s.online();s.setAccount('bob@example.com');await s.engine.sync(s.send)
  assert.equal(s.calls.filter(c=>c.p.endsWith('/offline-edit')).length,0)
  await s.request('/auth/me');s.offline()
  await assert.rejects(s.request(path),/не сохранён/)
})
test('logout clears the active account local calendar',async()=>{
  const s=setup();await seed(s);await s.request('/auth/logout','POST');s.offline()
  await assert.rejects(s.request('/auth/me'),/первого входа/)
  assert.equal(s.records.size,0)
})
test('offline series edits, creation and deletion fail without any server mutation',async()=>{
  const s=setup();await seed(s);s.offline()
  await assert.rejects(s.request('/tasks','POST',input(event)),/интернет/)
  await assert.rejects(s.request('/tasks/event-a','DELETE'),/интернет/)
  await assert.rejects(s.request('/tasks/event-a?scope=series','PUT',input(event)),/интернет/)
  await assert.rejects(s.request('/tasks/event-a','PUT',input({...event,recurrence:{frequency:'daily'}})),/повторяющихся/)
  assert.equal((await s.engine.status()).pending.length,0)
})
test('latest snapshot removes deleted events from older overlapping saved ranges',async()=>{
  const s=setup();await seed(s)
  s.setRemote(null)
  const smaller='/tasks?start=2026-11-19T00%3A00%3A00Z&end=2026-11-25T00%3A00%3A00Z'
  await s.request(smaller);s.offline()
  assert.deepEqual(await s.request(path),[])
})
test('a local edit made during sync is retained and rebased for its next send',async()=>{
  const s=setup();await seed(s);s.offline()
  await s.request('/tasks/event-a','PUT',input({...event,title:'Первое'}));s.online()
  let release
  const delayed=async(p,m,b)=>{
    if(p.endsWith('/offline-edit'))await new Promise(resolve=>{release=resolve})
    return s.send(p,m,b)
  }
  const syncing=s.engine.sync(delayed)
  while(!release)await new Promise(resolve=>setTimeout(resolve,0))
  await s.request('/tasks/event-a','PUT',input({...event,title:'Второе'}))
  release();await syncing
  const pending=(await s.engine.status()).pending[0]
  assert.equal(pending.expected.title,'Первое');assert.equal(pending.changes.title,'Второе')
  await s.engine.sync(s.send);assert.equal((await s.engine.status()).pending.length,0)
})
