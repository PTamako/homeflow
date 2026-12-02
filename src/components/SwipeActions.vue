<script setup lang="ts">
import {computed,onBeforeUnmount,onMounted,ref,nextTick,watch} from 'vue'
import {activeSwipeId} from '../swipe-state'
import {swipeHelpLearned,swipeHelpOwner,claimSwipeHelp,releaseSwipeHelp,acknowledgeSwipeHelp} from '../swipe-discovery'

// One open row across the app, including different sections and pages.

const props=withDefaults(defineProps<{
  id:string
  scope:string
  allowEdit?:boolean
  allowDelete?:boolean
  allowArchive?:boolean
  extraActions?:Array<{key:string;label:string;disabled?:boolean}>
  editLabel?:string
  archiveLabel?:string
  deleteLabel?:string
}>(),{allowEdit:true,allowDelete:true,allowArchive:false,extraActions:()=>[],editLabel:'编辑',archiveLabel:'归档',deleteLabel:'删除'})
const emit=defineEmits<{open:[];edit:[];archive:[];delete:[];action:[key:string]}>()
const key=computed(()=>props.scope+':'+props.id)
const opened=computed(()=>activeSwipeId.value===key.value)
const count=computed(()=>Number(props.allowEdit)+Number(props.allowArchive)+Number(props.allowDelete)+props.extraActions.length)
const rowWidth=ref(320)
const actionWidth=computed(()=>Math.min(count.value*72,Math.max(1,rowWidth.value-48)))
const railRef=ref<HTMLDivElement|null>(null)
const contentRef=ref<HTMLDivElement|null>(null)
let observer:ResizeObserver|null=null
let mousePointer:number|null=null
const movement=ref(0)
const dragging=ref(false)
const firstAction=ref<HTMLButtonElement|null>(null)
const archiveAction=ref<HTMLButtonElement|null>(null)
const deleteAction=ref<HTMLButtonElement|null>(null)
const rowRef=ref<HTMLDivElement|null>(null)
const coarsePointer=ref(false)
const showHint=computed(()=>coarsePointer.value&&swipeHelpOwner.value===key.value&&!swipeHelpLearned.value)
let touchStart:{x:number;y:number}|null=null
let axis:'horizontal'|'vertical'|null=null
let touchedAt=0
function open(){
 if(!count.value||opened.value)return
 activeSwipeId.value=key.value
 emit('open')
}
function close(){if(opened.value)activeSwipeId.value=''}
function toggle(){
 if(opened.value){close();return}
 open()
 void nextTick(()=>(firstAction.value||archiveAction.value||deleteAction.value||railRef.value?.querySelector<HTMLButtonElement>('button:not([disabled])'))?.focus())
}
function closeFromKeyboard(event:KeyboardEvent){
 if(!opened.value)return
 event.stopPropagation()
 close()
 void nextTick(()=>rowRef.value?.focus())
}
function activateRow(event:KeyboardEvent){
 if(event.target!==rowRef.value)return
 event.preventDefault()
 toggle()
}
function dismissHint(){acknowledgeSwipeHelp()}
function begin(x:number,y:number){
 if(!count.value)return
 touchStart={x,y};axis=null;movement.value=0;dragging.value=false
}
function travel(x:number,y:number){
 if(!touchStart)return
 const dx=x-touchStart.x,dy=y-touchStart.y
 if(!axis&&Math.max(Math.abs(dx),Math.abs(dy))>8)
   axis=Math.abs(dx)>Math.abs(dy)*1.3?'horizontal':'vertical'
 if(axis==='horizontal'){
   dragging.value=true
   const origin=opened.value?-actionWidth.value:0
   movement.value=Math.max(-actionWidth.value,Math.min(0,origin+dx))-origin
 }
}
function finish(x:number,y:number){
 if(!touchStart)return
 const dx=x-touchStart.x,dy=y-touchStart.y
 if(axis==='horizontal'){
   if(Math.abs(dx)>36&&Math.abs(dx)>Math.abs(dy)*1.3){
     if(dx<0){open();acknowledgeSwipeHelp()}else close()
   }
   if(dragging.value)touchedAt=Date.now()
 }
 cancel()
}
function start(event:TouchEvent){
 if(event.touches.length!==1){cancel();return}
 begin(event.touches[0].clientX,event.touches[0].clientY)
}
function move(event:TouchEvent){
 if(event.touches.length!==1){cancel();return}
 travel(event.touches[0].clientX,event.touches[0].clientY)
}
function end(event:TouchEvent){
 const touch=event.changedTouches[0]
 if(touch)finish(touch.clientX,touch.clientY)
 else cancel()
}
function cancel(){touchStart=null;axis=null;movement.value=0;dragging.value=false;mousePointer=null}
function mouseStart(event:PointerEvent){
 if(event.pointerType!=='mouse'||event.button!==0)return
 mousePointer=event.pointerId;begin(event.clientX,event.clientY)
}
function mouseMove(event:PointerEvent){
 if(mousePointer!==event.pointerId||!event.buttons)return
 travel(event.clientX,event.clientY)
 if(dragging.value){
   if(!contentRef.value?.hasPointerCapture(event.pointerId))contentRef.value?.setPointerCapture(event.pointerId)
   event.preventDefault()
 }
}
function mouseEnd(event:PointerEvent){
 if(mousePointer!==event.pointerId)return
 finish(event.clientX,event.clientY)
 if(contentRef.value?.hasPointerCapture(event.pointerId))contentRef.value.releasePointerCapture(event.pointerId)
}
function mouseLeave(event:PointerEvent){
 if(mousePointer===event.pointerId&&!dragging.value)cancel()
}
function tapContent(event:MouseEvent){
  if(Date.now()-touchedAt<450){
    event.preventDefault();event.stopPropagation();return
  }
  if(opened.value){
    event.preventDefault();event.stopPropagation();close()
  }
}
function run(action:'edit'|'archive'|'delete'){
  close()
  rowRef.value?.focus({preventScroll:true})
  if(action==='edit')emit('edit')
  else if(action==='archive')emit('archive')
  else emit('delete')
}
function runExtra(key:string){
 const action=props.extraActions.find(a=>a.key===key)
 if(!action||action.disabled)return
 close();rowRef.value?.focus({preventScroll:true});emit('action',key)
}
function measure(){if(rowRef.value)rowWidth.value=rowRef.value.clientWidth||320}
watch(rowRef,node=>{
 observer?.disconnect();observer=null
 if(!node)return
 measure()
 if(typeof ResizeObserver!=='undefined'){observer=new ResizeObserver(measure);observer.observe(node)}
})
watch(opened,value=>{if(value&&railRef.value)railRef.value.scrollLeft=0})
onMounted(()=>{
 measure()
 coarsePointer.value=window.matchMedia('(hover: none), (pointer: coarse)').matches
 if(count.value>0&&coarsePointer.value)claimSwipeHelp(key.value)
})
watch([count,key],([countNow,newKey],[,previousKey])=>{
 if(previousKey&&previousKey!==newKey)releaseSwipeHelp(previousKey)
 if(countNow>0&&coarsePointer.value)claimSwipeHelp(newKey)
})
onBeforeUnmount(()=>{observer?.disconnect();releaseSwipeHelp(key.value);close()})
</script>
<template>
  <div v-if="showHint" class="swipe-discovery" role="note">
    <span class="swipe-discovery-arrow" aria-hidden="true">←</span>
    <span>{{ allowArchive?'向左滑动明细，可以编辑、归档或删除':'向左滑动明细，可以编辑或删除' }}</span>
    <button type="button" @click.stop="dismissHint">知道了</button>
  </div>
  <div v-if="count" ref="rowRef" class="swipe-row" :class="{'is-open':opened,'is-dragging':dragging}"
    role="group" :aria-label="'明细操作：向左滑动或按回车展开'+[allowEdit?editLabel:'',allowArchive?archiveLabel:'',allowDelete?deleteLabel:'',...extraActions.map(a=>a.label)].filter(Boolean).join('、')"
    :aria-expanded="opened" tabindex="0"
    @keydown.enter.self="activateRow" @keydown.space.self="activateRow"
    @keydown.esc="closeFromKeyboard">
    <div ref="railRef" class="swipe-actions" :style="{width:actionWidth+'px'}" :aria-hidden="!opened" aria-label="明细操作（可横向滚动）">
      <button v-if="allowEdit" ref="firstAction" type="button" class="edit" :tabindex="opened?0:-1"
        :aria-label="editLabel" @click.stop="run('edit')">{{ editLabel }}</button>
      <button v-if="allowArchive" ref="archiveAction" type="button" class="archive" :tabindex="opened?0:-1"
        :aria-label="archiveLabel" @click.stop="run('archive')">{{ archiveLabel }}</button>
      <button v-if="allowDelete" ref="deleteAction" type="button" class="delete" :tabindex="opened?0:-1"
        :aria-label="deleteLabel" @click.stop="run('delete')">{{ deleteLabel }}</button>
      <button v-for="action in extraActions" :key="action.key" type="button" class="extra"
        :disabled="action.disabled" :tabindex="opened?0:-1" :aria-label="action.label" @click.stop="runExtra(action.key)">{{ action.label }}</button>
    </div>
    <div ref="contentRef" class="swipe-content" :style="{
      transform:'translateX('+((opened?-actionWidth:0)+movement)+'px)'
    }" @touchstart.passive="start" @touchmove.passive="move" @touchend="end" @touchcancel="cancel"
      @pointerdown="mouseStart" @pointermove="mouseMove" @pointerup="mouseEnd" @pointerleave="mouseLeave" @pointercancel="cancel"
      @click.capture="tapContent">
      <slot/>
    </div>
  </div>
  <slot v-else/>
