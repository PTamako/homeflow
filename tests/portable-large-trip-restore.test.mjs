import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import {portableRoute} from '../worker/portable.js'
import {tripsRoute,validatedTripPayload} from '../worker/trips.js'
import worker from '../worker/index.js'
import {planRestoreChunks,RESTORE_MAX_BYTES,RESTORE_SINGLE_MAX_BYTES,
 RESTORE_TRIP_MAX_ROW_BYTES} from '../src/restore-chunks.mjs'

const origin='https://homeflow.example.test'
const owner={household_id:'home',user_id:'alice',role:'owner'}
const partner={household_id:'home',user_id:'member01',role:'member'}
const participants=Array.from({length:20},(_,i)=>'member'+String(i+1).padStart(2,'0'))
const uid=index=>'00000000-0000-4000-8000-'+String(index).padStart(12,'0')
const encodedBytes=value=>new TextEncoder().encode(JSON.stringify(value)).byteLength
const hash=value=>createHash('sha256').update(value).digest('hex')
const manifest=readFileSync(new URL('../scripts/check_migrations.py',import.meta.url),'utf8')
const names=[...manifest.split('MIGRATIONS=[')[1].split(']')[0]
 .matchAll(/"(\d{4}_[^"]+\.sql)"/g)].map(match=>match[1])

function fixture(){
 const sqlite=new DatabaseSync(':memory:')
 sqlite.exec('PRAGMA foreign_keys=ON')
 for(const name of names)sqlite.exec(readFileSync(new URL('../migrations/'+name,import.meta.url),'utf8'))
 sqlite.exec("INSERT INTO environment_identity(key,database_name) VALUES('current','homeflow')")
 sqlite.exec('CREATE TABLE d1_migrations(name TEXT PRIMARY KEY)')
 for(const name of names)sqlite.prepare('INSERT INTO d1_migrations VALUES(?)').run(name)
 sqlite.exec("INSERT INTO households(id,display_name) VALUES('home','Home'),('foreign','Other')")
 for(const user of ['alice',...participants,'outsider']){
  sqlite.prepare('INSERT INTO users(id,login_name,password_salt,password_verifier) VALUES(?,?,?,?)')
   .run(user,user,'salt','proof')
  sqlite.prepare('INSERT INTO household_members(household_id,user_id,role) VALUES(?,?,?)')
   .run(user==='outsider'?'foreign':'home',user,user==='alice'||user==='outsider'?'owner':'member')
 }
 let writes=0
 const db={prepare(sql){const statement=sqlite.prepare(sql);let args=[];return {
  bind(...values){args=values;return this},
  async first(){return statement.get(...args)||null},
  async all(){return {results:statement.all(...args)}},
  async run(){writes++;return {meta:{changes:Number(statement.run(...args).changes)}}}
 }},async batch(statements){
  sqlite.exec('BEGIN')
  try{
   const results=[]
   for(const statement of statements)results.push(await statement.run())
   sqlite.exec('COMMIT');return results
  }catch(error){sqlite.exec('ROLLBACK');throw error}
 }}
 const call=async(route,path,body,session=owner)=>{
  const response=await route(new Request(origin+path,{
   method:body===undefined?'GET':'POST',...(body===undefined?{}:{body:JSON.stringify(body)})
  }),db,path.split('?')[0],session)
  return {status:response.status,body:await response.json()}
 }
 const restore=(chunk,mode='preview',session=owner)=>call(portableRoute,
  '/api/portable/'+(chunk.single?'restore-single':'restore'),{...chunk,[mode]:true},session)
 const exported=async()=>{
  const result=await call(portableRoute,'/api/portable?dataset=trips')
  assert.equal(result.status,200)
  return result.body.items
 }
 return {sqlite,db,call,restore,exported,get writes(){return writes}}
}

