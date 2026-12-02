import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

const source=readFileSync(new URL('../src/components/LifePanel.vue',import.meta.url),'utf8')

test('routine rows have no permanent action trigger',()=>{
 assert.doesNotMatch(source,/routine-more-trigger|toggleTaskMenu|name="ellipsis"/)
 assert.match(source,/:extra-actions="routineSwipeActions\(r\)"/)
})

test('shopping cards keep all three rows while reducing padding and control heights',()=>{
  const shopping=source.slice(source.indexOf('<template v-for="s in visibleShopping"'),source.indexOf('<p v-if="!visibleShopping.length'))
  assert.match(shopping, /class="shopping-title-row"/)
  assert.match(shopping, /class="shopping-meta-row"/)
  assert.match(shopping, /class="shopping-handler-row"/)
  assert.match(source,/\.shopping-plans-card>\.life-heading\{margin-bottom:5px/)
  assert.match(source,/\.shopping-title-row\{align-items:center/)
  assert.match(source,/\.shopping-meta-row\{[^}]*margin-top:0/)
  assert.match(source,/\.shopping-handler-row>\.shopping-assignees\{[^}]*margin:0;line-height:1.4/)
  assert.match(source,/\.shopping-plan-entry \.shopping-line\{[^}]*padding:4px 0/)
  assert.match(source,/\.shopping-heading-end \.shopping-ledger-icon\{[^}]*width:24px;height:24px;min-width:24px;min-height:24px/)
  assert.match(source,/\.shopping-heading-end \.shopping-ledger-icon::before\{[^}]*inset:-10px/)
  assert.match(shopping,/@click.stop="toggleLedger\(s.id\)"/)
  assert.match(shopping,/@click="confirmShopping\(s\)"/)
})
