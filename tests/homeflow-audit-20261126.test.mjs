import test from 'node:test'
import assert from 'node:assert/strict'
import {documentAssistantBridge} from '../worker/document-assistant-bridge.js'
import {jstYearWindow} from '../worker/points-history.js'
import {pointYearStartSql,pointYearPredicate} from '../worker/points-wallet.js'
import {DatabaseSync} from 'node:sqlite'

const secret='test-only-signing-secret-32-characters'
const enc=new TextEncoder()
const timestamp=()=>String(Date.now())
const url='https://homeflow.example/api/bridge/document-assistant'
const actor='member_test_001'
const key='jda:homeflow:0123456789abcdef'
async function signed(payload){
 const t=timestamp(),raw=JSON.stringify({source:'jp-document-assistant',payload,actor_user_id:actor,identity_source:'homeflow_sso',idempotency_key:key})
 const k=await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign'])
 const sig=Buffer.from(await crypto.subtle.sign('HMAC',k,enc.encode(t+'\n'+raw))).toString('hex')
 return new Request(url,{method:'POST',headers:{'X-DA-Timestamp':t,'X-DA-Signature':sig,'Idempotency-Key':key},body:raw})
}
const env=DB=>({JPDA_BRIDGE_ENABLED:'true',JPDA_BRIDGE_SECRET:secret,DB})
test('signed bridge bounds streamed UTF-8 bytes even without Content-Length',async()=>{
 let reads=0,cancelled=false
 const body=new ReadableStream({pull(c){reads++;c.enqueue(enc.encode('猫'.repeat(1500)))},cancel(){cancelled=true}},{highWaterMark:0})
 const request=new Request(url,{method:'POST',headers:{'X-DA-Timestamp':timestamp()},body,duplex:'half'})
 const res=await documentAssistantBridge(request,env({prepare(){throw Error('must not query DB')}}))
 assert.equal(res.status,413);assert.equal(reads,2);assert.equal(cancelled,true)
})
test('signed bridge rejects disabled actors and hides disabled member in picker',async()=>{
 const sqlite=new DatabaseSync(':memory:')
 try{
 sqlite.exec("CREATE TABLE users(id TEXT PRIMARY KEY,login_name TEXT,disabled_at TEXT); CREATE TABLE household_members(user_id TEXT,household_id TEXT); INSERT INTO users VALUES('member_test_001','self',NULL),('member_test_002','other','2026-11-26'); INSERT INTO household_members VALUES('member_test_001','house'),('member_test_002','house');")
 // node:sqlite uses numbered SQLite placeholders; bind them by name below.
 const adapted={prepare(sql){const statement=sqlite.prepare(sql.replace(/\?1/g,'?'));return {bind(...args){return {first:async()=>statement.get(...args),all:async()=>({results:statement.all(...args)})}}}}}
 let res=await documentAssistantBridge(await signed({operation:'members'}),env(adapted))
 assert.equal(res.status,200);assert.deepEqual((await res.json()).members.map(x=>x.id),[actor])
 sqlite.exec("UPDATE users SET disabled_at='2026-11-26' WHERE id='member_test_001'")
 res=await documentAssistantBridge(await signed({operation:'members'}),env(adapted))
 assert.equal(res.status,403)
 }finally{sqlite.close()}
})
test('2027 JST year resets at 2026-12-31 15:00 UTC and preserves historical window',()=>{
 const db=new DatabaseSync(':memory:')
 try{
 const start=pointYearStartSql.replace("'now'","?")
 const query=db.prepare('SELECT '+start+' AS start')
 assert.equal(query.get('2026-12-31T14:59:59Z').start,'2025-12-31 15:00:00')
 assert.equal(query.get('2026-12-31T15:00:00Z').start,'2026-12-31 15:00:00')
 const window=jstYearWindow(2026)
 assert.equal(window.end,'2026-12-31T15:00:00.000Z')
 assert.equal(jstYearWindow(2027).start,window.end)
 assert.equal(pointYearPredicate('earned_at'),'datetime(earned_at)>='+pointYearStartSql)
 }finally{db.close()}
})
