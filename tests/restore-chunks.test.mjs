import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
import vm from 'node:vm'
import {planRestoreChunks,RESTORE_MAX_BYTES,RESTORE_MAX_ITEMS,RESTORE_SINGLE_MAX_BYTES,
 RESTORE_TRIP_MAX_ROW_BYTES} from '../src/restore-chunks.mjs'
import {portableRoute} from '../worker/portable.js'

const uuid=index=>'00000000-0000-4000-8000-'+String(index).padStart(12,'0')
const byteLength=value=>new TextEncoder().encode(JSON.stringify(value)).byteLength
const memory=index=>({id:uuid(index),title:'日本旅行回忆',story:'家'.repeat(7000),
 happened_on:'2026-12-02',visibility:'private'})
const request=payload=>new Request('https://homeflow.example.test/api/portable/restore',{
 method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)})
const session={household_id:'home',user_id:'owner'}

test('large Chinese memory records fit the actual Worker limit and retain idempotent restore behavior',async()=>{
 const items=Array.from({length:15},(_,index)=>memory(index+1))
 assert.ok(byteLength({dataset:'memories',items,confirm:true})>RESTORE_MAX_BYTES)
 const chunks=planRestoreChunks({memories:items},['memories'])
 assert.deepEqual(chunks.map(chunk=>chunk.items.length),[4,4,4,3])
 assert.deepEqual(chunks.flatMap(chunk=>chunk.items),items)
 const inserted=new Set()
 let writes=0
 const db={
  prepare(sql){return {bind(...args){return {sql,args}}}},
  async batch(statements){writes++;return statements.map(statement=>{
   assert.match(statement.sql,/INSERT OR IGNORE INTO memories/)
   const id=statement.args[0],changes=inserted.has(id)?0:1
   inserted.add(id);return {meta:{changes}}
  })}
 }
 for(const chunk of chunks){
  const payload={...chunk,preview:true}
  assert.ok(byteLength(payload)<=RESTORE_MAX_BYTES)
  const response=await portableRoute(request(payload),db,'/api/portable/restore',session)
  assert.equal(response.status,200)
  assert.equal((await response.json()).readOnly,true)
 }
 assert.equal(writes,0)
 for(let attempt=0;attempt<2;attempt++){
  let count=0
  for(const chunk of chunks){
   const payload={...chunk,confirm:true}
   assert.ok(byteLength(payload)<=RESTORE_MAX_BYTES)
   const response=await portableRoute(request(payload),db,'/api/portable/restore',session)
   assert.equal(response.status,200)
   count+=(await response.json()).inserted
  }
  assert.equal(count,attempt===0?15:0)
 }
 assert.equal(inserted.size,15)
})

test('exact UTF-8 boundary includes dataset, array punctuation and both mode envelopes',()=>{
 const item={id:uuid(1),plan_json:''}
 const overhead=byteLength({dataset:'trips',items:[item],confirm:true})
 item.plan_json='x'.repeat(RESTORE_MAX_BYTES-overhead)
 const chunks=planRestoreChunks({trips:[item,{id:uuid(2),plan_json:'next'}]},['trips'])
 assert.equal(chunks.length,2)
 assert.equal(byteLength({...chunks[0],preview:true}),RESTORE_MAX_BYTES)
 assert.equal(byteLength({...chunks[0],confirm:true}),RESTORE_MAX_BYTES)
 item.plan_json+='x'
 const [single]=planRestoreChunks({trips:[item]},['trips'])
 assert.equal(single.single,true)
 assert.deepEqual(single.items,[item])
 assert.ok(byteLength({...single,confirm:true})<=RESTORE_SINGLE_MAX_BYTES)
})

test('JSON escaping, multibyte travel plans and the record-count cap never drop or reorder records',()=>{
 const trips=Array.from({length:17},(_,index)=>({id:uuid(index+1),
  plan_json:JSON.stringify({notes:'中文🌸"\\\n'.repeat(1800)})}))
 const chunks=planRestoreChunks({trips},['trips'])
 assert.ok(chunks.length>1)
 assert.deepEqual(chunks.flatMap(chunk=>chunk.items),trips)
 for(const chunk of chunks){
  assert.ok(chunk.items.length<=RESTORE_MAX_ITEMS)
  for(const mode of ['preview','confirm'])assert.ok(byteLength({...chunk,[mode]:true})<=RESTORE_MAX_BYTES)
 }
 const small=Array.from({length:31},(_,index)=>({id:uuid(index+1)}))
 assert.deepEqual(planRestoreChunks({tasks:small},['tasks']).map(chunk=>chunk.items.length),[15,15,1])
})

