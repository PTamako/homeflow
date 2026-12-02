import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {notificationsRoute} from '../worker/notifications.js'

const day='2026-12-02'
const recipient='11111111-1111-4111-8111-111111111111'
const sender='22222222-2222-4222-8222-222222222222'
const session={household_id:'test-home',user_id:recipient}
const uid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0')
const prefix='scheduled:system:credit-card-spending-'
const route='/api/notifications/today'

function fixture(t){
 t.mock.method(Date,'now',()=>Date.parse(day+'T03:00:00Z'))
 const sqlite=new DatabaseSync(':memory:')
 t.after(()=>sqlite.close())
 sqlite.exec('PRAGMA foreign_keys=ON')
 const manifest=readFileSync(new URL('../scripts/check_migrations.py',import.meta.url),'utf8')
 const names=manifest.match(/MIGRATIONS=\[([\s\S]*?)\]/)[1].match(/"[^"]+\.sql"/g).map(x=>x.slice(1,-1))
 for(const name of names)sqlite.exec(readFileSync(new URL('../migrations/'+name,import.meta.url),'utf8'))
 sqlite.prepare('INSERT INTO households(id,display_name) VALUES(?,?)').run(session.household_id,'Test household')
 for(const user of [recipient,sender])sqlite.prepare(`INSERT INTO users
  (id,login_name,password_salt,password_verifier) VALUES(?,?,?,?)`).run(user,user,'salt','verifier')
 const insert=sqlite.prepare(`INSERT INTO notification_inbox
  (id,household_id,sender_user_id,recipient_user_id,kind,title,message,delivery_status,
   sent_devices,local_day,created_at,read_at,dedupe_key)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
 const put=(n,{kind='system',dedupeKey=null,read=false,sent=false,hour=8}={})=>{
  insert.run(uid(n),session.household_id,sender,recipient,kind,'Test notice '+n,
   'Synthetic annual spending alert',sent?'sent':'app_only',sent?1:0,day,
   day+' '+String(hour).padStart(2,'0')+':00:00',read?day+' 01:00:00':null,dedupeKey)
  return uid(n)
 }
 // Retired milestones remain hidden even if already read, pushed, or both.
 const hidden=[
  put(1,{dedupeKey:prefix+'lower-old-1',hour:20}),
  put(2,{dedupeKey:prefix+'lower-old-2',read:true,hour:21}),
  put(3,{dedupeKey:prefix+'lower-old-3',sent:true,hour:22}),
  put(4,{dedupeKey:prefix+'lower-old-4',read:true,sent:true,hour:23})
 ]
 const visible=[
  put(10,{dedupeKey:prefix+'lower-below-current',hour:7}),
  put(11,{dedupeKey:prefix+'upper-current',hour:6}),
  put(12,{kind:'task',dedupeKey:'scheduled:task:ordinary',hour:12}),
  put(13,{kind:'family',hour:11}),
  put(14,{kind:'system',hour:10}),
  put(15,{kind:'task',dedupeKey:prefix+'lower-task-not-a-milestone',hour:9}),
  put(16,{kind:'routine',dedupeKey:'scheduled:routine:ordinary',hour:8}),
  put(17,{kind:'task',read:true,hour:7})
 ]
 const db={prepare(sql){
  const statement=sqlite.prepare(sql);let args=[]
  return {bind(...values){args=values;return this},
   async run(){return {meta:{changes:statement.run(...args).changes}}},
   async first(){return statement.get(...args)||null},
   async all(){return {results:statement.all(...args)}}}
 },async batch(statements){return Promise.all(statements.map(statement=>statement.all()))}}
 const request=async(path,options={},account=session)=>{
  const response=await notificationsRoute(new Request('https://homeflow.invalid'+path,options),
   db,new URL('https://homeflow.invalid'+path).pathname,account)
  return {status:response.status,body:await response.json()}
 }
 const snapshot=()=>sqlite.prepare('SELECT * FROM notification_inbox ORDER BY id').all()
 const legacySnapshot=()=>snapshot().filter(row=>hidden.includes(row.id))
 return {sqlite,request,snapshot,legacySnapshot,hidden,visible}
}

test('retired lower milestones are filtered before received/sent pagination, counts and focus without erasing history',async t=>{
 const f=fixture(t),before=f.snapshot()
 for(const view of ['received','sent']){
  const account=view==='received'?session:{...session,user_id:sender}
  const items=[]
  let cursor=null,pages=0
  do{
   const query='?view='+view+(cursor?'&before='+encodeURIComponent(cursor):'')
   const result=await f.request(route+query,{},account)
   assert.equal(result.status,200)
   assert.equal(result.body.unreadCount,view==='received'?7:0)
   assert.equal(result.body.items.length,pages===0?5:3,'hidden rows must not leave short cursor pages')
   items.push(...result.body.items)
   cursor=result.body.nextCursor
   pages++
   assert.ok(pages<=2,'pagination must terminate without repeating visible rows')
  }while(cursor)
  assert.equal(items.length,8)
  assert.deepEqual(items.map(item=>item.id).sort(),[...f.visible].sort())
  assert.ok(items.every(item=>!f.hidden.includes(item.id)))
  if(view==='received')assert.deepEqual(items.slice(0,2).map(item=>item.id),[uid(10),uid(11)])
 }
 for(const id of f.hidden){
  const focused=await f.request(route+'?focus='+id)
  assert.equal(focused.status,200)
  assert.equal(focused.body.focusItem,null)
  assert.equal(focused.body.unreadCount,7)
 }
 for(const id of [uid(10),uid(11),uid(12)]){
  const focused=await f.request(route+'?focus='+id)
  assert.equal(focused.body.focusItem.id,id,'current lower, upper and task deep links remain valid')
 }
 const badge=await f.request('/api/notifications/badge')
 assert.equal(badge.body.unreadCount,7)
 assert.deepEqual(f.snapshot(),before,'visibility filtering must preserve stored delivery/read history')
})

test('read-all changes only visible current notifications and excludes legacy rows from its count and badge',async t=>{
 const f=fixture(t),before=f.legacySnapshot()
 const first=await f.request('/api/notifications/today/read-all',{method:'POST'})
 assert.equal(first.status,200)
 assert.deepEqual(first.body,{ok:true,markedCount:7,unreadCount:0})
 assert.deepEqual(f.legacySnapshot(),before,'read-all must not acknowledge hidden false alarms')
 assert.equal(f.snapshot().filter(row=>f.visible.includes(row.id)&&!row.read_at).length,0)
 const second=await f.request('/api/notifications/today/read-all',{method:'POST'})
 assert.equal(second.body.markedCount,0)
 assert.equal((await f.request('/api/notifications/badge')).body.unreadCount,0)
 assert.equal((await f.request(route)).body.unreadCount,0)
 assert.equal(f.snapshot().length,12)
})

test('legacy individual read/unread actions cannot revive false alarms or mutate their stored history',async t=>{
 const f=fixture(t),before=f.legacySnapshot()
 for(const id of f.hidden){
  for(const verb of ['read','unread']){
   const path='/api/notifications/'+id+'/'+verb
   const plain=await f.request(path,{method:'POST'})
   assert.equal(plain.status,404)
   assert.equal(plain.body.error,'not_found')
   const guarded=await f.request(path,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({expectedCompletionKey:null})})
   assert.equal(guarded.status,409)
   assert.equal(guarded.body.error,'notification_changed')
  }
 }
 assert.deepEqual(f.legacySnapshot(),before)
 for(const id of [uid(10),uid(11),uid(12)]){
  const read=await f.request('/api/notifications/'+id+'/read',{method:'POST'})
  assert.equal(read.status,200)
  assert.equal(read.body.unreadCount,6)
  const unread=await f.request('/api/notifications/'+id+'/unread',{method:'POST'})
  assert.equal(unread.status,200)
  assert.equal(unread.body.unreadCount,7)
 }
 assert.equal((await f.request('/api/notifications/badge')).body.unreadCount,7)
 assert.deepEqual(f.legacySnapshot(),before)
 assert.equal(f.snapshot().length,12)
})
