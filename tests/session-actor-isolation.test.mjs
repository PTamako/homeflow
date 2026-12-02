import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,readdirSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import vm from 'node:vm'
import worker from '../worker/index.js'

const origin='https://homeflow.example.test'
const cookie='b'.repeat(64)
function database(){
 const sqlite=new DatabaseSync(':memory:')
 const manifest=readFileSync(new URL('../scripts/check_migrations.py',import.meta.url),'utf8')
 const block=manifest.split('MIGRATIONS=[')[1].split(']')[0]
 const names=[...block.matchAll(/"(\d{4}_[^"]+\.sql)"/g)].map(x=>x[1])
 sqlite.exec('PRAGMA foreign_keys=ON')
 for(const name of names)sqlite.exec(readFileSync(new URL('../migrations/'+name,import.meta.url),'utf8'))
 sqlite.exec("INSERT INTO environment_identity(key,database_name) VALUES('current','homeflow')")
 sqlite.exec('CREATE TABLE d1_migrations(name TEXT PRIMARY KEY)')
 for(const name of names)sqlite.prepare('INSERT INTO d1_migrations VALUES(?)').run(name)
 sqlite.exec(`INSERT INTO households(id,display_name) VALUES('home','Home');
  INSERT INTO users(id,login_name,password_salt,password_verifier) VALUES
   ('alice','alice','salt','proof'),('bob','bob','salt','proof');
  INSERT INTO household_members(household_id,user_id,role) VALUES
   ('home','alice','owner'),('home','bob','member');`)
 sqlite.prepare('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)')
  .run(createHash('sha256').update(cookie).digest('hex'),'bob',Date.now()+3600000)
 let writes=0
 const db={prepare(sql){const st=sqlite.prepare(sql);let args=[];return{
  bind(...values){args=values;return this},async first(){return st.get(...args)||null},
  async all(){return{results:st.all(...args)}},async run(){writes++;return{meta:{changes:st.run(...args).changes}}}
 }},async batch(statements){
  sqlite.exec('BEGIN')
  try{const out=[];for(const st of statements)out.push(await st.run());sqlite.exec('COMMIT');return out}
  catch(error){sqlite.exec('ROLLBACK');throw error}
 }}
 const env={APP_ENV:'production',DB:db}
 const call=(path,method='GET',actor='alice',body)=>{
  const headers={cookie:'__Host-hf_session='+cookie,origin,'content-type':'application/json'}
  if(actor!==null)headers['x-homeflow-actor']=actor
  return worker.fetch(new Request(origin+path,{method,headers,...(body===undefined?{}:{body:JSON.stringify(body)})}),env)
 }
 return{sqlite,env,call,get writes(){return writes}}
}

test('old page actor A with cookie B cannot read private business data or create/update/logout',async()=>{
 const f=database()
 try{
  for(const [path,method,body] of [
   ['/api/tasks','GET'],['/api/family','GET'],['/api/portable','GET'],
   ['/api/tasks','POST',{title:'must not be saved',visibility:'household'}],
   ['/api/tasks/aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa','PATCH',{completed:true}],
   ['/api/auth/logout','POST',{}],
  ]){
   const response=await f.call(path,method,'alice',body)
   assert.equal(response.status,409,path)
   assert.deepEqual(await response.json(),{error:'session_actor_changed'})
  }
  assert.equal(f.writes,0)
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM tasks').get().n,0)
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM sessions').get().n,1)
 }finally{f.sqlite.close()}
})
test('matching actor writes once as current member; legacy/no-header and anonymous auth remain compatible',async()=>{
 const f=database()
 try{
  const created=await f.call('/api/tasks','POST','bob',{title:'Correct actor',visibility:'private'})
  assert.equal(created.status,201)
  assert.equal(f.sqlite.prepare('SELECT creator_user_id FROM tasks').get().creator_user_id,'bob')
  assert.equal((await f.call('/api/tasks','GET',null)).status,200)
  const status=await worker.fetch(new Request(origin+'/api/auth/bootstrap-status'),f.env)
  assert.equal(status.status,200)
  assert.equal((await status.json()).initialized,true)
  const anon=await worker.fetch(new Request(origin+'/api/tasks'),f.env)
  assert.equal(anon.status,401)
 }finally{f.sqlite.close()}
})

let moduleId=0
async function browserFixture(run){
 const old={fetch:globalThis.fetch,window:globalThis.window,location:globalThis.location}
 const location=new URL(origin+'/')
 const window=Object.assign(new EventTarget(),{location})
 globalThis.window=window;globalThis.location=location
 const requests=[]
 let reply=()=>Response.json({ok:true})
 globalThis.fetch=async(input,init)=>{
  const request=new Request(input instanceof Request?input:new URL(input,location),init)
  requests.push(request)
  return reply(request)
 }
 try{
  const transport=await import(new URL('../src/session-fetch.mjs?test='+ ++moduleId,import.meta.url))
  let events=0
  window.addEventListener(transport.SESSION_CHANGED_EVENT,()=>events++)
  return await run({...transport,requests,reply(fn){reply=fn},get events(){return events}})
 }finally{
  globalThis.fetch=old.fetch
  if(old.window===undefined)delete globalThis.window;else globalThis.window=old.window
  if(old.location===undefined)delete globalThis.location;else globalThis.location=old.location
 }
}
const changed=error=>error?.code==='session_actor_changed'&&error.permanent===true