const source=readFileSync(new URL('../src/components/BackupPanel.vue',import.meta.url),'utf8')
const extract=(start,end)=>{
 const begin=source.indexOf(start),finish=source.indexOf(end,begin+start.length)
 assert.ok(begin>=0&&finish>begin,'missing BackupPanel function: '+start)
 return stripTypeScriptTypes(source.slice(begin,finish),{mode:'strip'})
}
const ref=value=>({value})
function componentFixture(handle){
 const calls=[],messages=[]
 const order=[...source.match(/const order=\[([\s\S]*?)\]/)[1].matchAll(/'([^']+)'/g)].map(match=>match[1])
 const ctx=vm.createContext({
  order,planRestoreChunks,selectedFile:ref(null),preview:ref(null),photos:ref({}),
  readonlySharedCount:ref(0),error:ref(''),status:ref(''),archiveIntegrity:ref(''),pending:ref(false),
  restoreCounts:ref({}),previewPhotoCount:ref(0),readonlyPhotoCount:ref(0),confirmations:0,
  async api(path,method,payload){calls.push({path,method,payload});return handle?
   handle(path,method,payload):{inserted:payload.items.length}},
  notify(message){messages.push(message)},closeRestoreSheet(){},
  async confirmAction(){ctx.confirmations++;return true}
 })
 vm.runInContext(extract('function clearRestoreDraft(){','function closeRestoreSheet(')+
  extract('function bodyOk(','async function api(')+
  extract('async function chooseArchive(','\n</script>'),ctx)
 const choose=async snapshot=>{
  const text=JSON.stringify(snapshot)
  await ctx.chooseArchive({name:'backup.json',size:new TextEncoder().encode(text).length,text:async()=>text})
 }
 return {ctx,calls,messages,choose}
}

test('component preview and confirmed restore send the same byte-bounded chunks and retain progress',async()=>{
 const {ctx,calls,choose}=componentFixture()
 const snapshot={format:'homeflow.portable',schemaVersion:1,records:{
  tasks:[{id:uuid(20),title:'Before memories'}],memories:Array.from({length:15},(_,index)=>memory(index+1))
 }}
 await choose(snapshot)
 assert.equal(ctx.error.value,'')
 assert.ok(ctx.preview.value)
 const previews=calls.slice()
 assert.equal(previews.length,5)
 assert.ok(previews.every(call=>call.payload.preview===true&&call.payload.confirm===undefined))
 calls.length=0
 await ctx.restore()
 assert.equal(ctx.error.value,'')
 assert.equal(ctx.confirmations,1)
 assert.equal(calls.length,previews.length)
 assert.equal(ctx.restoreCounts.value.tasks,1)
 assert.equal(ctx.restoreCounts.value.memories,15)
 for(let index=0;index<calls.length;index++){
  assert.equal(calls[index].payload.confirm,true)
  assert.equal(calls[index].payload.preview,undefined)
  assert.equal(JSON.stringify(calls[index].payload.items),JSON.stringify(previews[index].payload.items))
  assert.equal(calls[index].payload.dataset,previews[index].payload.dataset)
  assert.ok(byteLength(calls[index].payload)<=RESTORE_MAX_BYTES)
 }
})

test('a single trip exceeding the database cap in a late dataset blocks all preview requests',async()=>{
 const {ctx,calls,choose}=componentFixture()
 const snapshot={format:'homeflow.portable',schemaVersion:1,records:{
  familyProfiles:[{id:uuid(1)}],trips:[{id:uuid(2),plan_json:'界'.repeat(Math.floor(RESTORE_TRIP_MAX_ROW_BYTES/3)+1)}]
 }}
 await choose(snapshot)
 assert.equal(calls.length,0)
 assert.equal(ctx.preview.value,null)
 assert.match(ctx.error.value,/trips 第 1 条/)
 assert.ok(ctx.error.value.includes(uuid(2)))
 assert.match(ctx.error.value,/尚未写入任何记录/)
})