function travelPlan(){
 return {format:'homeflow.trip',schemaVersion:1,importSourceId:'trip-roundtrip',trip:{
  externalId:'journey',title:'旅'.repeat(500),destination:'海'.repeat(500),
  startDate:'2026-12-20',endDate:'2026-12-21',timeZone:'Pacific/'+'T'.repeat(72),
  participants:['traveler'],currency:'USD',budget:{amount:100000000000,currency:'USD',status:'confirmed'},
  days:[{date:'2026-12-20',items:[{externalId:'itinerary',title:'a',place:{name:'Tokyo'},
   category:'activity',bookingStatus:'not_booked',verification:{status:'unverified'}}]}],
  notes:''
 }}
}
function record(plan=travelPlan()){
 return {id:uid(1),visibility:'household',title:plan.trip.title,destination:plan.trip.destination,
  start_on:plan.trip.startDate,end_on:plan.trip.endDate,timezone:plan.trip.timeZone,
  budget_amount:plan.trip.budget.amount,currency:plan.trip.currency,status:'planning',
  import_source_key:plan.importSourceId,import_hash:hash(JSON.stringify(plan)),
  participant_user_ids:JSON.stringify(participants),plan_json:JSON.stringify(plan)}
}

test('real import/edit/export/restore roundtrip preserves a large Unicode plan and all imported trip fields',async()=>{
 const source=fixture(),target=fixture()
 try{
  const plan=travelPlan()
  plan.trip.notes='旅行🌸"\\\n'.repeat(1000)
  const body={payload:plan,visibility:'household',participants}
  plan.trip.notes+='x'.repeat(299950-encodedBytes(body))
  assert.equal(encodedBytes(body),299950)
  assert.equal(validatedTripPayload(plan),null)
  const imported=await source.call(tripsRoute,'/api/trips/import',body)
  assert.equal(imported.status,201,JSON.stringify(imported.body))
  // Editing a valid near-limit import can enlarge the saved plan past the
  // import request cap. Restoring only up to 300KB would lose such history.
  const path='/api/trips/'+imported.body.id+'/items/itinerary'
  const edit=await tripsRoute(new Request(origin+path,{method:'PATCH',
   body:JSON.stringify({title:'旅'.repeat(150)})}),source.db,path,owner)
  assert.equal(edit.status,200)
  const [before]=await source.exported()
  assert.ok(before.plan_json.length>160000)
  assert.ok(new TextEncoder().encode(before.plan_json).byteLength>300000)
  const [chunk]=planRestoreChunks({trips:[before]},['trips'])
  assert.equal(chunk.single,true)
  assert.ok(encodedBytes({...chunk,confirm:true})>RESTORE_MAX_BYTES)
  assert.ok(encodedBytes({...chunk,confirm:true})<=RESTORE_SINGLE_MAX_BYTES)
  const ordinary=await target.call(portableRoute,'/api/portable/restore',{...chunk,preview:true})
  assert.equal(ordinary.status,413,'ordinary requests keep the original 100KB limit')
  assert.equal((await target.restore(chunk)).body.readOnly,true)
  assert.equal(target.writes,0,'all preview validation is read-only')
  const saved=await target.restore(chunk,'confirm')
  assert.equal(saved.status,200,JSON.stringify(saved.body))
  assert.equal(saved.body.inserted,1)
  const replay=await target.restore(chunk,'confirm')
  assert.equal(replay.status,200)
  assert.equal(replay.body.inserted,0)
  const [after]=await target.exported()
  for(const key of ['id','household_id','created_by','visibility','title','destination',
   'start_on','end_on','timezone','budget_amount','currency','status','import_source_key',
   'import_hash','plan_json','participant_user_ids'])assert.equal(after[key],before[key],key)
  assert.equal(after.currency,'USD')
  assert.equal(JSON.parse(after.participant_user_ids).length,20)
  assert.ok(!JSON.parse(after.participant_user_ids).includes('alice'),
   'restore must preserve a selected traveler set that excludes its creator')
  assert.equal(after.trip_rewarded_at,null,'a backup must not mint travel rewards')
 }finally{source.sqlite.close();target.sqlite.close()}
})

