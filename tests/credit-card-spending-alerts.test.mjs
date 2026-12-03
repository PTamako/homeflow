import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {creditCardSpendingAlertEvents,loadCreditCardSpendingAlertEvents,
 ensureCreditCardSpendingNotification} from '../worker/credit-card-spending-alerts.js'
import {runPushSchedule,scheduledNotificationId} from '../worker/webpush.js'
import {purgeOldNotifications,notificationsRoute} from '../worker/notifications.js'
import {reminderDeliveryKey} from '../worker/reminders.js'

const owner={user_id:'11111111-1111-4111-8111-111111111111',household_id:'home'}
const spouse='22222222-2222-4222-8222-222222222222'
const item={alertId:'a'.repeat(32),name:'楽天カード',version:2,amount:50000,
 periodStart:'2026-10-11',periodEnd:'2027-10-10',lowerEnabled:true,lowerThresholdJpy:100000,
 upperEnabled:true,upperThresholdJpy:300000}
const day='2026-12-02'
const instant=(date,hour)=>Date.parse(date+'T00:00:00+09:00')+hour*3600000

function fixture(t){
 const sqlite=new DatabaseSync(':memory:')
 t.after(()=>sqlite.close())
 sqlite.exec('PRAGMA foreign_keys=ON')
 const manifest=readFileSync(new URL('../scripts/check_migrations.py',import.meta.url),'utf8')
 const names=manifest.match(/MIGRATIONS=\[([\s\S]*?)\]/)[1].match(/"[^"]+\.sql"/g).map(x=>x.slice(1,-1))
 for(const name of names)sqlite.exec(readFileSync(new URL('../migrations/'+name,import.meta.url),'utf8'))
 sqlite.prepare('INSERT INTO households(id,display_name) VALUES(?,?)').run(owner.household_id,'Test family')
 for(const user of [owner.user_id,spouse]){
  sqlite.prepare('INSERT INTO users(id,login_name,password_salt,password_verifier) VALUES(?,?,?,?)')
   .run(user,user,'salt','verifier')
  sqlite.prepare('INSERT INTO household_members(household_id,user_id,role) VALUES(?,?,?)')
   .run(owner.household_id,user,user===owner.user_id?'owner':'member')
 }
 const queries=[]
 const db={prepare(query){
  let params=[]
  const statement=sqlite.prepare(query)
  const execute=()=>{
   queries.push({query,params})
   if(/^\s*(SELECT|WITH|PRAGMA)\b/i.test(query))return {results:statement.all(...params)}
   return {results:[],meta:{changes:statement.run(...params).changes}}
  }
  return {bind(...args){params=args;return this},
   async all(){return execute()},async first(){return execute().results[0]||null},
   async run(){return execute()},execute}
 },async batch(list){
  sqlite.exec('BEGIN IMMEDIATE')
  try{const results=list.map(x=>x.execute());sqlite.exec('COMMIT');return results}
  catch(error){sqlite.exec('ROLLBACK');throw error}
 }}
 const config={items:[{...item}],ownerUserId:owner.user_id,householdId:owner.household_id,status:200}
 const calls=[]
 const env={DB:db,KAKEBO_LEDGER_SERVICE:{async fetch(input,options){
  const url=new URL(input instanceof Request?input.url:input)
  calls.push({url,method:options?.method||'GET'})
  const user=url.searchParams.get('ownerUserId')||url.searchParams.get('recipientUserId')
  const house=url.searchParams.get('householdId')
  if(url.pathname==='/api/internal/credit-card-spending-alerts'){
   if(user!==owner.user_id)return Response.json({error:'not_authorized'},{status:403})
   return Response.json({ok:true,householdId:config.householdId,ownerUserId:config.ownerUserId,
    day:url.searchParams.get('day'),items:config.items},{status:config.status})
  }
  if(url.pathname==='/api/internal/prepaid-balance-alerts')
   return Response.json({ok:true,householdId:house,ownerUserId:user,items:[]})
  if(url.pathname==='/api/internal/bill-confirmation-reminders')
   return Response.json({ok:true,householdId:house,recipientId:user,items:[]})
  throw Error('Unexpected private bridge path '+url.pathname)
 }}}
 const read=()=>sqlite.prepare('SELECT * FROM notification_inbox ORDER BY id').all()
 const quiet=(start,end)=>sqlite.prepare(`INSERT INTO reminder_preferences
  (household_id,user_id,quiet_start_hour,quiet_end_hour) VALUES(?,?,?,?)
  ON CONFLICT(household_id,user_id) DO UPDATE SET quiet_start_hour=excluded.quiet_start_hour,
   quiet_end_hour=excluded.quiet_end_hour`).run(owner.household_id,owner.user_id,start,end)
 return {sqlite,env,config,calls,queries,read,quiet}
}
async function addPush(f,user=owner.user_id,suffix='one'){
 const vapid=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify'])
 f.env.VAPID_PRIVATE_JWK=JSON.stringify(await crypto.subtle.exportKey('jwk',vapid.privateKey))
 f.env.VAPID_PUBLIC_KEY=Buffer.from(await crypto.subtle.exportKey('raw',vapid.publicKey)).toString('base64url')
 f.env.VAPID_SUBJECT='mailto:test@example.invalid'
 const receiver=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits'])
 const p256dh=Buffer.from(await crypto.subtle.exportKey('raw',receiver.publicKey)).toString('base64url')
 f.sqlite.prepare(`INSERT INTO push_subscriptions
  (endpoint_hash,household_id,user_id,endpoint,p256dh,auth_secret) VALUES(?,?,?,?,?,?)`)
  .run(suffix,owner.household_id,user,'https://web.push.apple.com/'+suffix,p256dh,
   Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url'))
}
async function register(f,event,localDay=day){
 const key=reminderDeliveryKey(event),logicalKey=owner.user_id+':'+key
 const id=await scheduledNotificationId(owner.user_id,event.deliveryDay||localDay,logicalKey)
 const notice={id,householdId:owner.household_id,recipientId:owner.user_id,kind:'system',
  sourceId:event.id,title:event.title,message:event.message,localDay,dedupeKey:'scheduled:'+key,
  deliveryReason:'quiet',alertOnceKey:event.alertOnceKey,alertRegistrationNeeded:event.alertRegistrationNeeded,
  existingNotificationId:event.existingNotificationId,
  advanceFromDay:event.advanceFromDay,deliveryDay:event.deliveryDay}
 return {notice,...await ensureCreditCardSpendingNotification(f.env.DB,notice)}
}

test('only strictly outside-range amounts alert; equality and the entire range are silent',()=>{
 for(const amount of [100000,100001,125000,299999,300000])
  assert.deepEqual(creditCardSpendingAlertEvents({...item,amount},day),[],String(amount))
 for(const amount of [0,99999]){
  const events=creditCardSpendingAlertEvents({...item,amount},day)
  assert.equal(events.length,1)
  assert.match(events[0].title,/消费低于下限/)
  assert.match(events[0].message,/低于下限 ¥100,000/)
  assert.equal(events[0].priority,'normal')
 }
 const high=creditCardSpendingAlertEvents({...item,amount:300001},day)
 assert.equal(high.length,1)
 assert.match(high[0].title,/消费超过上限/)
 assert.match(high[0].message,/超过上限 ¥300,000/)
 assert.equal(high[0].priority,'important')
 assert.deepEqual(creditCardSpendingAlertEvents({...item,lowerEnabled:false},day),[])
 assert.deepEqual(creditCardSpendingAlertEvents({...item,upperEnabled:false,amount:300001},day),[])
 assert.equal(creditCardSpendingAlertEvents({...item,upperEnabled:false},day).length,1)
 assert.equal(creditCardSpendingAlertEvents({...item,lowerEnabled:false,amount:300001},day).length,1)
 for(const [amount,expected] of [[99,1],[100,0],[101,0],[299999,0],[300000,0],[300001,1]])
  assert.equal(creditCardSpendingAlertEvents({...item,lowerThresholdJpy:100,amount},day).length,expected)
})
test('outside-range alerts retain stable per-card, per-policy annual identities',()=>{
 const low=creditCardSpendingAlertEvents(item,day)[0]
 assert.match(low.id,/credit-card-spending-lower-below-/)
 assert.match(low.alertOnceKey,/^lower-below:/)
 const high=creditCardSpendingAlertEvents({...item,amount:300001},day)[0]
 assert.match(high.id,/credit-card-spending-upper-/)
 assert.match(high.alertOnceKey,/^upper:/)
 const renamed=creditCardSpendingAlertEvents({...item,name:'Renamed',version:99,upperThresholdJpy:350000},day)[0]
 assert.equal(renamed.alertOnceKey,low.alertOnceKey)
 assert.equal(renamed.id,low.id)
 assert.notEqual(creditCardSpendingAlertEvents({...item,lowerThresholdJpy:120000},day)[0].id,low.id)
 assert.notEqual(creditCardSpendingAlertEvents({...item,periodStart:'2027-10-11',periodEnd:'2028-10-10'},'2027-12-02')[0].id,low.id)
})
test('invalid, expired, future or duplicate-scope projection data fail closed',async t=>{
 for(const change of [{alertId:'bad'},{lowerThresholdJpy:1.5},{periodStart:'2027-10-11'},
  {periodEnd:'2030-10-10'},{name:'\ncard'},{amount:NaN}])
  assert.deepEqual(creditCardSpendingAlertEvents({...item,...change},day),[])
 assert.deepEqual(creditCardSpendingAlertEvents(item,'2026-10-10'),[])
 assert.deepEqual(creditCardSpendingAlertEvents(item,'2027-10-11'),[])
 const f=fixture(t)
 f.config.ownerUserId=spouse
 await assert.rejects(loadCreditCardSpendingAlertEvents(f.env,owner,day),/owner_scope_mismatch/)
 assert.equal(f.queries.length,0)
 f.config.ownerUserId=owner.user_id
 f.config.items=[{...item},{...item}]
 await assert.rejects(loadCreditCardSpendingAlertEvents(f.env,owner,day),/owner_scope_mismatch/)
 assert.equal(f.queries.length,0)
 f.config.items=[{...item,periodStart:'2025-10-11',periodEnd:'2026-10-10'}]
 await assert.rejects(loadCreditCardSpendingAlertEvents(f.env,owner,day),/owner_scope_mismatch/)
})
test('private loader scopes by owner and reserves one identity under concurrent retries',async t=>{
 const f=fixture(t)
 const results=await Promise.all([loadCreditCardSpendingAlertEvents(f.env,owner,day),
  loadCreditCardSpendingAlertEvents(f.env,owner,day)])
 assert.equal(results[0][0].id,results[1][0].id)
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM credit_card_spending_alert_deliveries').get().n,1)
 const registered=await Promise.all(results.map(events=>register(f,events[0])))
 assert.equal(f.read().length,1)
 assert.equal(registered.filter(x=>x.changed).length,1)
 const retry=await loadCreditCardSpendingAlertEvents(f.env,owner,day)
 assert.equal(retry.length,1,'inbox creation must not suppress an unsent Push retry')
 assert.equal(retry[0].id,results[0][0].id)
 assert.equal((await register(f,retry[0])).changed,false)
 assert.deepEqual(await loadCreditCardSpendingAlertEvents(f.env,{...owner,user_id:spouse},day),[])
 assert.equal(f.read()[0].recipient_user_id,owner.user_id)
 assert.ok(f.calls.every(call=>call.method==='GET'))
})
test('legacy lower milestones cannot suppress below-lower alerts; upper delivery markers remain effective',async t=>{
 const f=fixture(t)
 const policy=[item.alertId,item.periodStart,item.periodEnd,item.lowerThresholdJpy].join(':')
 const oldSource='credit-card-spending-lower-'+policy.replaceAll(':','-')
 f.sqlite.prepare(`INSERT INTO credit_card_spending_alert_deliveries
  (household_id,recipient_user_id,alert_key,triggered_on,period_end,inbox_registered)
  VALUES(?,?,?,?,?,1)`).run(owner.household_id,owner.user_id,'lower:'+policy,day,item.periodEnd)
 f.sqlite.prepare(`INSERT INTO notification_inbox
  (id,household_id,recipient_user_id,kind,source_id,title,delivery_status,local_day,dedupe_key)
  VALUES(?,?,?,'system',?,'old lower milestone','quiet',?,?)`)
  .run('legacy-lower',owner.household_id,owner.user_id,oldSource,day,'scheduled:system:'+oldSource)
 const events=await loadCreditCardSpendingAlertEvents(f.env,owner,day)
 assert.equal(events.length,1)
 assert.match(events[0].alertOnceKey,/^lower-below:/)
 assert.equal(f.read().length,0,'old pending lower milestone is cancelled on the same day')
 await register(f,events[0])
 await register(f,(await loadCreditCardSpendingAlertEvents(f.env,owner,day))[0])
 assert.equal(f.read().length,1,'new condition still registers only once')
 f.config.items[0].amount=300001
 const upper=creditCardSpendingAlertEvents(f.config.items[0],day)[0]
 f.sqlite.prepare(`INSERT INTO credit_card_spending_alert_deliveries
  (household_id,recipient_user_id,alert_key,triggered_on,period_end,inbox_registered)
  VALUES(?,?,?,?,?,1)`).run(owner.household_id,owner.user_id,upper.alertOnceKey,day,item.periodEnd)
 assert.deepEqual(await loadCreditCardSpendingAlertEvents(f.env,owner,day),[],
  'already delivered upper threshold does not alert again after deployment')
})
test('same-day queued alerts are cancelled before Push when spend returns to either boundary or inside range',async t=>{
 for(const [initial,corrected] of [[50000,100000],[50000,125000],[300001,300000],[300001,125000]]){
  await t.test(initial+' to '+corrected,async t=>{
   const f=fixture(t)
   f.config.items[0].amount=initial
   await addPush(f)
   f.quiet(0,10)
   let pushes=0
   t.mock.method(globalThis,'fetch',async()=>{pushes++;return new Response(null,{status:201})})
   assert.equal((await runPushSchedule(f.env,instant(day,8))).sent,0)
   assert.equal(f.read().length,1)
   f.config.items[0].amount=corrected
   const correctedSchedule=await runPushSchedule(f.env,instant(day,10))
   assert.equal(correctedSchedule.sent,0)
   assert.deepEqual(correctedSchedule.changedHouseholds,[owner.household_id],
    'cancelling the last pending alert refreshes the current inbox and badge')
   assert.equal(f.read().length,0)
   assert.equal((await runPushSchedule(f.env,instant(day,12))).sent,0)
   assert.equal(pushes,0)
  })
 }
})
test('returning to range preserves already read or delivered same-day notification history',async t=>{
 for(const status of ['read','sent']){
  await t.test(status,async t=>{
   const f=fixture(t)
   const [event]=await loadCreditCardSpendingAlertEvents(f.env,owner,day)
   await register(f,event)
   if(status==='read')f.sqlite.exec("UPDATE notification_inbox SET read_at='2026-12-02 01:00:00'")
   else f.sqlite.exec("UPDATE notification_inbox SET sent_devices=1,delivery_status='sent'")
   const before=f.read()[0]
   f.config.items[0].amount=125000
   assert.deepEqual(await loadCreditCardSpendingAlertEvents(f.env,owner,day),[])
   assert.deepEqual(f.read(),[before])
  })
 }
})
test('interrupted inbox registration retries the same event even on the next day',async t=>{
 const f=fixture(t)
 const [first]=await loadCreditCardSpendingAlertEvents(f.env,owner,day)
 assert.equal(f.read().length,0)
 const [retry]=await loadCreditCardSpendingAlertEvents(f.env,owner,'2026-12-03')
 assert.equal(retry.deliveryDay,day)
 assert.equal(retry.id,first.id)
 const saved=await register(f,retry,'2026-12-03')
 assert.equal(saved.eligible,true)
 assert.equal(f.read()[0].local_day,'2026-12-03')
})
test('a read notice stays acknowledged after a lost marker acknowledgement and daily cleanup',async t=>{
 const f=fixture(t)
 const [event]=await loadCreditCardSpendingAlertEvents(f.env,owner,day)
 await register(f,event)
 f.sqlite.exec("UPDATE credit_card_spending_alert_deliveries SET inbox_registered=0")
 f.sqlite.exec("UPDATE notification_inbox SET read_at='2026-12-02 04:00:00'")
 assert.deepEqual(await loadCreditCardSpendingAlertEvents(f.env,owner,day),[])
 assert.equal(f.sqlite.prepare('SELECT inbox_registered FROM credit_card_spending_alert_deliveries').get().inbox_registered,1)
 await purgeOldNotifications(f.env.DB,instant('2026-12-03',6))
 assert.deepEqual(await loadCreditCardSpendingAlertEvents(f.env,owner,'2026-12-03'),[])
 assert.equal(f.read().length,0)
})
test('quiet-hour credit alert catches up after midnight with one inbox ID and one owner Push',async t=>{
 const f=fixture(t)
 await addPush(f)
 await addPush(f,spouse,'spouse')
 f.quiet(22,10)
 const targets=[]
 t.mock.method(globalThis,'fetch',async url=>{targets.push(String(url));return new Response(null,{status:201})})
 assert.equal((await runPushSchedule(f.env,instant(day,22))).sent,0)
 const first=f.read()[0]
 assert.equal(first.delivery_status,'quiet')
 assert.equal(f.read().length,1)
 await purgeOldNotifications(f.env.DB,instant('2026-12-03',6))
 assert.equal(f.read().length,1,'unsent unread notice survives daily cleanup')
 assert.equal((await runPushSchedule(f.env,instant('2026-12-03',6))).sent,0)
 assert.equal((await runPushSchedule(f.env,instant('2026-12-03',10))).sent,1)
 assert.equal(f.read().length,1)
 assert.equal(f.read()[0].id,first.id)
 assert.equal(f.read()[0].local_day,'2026-12-03')
 assert.equal(f.read()[0].delivery_status,'sent')
 assert.deepEqual(targets,['https://web.push.apple.com/one'])
 assert.equal((await runPushSchedule(f.env,instant('2026-12-03',12))).sent,0)
 assert.equal(targets.length,1)
 assert.equal(f.sqlite.prepare('SELECT sent_on FROM notification_deliveries').get().sent_on,day)
 await purgeOldNotifications(f.env.DB,instant('2026-12-04',6))
 assert.equal(f.read().length,0)
 assert.equal((await runPushSchedule(f.env,instant('2026-12-04',6))).inbox,0)
 assert.equal(targets.length,1,'delivered annual event never reappears next day')
})
test('failed Push retries only the failed device and keeps read state and delivery counts',async t=>{
 const f=fixture(t)
 await addPush(f,owner.user_id,'one')
 await addPush(f,owner.user_id,'two')
 const calls=[]
 let fail=true
 t.mock.method(globalThis,'fetch',async url=>{
  calls.push(String(url))
  return new Response(null,{status:fail&&String(url).endsWith('/two')?400:201})
 })
 const initial=await runPushSchedule(f.env,instant(day,10))
 assert.equal(initial.sent,1)
 assert.equal(initial.failed,1)
 assert.equal(f.read()[0].delivery_status,'partial')
 f.sqlite.exec("UPDATE notification_deliveries SET updated_at=datetime('now','-20 minutes') WHERE status='failed'")
 fail=false
 const second=await runPushSchedule(f.env,instant(day,12))
 assert.equal(second.sent,1)
 assert.equal(f.read().length,1)
 assert.equal(f.read()[0].delivery_status,'sent')
 assert.equal(f.read()[0].sent_devices,2)
 assert.equal(f.read()[0].failed_devices,0)
 assert.equal(calls.filter(url=>url.endsWith('/one')).length,1)
 assert.equal(calls.filter(url=>url.endsWith('/two')).length,2)
 f.sqlite.exec("UPDATE notification_inbox SET read_at='2026-12-02 04:00:00'")
 await runPushSchedule(f.env,instant(day,14))
 assert.equal(f.read()[0].read_at,'2026-12-02 04:00:00')
 assert.equal(calls.length,3)
})
test('read, disabled, corrected and replaced policies cannot revive a quiet-hour notice',async t=>{
 for(const kind of ['read','disabled','corrected','replaced']){
  await t.test(kind,async t=>{
   const f=fixture(t)
   f.quiet(22,10)
   await runPushSchedule(f.env,instant(day,22))
   const oldId=f.read()[0].id
   if(kind==='read')f.sqlite.exec("UPDATE notification_inbox SET read_at='2026-12-02 14:00:00'")
   if(kind==='disabled')f.config.items=[]
   if(kind==='corrected')f.config.items[0].amount=125000
   if(kind==='replaced')f.config.items[0].lowerThresholdJpy=120000
   await runPushSchedule(f.env,instant('2026-12-03',10))
   await purgeOldNotifications(f.env.DB,instant('2026-12-03',10))
   assert.ok(f.read().every(row=>row.id!==oldId))
   assert.equal(f.read().length,kind==='replaced'?1:0)
  })
 }
})
test('daily cleanup still removes ordinary notices including NULL dedupe keys',async t=>{
 const f=fixture(t)
 f.sqlite.prepare(`INSERT INTO notification_inbox(id,household_id,recipient_user_id,kind,title,
  delivery_status,local_day) VALUES(?,?,?,'family','ordinary','app_only',?)`)
  .run('ordinary',owner.household_id,owner.user_id,day)
 await purgeOldNotifications(f.env.DB,instant('2026-12-03',6))
 assert.equal(f.read().length,0)
})
test('unread unsent catch-up expires after seven days without rearming the annual event',async t=>{
 const f=fixture(t)
 await runPushSchedule(f.env,instant(day,22))
 await runPushSchedule(f.env,instant('2026-12-09',10))
 assert.equal(f.read().length,1)
 assert.equal(f.read()[0].local_day,'2026-12-09')
 await runPushSchedule(f.env,instant('2026-12-10',10))
 assert.equal(f.read().length,0)
 await runPushSchedule(f.env,instant('2026-12-11',10))
 assert.equal(f.read().length,0)
})
test('per-device event cap defers the remaining alert without losing it or repeating prior sends',async t=>{
 const f=fixture(t)
 f.config.items=Array.from({length:21},(_,index)=>({...item,
  alertId:(index+1).toString(16).padStart(32,'0'),name:'Card '+index}))
 await addPush(f)
 let sends=0
 t.mock.method(globalThis,'fetch',async()=>{sends++;return new Response(null,{status:201})})
 const first=await runPushSchedule(f.env,instant(day,10))
 assert.equal(first.sent,20)
 assert.equal(f.read().length,21)
 const next=await runPushSchedule(f.env,instant(day,12))
 assert.equal(next.sent,1)
 assert.equal(sends,21)
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM notification_deliveries WHERE status='sent'").get().n,21)
})
test('financial inbox and focused Push links remain private to the verified owner',async t=>{
 const f=fixture(t)
 t.mock.method(Date,'now',()=>instant(day,12))
 await runPushSchedule(f.env,instant(day,10))
 const id=f.read()[0].id
 const route='/api/notifications/today'
 const request=()=>new Request('https://homeflow.invalid'+route+'?focus='+id)
 const own=await (await notificationsRoute(request(),f.env.DB,route,owner)).json()
 assert.equal(own.items.length,1)
 assert.equal(own.focusItem.id,id)
 const other=await (await notificationsRoute(request(),f.env.DB,route,{...owner,user_id:spouse})).json()
 assert.equal(other.items.length,0)
 assert.equal(other.focusItem,null)
 assert.equal(other.unreadCount,0)
})
test('Today notifications labels and opens credit card spending alerts in Kakeibo',()=>{
 const source=readFileSync(new URL('../src/components/TodayNotifications.vue',import.meta.url),'utf8')
 assert.match(source,/isCreditCardSpendingAlert/)
 assert.match(source,/if\(isCreditCardSpendingAlert\(item\)\)\{\s*window\.open\('https:\/\/kakeibo-f17\.pages\.dev\//)
 assert.match(source,/return '信用卡消费预警'/)
})

test('explicit periods: upper alerts immediately, lower only after last day, and retries are bounded',()=>{
 const custom={...item,periodType:'custom',ruleName:'Apple Pay',periodStart:'2026-11-16',periodEnd:'2026-12-15'}
 assert.deepEqual(creditCardSpendingAlertEvents(custom,'2026-11-15'),[])
 assert.deepEqual(creditCardSpendingAlertEvents(custom,'2026-12-15'),[])
 const low=creditCardSpendingAlertEvents(custom,'2026-12-16')[0]
 assert.match(low.title,/Apple Pay/)
 assert.match(low.alertOnceKey,/lower-period-end:/)
 assert.equal(low.periodEnd,'2026-12-15')
 assert.equal(low.deliveryWindowEnd,'2026-12-22')
 assert.equal(creditCardSpendingAlertEvents(custom,'2026-12-22')[0].id,low.id)
 assert.deepEqual(creditCardSpendingAlertEvents(custom,'2026-12-23'),[])
 assert.deepEqual(creditCardSpendingAlertEvents({...custom,amount:100000},'2026-12-16'),[])
 assert.equal(creditCardSpendingAlertEvents({...custom,amount:300001},'2026-12-02').length,1)
 assert.deepEqual(creditCardSpendingAlertEvents({...custom,periodType:'monthly',periodEnd:'2027-12-15'},day),[])
})
test('one rule can project current and just-completed billing periods without duplicate delivery',async t=>{
 const f=fixture(t),today='2026-12-16'
 const closed={...item,periodType:'billing',periodStart:'2026-11-16',periodEnd:'2026-12-15'}
 const current={...closed,periodStart:'2026-12-16',periodEnd:'2027-01-15',amount:0}
 f.config.items=[closed,current]
 const [event]=await loadCreditCardSpendingAlertEvents(f.env,owner,today)
 assert.ok(event);assert.match(event.id,/2026-11-16/)
 const saved=await register(f,event,today)
 assert.equal(saved.eligible,true)
 assert.equal(f.read().length,1)
 const again=await loadCreditCardSpendingAlertEvents(f.env,owner,today)
 assert.equal(again.length,1);assert.equal(again[0].id,event.id)
 assert.equal((await register(f,again[0],today)).changed,false)
})