test('confirmed restore rechecks every dataset before any write even if preview content changed',async()=>{
 const {ctx,calls,choose}=componentFixture()
 const snapshot={format:'homeflow.portable',schemaVersion:1,records:{familyProfiles:[{id:uuid(1)}]}}
 await choose(snapshot)
 assert.ok(ctx.preview.value)
 calls.length=0
 ctx.preview.value.records.trips=[{id:uuid(2),plan_json:'界'.repeat(Math.floor(RESTORE_TRIP_MAX_ROW_BYTES/3)+1)}]
 await ctx.restore()
 assert.equal(calls.length,0)
 assert.equal(ctx.confirmations,0)
 assert.equal(Object.keys(ctx.restoreCounts.value).length,0)
 assert.match(ctx.error.value,/trips 第 1 条/)
 assert.match(ctx.error.value,/尚未写入任何记录/)
})

test('large trips use the same single-record route during whole-backup preview and confirmed restore',async()=>{
 const {ctx,calls,choose}=componentFixture()
 const large={id:uuid(2),plan_json:JSON.stringify({notes:'日本語🌸"\\\n'.repeat(12000)})}
 const snapshot={format:'homeflow.portable',schemaVersion:1,records:{
  familyProfiles:[{id:uuid(1)}],trips:[{id:uuid(3)},large,{id:uuid(4)}],tasks:[{id:uuid(5)}]
 }}
 await choose(snapshot)
 assert.equal(ctx.error.value,'')
 assert.ok(ctx.preview.value)
 assert.deepEqual(calls.map(call=>call.path),[
  '/portable/restore','/portable/restore','/portable/restore-single','/portable/restore','/portable/restore'
 ])
 const previews=calls.slice()
 calls.length=0
 await ctx.restore()
 assert.equal(ctx.error.value,'')
 assert.equal(ctx.confirmations,1)
 assert.equal(ctx.restoreCounts.value.trips,3)
 for(let index=0;index<calls.length;index++){
  assert.equal(calls[index].path,previews[index].path)
  assert.equal(JSON.stringify(calls[index].payload.items),JSON.stringify(previews[index].payload.items))
  assert.equal(calls[index].payload.confirm,true)
  assert.equal(previews[index].payload.preview,true)
 }
 const single=calls.find(call=>call.path==='/portable/restore-single')
 assert.equal(single.payload.items.length,1)
 assert.ok(byteLength(single.payload)>RESTORE_MAX_BYTES)
 assert.ok(byteLength(single.payload)<=RESTORE_SINGLE_MAX_BYTES)
})

test('large requests remain trip-only and one oversized ordinary record blocks all requests',async()=>{
 const {ctx,calls,choose}=componentFixture()
 await choose({format:'homeflow.portable',schemaVersion:1,records:{
  familyProfiles:[{id:uuid(1)}],memories:[{id:uuid(2),story:'x'.repeat(RESTORE_MAX_BYTES)}]
 }})
 assert.equal(calls.length,0)
 assert.equal(ctx.preview.value,null)
 assert.match(ctx.error.value,/memories 第 1 条/)
})

test('server preflight rejects a late trip whose full row exceeds D1 before any earlier dataset writes',async()=>{
 let writes=0
 const db={async batch(){writes++;throw Error('preview must never write')}}
 const {ctx,calls,choose}=componentFixture(async(path,method,payload)=>{
  const response=await portableRoute(new Request('https://homeflow.example.test/api'+path,{
   method,body:JSON.stringify(payload)}),db,'/api'+path,session)
  const result=await response.json()
  if(!response.ok)throw Error(result.error)
  return result
 })
 await choose({format:'homeflow.portable',schemaVersion:1,records:{
  familyProfiles:[{id:uuid(1),type:'person',display_name:'Earlier valid record'}],
  trips:[{id:uuid(2),title:'Trip',budget_amount:0,status:'planning',
   plan_json:'x'.repeat(RESTORE_TRIP_MAX_ROW_BYTES-1)}]
 }})
 assert.equal(calls.length,2)
 assert.ok(calls.every(call=>call.payload.preview===true))
 assert.equal(writes,0)
 assert.equal(ctx.preview.value,null)
 assert.match(ctx.error.value,/restore_trip_row_too_large/)
 await ctx.restore()
 assert.equal(ctx.confirmations,0)
 assert.equal(writes,0)
})
