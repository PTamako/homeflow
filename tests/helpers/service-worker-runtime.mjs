import {readFileSync} from 'node:fs'
import vm from 'node:vm'
import {stampServiceWorker} from '../../scripts/stamp-pwa.mjs'

export const origin='https://homeflow.test'
export const shellPaths=['/','/icon.svg','/icon-192.png','/icon-512.png',
  '/apple-touch-icon.png','/manifest.webmanifest']
export const buildPaths=['/assets/index-abcdefgh.js','/assets/index-abcdefgh.css',
  '/assets/ManagePage-ijklmnop.js','/assets/ManagePage-ijklmnop.css']
const original=readFileSync(new URL('../../public/sw.js',import.meta.url),'utf8')
const absolute=input=>new URL(typeof input==='string'?input:input.url,origin).href

// Execute the shipped worker, with browser storage/network/OS capabilities
// replaced by deterministic in-memory fakes. No production requests or Push.
export function workerRuntime({source=original,sha='a'.repeat(40),storage=new Map(),manifest}={}){
  const routes=new Map(),requests=[],notifications=[],messages=[],opened=[],badges=[]
  const listeners=new Map()
  let offline=false,failWrites=false,skipWaiting=0,claimed=0,focused=0,closed=0
  const json=value=>new Response(JSON.stringify(value),{headers:{'content-type':'application/json'}})
  const html=`<html><head><script type="module" src="${buildPaths[0]}"></script>`+
    `<link rel="stylesheet" href="${buildPaths[1]}"></head><body>public shell</body></html>`
  for(const path of shellPaths)routes.set(path,()=>new Response(path==='/'?html:'icon',{
    headers:{'content-type':path==='/'?'text/html':path.endsWith('.svg')?'image/svg+xml':'image/png'}}))
  for(const path of buildPaths)routes.set(path,()=>new Response(path.endsWith('.js')?'export const ready=true':'body{}',{
    headers:{'content-type':path.endsWith('.js')?'application/javascript':'text/css'}}))
  routes.set('/asset-manifest.json',()=>json(manifest||{
    'index.html':{file:buildPaths[0].slice(1),css:[buildPaths[1].slice(1)]},
    'src/ManagePage.vue':{file:buildPaths[2].slice(1),css:[buildPaths[3].slice(1)]}
  }))
  routes.set('/api/notifications/badge',()=>json({unreadCount:3}))
  const network=async(input,init={})=>{
    const url=new URL(absolute(input))
    requests.push({url:url.href,path:url.pathname+url.search,init:structuredClone(init)})
    if(offline)throw Error('offline')
    const route=routes.get(url.pathname+url.search)||routes.get(url.pathname)
    return route?route(input,init):new Response('not found',{status:404})
  }
  const cacheStorage={
    async open(name){
      if(!storage.has(name))storage.set(name,new Map())
      const items=storage.get(name)
      return {
        async put(input,response){if(failWrites)throw Error('quota exceeded');items.set(absolute(input),response.clone())},
        async match(input){return items.get(absolute(input))?.clone()},
        async delete(input){return items.delete(absolute(input))},
        async keys(){return [...items.keys()].map(url=>new Request(url))},
        async addAll(paths){
          const responses=await Promise.all(paths.map(path=>network(path)))
          if(responses.some(response=>!response.ok))throw Error('addAll failed')
          for(let i=0;i<paths.length;i++)await this.put(paths[i],responses[i])
        }
      }
    },
    async keys(){return [...storage.keys()]},
    async delete(name){return storage.delete(name)},
    async match(input,{cacheName}={}){
      for(const [name,items] of storage){
        if(cacheName&&name!==cacheName)continue
        const response=items.get(absolute(input))
        if(response)return response.clone()
      }
    }
  }
  const windows=[{url:origin+'/',postMessage:message=>messages.push(structuredClone(message)),
    async focus(){focused++}}]
  const self={location:{origin},addEventListener:(name,callback)=>listeners.set(name,callback),
    async skipWaiting(){skipWaiting++},
    clients:{async claim(){claimed++},async matchAll(){return windows},async openWindow(url){opened.push(url)}},
    navigator:{async setAppBadge(count){badges.push(count??'dot')},async clearAppBadge(){badges.push(0)}},
    registration:{async showNotification(title,options){notifications.push(structuredClone({title,...options}))}}
  }
  vm.runInNewContext(stampServiceWorker(source,sha),{
    self,caches:cacheStorage,fetch:network,URL,Request,Response,Headers,console
  },{filename:'public/sw.js'})
  async function dispatch(name,extra={}){
    const pending=[]
    let response
    const event={...extra,waitUntil:promise=>pending.push(Promise.resolve(promise)),
      respondWith:promise=>{response=Promise.resolve(promise)}}
    listeners.get(name)?.(event)
    const result=await response
    // Fetch handlers can register cache writes while their response resolves.
    for(let start=0;start<pending.length;){
      const batch=pending.slice(start);start=pending.length
      await Promise.all(batch)
    }
    return result
  }
  return {storage,caches:cacheStorage,routes,requests,notifications,messages,opened,badges,windows,json,
    cacheName:'homeflow-shell-v6-'+sha.slice(0,12),
    get lifecycle(){return {skipWaiting,claimed,focused,closed}},
    set offline(value){offline=value},set failWrites(value){failWrites=value},
    dispatch,
    fetch(path,{method='GET',mode='cors',headers={}}={}){
      return dispatch('fetch',{request:{url:absolute(path),method,mode,headers:new Headers(headers)}})
    },
    push(data){return dispatch('push',{data:{json:()=>data}})},
    click(url){return dispatch('notificationclick',{notification:{data:{url},close(){closed++}}})},
    async cachedPaths(name=this.cacheName){
      return [...(storage.get(name)?.keys()||[])].map(url=>new URL(url).pathname+new URL(url).search)
    }
  }
}
