import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8')
const swipe=read('src/components/SwipeActions.vue')
const discovery=read('src/swipe-discovery.ts')
const life=read('src/components/LifePanel.vue')

test('one-time gesture tutorial is scoped across the entire app and persists after a real swipe',()=>{
 assert.match(discovery,/homeflow:swipe-discovery-v1/)
 assert.match(discovery,/swipeHelpOwner=ref\(''\)/)
 assert.match(discovery,/localStorage\.getItem\(key\)/)
 assert.match(discovery,/localStorage\.setItem\(key,'1'\)/)
 assert.match(swipe,/swipeHelpLearned/)
 assert.match(swipe,/claimSwipeHelp\(key\.value\)/)
 assert.match(swipe,/releaseSwipeHelp\(key\.value\)/)
 assert.match(swipe,/if\(dx<0\)\{open\(\);acknowledgeSwipeHelp\(\)\}/)
 assert.match(swipe,/向左滑动明细，可以编辑或删除/)
 assert.match(swipe,/@click\.stop="dismissHint"/)
 assert.match(swipe,/v-if="showHint"/)
})

test('no permanent blue/red stripes, but hidden swipe actions retain their original meaning',()=>{
 assert.doesNotMatch(swipe,/swipe-stripes|stripe-edit|stripe-delete/)
 assert.match(swipe,/\.swipe-actions \.edit\{background:#35699d\}/)
 assert.match(swipe,/\.swipe-actions \.delete\{background:#aa3953\}/)
 assert.doesNotMatch(swipe,/swipe-trigger|swipe-chevron|showTrigger|paddingRight:/)
 assert.match(swipe,/role="group"/)
 assert.match(swipe,/@keydown\.enter\.self="activateRow"/)
 assert.match(swipe,/@keydown\.esc="closeFromKeyboard"/)
 assert.match(swipe,/function closeFromKeyboard\(event:KeyboardEvent\)\{\s*if\(!opened\.value\)return\s*event\.stopPropagation\(\)/)
 assert.match(swipe,/touch-action:pan-y/)
 assert.match(swipe,/\.swipe-actions\{[\s\S]*?visibility:hidden/)
})

test('wishlist and trip contextual actions use the same swipe rail',()=>{
 for(const [kind,row] of [['wish','w'],['trip','t']]){
  assert.ok(life.includes(':extra-actions="'+kind+'SwipeActions('+row+')"'),kind)
  assert.ok(life.includes("@action=\"handleDetailSwipe('"+kind+"',"+row+",$event)\""),kind)
 }
 assert.match(life,/key:'goal',label:'关联储值'/)
 assert.match(life,/key:'memory',label:'记录回忆'/)
 assert.match(life,/startPlanMemory\(kind,row\)/)
 assert.match(life,/activeSwipeId\.value=''/)
 assert.doesNotMatch(life,/expandedTaskMenu|toggleTaskMenu|routine-more-trigger|name="ellipsis"/)
})

test('linked wish is shown on the individual savings amount line and navigates by its own id',()=>{
 const goal=life.slice(life.indexOf('<template v-for="g in goals"'),life.indexOf('<p v-if="!goals.length'))
 assert.match(goal,/<small class="goal-amount-line">/)
 assert.match(goal,/<button v-if="g\.wish_id" type="button" class="goal-wish-link"/)
 assert.match(goal,/@click="emit\('openPlans','wish',String\(g\.wish_id\)\)"/)
 assert.doesNotMatch(goal,/<small v-if="g\.wish_id">/)
})
