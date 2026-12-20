// Cache only same-origin static assets; NEVER cache private /api endpoints.
const CACHE='homeflow-shell-v6'
const FRESH_ASSETS=new Set(['/icon.svg','/icon-192.png','/icon-512.png',
  '/apple-touch-icon.png','/manifest.webmanifest'])
const SHELL_ASSETS=['/',...FRESH_ASSETS]
const ownedCache=name=>/^homeflow-shell-v\d+(?:-[a-f0-9]{12})?$/.test(name)
const buildAsset=path=>/^\/assets\/[A-Za-z0-9_./-]+-[A-Za-z0-9_-]{6,}\.(?:js|css)$/.test(path)&&!path.includes('..')
function cacheable(response,path){
  if(!response?.ok||response.type==='opaque'||response.redirected||
    /(?:private|no-store)/i.test(response.headers.get('cache-control')||''))return false
  const type=(response.headers.get('content-type')||'').toLowerCase()
  if(path==='/')return type.includes('text/html')
  if(path.endsWith('.js'))return /(?:java|ecma)script/.test(type)
  if(path.endsWith('.css'))return type.includes('text/css')
  return FRESH_ASSETS.has(path)
}
function validateShell(html,assets){
  let modules=0
  for(const match of html.matchAll(/<(script|link)\b([^>]*)>/gi)){
    const tag=match[1].toLowerCase(),attrs={}
    for(const attr of match[2].matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)){
      attrs[attr[1].toLowerCase()]=attr[2]??attr[3]??attr[4]
    }
    const module=tag==='script'&&attrs.type?.toLowerCase()==='module'
    const rel=(attrs.rel||'').toLowerCase().split(/\s+/)
    const style=tag==='link'&&rel.includes('stylesheet')
    const preload=tag==='link'&&rel.includes('modulepreload')
    if(!module&&!style&&!preload)continue
    const reference=tag==='script'?attrs.src:attrs.href
    if(!reference)throw Error('static_shell_manifest_mismatch')
    const url=new URL(reference,self.location.origin)
    if(url.origin!==self.location.origin||url.search||url.hash||!assets.has(url.pathname)||
      (style?!url.pathname.endsWith('.css'):!url.pathname.endsWith('.js'))){
      throw Error('static_shell_manifest_mismatch')
    }
    if(module)modules++
  }
  if(!modules)throw Error('static_shell_manifest_mismatch')
}
async function installShell(){
  // The entry bundle was usually fetched before this first worker controlled
  // the page. Include the complete build graph, including unvisited lazy
  // modules, so a first offline reload does not depend on the HTTP cache.
  // Only public fingerprinted JS/CSS is accepted; no API or private media.
  const manifestResponse=await fetch('/asset-manifest.json',{cache:'no-store',credentials:'omit'})
  if(!manifestResponse.ok)throw Error('static_manifest_unavailable')
  const manifest=await manifestResponse.json()
  if(!manifest||typeof manifest!=='object'||Array.isArray(manifest))throw Error('static_manifest_invalid')
  const assets=new Set()
  for(const item of Object.values(manifest)){
    if(!item||typeof item!=='object')throw Error('static_manifest_invalid')
    for(const file of [item.file,...(Array.isArray(item.css)?item.css:[])]){
      if(typeof file!=='string')continue
      const path='/'+file
      if(!buildAsset(path))throw Error('static_manifest_asset_invalid')
      assets.add(path)
    }
  }
  if(!assets.size||assets.size>200)throw Error('static_manifest_invalid')
  const cache=await caches.open(CACHE)
  try{
    // Bound parallel downloads; installation happens after window.load and
    // defers module execution, but it still downloads the offline build graph.
    const pending=[...SHELL_ASSETS,...assets]
    for(let start=0;start<pending.length;start+=4){
      await Promise.all(pending.slice(start,start+4).map(async path=>{
        const response=await fetch(path,{cache:'no-store',credentials:'omit'})
        if(!cacheable(response,path))throw Error('static_asset_unavailable')
        // A deployment may change between the manifest and HTML requests.
        // Never activate a shell whose entry files are outside this graph.
        if(path==='/')validateShell(await response.clone().text(),assets)
        await cache.put(path,response)
      }))
    }
  }catch(error){
    // A failed install must not leave a partial shell claiming offline-ready.
    await caches.delete(CACHE)
    throw error
  }
}
async function cachedBuildAsset(request){
  const path=new URL(request.url).pathname
  const current=await caches.open(CACHE)
  const hit=await current.match(request)
  if(cacheable(hit,path))return hit
  // Keep one prior release for open pages which have not accepted Refresh.
  // Fingerprinted paths cannot be confused with the current build's modules.
  const previous=(await caches.keys()).filter(name=>ownedCache(name)&&name!==CACHE).at(-1)
  const older=previous?await caches.match(request,{cacheName:previous}):undefined
  return cacheable(older,path)?older:undefined
}
function remember(event,key,response){
  event.waitUntil(caches.open(CACHE).then(cache=>cache.put(key,response)).catch(()=>{}))
}
self.addEventListener('install',event=>{
  event.waitUntil(installShell().then(()=>self.skipWaiting()))
})
self.addEventListener('activate',event=>{
  event.waitUntil((async()=>{
    const keys=(await caches.keys()).filter(ownedCache)
    const previous=keys.filter(name=>name!==CACHE).at(-1)
    await Promise.all(keys.filter(name=>name!==CACHE&&name!==previous).map(name=>caches.delete(name)))
    if(previous){
      // Older workers stored full navigation query strings. Retain their
      // public modules, but remove legacy notification/OAuth cache keys.
      const cache=await caches.open(previous)
      await Promise.all((await cache.keys()).filter(request=>{
        const url=new URL(request.url)
        return url.origin!==self.location.origin||url.search||
          !(SHELL_ASSETS.includes(url.pathname)||buildAsset(url.pathname))
      }).map(request=>cache.delete(request)))
    }
    await self.clients.claim()
  })())
})
// Report the exact release that controls this page. The app compares this
// with its own build SHA so controller acquisition is never mistaken for an update.
self.addEventListener('message',event=>{
  if(event.data?.type!=='HOMEFLOW_GET_VERSION')return
  const version=CACHE.match(/-([a-f0-9]{12})$/)?.[1]||'dev'
  const reply={type:'HOMEFLOW_SW_VERSION',version}
  if(event.ports?.[0])event.ports[0].postMessage(reply)
  else event.source?.postMessage(reply)
})

