// Pin each browser page to the identity whose private state it rendered.
// Cookies are shared between tabs; the expected actor is deliberately not.
export const SESSION_CHANGED_EVENT='homeflow-session-changed'
const anonymousAuth=new Set([
 '/api/auth/login','/api/auth/join','/api/auth/bootstrap','/api/auth/recover',
 '/api/auth/login-challenge','/api/auth/bootstrap-status','/api/auth/me',
])
let actor=null,generation=0,blocked=false

export function setSessionActor(value){
 // A mismatched page must reload before it can adopt another identity. In
 // particular, clearing the actor must not allow an unguarded retry.
 if(blocked)return false
 const next=typeof value==='string'&&value?value:null
 if(next!==actor){actor=next;generation++}
 return true
}
function changedError(){
 return Object.assign(new Error('登录状态已变更，正在重新载入页面。'),{
  code:'session_actor_changed',permanent:true,
 })
}
function lockChangedSession(){
 if(!blocked){
  blocked=true;generation++
  globalThis.window?.dispatchEvent(new Event(SESSION_CHANGED_EVENT))
 }
 return changedError()
}
function apiUrl(input){
 const location=globalThis.location||globalThis.window?.location
 if(!location?.href)return null
 try{
  const source=typeof input==='string'?input:input instanceof URL?input.href:input.url
  const url=new URL(source,location.href)
  return url.origin===location.origin&&(url.pathname==='/api'||url.pathname.startsWith('/api/'))?url:null
 }catch{return null}
}
function sessionResponse(response,expected,started){
 const current=()=>{
  if(blocked||started!==generation||expected!==actor)throw changedError()
 }
 const bodyMethods=new Set(['json','text','blob','arrayBuffer','formData','bytes'])
 let guardedBody
 return new Proxy(response,{get(target,key){
  if(key==='clone')return()=>{current();return sessionResponse(target.clone(),expected,started)}
  if(bodyMethods.has(key)&&typeof target[key]==='function')return async(...args)=>{
   current()
   // Headers can arrive long before the body. Check both sides of body
   // consumption, without eagerly buffering images or streaming responses.
   try{return await target[key](...args)}finally{current()}
  }
  if(key==='body'&&target.body){
   current()
   if(!guardedBody){
    let reader
    guardedBody=new ReadableStream({
     async pull(controller){
      try{
       current()
       reader??=target.body.getReader()
       const {done,value}=await reader.read()
       current()
       if(done)controller.close();else controller.enqueue(value)
      }catch(error){
       controller.error(error)
       if(reader)await reader.cancel().catch(()=>{})
      }
     },
     cancel(reason){return reader?reader.cancel(reason):target.body.cancel(reason)},
    },{highWaterMark:0})
   }
   return guardedBody
  }
  if(['ok','status','headers'].includes(key))current()
  const value=Reflect.get(target,key,target)
  return typeof value==='function'?value.bind(target):value
 }})
}
export async function sessionFetch(input,init){
 const url=apiUrl(input)
 if(!url)return globalThis.fetch(input,init)
 if(blocked)throw changedError()
 const expected=actor,started=generation
 const headers=new Headers(init?.headers??(input instanceof Request?input.headers:undefined))
 const identityCheck=url.pathname==='/api/auth/me'
 const guarded=!anonymousAuth.has(url.pathname)
 if(guarded&&expected)headers.set('x-homeflow-actor',expected)
 else headers.delete('x-homeflow-actor')
 const response=await globalThis.fetch(input,{...init,headers})
 // Discard a late response from a prior local login/logout or another request
 // that already detected a cookie switch. Do not populate old components.
 if(blocked||started!==generation||expected!==actor)throw changedError()
 if(response.status===409){
  const data=await response.clone().json().catch(()=>null)
  if(data?.error==='session_actor_changed')throw lockChangedSession()
 }
 if(identityCheck&&expected){
  if(response.status===401)throw lockChangedSession()
  if(response.ok){
   const data=await response.clone().json().catch(()=>null)
   if(typeof data?.user?.id==='string'&&data.user.id!==expected)
    throw lockChangedSession()
  }
 }
 // JSON inspection above is asynchronous too: a concurrent mismatch wins.
 if(blocked||started!==generation||expected!==actor)throw changedError()
 return sessionResponse(response,expected,started)
}
