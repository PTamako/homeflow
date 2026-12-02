import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

const life=readFileSync(new URL('../src/components/LifePanel.vue',import.meta.url),'utf8')
const swipe=readFileSync(new URL('../src/components/SwipeActions.vue',import.meta.url),'utf8')

test('recurring plans retain four distinct contextual actions in swipe rail',()=>{
 const start=life.indexOf('function routineSwipeActions(')
 assert.ok(start>=0)
 const actions=life.slice(start,life.indexOf('function taskSwipeActions(',start))
 assert.equal((actions.match(/actions\.push\(/g)||[]).length,4)
 for(const action of ['指派本期','提醒设置','通知处理人','跳过本期'])assert.ok(actions.includes(action),action)
 assert.match(life,/:extra-actions="routineSwipeActions\(r\)"/)
})
test('all routine actions remain reachable on narrow rows without overflow outside the row',()=>{
 assert.match(swipe,/count\.value\*72/)
 assert.match(swipe,/rowWidth\.value-48/)
 assert.match(swipe,/overflow-x:auto/)
 assert.match(swipe,/flex:0 0 72px/)
 assert.match(swipe,/v-for="action in extraActions"/)
 assert.match(swipe,/@click.stop="runExtra\(action.key\)"/)
 assert.doesNotMatch(swipe,/\.swipe-row\.is-open\s*\{display:flex;flex-direction:column/)
})
