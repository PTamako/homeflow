import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'
const read=(p)=>readFileSync(new URL('../'+p,import.meta.url),'utf8')
const life=read('src/components/LifePanel.vue')
const swipe=read('src/components/SwipeActions.vue')
const start=life.indexOf('<div v-for="r in [entry.item]"',life.indexOf('<template v-else-if="entry.kind===\'routine\'">',life.indexOf('class="plan-tasks-card"')))
const task=life.indexOf('<div v-for="t in [entry.item]"',start)
const routineMarkup=life.slice(start,task)
const taskMarkup=life.slice(task,life.indexOf('<p v-if="!routines.length',task))

test('routine and one-time plans share one swipe-only action rail',()=>{
 assert.ok(start>0&&task>start)
 for(const [name,markup] of [['routine',routineMarkup],['task',taskMarkup]]){
  assert.match(markup,new RegExp(':extra-actions="'+name+'SwipeActions\\('))
  assert.match(markup,new RegExp("@action=\"handleDetailSwipe\\('"+name+"'"))
  assert.doesNotMatch(markup,/routine-more-trigger|expandedTaskMenu|name="ellipsis"/)
 }
 for(const action of ['指派本期','提醒设置','通知处理人','跳过本期'])assert.ok(life.includes(action),action)
 assert.match(swipe,/v-for="action in extraActions"/)
 assert.doesNotMatch(swipe,/swipe-trigger|swipe-chevron|showTrigger/)
 assert.match(swipe,/\.swipe-actions \.edit\{background:#35699d\}/)
 assert.match(swipe,/\.swipe-actions \.delete\{background:#aa3953\}/)
})
test('all actions remain reachable through swipe dispatch and existing handlers',()=>{
 assert.match(life,/toggleReminderEditor\(kind,row.id\)/)
 assert.match(life,/completeCurrentRoutine\(row,'skipped'\)/)
 assert.match(life,/openTaskPush\(kind,row\)/)
 assert.match(life,/openRoutineAssignment\(row\)/)
 assert.match(routineMarkup,/completeCurrentRoutine\(r,'completed'\)/)
 assert.match(routineMarkup,/completeRoutineEarly\(r\)/)
 assert.match(routineMarkup,/edit\('routines',r\)/)
 assert.match(routineMarkup,/removeItem\('routines',r\)/)
 assert.match(taskMarkup,/editOnce\(t\)/)
 assert.match(taskMarkup,/deleteOnce\(t\)/)
 assert.match(taskMarkup,/completeOnce\(t\)/)
 assert.ok(swipe.includes("props.scope+':'+props.id"))
 assert.match(swipe,/@touchstart\.passive="start"/)
})
