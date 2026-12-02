import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
import vm from 'node:vm'

const read=path=>readFileSync(new URL(path,import.meta.url),'utf8')
const extract=(source,start,end)=>{
 const begin=source.indexOf(start),finish=source.indexOf(end,begin+start.length)
 assert.ok(begin>=0&&finish>begin,'component function not found: '+start)
 return stripTypeScriptTypes(source.slice(begin,finish),{mode:'strip'})
}
const ref=value=>({value})
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}}

test('family profile ordering uses the next birthday across JST midnight and year rollover',()=>{
 const source=read('../src/App.vue')
 const ctx=vm.createContext({currentJstDay:ref('2026-12-02')})
 vm.runInContext(extract(source,'function upcomingProfileDay(', 'const pets=computed'),ctx)
 assert.equal(ctx.upcomingProfileDay('1990-12-03'),'2026-12-03')
 assert.equal(ctx.upcomingProfileDay('1990-12-01'),'2027-12-01')
 assert.equal(ctx.upcomingProfileDay(null),'9999-12-31')
 const earlier={id:'1',displayName:'Z',birthday:'1990-12-02'}
 const later={id:'2',displayName:'A',birthday:'1990-12-03'}
 assert.ok(ctx.profileUrgency(earlier,later)<0)
 ctx.currentJstDay.value='2026-12-03'
 assert.ok(ctx.profileUrgency(earlier,later)>0)
 ctx.currentJstDay.value='2027-02-01'
 assert.equal(ctx.upcomingProfileDay('2024-02-29'),'2027-02-28')
 ctx.currentJstDay.value='2028-02-01'
 assert.equal(ctx.upcomingProfileDay('2024-02-29'),'2028-02-29')
})

function financeFixture(){
 const source=read('../src/components/FinancePanel.vue'),requests=[]
 const ctx=vm.createContext({
  available:ref(true),target:ref('trip-a'),kind:ref('trip'),
  links:ref([]),sanitizedTripTotal:ref(0),sanitizedTripCount:ref(0),tripLinksReady:ref(false),
  start:ref('2026-12-01'),end:ref('2026-12-02'),entries:ref([]),nextCursor:ref(null),
  busy:ref(false),error:ref(''),recurringGoal:ref(false),netLoaded:ref(false),
  linksRequest:0,candidatesRequest:0,URLSearchParams,clearToast(){},
  api(path){const item=deferred();requests.push({path,...item});return item.promise},
  watch(_sources,callback){ctx.filtersChanged=callback}
 })
 vm.runInContext(extract(source,'async function refreshLinks(){','async function linkEntry('),ctx)
 vm.runInContext(extract(source,'watch([kind,target,start,end],()=>{','watch(selected,value=>{'),ctx)
 return {ctx,requests}
}

test('a slow previous trip cannot overwrite the current trip links or summary',async()=>{
 const {ctx,requests}=financeFixture()
 const old=ctx.refreshLinks()
 ctx.target.value='trip-b'
 const current=ctx.refreshLinks()
 requests[1].resolve({items:[{linkId:'b'}],summaryOnly:true,total:200,linkedCount:1})
 await current
 requests[0].resolve({items:[{linkId:'a'}],summaryOnly:true,total:900,linkedCount:4})
 await old
 assert.equal(ctx.links.value[0].linkId,'b')
 assert.equal(ctx.sanitizedTripTotal.value,200)
 assert.equal(ctx.sanitizedTripCount.value,1)
})

test('same-trip refreshes ignore an older result and stale errors',async()=>{
 const {ctx,requests}=financeFixture()
 const old=ctx.refreshLinks(),current=ctx.refreshLinks()
 requests[1].resolve({items:[{linkId:'fresh'}]});await current
 requests[0].reject(Error('stale failure'));await old
 assert.equal(ctx.links.value[0].linkId,'fresh')
 assert.equal(ctx.error.value,'')
})

test('candidate filters invalidate stale results and pagination even if filters change back',async()=>{
 const {ctx,requests}=financeFixture()
 const old=ctx.loadCandidates()
 ctx.entries.value=[{id:'old'}];ctx.nextCursor.value='old-cursor'
 ctx.start.value='2026-11-01';ctx.filtersChanged()
 assert.equal(ctx.entries.value.length,0)
 assert.equal(ctx.nextCursor.value,null)
 ctx.start.value='2026-12-01';ctx.filtersChanged()
 requests[0].resolve({entries:[{id:'stale'}],nextCursor:'stale-cursor'});await old
 assert.equal(ctx.entries.value.length,0)
 assert.equal(ctx.nextCursor.value,null)
 assert.equal(ctx.busy.value,false)
 const current=ctx.loadCandidates()
 requests[1].resolve({entries:[{id:'current'}],nextCursor:'current-cursor'});await current
 assert.equal(ctx.entries.value[0].id,'current')
 assert.equal(ctx.nextCursor.value,'current-cursor')
})

