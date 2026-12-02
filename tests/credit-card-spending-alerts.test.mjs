import test from 'node:test'
import assert from 'node:assert/strict'
import {creditCardSpendingAlertEvents} from '../worker/credit-card-spending-alerts.js'

const item={
 name:'楽天カード',version:2,amount:125000,periodStart:'2026-10-11',
 periodEnd:'2027-10-10',lowerEnabled:true,lowerThresholdJpy:100000,
 upperEnabled:true,upperThresholdJpy:300000
}
test('spending lower threshold fires once a period amount reaches it',()=>{
 const events=creditCardSpendingAlertEvents(item,'2026-12-02','abcd')
 assert.equal(events.length,1)
 assert.match(events[0].id,/credit-card-spending-lower-abcd-2026-10-11-2/)
 assert.match(events[0].message,/累计消费 ¥125,000/)
})
test('upper threshold is independent and does not fire before its threshold',()=>{
 assert.equal(creditCardSpendingAlertEvents(item,'2026-12-02','abcd').some(x=>x.title.includes('上限')),false)
 const events=creditCardSpendingAlertEvents({...item,amount:350000},'2026-12-02','abcd')
 assert.equal(events.length,2)
 assert.equal(events[1].priority,'important')
})
test('invalid ranges and unsafe thresholds are ignored',()=>{
 assert.deepEqual(creditCardSpendingAlertEvents({...item,periodStart:'2027-10-11'},'2026-12-02','abcd'),[])
 assert.deepEqual(creditCardSpendingAlertEvents({...item,lowerThresholdJpy:1.5},'2026-12-02','abcd'),[])
})

test('private loader scopes to the current owner and suppresses already-delivered period alerts',async()=>{
 const {loadCreditCardSpendingAlertEvents}=await import('../worker/credit-card-spending-alerts.js')
 const item={name:'楽天カード',version:2,amount:125000,periodStart:'2026-10-11',
  periodEnd:'2027-10-10',lowerEnabled:true,lowerThresholdJpy:100000,
  upperEnabled:true,upperThresholdJpy:300000}
 const calls=[]
 const env={KAKEBO_LEDGER_SERVICE:{async fetch(url,options){
  calls.push({url:String(url),method:options.method})
  return new Response(JSON.stringify({ok:true,householdId:'home',ownerUserId:'owner',
   day:'2026-12-02',items:[item]}),{status:200,headers:{'content-type':'application/json'}})
 }},DB:{prepare(sql){return {bind(...args){this.args=args;return this},
   async first(){return null}}}}}
 const events=await loadCreditCardSpendingAlertEvents(env,{user_id:'owner',household_id:'home'},'2026-12-02')
 assert.equal(events.length,1)
 assert.match(events[0].alertOnceKey,/lower:/)
 assert.match(calls[0].url,/ownerUserId=owner/)
 assert.equal(calls[0].method,'GET')
 const deliveredEnv={...env,DB:{prepare(){return {bind(){return this},async first(){return {seen:1}}}}}}
 assert.equal((await loadCreditCardSpendingAlertEvents(deliveredEnv,
  {user_id:'owner',household_id:'home'},'2026-12-02')).length,0)
})

test('Today notifications labels and opens credit card spending alerts in Kakeibo',async()=>{
 const {readFileSync}=await import('node:fs')
 const source=readFileSync(new URL('../src/components/TodayNotifications.vue',import.meta.url),'utf8')
 assert.match(source,/isCreditCardSpendingAlert/)
 assert.match(source,/if\(isCreditCardSpendingAlert\(item\)\)\{\s*window\.open\('https:\/\/kakeibo-f17\.pages\.dev\//)
 assert.match(source,/return '信用卡消费预警'/)
})
