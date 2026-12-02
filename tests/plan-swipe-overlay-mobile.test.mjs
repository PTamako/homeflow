import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'

const read=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8')
const life=read('src/components/LifePanel.vue')
const swipe=read('src/components/SwipeActions.vue')
const start=life.indexOf('class="life-card plan-tasks-card"')
const finish=life.indexOf("<p v-if=\"!routines.length",start)
const tasks=life.slice(start,finish)

test('all plan task swipe surfaces are opaque so action rails cannot show behind task text',()=>{
 assert.match(life,/\.plan-task-item :deep\(\.swipe-content\)\{background:#fff\}/)
 assert.match(life,/\.plan-tasks-card \.plan-task-item\.focused-plan-entry :deep\(\.swipe-content\)\{background:#f7fbf8\}/)
 assert.doesNotMatch(life,/\.plan-task-item :deep\(\.swipe-content\)\{background:transparent\}/)
 assert.doesNotMatch(life,/\.plan-tasks-card \.plan-task-item\.focused-plan-entry :deep\(\.swipe-content\)\{background:transparent\}/)
 assert.match(life,/\.plan-task-item \.routine-compact\{width:100%;min-width:0;overflow-wrap:anywhere\}/)
})

test('recurring and one-off task edit/delete rails fill complete tall rows',()=>{
 assert.match(life,/\.plan-task-item\[data-swipe-item\] :deep\(\.swipe-actions\)\{align-items:stretch;background:#fff\}/)
 assert.match(life,/\.plan-task-item\[data-swipe-item\] :deep\(\.swipe-actions button\)\{\s*align-self:stretch;height:auto;min-height:0;flex:0 0 72px/)
 assert.match(life,/\.plan-tasks-card \.plan-task-item\[data-swipe-item\]\{padding-block:0\}/)
 assert.match(swipe,/\.swipe-actions\{[\s\S]*?visibility:hidden/)
 assert.match(swipe,/\.swipe-actions \.edit\{background:#35699d\}/)
 assert.match(swipe,/\.swipe-actions \.delete\{background:#aa3953\}/)
 assert.match(swipe,/touch-action:pan-y/)
 assert.match(tasks,/scope="routines"/)
 assert.match(tasks,/scope="one-time-plans"/)
 assert.match(tasks,/class="plan-task-footer"/)
 assert.doesNotMatch(tasks,/class="routine-more-trigger"/)
})

test('one open swipe row and contextual actions retain real action handlers',()=>{
 assert.match(swipe,/activeSwipeId\.value=key\.value/)
 assert.match(swipe,/emit\('open'\)/)
 assert.match(swipe,/emit\('action',key\)/)
 for(const scope of ['routines','one-time-plans','shopping','wishes','trips']){
  const i=life.indexOf('scope="'+scope+'"')
  assert.ok(i>0,scope)
  const tag=life.slice(i,life.indexOf('>',i))
  assert.match(tag,/:extra-actions=/,scope)
  assert.match(tag,/@action="handleDetailSwipe/,scope)
  assert.match(tag,/@edit=/,scope)
  assert.match(tag,/@delete=/,scope)
 }
 assert.doesNotMatch(life,/expandedTaskMenu|toggleTaskMenu/)
})
