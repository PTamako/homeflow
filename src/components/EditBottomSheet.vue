<script lang="ts">
let activeSheetLocks=0
let sheetOrder=0
// Only connected sheets participate in stacking. A detached Teleport node
// must never make a newer, visible sheet inert.
const sheetLayers:Array<{node:HTMLElement;z:number}>=[]
function syncSheetLayers(){
 for(let index=sheetLayers.length-1;index>=0;index--){
  if(!sheetLayers[index].node.isConnected)sheetLayers.splice(index,1)
 }
 const top=sheetLayers.reduce((highest,item)=>item.z>highest?item.z:highest,0)
 for(const item of sheetLayers){
  const hidden=item.z!==top
  // Avoid inert on Teleport roots: on iOS a stale inert state can leave a
  // visible dialog on screen while every control inside it stops responding.
  // The top sheet's full-screen scrim blocks lower sheets; pointer-events and
  // aria-hidden keep those lower layers out of hit testing and accessibility.
  item.node.inert=false
  item.node.style.pointerEvents=hidden?'none':'auto'
  if(hidden)item.node.setAttribute('aria-hidden','true')
  else item.node.removeAttribute('aria-hidden')
 }
}
let savedBodyOverflow=''
let savedBodyPosition=''
let savedBodyTop=''
let savedBodyWidth=''
let savedScrollY=0
</script>
<script setup lang="ts">
import {nextTick,onBeforeUnmount,onMounted,ref,useId} from 'vue'

const props=withDefaults(defineProps<{title:string;closeLabel?:string;closeDisabled?:boolean;priority?:'default'|'confirmation'}>(),{
 closeLabel:'关闭编辑面板',closeDisabled:false,priority:'default'
})
const emit=defineEmits<{close:[]}>()
const dialog=ref<HTMLElement|null>(null)
const layer=ref<HTMLElement|null>(null)
const layerZIndex=ref(10001)
const titleId=useId()
let previousFocus:HTMLElement|null=null

// Nested sheets must not restore scrolling while another sheet is still open.
function requestClose(){
 if(!props.closeDisabled)emit('close')
}
function onKeydown(event:KeyboardEvent){
 if(event.key==='Escape'){
  event.preventDefault();event.stopPropagation();requestClose();return
 }
 if(event.key!=='Tab'||!dialog.value)return
 const controls=Array.from(dialog.value.querySelectorAll<HTMLElement>(
  'button:not([disabled]),[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'
 )).filter(el=>el.getClientRects().length>0)
 if(!controls.length){event.preventDefault();dialog.value.focus();return}
 const first=controls[0],last=controls[controls.length-1]
 if(event.shiftKey&&(document.activeElement===first||document.activeElement===dialog.value)){
  event.preventDefault();last.focus()
 }else if(!event.shiftKey&&document.activeElement===last){
  event.preventDefault();first.focus()
 }
}
onMounted(()=>{
 previousFocus=document.activeElement instanceof HTMLElement?document.activeElement:null
 // Keep the sequence monotonic. A Teleport node can briefly remain connected
 // during an iOS view transition after its component begins unmounting; never
 // let a newly opened sheet receive a lower z-index than that older node.
 lockSheetScroll()
 layerZIndex.value=(props.priority==='confirmation'?1000000:10000)+(++sheetOrder)
 void nextTick(()=>{
  if(layer.value){sheetLayers.push({node:layer.value,z:layerZIndex.value});syncSheetLayers()}
  dialog.value?.focus({preventScroll:true})
 })
})
onBeforeUnmount(()=>{
 if(layer.value){
  const index=sheetLayers.findIndex(entry=>entry.node===layer.value)
  if(index!==-1)sheetLayers.splice(index,1)
  layer.value.inert=false
  layer.value.style.pointerEvents=''
  layer.value.removeAttribute('aria-hidden')
  syncSheetLayers()
 }
 unlockSheetScroll()
 if(previousFocus?.isConnected)previousFocus.focus({preventScroll:true})
})
function lockSheetScroll(){
 if(activeSheetLocks++===0){
  // On iOS PWA, overflow:hidden alone can shift the viewport to the top.
  // Pin the background at its current position while a sheet is visible.
  savedScrollY=window.scrollY
  savedBodyOverflow=document.body.style.overflow
  savedBodyPosition=document.body.style.position
  savedBodyTop=document.body.style.top
  savedBodyWidth=document.body.style.width
  document.body.style.position='fixed'
  document.body.style.top=-savedScrollY+'px'
  document.body.style.width='100%'
  document.body.style.overflow='hidden'
 }
}
function unlockSheetScroll(){
 activeSheetLocks=Math.max(0,activeSheetLocks-1)
 if(activeSheetLocks===0){
  document.body.style.overflow=savedBodyOverflow
  document.body.style.position=savedBodyPosition
  document.body.style.top=savedBodyTop
  document.body.style.width=savedBodyWidth
  window.scrollTo(0,savedScrollY)
 }
}
</script>

<template>
 <Teleport to="body">
  <div ref="layer" class="edit-sheet-layer" :style="{zIndex:layerZIndex}" @keydown="onKeydown">
   <div class="edit-sheet-scrim" aria-hidden="true" @click="requestClose"></div>
   <section ref="dialog" class="edit-sheet-dialog" role="dialog" aria-modal="true"
     :aria-labelledby="titleId" tabindex="-1">
    <div class="edit-sheet-handle" aria-hidden="true"></div>
    <header class="edit-sheet-header">
     <h2 :id="titleId">{{ title }}</h2>
     <button type="button" class="edit-sheet-close" :disabled="closeDisabled"
       :aria-label="closeLabel" @click="requestClose">×</button>
    </header>
    <div class="edit-sheet-content"><slot/></div>
   </section>
  </div>
 </Teleport>