test('browser transport pins same-origin API reads/writes and preserves Request headers/options',async()=>browserFixture(async f=>{
 f.setSessionActor('alice')
 await f.sessionFetch('/api/tasks')
 await f.sessionFetch(new Request(origin+'/api/media/upload?memoryId=one',{
  method:'POST',headers:{'content-type':'image/jpeg','x-extra':'one'},body:'image'}))
 await f.sessionFetch(new URL(origin+'/api/tasks'),{method:'POST',headers:{'x-homeflow-offline-actor':'alice'},body:'{}'})
 for(const request of f.requests)assert.equal(request.headers.get('x-homeflow-actor'),'alice')
 assert.equal(f.requests[1].headers.get('content-type'),'image/jpeg')
 assert.equal(f.requests[1].headers.get('x-extra'),'one')
 assert.equal(await f.requests[1].text(),'image')
 assert.equal(f.requests[2].headers.get('x-homeflow-offline-actor'),'alice')
}))
test('browser transport never adds an actor to other origins or anonymous authentication',async()=>browserFixture(async f=>{
 f.setSessionActor('alice')
 for(const path of ['login','join','bootstrap','recover','login-challenge','bootstrap-status','me']){
  await f.sessionFetch('/api/auth/'+path,{headers:{'x-homeflow-actor':'stale'}})
 }
 await f.sessionFetch('https://external.example/api/tasks')
 await f.sessionFetch('/assets/icon.svg')
 for(const request of f.requests)assert.equal(request.headers.get('x-homeflow-actor'),null)
}))
test('actor mismatch locks the page, rejects later writes, and cannot be cleared to retry without a header',async()=>browserFixture(async f=>{
 f.setSessionActor('alice')
 f.reply(()=>Response.json({error:'session_actor_changed'},{status:409}))
 await assert.rejects(f.sessionFetch('/api/tasks',{method:'POST',body:'{}'}),changed)
 assert.equal(f.events,1)
 assert.equal(f.setSessionActor(null),false)
 assert.equal(f.setSessionActor('bob'),false)
 await assert.rejects(f.sessionFetch('/api/tasks',{method:'POST',body:'{}'}),changed)
 await assert.rejects(f.sessionFetch('/api/auth/login',{method:'POST',body:'{}'}),changed)
 assert.equal(f.requests.length,1,'no follow-up write may reach the network')
 assert.equal(f.events,1)
}))
test('a normal business conflict does not lock the session or rewrite the expected identity',async()=>browserFixture(async f=>{
 f.setSessionActor('alice')
 f.reply(()=>Response.json({error:'version_conflict'},{status:409}))
 assert.equal((await f.sessionFetch('/api/tasks')).status,409)
 f.reply(()=>Response.json({ok:true}))
 assert.equal((await f.sessionFetch('/api/tasks')).status,200)
 assert.equal(f.requests[1].headers.get('x-homeflow-actor'),'alice')
 assert.equal(f.events,0)
}))
test('a late response is discarded when another request detects a switched cookie',async()=>browserFixture(async f=>{
 f.setSessionActor('alice')
 let finish
 f.reply(request=>request.url.endsWith('/family')?new Promise(resolve=>{finish=resolve}):
  Response.json({error:'session_actor_changed'},{status:409}))
 const old=f.sessionFetch('/api/family')
 const rejected=assert.rejects(old,changed)
 await assert.rejects(f.sessionFetch('/api/sync/state'),changed)
 finish(Response.json({profiles:[{private:'must not render'}]}))
 await rejected
}))
test('auth/me discovering another identity or an expired login triggers the same reload barrier',async()=>{
 for(const response of [()=>Response.json({user:{id:'bob'}}),()=>Response.json({error:'not_authenticated'},{status:401})]){
  await browserFixture(async f=>{
   f.setSessionActor('alice');f.reply(response)
   await assert.rejects(f.sessionFetch('/api/auth/me'),changed)
   assert.equal(f.events,1)
   assert.equal(f.requests[0].headers.get('x-homeflow-actor'),null)
  })
 }
})
test('a legitimate local logout invalidates old responses while allowing a fresh anonymous identity check',async()=>browserFixture(async f=>{
 f.setSessionActor('alice')
 let finish
 f.reply(()=>new Promise(resolve=>{finish=resolve}))
 const old=f.sessionFetch('/api/family'),rejected=assert.rejects(old,changed)
 assert.equal(f.setSessionActor(null),true)
 finish(Response.json({profiles:['old']}));await rejected
 f.reply(()=>Response.json({error:'not_authenticated'},{status:401}))
 assert.equal((await f.sessionFetch('/api/auth/me')).status,401)
 assert.equal(f.events,0)
}))
test('slow JSON and binary bodies cannot resolve into the next local login after their headers arrived',async()=>{
 for(const method of ['json','text','blob','arrayBuffer','formData']){
  await browserFixture(async f=>{
   f.setSessionActor('alice')
   let stream
   f.reply(()=>new Response(new ReadableStream({start(controller){stream=controller}}),{
    headers:{'content-type':method==='formData'?'application/x-www-form-urlencoded':'application/json'},
   }))
   const response=await f.sessionFetch('/api/family')
   const consuming=response[method](),rejected=assert.rejects(consuming,changed)
   f.setSessionActor(null);f.setSessionActor('bob')
   stream.enqueue(new TextEncoder().encode(method==='formData'?'private=alice':'{"private":"alice"}'))
   stream.close()
   await rejected
   assert.throws(()=>response.ok,changed)
  })
 }
})
test('cloned responses retain the identity guard during slow body consumption',async()=>browserFixture(async f=>{
 f.setSessionActor('alice')
 let stream
 f.reply(()=>new Response(new ReadableStream({start(controller){stream=controller}})))
 const response=await f.sessionFetch('/api/media/photo'),clone=response.clone()
 const rejected=assert.rejects(clone.blob(),changed)
 f.setSessionActor(null);f.setSessionActor('bob')
 stream.enqueue(new Uint8Array([1,2,3]));stream.close()
 await rejected
 await assert.rejects(response.arrayBuffer(),changed)
}))
test('direct response stream readers reject bytes that arrive after an account change',async()=>browserFixture(async f=>{
 f.setSessionActor('alice')
 let stream
 f.reply(()=>new Response(new ReadableStream({start(controller){stream=controller}})))
 const response=await f.sessionFetch('/api/media/photo')
 const reader=response.body.getReader(),rejected=assert.rejects(reader.read(),changed)
 await Promise.resolve()
 f.setSessionActor(null);f.setSessionActor('bob')
 stream.enqueue(new Uint8Array([1,2,3]));stream.close()
 await rejected
}))

