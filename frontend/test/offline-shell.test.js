import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import vm from 'node:vm'

const script=await readFile(new URL('../public/sw.js',import.meta.url),'utf8')
function setup() {
  const listeners={}, saved=new Map(), requests=[]
  let offline=false, brokenAssets=false, version=1
  const key=req=>typeof req==='string'?req:new URL(req.url).pathname
  const fetch=async req=>{
    const path=key(req);requests.push(path)
    if(offline || brokenAssets && path.startsWith('/assets/'))throw Error('network')
    return new Response(path==='/' ? `<script src="/assets/main-${version}.js"></script><link href="/assets/main-${version}.css">`:'asset')
  }
  const cache={match:async req=>saved.get(key(req))?.clone(),put:async(req,res)=>saved.set(key(req),res.clone()),
    addAll:async paths=>{const values=await Promise.all(paths.map(fetch));paths.forEach((p,i)=>saved.set(p,values[i]))}}
  const self={location:{origin:'https://impulse.local'},clients:{claim:async()=>{}},skipWaiting:async()=>{},
    addEventListener:(name,fn)=>listeners[name]=fn}
  vm.runInNewContext(script,{self,caches:{open:async()=>cache},fetch,URL,Response})
  return {saved,requests,offline:()=>offline=true,newBrokenVersion:()=>{version=2;brokenAssets=true},
    install:()=>new Promise((resolve,reject)=>listeners.install({waitUntil:p=>p.then(resolve,reject)})),
    navigate:async()=>{
      let result
      listeners.fetch({request:{url:'https://impulse.local/',method:'GET',mode:'navigate'},respondWith:r=>result=r})
      return result
    },
    api:()=>{
      let intercepted=false
      listeners.fetch({request:{url:'https://impulse.local/api/tasks',method:'GET'},respondWith:()=>intercepted=true})
      return intercepted
    }}
}
test('installation saves a matching HTML, JS and CSS set for a cold offline start',async()=>{
  const s=setup();await s.install();s.offline()
  assert.match(await (await s.navigate()).text(),/main-1.js/)
  assert.ok(s.saved.has('/assets/main-1.js'));assert.ok(s.saved.has('/assets/main-1.css'))
})
test('failed asset update keeps the last complete offline shell',async()=>{
  const s=setup();await s.install();s.newBrokenVersion();await s.navigate();s.offline()
  assert.match(await (await s.navigate()).text(),/main-1.js/)
})
test('service worker never intercepts authenticated API requests',async()=>{
  const s=setup();await s.install();assert.equal(s.api(),false)
})
