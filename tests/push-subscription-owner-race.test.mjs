import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {pushRoute} from '../worker/webpush.js'

const endpoint='https://web.push.apple.com/test-owner-race'
const base64=(size,fill)=>Buffer.alloc(size,fill).toString('base64url')
const subscription=fill=>({endpoint,keys:{p256dh:base64(65,fill),auth:base64(16,fill)}})

function fixture(t){
 const sqlite=new DatabaseSync(':memory:')
 t.after(()=>sqlite.close())
 sqlite.exec(`CREATE TABLE push_subscriptions (
  endpoint_hash TEXT PRIMARY KEY,household_id TEXT NOT NULL,user_id TEXT NOT NULL,
  endpoint TEXT NOT NULL,p256dh TEXT NOT NULL,auth_secret TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`)
 // Both callers can finish the legacy read before either INSERT commits.
 let reads=0,release
 const readBarrier=new Promise(resolve=>{release=resolve})
 const db={prepare(sql){
  const statement=sqlite.prepare(sql);let args=[]
  return {bind(...values){args=values;return this},
   async first(){
    const snapshot=statement.get(...args)||null
    if(sql.startsWith('SELECT user_id')){
     reads++
     if(reads===2)release()
     if(reads<=2)await readBarrier
    }
    return snapshot
   },
   async run(){return {meta:{changes:statement.run(...args).changes}}}}
 }}
 const env={DB:db,VAPID_PUBLIC_KEY:base64(65,1),
  VAPID_PRIVATE_JWK:JSON.stringify({kty:'EC',crv:'P-256',d:'d',x:'x',y:'y'})}
 const submit=(user,fill,house='home')=>pushRoute(new Request('https://homeflow.invalid/api/push/subscriptions',{
  method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(subscription(fill))
 }),env,'/api/push/subscriptions',{user_id:user,household_id:house})
 return {sqlite,submit,release}
}

test('concurrent accounts cannot replace another account subscription encryption keys',async t=>{
 const {sqlite,submit}=fixture(t)
 const responses=await Promise.all([submit('alice',1),submit('bob',2)])
 assert.deepEqual(responses.map(response=>response.status).sort(),[201,409])
 const saved=sqlite.prepare('SELECT * FROM push_subscriptions').get()
 const expected=subscription(saved.user_id==='alice'?1:2)
 assert.equal(saved.p256dh,expected.keys.p256dh)
 assert.equal(saved.auth_secret,expected.keys.auth)
})

test('an existing endpoint can rotate keys only within its original account and household',async t=>{
 const {sqlite,submit,release}=fixture(t)
 release()
 assert.equal((await submit('alice',1)).status,201)
 assert.equal((await submit('alice',2)).status,201)
 assert.equal((await submit('alice',3,'other-home')).status,409)
 assert.equal((await submit('bob',4)).status,409)
 const saved=sqlite.prepare('SELECT * FROM push_subscriptions').get()
 assert.equal(saved.user_id,'alice')
 assert.equal(saved.household_id,'home')
 assert.equal(saved.p256dh,subscription(2).keys.p256dh)
})