test('the full SQLite row fits exactly at 2MB, including escaped plan, metadata and record header',async()=>{
 const source=fixture(),target=fixture()
 try{
  const plan=travelPlan(),row=record(plan)
  const saved=await source.restore({dataset:'trips',items:[row]},'confirm')
  assert.equal(saved.status,200,JSON.stringify(saved.body))
  plan.trip.notes='\\'.repeat(995000)
  const setPlan=()=>{
   const raw=JSON.stringify(plan)
   source.sqlite.prepare('UPDATE trips SET plan_json=?,import_hash=? WHERE id=?').run(raw,hash(raw),row.id)
  }
  const storedBytes=f=>f.sqlite.prepare("SELECT SUM(payload) AS bytes FROM dbstat WHERE name='trips'").get().bytes
  setPlan()
  const remaining=RESTORE_TRIP_MAX_ROW_BYTES-storedBytes(source)
  assert.ok(remaining>0&&remaining<15000)
  plan.trip.notes+='x'.repeat(remaining)
  setPlan()
  assert.equal(storedBytes(source),RESTORE_TRIP_MAX_ROW_BYTES,
   'dbstat measures actual serialized SQLite payload independently of the Worker')
  const [before]=await source.exported()
  const [chunk]=planRestoreChunks({trips:[before]},['trips'])
  assert.equal(chunk.single,true)
  assert.ok(encodedBytes({...chunk,confirm:true})>3900000,'escaping almost doubles wire size')
  assert.ok(encodedBytes({...chunk,confirm:true})<=RESTORE_SINGLE_MAX_BYTES)
  const preview=await target.restore(chunk)
  assert.equal(preview.status,200,JSON.stringify(preview.body))
  assert.equal(target.writes,0)
  const restored=await target.restore(chunk,'confirm')
  assert.equal(restored.status,200,JSON.stringify(restored.body))
  assert.equal(restored.body.inserted,1)
  assert.equal(storedBytes(target),RESTORE_TRIP_MAX_ROW_BYTES)
  assert.equal((await target.exported())[0].plan_json,before.plan_json)
  assert.equal((await target.restore(chunk,'confirm')).body.inserted,0)

  plan.trip.notes+='x'
  const tooLarge={...before,id:uid(2),plan_json:JSON.stringify(plan)}
  assert.ok(new TextEncoder().encode(tooLarge.plan_json).byteLength<RESTORE_TRIP_MAX_ROW_BYTES,
   'the plan alone fits; its surrounding row makes this record impossible')
  const beforeWrites=target.writes
  for(const mode of ['preview','confirm']){
   const rejected=await target.restore({dataset:'trips',items:[tooLarge],single:true},mode)
   assert.equal(rejected.status,413)
   assert.deepEqual(rejected.body,{error:'restore_trip_row_too_large',
    maxBytes:RESTORE_TRIP_MAX_ROW_BYTES,recordId:uid(2)})
  }
  assert.equal(target.writes,beforeWrites)
  assert.equal(target.sqlite.prepare('SELECT COUNT(*) n FROM trips').get().n,1)
 }finally{source.sqlite.close();target.sqlite.close()}
})

test('dedicated restore accepts only one trip, requires confirmation, and never writes invalid batches',async()=>{
 const f=fixture()
 try{
  for(const body of [
   {dataset:'memories',items:[{id:uid(1),title:'not a trip'}],preview:true},
   {dataset:'trips',items:[record(),{...record(),id:uid(2)}],confirm:true},
   {dataset:'trips',items:[],preview:true},
  ]){
   const result=await f.call(portableRoute,'/api/portable/restore-single',body)
   assert.equal(result.status,400)
   assert.equal(result.body.error,'invalid_restore_batch')
  }
  const missing=await f.call(portableRoute,'/api/portable/restore-single',{
   dataset:'trips',items:[record()]})
  assert.equal(missing.status,409)
  assert.equal(missing.body.error,'confirmation_required')
  const invalid=await f.restore({dataset:'trips',items:[{...record(),currency:['USD']}],single:true})
  assert.equal(invalid.status,400,'preview must reject non-string SQL values')
  assert.equal(invalid.body.error,'invalid_restore_record')
  assert.equal(f.writes,0)
 }finally{f.sqlite.close()}
})

