import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'
const life=readFileSync(new URL('../src/components/LifePanel.vue',import.meta.url),'utf8')
const finance=readFileSync(new URL('../src/components/FinancePanel.vue',import.meta.url),'utf8')
test('travel detail uses separate accessible mobile views',()=>{
 for(const key of ['overview','itinerary','prepare','finance'])assert.ok(life.includes("key:'"+key+"'"))
 assert.ok(life.includes('class="trip-tabs" aria-label="旅行管理"'))
 assert.ok(life.includes('filter((item:Row)=>!budgetNote(item))'))
 assert.ok(life.includes('tripBudgetCategories'))
 assert.ok(life.includes('tripPackingTitle(list,index)'))
 assert.ok(life.includes('embedded-kind="trip" :embedded-id="tripDetail.id"'))
})
test('actual remaining budget is only shown after both authorized finance reads succeed',()=>{
 assert.ok(finance.includes('tripLinksReady.value&&tripSettingsReady.value'))
 assert.ok(finance.includes("selected.value?.currency==='JPY'&&tripActualReady.value"))
 assert.ok(finance.includes('total.value+savedTripAdjustment.value'))
})
