import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
import vm from 'node:vm'
import {createRenderer,defineComponent,h,nextTick,onBeforeUnmount,reactive,ref,watch} from 'vue'

const component=readFileSync(new URL('../src/components/ManagePage.vue',import.meta.url),'utf8')
const script=stripTypeScriptTypes(component.split('<script setup lang="ts">')[1]
 .split('</script>')[0].replace(/^import .*$/gm,''))
function deferred(){
 let resolve,reject
 const promise=new Promise((yes,no)=>{resolve=yes;reject=no})
 return {promise,resolve,reject}
}
const response=code=>({ok:true,json:async()=>({invitationCode:code})})

// Run the actual component script inside a real Vue setup, including its
// watchers and unmount hooks. Only the transport and presentation are faked.
function fixture(){
 const props=reactive({active:true,isOwner:true,userId:'alice'})
 const requests=[],messages=[]
 let state
 const renderer=createRenderer({
  createElement:()=>({}),createText:()=>({}),createComment:()=>({}),
  setText(){},setElementText(){},parentNode:()=>null,nextSibling:()=>null,
  patchProp(){},insert(){},remove(){}
 })
 const app=renderer.createApp(defineComponent({setup(){
  const context=vm.createContext({ref,watch,onBeforeUnmount,
   defineProps:()=>props,defineEmits:()=>()=>{},
   usePageToast:()=>({toast:ref(null),notify:message=>messages.push(message)}),
   fetch(path,options){const pending=deferred();requests.push({path,options,...pending});return pending.promise}
  })
  vm.runInContext(script+'\nglobalThis.state={generateInvite,section,invitation,inviting,inviteError}',context)
  state=context.state
  return ()=>h('section')
 }}))
 app.mount({})
 const openFamily=async()=>{props.active=true;state.section.value='family';await nextTick()}
 const leave=async where=>{
  if(where==='management')props.active=false
  else state.section.value='personal'
  await nextTick()
 }
 return {props,state,requests,messages,openFamily,leave,unmount:()=>app.unmount()}
}

test('an active owner can explicitly generate an invitation once and leaving clears its visible value',async()=>{
 const f=fixture()
 try{
  await f.state.generateInvite()
  assert.equal(f.requests.length,0,'the personal section cannot generate a hidden invitation')
  await f.openFamily()
  const work=f.state.generateInvite()
  await f.state.generateInvite()
  assert.equal(f.requests.length,1,'a pending action is not submitted twice')
  assert.equal(f.requests[0].path,'/api/auth/invitations')
  assert.equal(f.requests[0].options.method,'POST')
  assert.equal(f.requests[0].options.credentials,'same-origin')
  assert.equal(f.requests[0].options.cache,'no-store')
  f.requests[0].resolve(response('synthetic-current-token'))
  await work
  assert.equal(f.state.invitation.value,'synthetic-current-token')
  assert.equal(f.state.inviting.value,false)
  assert.equal(f.messages.length,1)
  await f.leave('management')
  assert.equal(f.state.invitation.value,'')
  await f.openFamily()
  assert.equal(f.state.invitation.value,'')
  assert.equal(f.requests.length,1,'returning does not regenerate a credential automatically')
 }finally{f.unmount()}
})

for(const destination of ['management','family']){
 test('leaving '+destination+' invalidates a late invitation even after returning',async()=>{
  const f=fixture()
  try{
   await f.openFamily()
   const old=f.state.generateInvite()
   await f.leave(destination)
   assert.equal(f.state.inviting.value,false)
   await f.openFamily()
   const fresh=f.state.generateInvite()
   assert.equal(f.requests.length,2)
   f.requests[0].resolve(response('synthetic-stale-token'))
   await old
   assert.equal(f.state.invitation.value,'')
   assert.equal(f.state.inviteError.value,'')
   assert.equal(f.state.inviting.value,true,'the old finally must not clear the new request’s busy state')
   assert.equal(f.messages.length,0)
   f.requests[1].resolve(response('synthetic-fresh-token'))
   await fresh
   assert.equal(f.state.invitation.value,'synthetic-fresh-token')
   assert.equal(f.state.inviting.value,false)
   assert.equal(f.messages.length,1)
  }finally{f.unmount()}
 })
}

test('a slow response body and a late network error cannot repopulate hidden invitation state',async()=>{
 const f=fixture()
 try{
  await f.openFamily()
  const body=deferred(),work=f.state.generateInvite()
  f.requests[0].resolve({ok:true,json:()=>body.promise})
  await new Promise(setImmediate)
  await f.leave('family')
  body.resolve({invitationCode:'synthetic-slow-token'})
  await work
  assert.equal(f.state.invitation.value,'')
  assert.equal(f.messages.length,0)
  await f.openFamily()
  const failed=f.state.generateInvite()
  await f.leave('management')
  await f.openFamily()
  f.requests[1].reject(Error('late private error'))
  await failed
  assert.equal(f.state.invitation.value,'')
  assert.equal(f.state.inviteError.value,'')
  assert.equal(f.messages.length,0)
 }finally{f.unmount()}
})

test('account change, loss of owner access and component unmount all invalidate pending invitations',async()=>{
 for(const transition of ['account','role','unmount']){
  const f=fixture()
  try{
   await f.openFamily()
   const work=f.state.generateInvite()
   if(transition==='account')f.props.userId='bob'
   if(transition==='role')f.props.isOwner=false
   if(transition==='unmount')f.unmount()
   await nextTick()
   f.requests[0].resolve(response('synthetic-old-account-token'))
   await work
   assert.equal(f.state.invitation.value,'',transition)
   assert.equal(f.state.inviting.value,false,transition)
   assert.equal(f.messages.length,0,transition)
  }finally{if(transition!=='unmount')f.unmount()}
 }
})
