// Optional native-browser smoke test. Uses a local synthetic site and the
// shipped SW; never connects to production or sends a real Push notification.
// HOMEFLOW_PLAYWRIGHT_MODULE may point to an existing Playwright installation.
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {readFile,writeFile} from 'node:fs/promises'
import {stampServiceWorker} from '../../scripts/stamp-pwa.mjs'

const playwright=await import(process.env.HOMEFLOW_PLAYWRIGHT_MODULE||'playwright')
const engine=process.env.HOMEFLOW_BROWSER||'chromium'
if(!['chromium','webkit'].includes(engine))throw Error('Use chromium or webkit')
const source=await readFile(new URL('../../public/sw.js',import.meta.url),'utf8')
const state={release:'a',broken:false,shellRelease:null,requests:[]}
const assets=release=>({entry:`/assets/index-${release.repeat(8)}.js`,
  lazy:`/assets/LazyPanel-${release.repeat(8)}.js`,css:`/assets/index-${release.repeat(8)}.css`})
const server=createServer((req,res)=>{
  const path=new URL(req.url,'http://local.test').pathname
  const release=state.release,files=assets(release)
  state.requests.push({path,release,authenticated:!!req.headers.authorization,cookie:!!req.headers.cookie})
  const send=(type,body,status=200)=>{
    res.writeHead(status,{'content-type':type,'cache-control':'no-cache'});res.end(body)
  }
  if(path==='/sw.js')return send('application/javascript',stampServiceWorker(source,release.repeat(40)))
  if(path==='/asset-manifest.json')return send('application/json',JSON.stringify({
    'index.html':{file:files.entry.slice(1),css:[files.css.slice(1)]},
    'lazy.js':{file:files.lazy.slice(1),isDynamicEntry:true}
  }))
  if(path==='/api'||path.startsWith('/api/'))return send('application/json','{"error":"synthetic_unauthorized"}',401)
  if(req.headers.authorization)return send('application/javascript','synthetic authenticated response')
  if(path===files.entry)return send('application/javascript',
    `window.entryRelease='${release}';window.openLazy=()=>import('${files.lazy}').then(m=>m.release);`)
  if(path===files.lazy)return state.broken?send('text/html','<html>missing lazy chunk</html>'):
    send('application/javascript',`export const release='${release}'`)
  if(path===files.css)return send('text/css','body { color: rgb(1, 2, 3) }')
  if(path==='/manifest.webmanifest')return send('application/manifest+json','{"name":"Synthetic HomeFlow"}')
  if(['/icon.svg','/icon-192.png','/icon-512.png','/apple-touch-icon.png'].includes(path))return send('image/svg+xml','<svg xmlns="http://www.w3.org/2000/svg"/>')
  // Match the SPA fallback which previously poisoned missing JS caches.
  const shellFiles=assets(state.shellRelease||release)
  return send('text/html',`<!doctype html><html><head><link rel="stylesheet" href="${shellFiles.css}">
    <script type="module" src="${shellFiles.entry}"></script></head><body>Synthetic HomeFlow
    <script>window.addEventListener('load',()=>navigator.serviceWorker.register('/sw.js',{updateViaCache:'none'}))</script></body></html>`)
})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
const origin='http://127.0.0.1:'+server.address().port
const browser=await playwright[engine].launch({headless:true,
  ...(process.env.HOMEFLOW_BROWSER_EXECUTABLE?{executablePath:process.env.HOMEFLOW_BROWSER_EXECUTABLE}:{}),
  ...(engine==='chromium'?{args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu']}:{} )})
const report={browser:engine,version:browser.version(),viewport:{width:390,height:844},
  mode:'native desktop engine, local synthetic data; not a physical iPhone or live Push delivery',
  generatedAt:new Date().toISOString(),cases:[],pageErrors:[]}
async function controlled(page){
  await page.evaluate(async()=>{
    await navigator.serviceWorker.ready
    if(!navigator.serviceWorker.controller)await new Promise(resolve=>
      navigator.serviceWorker.addEventListener('controllerchange',resolve,{once:true}))
  })
}
async function snapshot(page){
  return page.evaluate(async()=>Object.fromEntries(await Promise.all((await caches.keys()).map(async name=>
    [name,(await (await caches.open(name)).keys()).map(request=>new URL(request.url).pathname+new URL(request.url).search)]))))
}
async function clearHttpCache(context,page){
  if(engine==='chromium'){
    const cdp=await context.newCDPSession(page)
    await cdp.send('Network.clearBrowserCache');await cdp.detach()
  }
}
async function updateState(page){
  return page.evaluate(async()=>{
    const registration=await navigator.serviceWorker.getRegistration()
    await registration.update()
    const installing=registration.installing
    if(!installing)return 'no-installing-worker'
    if(['redundant','activated'].includes(installing.state))return installing.state
    return new Promise(resolve=>installing.addEventListener('statechange',()=>{
      if(['redundant','activated'].includes(installing.state))resolve(installing.state)
    }))
  })
}
async function contextPage(){
  const context=await browser.newContext({viewport:report.viewport,serviceWorkers:'allow'})
  const page=await context.newPage()
  page.on('pageerror',error=>report.pageErrors.push(error.message))
  return {context,page}
}
try{
  {
    const {context,page}=await contextPage()
    await context.addCookies([{name:'synthetic_session',value:'synthetic-only',url:origin}])
    await page.goto(origin,{waitUntil:'load'});await controlled(page)
    const cacheName='homeflow-shell-v6-'+'a'.repeat(12)
    const first=await snapshot(page)
    for(const path of Object.values(assets('a')))assert.ok(first[cacheName].includes(path),path)
    assert.equal(await page.evaluate(()=>window.entryRelease),'a')
    assert.equal(await page.evaluate(()=>document.querySelectorAll('script[src*="LazyPanel"]').length),0)
    const warm=state.requests.filter(request=>request.path==='/asset-manifest.json'||request.path===assets('a').lazy)
    assert.ok(warm.length>=2&&warm.every(request=>!request.cookie),'precache omits session cookies')
    await clearHttpCache(context,page);await context.setOffline(true)
    await page.reload({waitUntil:'load'})
    assert.equal(await page.evaluate(()=>window.entryRelease),'a')
    assert.equal(await page.evaluate(()=>window.openLazy()),'a')
    report.cases.push({name:'first-install-offline-shell-and-unopened-lazy-module',passed:true,
      httpCacheCleared:engine==='chromium',cachedFiles:first[cacheName].length})
    await context.setOffline(false)
    await page.goto(origin+'/?notificationId=synthetic-id&state=synthetic-oauth-state',{waitUntil:'load'})
    const statuses=await page.evaluate(async()=>Promise.all(['/api','/api/finance','/api/export'].map(async path=>(await fetch(path)).status)))
    assert.deepEqual(statuses,[401,401,401])
    const authenticated=await page.evaluate(async path=>await (await fetch(path,{headers:{authorization:'synthetic'}})).text(),assets('a').entry)
    assert.equal(authenticated,'synthetic authenticated response')
    const after=await snapshot(page)
    assert.ok(Object.values(after).flat().every(path=>!path.includes('?')&&!path.startsWith('/api')))
    const publicEntry=await page.evaluate(async path=>await (await caches.match(path)).text(),assets('a').entry)
    assert.match(publicEntry,/window.entryRelease='a'/)
    report.cases.push({name:'query-private-API-and-authorization-cache-isolation',passed:true})
    await context.close()
  }
  {
    state.release='a';state.broken=false
    const {context,page}=await contextPage()
    await page.goto(origin,{waitUntil:'load'});await controlled(page)
    await page.evaluate(()=>{window.oldController=navigator.serviceWorker.controller})
    state.release='b'
    await page.evaluate(async()=>{await (await navigator.serviceWorker.getRegistration()).update()})
    await page.waitForFunction(()=>navigator.serviceWorker.controller!==window.oldController)
    const updated=await snapshot(page)
    assert.deepEqual(Object.keys(updated).sort(),['homeflow-shell-v6-'+'a'.repeat(12),'homeflow-shell-v6-'+'b'.repeat(12)].sort())
    assert.equal(await page.evaluate(()=>window.entryRelease),'a','update does not discard the open page')
    await clearHttpCache(context,page);await context.setOffline(true)
    assert.equal(await page.evaluate(()=>window.openLazy()),'a','old unopened module comes from retained release')
    await page.reload({waitUntil:'load'})
    assert.equal(await page.evaluate(()=>window.entryRelease),'b','new offline document uses current build')
    assert.equal(await page.evaluate(()=>window.openLazy()),'b')
    report.cases.push({name:'release-update-retains-open-page-modules-and-current-offline-shell',passed:true,
      httpCacheCleared:engine==='chromium',cacheNames:Object.keys(updated)})
    await context.setOffline(false)
    state.release='c';state.broken=true
    const installState=await updateState(page)
    assert.equal(installState,'redundant','HTML returned as JS cannot activate a broken release')
    assert.deepEqual(Object.keys(await snapshot(page)).sort(),Object.keys(updated).sort())
    // A user can still request the candidate's new HTML before its worker has
    // installed. Keep the known-complete B shell as the offline fallback.
    await page.goto(origin+'/?release=candidate',{waitUntil:'load'})
    assert.equal(await page.evaluate(()=>window.entryRelease),'c')
    await clearHttpCache(context,page);await context.setOffline(true)
    await page.reload({waitUntil:'load'})
    assert.equal(await page.evaluate(()=>window.entryRelease),'b')
    report.cases.push({name:'broken-release-install-preserves-working-offline-build',passed:true})
    await context.setOffline(false)
    state.release='d';state.broken=false;state.shellRelease='e'
    assert.equal(await updateState(page),'redundant','mixed HTML and manifest cannot activate')
    assert.deepEqual(Object.keys(await snapshot(page)).sort(),Object.keys(updated).sort())
    await clearHttpCache(context,page);await context.setOffline(true)
    await page.reload({waitUntil:'load'})
    assert.equal(await page.evaluate(()=>window.entryRelease),'b')
    report.cases.push({name:'mixed-release-HTML-manifest-install-preserves-working-offline-build',passed:true})
    await context.close()
  }
  assert.deepEqual(report.pageErrors,[],'uncaught page errors')
  report.ok=true
}catch(error){report.ok=false;report.failure=error.stack;process.exitCode=1}
finally{
  await browser.close();await new Promise(resolve=>server.close(resolve))
  if(process.env.HOMEFLOW_PWA_REPORT)await writeFile(process.env.HOMEFLOW_PWA_REPORT,JSON.stringify(report,null,2)+'\n')
  console.log(JSON.stringify(report,null,2))
}
