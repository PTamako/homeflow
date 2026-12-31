import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

const source=readFileSync(new URL('../src/components/EditBottomSheet.vue',import.meta.url),'utf8')

test('bottom sheet root remains hit-testable on iOS and dialog is above scrim',()=>{
 assert.match(source,/\.edit-sheet-layer\{[\s\S]*?pointer-events:auto/)
 assert.match(source,/\.edit-sheet-scrim\{position:absolute;z-index:0/)
 assert.match(source,/\.edit-sheet-dialog\{position:absolute;z-index:1/)
 assert.doesNotMatch(source,/\.edit-sheet-layer\{[^}]*pointer-events:none/)
})

test('bottom sheet content preserves vertical scrolling and interactive controls',()=>{
 assert.match(source,/\.edit-sheet-dialog\{[^}]*touch-action:pan-y/)
 assert.match(source,/\.edit-sheet-content :deep\(button\)\{touch-action:manipulation\}/)
})

test('detached Teleport layers are pruned and lower sheets cannot intercept taps',()=>{
 assert.match(source,/node\.isConnected\)sheetLayers\.splice\(index,1\)/)
 assert.match(source,/item\.node\.inert=false/)
 assert.match(source,/item\.node\.style\.pointerEvents=hidden\?'none':'auto'/)
 assert.doesNotMatch(source,/item\.node\.inert=hidden/)
})

test('sheet z-order stays monotonic across close-and-reopen cycles',()=>{
 assert.doesNotMatch(source,/if\(activeSheetLocks===0\)sheetOrder=0/)
 assert.match(source,/layerZIndex\.value=\(props\.priority==='confirmation'\?1000000:10000\)\+\(\+\+sheetOrder\)/)
})