</template>
<style scoped>
.swipe-row{position:relative;overflow:hidden;min-width:0;max-width:100%;
  isolation:isolate}
.swipe-content{position:relative;z-index:1;background:#fff;min-width:0;max-width:100%;
  touch-action:pan-y;transition:transform .18s ease-out;will-change:transform}
.is-dragging .swipe-content{transition:none;user-select:none}
.swipe-actions{position:absolute;right:0;inset-block:0;display:flex;align-items:stretch;z-index:0;background:#fff;
  /* Hidden action backgrounds can bleed through at iOS compositing edges. */
  visibility:hidden;overflow-x:auto;overflow-y:hidden;touch-action:pan-x pan-y;overscroll-behavior-x:contain;scrollbar-width:thin}
.swipe-row.is-open .swipe-actions,.swipe-row.is-dragging .swipe-actions{visibility:visible}
.swipe-actions button{border:0;border-radius:0;color:#fff;font-size:12px;font-weight:700;
  flex:0 0 72px;min-width:72px;max-width:72px;padding:0 5px;white-space:normal;overflow-wrap:anywhere;touch-action:pan-x pan-y}
.swipe-actions .edit{background:#35699d}
.swipe-actions .archive{background:#3c7058}
.swipe-actions .delete{background:#aa3953}
.swipe-actions .extra{background:#4c765f;border-left:1px solid #ffffff35}
.swipe-actions .extra:disabled{opacity:.5}
.swipe-discovery{display:flex;align-items:center;gap:8px;flex-wrap:wrap;
  padding:7px 10px;margin:0 0 5px;border:1px solid #dce9df;
  border-radius:10px;background:#f2f8f3;color:#557360;
  font-size:11px;line-height:1.4}
.swipe-discovery-arrow{font-size:18px;color:#43866a;font-weight:700;flex:none}
.swipe-discovery button{margin-left:auto;border:0;background:#e4f0e6;color:#397e5f;
  border-radius:8px;min-height:34px;padding:5px 10px;font-size:11px;font-weight:700}
.swipe-row:focus-visible{outline:2px solid #43866a;outline-offset:-2px}
@media(pointer:coarse){.swipe-discovery button{min-height:44px}}
.swipe-actions button:active{filter:brightness(.92)}
.swipe-actions button:focus-visible{
  outline:2px solid #244f3a;outline-offset:-2px}
@media(prefers-reduced-motion:reduce){.swipe-content{transition:none}}
</style>
