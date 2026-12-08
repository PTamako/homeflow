import assert from 'node:assert/strict'
import test from 'node:test'
import {dueOn,validateRule,lastScheduledBefore} from '../worker/recurrence.js'
import {nextRoutineDue,currentRoutinePeriod} from '../worker/routine-periods.js'

const rule=(anchor)=>({enabled:1,repeat_type:'yearly',anchor_date:anchor,repeat_config:'{}'})

test('yearly routine repeats on the same month and day',()=>{
 const r=rule('2026-10-01')
 assert.equal(validateRule({repeatType:'yearly',repeatConfig:{}}),true)
 assert.equal(dueOn(r,'2026-10-01'),true)
 assert.equal(dueOn(r,'2027-10-01'),true)
 assert.equal(dueOn(r,'2027-09-30'),false)
 assert.equal(nextRoutineDue(r,'2026-10-02'),'2027-10-01')
 assert.equal(currentRoutinePeriod(r,'2027-10-01'),'2027-10-01')
 assert.equal(lastScheduledBefore(r,'2027-10-02'),'2027-10-01')
})

test('yearly February 29 rule runs on February 28 in non-leap years',()=>{
 const r=rule('2024-02-29')
 assert.equal(dueOn(r,'2025-02-28'),true)
 assert.equal(dueOn(r,'2025-02-27'),false)
 assert.equal(dueOn(r,'2028-02-29'),true)
 assert.equal(nextRoutineDue(r,'2025-03-01'),'2026-02-28')
})
