import test from 'node:test'
import assert from 'node:assert/strict'
import {workerRuntime,origin,shellPaths,buildPaths} from './helpers/service-worker-runtime.mjs'

test('first install warms entry and unopened lazy modules for offline loading without the HTTP cache',async()=>{
  const w=workerRuntime()
  await w.dispatch('install')
  assert.equal(w.lifecycle.skipWaiting,1)
  assert.deepEqual((await w.cachedPaths()).sort(),[...shellPaths,...buildPaths].sort())
  assert.ok(w.requests.every(request=>request.init.credentials==='omit'),'public precache carries no credentials')
  assert.ok(w.requests.every(request=>!request.path.startsWith('/api')))
  w.offline=true
  assert.match(await (await w.fetch('/',{mode:'navigate'})).text(),/public shell/)
  for(const path of buildPaths)assert.equal((await w.fetch(path)).status,200,path)
})

test('an incomplete new build fails installation and preserves the prior working release',async()=>{
  for(const broken of [()=>new Response('missing',{status:404}),
    ()=>new Response('<html>SPA fallback</html>',{headers:{'content-type':'text/html'}})]){
    const previous=workerRuntime({sha:'b'.repeat(40)})
    await previous.dispatch('install')
    const w=workerRuntime({storage:previous.storage})
    w.routes.set(buildPaths[2],broken)
    await assert.rejects(w.dispatch('install'),/static_asset_unavailable/)
    assert.equal(w.lifecycle.skipWaiting,0)
    assert.deepEqual(await w.caches.keys(),[previous.cacheName])
    assert.equal((await previous.caches.match(buildPaths[0],{cacheName:previous.cacheName})).status,200)
  }
})

test('a mixed-release HTML entry or stylesheet fails install before activating an incomplete offline graph',async()=>{
  const previous=workerRuntime({sha:'b'.repeat(40)})
  await previous.dispatch('install')
  for(const html of [
    '<html><script type="module" src="/assets/index-nextrelease.js"></script></html>',
    '<html><script type="module" src="'+buildPaths[0]+'"></script><link rel="stylesheet" href="/assets/index-nextrelease.css"></html>',
    '<html><script type="module" src="https://other.test'+buildPaths[0]+'"></script></html>',
    '<html><script type="module" src="'+buildPaths[0]+'"></script><link rel="modulepreload" href="/assets/dep-nextrelease.js"></html>'
  ]){
    const w=workerRuntime({storage:previous.storage})
    w.routes.set('/',()=>new Response(html,{headers:{'content-type':'text/html'}}))
    await assert.rejects(w.dispatch('install'),/static_shell_manifest_mismatch/)
    assert.equal(w.lifecycle.skipWaiting,0)
    assert.deepEqual(await w.caches.keys(),[previous.cacheName])
  }
})

test('manifest validation rejects private paths, traversal, query strings and external resources before fetching them',async()=>{
  for(const file of ['api/media/private-abcdefgh.js','assets/../api/private-abcdefgh.js',
    'https://outside.test/assets/private-abcdefgh.js','assets/private-abcdefgh.js?token=private']){
    const w=workerRuntime({manifest:{entry:{file}}})
    await assert.rejects(w.dispatch('install'),/static_manifest_asset_invalid/)
    assert.deepEqual(w.requests.map(request=>request.path),['/asset-manifest.json'])
    assert.equal(w.lifecycle.skipWaiting,0)
  }
})

test('API, authenticated, non-GET, external and non-fingerprinted requests are never intercepted or cached',async()=>{
  const w=workerRuntime()
  await w.dispatch('install')
  w.requests.length=0
  for(const [path,options] of [['/api'],['/api/finance'],['/api/media/private'],
    ['/api/export?secret=private'],['/vapid-public-key'],['https://outside.test/assets/index-abcdefgh.js'],
    ['/assets/index-abcdefgh.js',{method:'POST'}],['/assets/index-abcdefgh.js',{headers:{authorization:'Bearer synthetic'}}],
    ['/assets/unversioned.js'],['/assets/index-abcdefgh.js?token=private'],['/private-photo.jpg']]){
    assert.equal(await w.fetch(path,options),undefined,path)
  }
  assert.equal(w.requests.length,0)
  assert.deepEqual((await w.cachedPaths()).sort(),[...shellPaths,...buildPaths].sort())
})

