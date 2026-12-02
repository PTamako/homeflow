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
 assert.deepEqual(creditCardSpendingAlertEvents({...item,periodStart:'2027-10-10'},'2026-12-02','abcd'),[])
 assert.deepEqual(creditCardSpendingAlertEvents({...item,lowerThresholdJpy:1.5},'2026-12-02','abcd'),[])
})
