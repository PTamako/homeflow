import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

const source=readFileSync(new URL('../src/components/HouseholdPoints.vue',import.meta.url),'utf8')

test('reward editor saves on an explicit iOS tap and still supports Enter submission',()=>{
 assert.match(source,/<form class="reward-form" @submit\.prevent="saveReward">/)
 assert.match(source,/<button type="submit" class="save-btn" :disabled="busy" @click\.prevent="saveReward">/)
 assert.match(source,/<p v-if="error" role="alert" aria-live="polite" class="points-error">\{\{ error \}\}<\/p>/)
})

test('opening a reward editor clears an old error before a new save attempt',()=>{
 assert.ok(source.includes("function openCreate(){resetForm();error.value='';formOpen.value=true}"))
 assert.ok(source.includes("function editReward(reward:Reward){\n error.value=''"))
})