test('dedicated request byte boundary and deceptive chunked overflow are enforced before writes',async()=>{
 const db={prepare(){throw Error('invalid or preview requests must not prepare a write')},
  batch(){throw Error('invalid or preview requests must not write')}}
 const path='/api/portable/restore-single'
 const payload={dataset:'trips',items:[record()],preview:true,padding:''}
 payload.padding='x'.repeat(RESTORE_SINGLE_MAX_BYTES-encodedBytes(payload))
 const raw=JSON.stringify(payload)
 assert.equal(new TextEncoder().encode(raw).byteLength,RESTORE_SINGLE_MAX_BYTES)
 const exact=await portableRoute(new Request(origin+path,{method:'POST',body:raw}),db,path,owner)
 assert.equal(exact.status,200)
 const overflow=await portableRoute(new Request(origin+path,{method:'POST',body:raw+' '}),db,path,owner)
 assert.equal(overflow.status,413)
 let pulled=0,cancelled=false
 const streamed=new Request(origin+path,{method:'POST',duplex:'half',headers:{'content-length':'1'},
  body:new ReadableStream({
   pull(controller){pulled++;if(pulled>160)controller.close();else controller.enqueue(new Uint8Array(32768))},
   cancel(){cancelled=true}
  })})
 const response=await portableRoute(streamed,db,path,owner)
 assert.equal(response.status,413)
 assert.equal((await response.json()).error,'restore_chunk_too_large')
 assert.equal(cancelled,true)
 assert.ok(pulled<160,'the oversized stream must stop before reaching its end')
})

test('new restore route remains actor-bound, session-owned and insert-only across household members',async()=>{
 const f=fixture()
 try{
  const cookie='b'.repeat(64)
  f.sqlite.prepare('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)')
   .run(hash(cookie),partner.user_id,Date.now()+3600000)
  const env={APP_ENV:'production',DB:f.db}
  const stale=await worker.fetch(new Request(origin+'/api/portable/restore-single',{
   method:'POST',headers:{origin,cookie:'__Host-hf_session='+cookie,'x-homeflow-actor':'alice'},
   body:JSON.stringify({dataset:'trips',items:[record()],confirm:true})}),env)
  assert.equal(stale.status,409)
  assert.deepEqual(await stale.json(),{error:'session_actor_changed'})
  assert.equal(f.writes,0)
  const original=record()
  assert.equal((await f.restore({dataset:'trips',items:[original],single:true},'confirm')).body.inserted,1)
  const collision=await f.restore({dataset:'trips',items:[{...original,title:'try to replace'}],single:true},'confirm',partner)
  assert.equal(collision.status,200)
  assert.equal(collision.body.inserted,0)
  const preserved=f.sqlite.prepare('SELECT created_by,title FROM trips WHERE id=?').get(original.id)
  assert.equal(preserved.created_by,'alice')
  assert.equal(preserved.title,original.title)
  const copied={...original,id:uid(3),import_source_key:'new-copy',household_id:'foreign',
   created_by:'outsider',visibility:'private',participant_user_ids:JSON.stringify(['outsider'])}
  assert.equal((await f.restore({dataset:'trips',items:[copied],single:true},'confirm',partner)).body.inserted,1)
  const owned=f.sqlite.prepare('SELECT household_id,created_by,participant_user_ids FROM trips WHERE id=?').get(uid(3))
  assert.equal(owned.household_id,partner.household_id)
  assert.equal(owned.created_by,partner.user_id)
  assert.deepEqual(JSON.parse(owned.participant_user_ids),[partner.user_id])
 }finally{f.sqlite.close()}
})
