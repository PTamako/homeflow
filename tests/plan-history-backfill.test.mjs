import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

const life=readFileSync(new URL('../src/components/LifePanel.vue',import.meta.url),'utf8')

test('history backfill is offered only for an incomplete occurrence in the previous seven dates',()=>{
  assert.match(life,/function isRecentMissedPeriod\(date:string\)/)
  assert.match(life,/age>=1&&age<=7/)
  const routineStart=life.indexOf('class="plan-task-item routine-history-row"')
  const routineEnd=life.indexOf('<template v-else-if="entry.kind===\'routine\'">',routineStart)
  assert.ok(routineStart>=0&&routineEnd>routineStart)
  const routineRow=life.slice(routineStart,routineEnd)
  assert.match(routineRow,/r\.status==='missed'.*isRecentMissedPeriod\(r\.periodOn\)/s)
  assert.match(routineRow,/@click="backfillRoutine\(r\)">补录/)
  const taskStart=life.indexOf('v-if="planScope===\'history\'" class="plan-task-footer"',routineEnd)
  const taskEnd=life.indexOf('</div>',taskStart)
  assert.ok(taskStart>routineEnd&&taskEnd>taskStart)
  const taskFooter=life.slice(taskStart,taskEnd)
  assert.match(taskFooter,/isRecentMissedPeriod\(t\.dueOn\).*taskCompletable\(t\)/s)
  assert.match(taskFooter,/@click="completeOnce\(t\)">补录/)
})

test('one-time and recurring backfill use their existing completion endpoints',()=>{
  assert.match(life,/api\('\/tasks\/'\+t\.id,'PATCH',\{completed:true\}\)/)
  assert.match(life,/api\('\/routines\/'\+r\.id\+'\/mark','POST',[\s\S]*?status:'completed',backfill:true/)
})