test('actual browser wrapper and Worker together block cross-tab attribution before any write',async()=>{
 const db=database()
 try{await browserFixture(async f=>{
  f.setSessionActor('alice')
  f.reply(request=>{
   const headers=new Headers(request.headers)
   headers.set('cookie','__Host-hf_session='+cookie);headers.set('origin',origin)
   return worker.fetch(new Request(request,{headers}),db.env)
  })
  await assert.rejects(f.sessionFetch('/api/tasks',{method:'POST',
   headers:{'content-type':'application/json'},body:JSON.stringify({title:'old tab',visibility:'household'})}),changed)
  assert.equal(db.writes,0)
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) n FROM tasks').get().n,0)
 })}finally{db.sqlite.close()}
})

test('session-change UI handler clears private state and reloads at most once',()=>{
 const source=readFileSync(new URL('../src/App.vue',import.meta.url),'utf8')
 const handler=source.slice(source.indexOf('function onSessionChanged(){'),source.indexOf('async function submitAuth(){'))
 const ref=value=>({value}),stored=new Map(),reloaded=[]
 let cleared=0
 const ctx=vm.createContext({
  authReady:ref(true),user:ref({id:'alice'}),profiles:ref(['old']),members:ref(['old']),
  todayRows:ref(['old']),pendingTasks:ref(['old']),todayNextCursor:ref('old'),todayEntryKeys:ref(['old']),
  syncRevision:ref(1),syncPersonalRevision:ref(1),lastTodayPageRevision:ref(1),
  clearPhotoCache(){cleared++},resetPhotoPickerGuard(){},clearToast(){},setUnreadNotificationCount(){},
  sessionStorage:{setItem:(key,value)=>stored.set(key,value)},URL,Date,
  window:{location:{href:origin+'/plans',replace:value=>reloaded.push(value)}},
 })
 vm.runInContext("let sessionReloading=false,todayPageGeneration=0;const sessionNoticeKey='notice';"+handler,ctx)
 ctx.onSessionChanged();ctx.onSessionChanged()
 assert.equal(ctx.authReady.value,false)
 assert.equal(ctx.user.value,null)
 assert.equal(ctx.profiles.value.length,0)
 assert.equal(ctx.todayRows.value.length,0)
 assert.equal(cleared,1)
 assert.equal(reloaded.length,1)
 assert.match(reloaded[0],/\/plans\?_hf_session=/)
 assert.equal(stored.get('notice'),'1')
 assert.match(source,/window\.addEventListener\(SESSION_CHANGED_EVENT,onSessionChanged\)/)
})

test('every foreground fetch entry imports the same session transport',()=>{
 const base=new URL('../src/',import.meta.url)
 const walk=url=>readdirSync(url,{withFileTypes:true}).flatMap(entry=>
  entry.isDirectory()?walk(new URL(entry.name+'/',url)):[new URL(entry.name,url)])
 for(const url of walk(base)){
  if(!/\.(vue|ts|js)$/.test(url.pathname))continue
  const source=readFileSync(url,'utf8').replace(/\/\*[\s\S]*?\*\//g,'').replace(/^\s*\/\/.*$/gm,'')
  if(/\bfetch\(/.test(source))assert.match(source,/import \{sessionFetch as fetch(?:,|\})/,
   'unguarded foreground fetch: '+url.pathname)
 }
})