function photoFixture(){
 let now=0,created=0,fetches=0,fail=false
 const revoked=new Set(),opened=[]
 const cache=vm.createContext({
  Date:{now:()=>now},
  URL:{createObjectURL:()=>`blob:photo-${++created}`,revokeObjectURL:url=>revoked.add(url)},
  async fetch(){fetches++;if(fail)throw Error('offline');return {ok:true,blob:async()=>new Blob(['jpeg'],{type:'image/jpeg'})}}
 })
 const cacheSource=stripTypeScriptTypes(read('../src/photo-session-cache.ts'),{mode:'strip'})
  .replace(/^import \{sessionFetch as fetch\} from '\.\/session-fetch\.mjs'\s*$/m,'')
  .replace(/\bexport /g,'')
 vm.runInContext(cacheSource,cache)
 const source=read('../src/components/PhotoThumbnail.vue')
 const ctx=vm.createContext({
  props:{id:'first',userId:'owner'},url:ref(''),error:ref(false),live:true,revision:0,
  readPhoto:cache.readPhoto,emit:(event,url)=>opened.push({event,url})
 })
 vm.runInContext(extract(source,'async function load(){','function watchVisibility(){')+
  extract(source,'async function open(){','onMounted('),ctx)
 return {ctx,cache,opened,revoked,get fetches(){return fetches},advance(ms){now+=ms},fail(){fail=true}}
}

test('opening an evicted thumbnail obtains a live photo URL; cache hits avoid network reads',async()=>{
 const fixture=photoFixture(),{ctx,cache,opened,revoked}=fixture
 await ctx.load()
 const first=ctx.url.value
 await ctx.open()
 assert.equal(fixture.fetches,1)
 assert.equal(opened[0].url,first)
 for(let index=0;index<24;index++)await cache.readPhoto('owner','other-'+index)
 assert.ok(revoked.has(first))
 await ctx.open()
 assert.equal(fixture.fetches,26)
 assert.notEqual(opened[1].url,first)
 assert.equal(revoked.has(opened[1].url),false)
})

test('opening an expired thumbnail cannot emit a stale URL after a failed fetch',async()=>{
 const fixture=photoFixture(),{ctx,opened,revoked}=fixture
 await ctx.load()
 const first=ctx.url.value
 fixture.advance(8*60*1000+1);fixture.fail()
 await ctx.open()
 assert.ok(revoked.has(first))
 assert.equal(opened.length,0)
 assert.equal(ctx.error.value,true)
})

test('a thumbnail unmounted while loading cannot open a late private image',async()=>{
 const fixture=photoFixture(),{ctx,opened}=fixture
 const pending=deferred()
 ctx.readPhoto=()=>pending.promise
 const opening=ctx.open()
 ctx.live=false;ctx.revision++
 pending.resolve('blob:old-account')
 await opening
 assert.equal(opened.length,0)
})

function logoutFixture(fail=false){
 const source=read('../src/App.vue'),calls=[],messages=[]
 const ctx=vm.createContext({
  sessionActor:ref('owner'),setSessionActor(value){ctx.sessionActor.value=value;return true},
  clearPhotoCache(){calls.push('clear-photos')},resetPhotoPickerGuard(){},clearToast(){},
  setUnreadNotificationCount(count){calls.push('badge:'+count)},
  navigator:{serviceWorker:{async getRegistration(){return {pushManager:{async getSubscription(){return {
   endpoint:'https://push.example.test/device',async unsubscribe(){calls.push('unsubscribe')}
  }}}}}}},
  async api(path){calls.push(path);if(fail&&path==='/auth/logout')throw Error('offline')},
  async refresh(){calls.push('refresh')},notify(message){messages.push(message)},
  error:ref(''),user:ref({id:'owner'}),profiles:ref([{id:'profile'}]),members:ref([{id:'owner'}]),
  todayRows:ref([{key:'task'}]),todayNextCursor:ref('cursor'),todayEntryKeys:ref(['task']),
  syncRevision:ref(2),syncPersonalRevision:ref(3),manageRevisionCounter:ref(1),
  lastTodayPageRevision:ref(2),todayPageGeneration:1,pendingTasks:ref([{id:'pending'}])
 })
 vm.runInContext(extract(source,'async function logout(){','async function loadTodayPage('),ctx)
 return {ctx,calls,messages}
}

test('failed logout shows a retry warning without clearing session state or immediately logging back in',async()=>{
 const {ctx,calls,messages}=logoutFixture(true)
 await ctx.logout()
 assert.equal(ctx.user.value.id,'owner')
 assert.equal(ctx.sessionActor.value,'owner')
 assert.equal(ctx.todayRows.value[0].key,'task')
 assert.equal(ctx.pendingTasks.value.length,1)
 assert.equal(ctx.manageRevisionCounter.value,2)
 assert.equal(calls.includes('refresh'),false)
 assert.equal(calls.includes('badge:0'),false)
 assert.match(ctx.error.value,/退出结果尚未确认/)
 assert.equal(messages[0],ctx.error.value)
})

test('confirmed logout still revokes device push, clears private UI state and checks the signed-out session',async()=>{
 const {ctx,calls}=logoutFixture()
 await ctx.logout()
 assert.equal(ctx.user.value,null)
 assert.equal(ctx.sessionActor.value,null)
 assert.equal(ctx.profiles.value.length,0)
 assert.equal(ctx.todayRows.value.length,0)
 assert.equal(ctx.pendingTasks.value.length,0)
 assert.equal(ctx.syncRevision.value,null)
 assert.equal(ctx.syncPersonalRevision.value,null)
 assert.equal(ctx.todayPageGeneration,2)
 assert.deepEqual(calls,['clear-photos','/push/subscriptions','unsubscribe','/auth/logout','badge:0','refresh'])
 assert.equal(ctx.error.value,'')
})