</template>

<style scoped>
.edit-sheet-layer{position:fixed;inset:0;isolation:isolate;
 /* Keep the full-screen layer hit-testable on iOS PWAs. Its scrim handles
    outside taps, while the dialog is an explicitly higher interactive layer. */
 pointer-events:auto;touch-action:pan-y;-webkit-tap-highlight-color:transparent}
.edit-sheet-scrim{position:absolute;z-index:0;inset:0;pointer-events:auto;
 background:rgb(20 35 28 / 43%);animation:sheet-fade .2s ease-out both}
.edit-sheet-dialog{position:absolute;z-index:1;bottom:0;left:50%;width:100%;
 max-width:620px;max-height:calc(100dvh - 14px);display:flex;flex-direction:column;
 overflow:hidden;pointer-events:auto;touch-action:pan-y;background:#fff;border-radius:22px 22px 0 0;
 box-shadow:0 -8px 36px rgb(20 35 28 / 16%);
 transform:translateX(-50%);animation:sheet-slide .24s cubic-bezier(.2,.8,.2,1) both;
 outline:none}
.edit-sheet-handle{width:36px;height:4px;border-radius:10px;background:#d7e1d9;
 margin:9px auto 4px;flex:none}
.edit-sheet-header{display:flex;align-items:center;justify-content:space-between;
 gap:12px;padding:8px 18px 11px;border-bottom:1px solid #e8eee9;flex:none}
.edit-sheet-header h2{margin:0;font-size:16px;line-height:1.4;color:#2f4a38;
 font-weight:750;min-width:0;overflow-wrap:anywhere}
.edit-sheet-close{display:grid;place-items:center;flex:none;width:44px;height:44px;
 min-width:44px;min-height:44px;padding:0;border:0;border-radius:50%;
 background:#f1f5f1;color:#66826e;font-size:23px;line-height:1}
.edit-sheet-close:disabled{opacity:.45}
.edit-sheet-close:focus-visible{outline:2px solid #43866a;outline-offset:2px}
.edit-sheet-content{min-height:0;overflow:auto;overscroll-behavior:contain;
 scroll-padding-block-end:calc(110px + env(safe-area-inset-bottom));
 -webkit-overflow-scrolling:touch;padding:16px 18px calc(18px + env(safe-area-inset-bottom))}
.edit-sheet-content :deep(input),.edit-sheet-content :deep(select),
.edit-sheet-content :deep(textarea){max-width:100%;min-width:0}
.edit-sheet-content :deep(button){touch-action:manipulation}
.edit-sheet-content :deep(button:focus-visible){outline:2px solid #43866a;outline-offset:2px}
.edit-sheet-content :deep(input:focus-visible),
.edit-sheet-content :deep(select:focus-visible),
.edit-sheet-content :deep(textarea:focus-visible){outline:2px solid #43866a;outline-offset:1px}
@keyframes sheet-fade{from{opacity:0}to{opacity:1}}
@keyframes sheet-slide{from{transform:translate(-50%,32px);opacity:.9}
 to{transform:translate(-50%,0);opacity:1}}
@media(pointer:coarse){
 .edit-sheet-header{padding-inline:16px}
 .edit-sheet-content{padding:12px 15px calc(20px + env(safe-area-inset-bottom));
  scroll-padding-bottom:calc(110px + env(safe-area-inset-bottom))}
 .edit-sheet-content :deep(input:not([type="checkbox"]):not([type="radio"])),
 .edit-sheet-content :deep(select),
 .edit-sheet-content :deep(textarea){font-size:16px;min-height:44px}
 .edit-sheet-content :deep(input[type="checkbox"]),
 .edit-sheet-content :deep(input[type="radio"]){min-width:22px;min-height:22px}
 .edit-sheet-content :deep(button){min-height:44px}
 .edit-sheet-content :deep(.creator-actions),
 .edit-sheet-content :deep(.editor-actions),
 .edit-sheet-content :deep(.task-push-actions),
 .edit-sheet-content :deep(.pet-form-actions),
 .edit-sheet-content :deep(.plan-memory-actions),
 .edit-sheet-content :deep(.annual-more-actions){
  position:sticky;bottom:calc(-20px - env(safe-area-inset-bottom));
  z-index:2;margin-top:12px;padding:10px 0 calc(12px + env(safe-area-inset-bottom));
  background:linear-gradient(to bottom,#fff9,#fff 16px);
  box-shadow:0 -7px 15px #fff9;
 }
 .edit-sheet-content :deep(.creator-actions button),
 .edit-sheet-content :deep(.editor-actions button),
 .edit-sheet-content :deep(.task-push-actions button),
 .edit-sheet-content :deep(.annual-more-actions button){min-width:0;min-height:46px}
}
@media(prefers-reduced-motion:reduce){.edit-sheet-scrim,.edit-sheet-dialog{animation:none}}
@media(min-width:760px){
 .edit-sheet-dialog{bottom:16px;border-radius:22px;max-height:calc(100dvh - 32px)}
}
</style>