test('navigation never persists notification or OAuth query identifiers and falls back to the current public shell',async()=>{
  const w=workerRuntime()
  await w.dispatch('install')
  const path='/?notificationId=synthetic-private-id&state=synthetic-oauth-state'
  assert.equal((await w.fetch(path,{mode:'navigate'})).status,200)
  assert.ok((await w.cachedPaths()).every(path=>!path.includes('?')))
  w.offline=true
  assert.match(await (await w.fetch('/unvisited?state=other',{mode:'navigate'})).text(),/public shell/)
  const current=await w.caches.open(w.cacheName)
  await current.put('/',new Response('<html>current</html>',{headers:{'content-type':'text/html'}}))
  const unrelated=await w.caches.open('other-app')
  await unrelated.put('/',new Response('<html>private unrelated shell</html>'))
  assert.equal(await (await w.fetch('/',{mode:'navigate'})).text(),'<html>current</html>')
})

test('a network document from an uninstalled release cannot replace the working offline shell',async()=>{
  const w=workerRuntime()
  await w.dispatch('install')
  w.routes.set('/',()=>new Response('<html>uninstalled release</html>',{headers:{'content-type':'text/html'}}))
  assert.match(await (await w.fetch('/?release=candidate',{mode:'navigate'})).text(),/uninstalled release/)
  w.offline=true
  assert.match(await (await w.fetch('/',{mode:'navigate'})).text(),/public shell/)
})

test('activation retains exactly the prior public build for old open pages and leaves unrelated caches intact',async()=>{
  const w=workerRuntime()
  const oldest='homeflow-shell-v6-'+'b'.repeat(12)
  const previous='homeflow-shell-v6-'+'c'.repeat(12)
  await w.caches.open(oldest)
  const old=await w.caches.open(previous)
  await old.put('/assets/ManagePage-oldbuild.js',new Response('export const release="previous"',{
    headers:{'content-type':'application/javascript'}}))
  await old.put(buildPaths[0],new Response('wrong previous entry'))
  await old.put('/?state=legacy-private-state',new Response('<html>old navigation</html>'))
  await old.put('/api/export',new Response('legacy private response'))
  await old.put('/assets/private.js',new Response('legacy unversioned response'))
  await w.caches.open('unrelated-cache')
  await w.caches.open('homeflow-shell-private-data')
  await w.dispatch('install')
  await w.dispatch('activate')
  assert.deepEqual(await w.caches.keys(),[previous,'unrelated-cache','homeflow-shell-private-data',w.cacheName])
  assert.equal(w.lifecycle.claimed,1)
  assert.deepEqual((await w.cachedPaths(previous)).sort(),['/assets/ManagePage-oldbuild.js',buildPaths[0]].sort())
  w.offline=true
  assert.match(await (await w.fetch('/assets/ManagePage-oldbuild.js')).text(),/previous/)
  assert.match(await (await w.fetch(buildPaths[0])).text(),/ready=true/)
})

test('legacy cached HTML under an old JS path is ignored instead of replaying a broken lazy module',async()=>{
  const w=workerRuntime()
  const previous=await w.caches.open('homeflow-shell-v6-'+'b'.repeat(12))
  const path='/assets/LegacyPanel-abcdefgh.js'
  await previous.put(path,new Response('<html>old SPA fallback</html>',{headers:{'content-type':'text/html'}}))
  await w.dispatch('install');await w.dispatch('activate')
  w.routes.set(path,()=>new Response('export const restored=true',{headers:{'content-type':'application/javascript'}}))
  assert.match(await (await w.fetch(path)).text(),/restored=true/)
})

