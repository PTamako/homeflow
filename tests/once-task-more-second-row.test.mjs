import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

const life=readFileSync(new URL('../src/components/LifePanel.vue',import.meta.url),'utf8')
const oneTime=life.slice(life.indexOf('<div v-for="t in [entry.item]"'),
  life.indexOf('<p v-if="!routines.length'))

test('one-time task keeps status and summary without a permanent more button',()=>{
 const header=oneTime.slice(oneTime.indexOf('<div class="plan-task-head">'),oneTime.indexOf('<div class="routine-description-row once-task-description-row">'))
 assert.match(header, /<div class="plan-task-heading-actions">[\s\S]*?<StatusBadge class="plan-task-status"/)
 const summary=oneTime.slice(oneTime.indexOf('<div class="routine-description-row once-task-description-row">'),oneTime.indexOf('<small class="once-task-identity">'))
 assert.match(summary, /<small class="once-task-summary">/)
 assert.doesNotMatch(oneTime,/routine-more-trigger|expandedTaskMenu|name="ellipsis"/)
 assert.match(life, /\.once-task-description-row>\.once-task-summary\{[^}]*flex:1;min-width:0;margin:0/)
})
test('one-time task swipe and completion actions remain available',()=>{
 assert.match(oneTime,/:extra-actions="taskSwipeActions\(t\)"/)
 assert.match(oneTime, /@click="completeOnce\(t\)"/)
 assert.match(oneTime, /@action="handleDetailSwipe\('task',t,\$event\)"/)
 assert.match(life,/toggleReminderEditor\(kind,row.id\)/)
})