self.addEventListener('fetch',event=>{
  const req=event.request,url=new URL(req.url)
  if(req.method!=='GET'||url.origin!==self.location.origin||url.pathname==='/api'||
    url.pathname.startsWith('/api/')||url.pathname.startsWith('/vapid-')||req.headers.has('authorization'))return
  if(FRESH_ASSETS.has(url.pathname)){
    // Network-first for changed icon assets; fall back to offline copies.
    event.respondWith(fetch(req,{cache:'no-store'}).then(res=>{
      if(cacheable(res,url.pathname))remember(event,url.pathname,res.clone())
      return res
    }).catch(()=>caches.open(CACHE).then(c=>c.match(url.pathname)).then(saved=>saved||Response.error())))
    return
  }
  if(req.mode==='navigate'){
    // Only installation changes the offline HTML: a newly served document
    // could reference a release whose full asset graph is not installed yet.
    // Query IDs and OAuth state are never persisted as navigation cache keys.
    event.respondWith(fetch(req,{cache:'no-store'})
      .catch(()=>caches.open(CACHE).then(c=>c.match('/')).then(saved=>saved||Response.error())))
    return
  }
  if(!buildAsset(url.pathname)||url.search)return
  event.respondWith(cachedBuildAsset(req).then(found=>found||fetch(req).then(res=>{
    // A missing chunk may be answered with the SPA HTML fallback. Never cache
    // that HTML under a JavaScript filename or a later retry remains broken.
    if(cacheable(res,url.pathname))remember(event,req,res.clone())
    return res
  })))
})

// iOS installed PWAs can show an exact unread count only when notifications/badges
// are allowed in system settings. Read only the authenticated current user's count.
async function syncIconBadge(){
  try{
    const response=await fetch('/api/notifications/badge',{credentials:'include',cache:'no-store'})
    if(response.status===401){
      await self.navigator.clearAppBadge?.()
      return
    }
    if(!response.ok)throw Error('badge_sync_unavailable')
    const payload=await response.json()
    const count=Number(payload.unreadCount)
    if(!Number.isSafeInteger(count)||count<0)throw Error('invalid_unread_count')
    if(count===0)await self.navigator.clearAppBadge?.()
    else await self.navigator.setAppBadge?.(count)
  }catch{
    // Even if a brief network outage prevents an exact count, keep a visible
    // unread indicator; the page corrects the number when reopened.
    try{await self.navigator.setAppBadge?.()}catch{}
  }
}
self.addEventListener('push',event=>{
  let msg={title:'HomeFlow · 今日提醒',body:'你有新的家庭待办',url:'/',tag:'homeflow-reminder'}
  try{
    if(event.data){const data=event.data.json();if(data&&typeof data==='object')msg={...msg,...data}}
  }catch{}
  const title=String(msg.title||'HomeFlow · 今日提醒').slice(0,90)
  event.waitUntil((async()=>{
    await self.registration.showNotification(title,{
      body:String(msg.body||'').slice(0,150),
      tag:String(msg.tag||'homeflow-reminder').slice(0,180),
      icon:'/icon-192.png',badge:'/icon-192.png',
      data:{url:(()=>{try{
        const url=new URL(String(msg.url||'/'),self.location.origin)
        if(url.origin!==self.location.origin||url.pathname!=='/')return '/'
        return url.pathname+url.search
      }catch{return '/'}})()}
    })
    if(msg.recordInInbox===true){
      // Do not replace an exact count with a generic dot on each Push.
      await syncIconBadge()
      const pages=await self.clients.matchAll({type:'window',includeUncontrolled:true})
      for(const page of pages)page.postMessage({type:'homeflow-notification-pushed'})
    }
  })())
})
self.addEventListener('notificationclick',event=>{
  event.notification.close()
  event.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(async list=>{
    let target
    try{target=new URL(event.notification.data?.url||'/',self.location.origin)}catch{return}
    // Validate again when opening a persisted notification from an older SW.
    if(target.origin!==self.location.origin||target.pathname!=='/')return
    for(const client of list){
      if(new URL(client.url).origin===self.location.origin){
        if(target.searchParams.has('taskId')){
          client.postMessage({type:'homeflow-open-task',
            kind:target.searchParams.get('taskType'),id:target.searchParams.get('taskId'),
            completed:target.searchParams.get('taskDone')==='1',
            periodKey:target.searchParams.get('taskPeriod'),
            notificationId:target.searchParams.get('notificationId'),
            notificationVersion:target.searchParams.get('notificationVersion')})
        }else if(target.searchParams.has('notificationId')){
          client.postMessage({type:'homeflow-open-notification',
            id:target.searchParams.get('notificationId'),
            notificationVersion:target.searchParams.get('notificationVersion')})
        }
        await client.focus();return
      }
    }
    await self.clients.openWindow(target.href)
  }))
})