test('a 200 SPA fallback or private response cannot poison a fingerprinted chunk cache',async()=>{
  const w=workerRuntime()
  await w.dispatch('install')
  const chunk='/assets/ExtraPanel-qrstuvwx.js'
  for(const response of [()=>new Response('<html>missing chunk fallback</html>',{headers:{'content-type':'text/html'}}),
    ()=>new Response('private data',{headers:{'content-type':'application/javascript','cache-control':'private'}}),
    ()=>new Response('no-store data',{headers:{'content-type':'application/javascript','cache-control':'no-store'}})]){
    w.routes.set(chunk,response)
    assert.equal((await w.fetch(chunk)).status,200)
    assert.equal(await w.caches.match(chunk),undefined)
  }
  w.routes.set(chunk,()=>new Response('export const recovered=true',{headers:{'content-type':'application/javascript'}}))
  assert.match(await (await w.fetch(chunk)).text(),/recovered=true/)
  assert.ok(await w.caches.match(chunk))
})

test('cache quota failure does not turn a successful network response into an offline error',async()=>{
  const w=workerRuntime()
  await w.dispatch('install')
  w.failWrites=true
  assert.equal((await w.fetch('/?fresh=1',{mode:'navigate'})).status,200)
  assert.equal((await w.fetch('/icon.svg')).status,200)
})

test('synthetic Push bounds content, sanitizes URLs and syncs only the signed-in unread badge',async()=>{
  const w=workerRuntime()
  await w.push({title:'t'.repeat(120),body:'b'.repeat(220),tag:'g'.repeat(250),
    url:'https://attacker.test/',recordInInbox:true})
  assert.equal(w.notifications[0].title.length,90)
  assert.equal(w.notifications[0].body.length,150)
  assert.equal(w.notifications[0].tag.length,180)
  assert.equal(w.notifications[0].data.url,'/')
  assert.deepEqual(w.badges,[3])
  assert.deepEqual(w.messages,[{type:'homeflow-notification-pushed'}])
  assert.deepEqual(w.requests.map(request=>[request.path,request.init]),[
    ['/api/notifications/badge',{credentials:'include',cache:'no-store'}]
  ])
  assert.equal(w.storage.size,0,'badge response is never persisted by the worker')
  await w.push({url:'/api/export',recordInInbox:false})
  assert.equal(w.notifications[1].data.url,'/')
  assert.equal(w.requests.length,1,'test Push does not alter inbox badge')
})

test('badge sync clears a signed-out count and gracefully degrades while offline',async()=>{
  const w=workerRuntime()
  w.routes.set('/api/notifications/badge',()=>new Response(null,{status:401}))
  await w.push({recordInInbox:true})
  assert.deepEqual(w.badges,[0])
  w.offline=true
  await w.push({recordInInbox:true})
  assert.deepEqual(w.badges,[0,'dot'])
})

test('notification clicks reject malformed, external and non-root persisted links without navigation',async()=>{
  const w=workerRuntime()
  for(const path of ['http://[invalid','https://attacker.test/','/api/export','javascript:alert(1)'])await w.click(path)
  assert.deepEqual(w.messages,[])
  assert.deepEqual(w.opened,[])
  assert.equal(w.lifecycle.focused,0)
  assert.equal(w.lifecycle.closed,4)
})

test('notification clicks retain task/read identity for an open page and safely open a closed app',async()=>{
  const w=workerRuntime()
  const path='/?taskId=synthetic-task&taskType=routine&taskDone=1&taskPeriod=2026-12-02'+
    '&notificationId=synthetic-notice&notificationVersion=complete%3Asynthetic'
  await w.click(path)
  assert.deepEqual(w.messages,[{type:'homeflow-open-task',kind:'routine',id:'synthetic-task',
    completed:true,periodKey:'2026-12-02',notificationId:'synthetic-notice',notificationVersion:'complete:synthetic'}])
  assert.equal(w.lifecycle.focused,1)
  await w.click('/?notificationId=synthetic-notice&notificationVersion=scheduled')
  assert.deepEqual(w.messages[1],{type:'homeflow-open-notification',id:'synthetic-notice',notificationVersion:'scheduled'})
  w.windows.length=0
  await w.click(path)
  assert.deepEqual(w.opened,[origin+path])
})
