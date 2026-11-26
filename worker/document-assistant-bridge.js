// Explicitly enabled, signed server-to-server import for the document assistant.
// No browser sessions/cookies, no user-supplied household_id, no public fallback.
import { tasksRoute } from './tasks.js'
import { bumpHouseholdRevision, bumpMemberRevision } from './sync.js'

const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'}})
const enc=new TextEncoder()
const HEX=/^[a-f0-9]{64}$/i
const USER=/^[a-zA-Z0-9_-]{8,80}$/
const allowed=(s,id)=>String(s||'').split(',').some(x=>x.trim()===id)
const safeDate=s=>typeof s==='string'&&/^\d{4}-\d\d-\d\d$/.test(s)&&!Number.isNaN(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s
async function verify(secret,input,sig){
  if(!HEX.test(sig||''))return false
  const key=await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign'])
  const expected=new Uint8Array(await crypto.subtle.sign('HMAC',key,enc.encode(input)))
  const actual=Uint8Array.from(sig.match(/.{2}/g),v=>parseInt(v,16))
  let mismatch=0;for(let i=0;i<32;i++)mismatch|=expected[i]^actual[i]
  return mismatch===0
}
// Bound actual bytes before decoding or authenticating the exact signed text.
async function readSignedBody(request){
  const max=8000,declared=request.headers.get('content-length')
  if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>max))return null
  if(!request.body)throw new Error('missing_body')
  const reader=request.body.getReader(),chunks=[]
  let size=0
  try{
    while(true){
      const {done,value}=await reader.read()
      if(done)break
      size+=value.byteLength
      if(size>max){await reader.cancel().catch(()=>{});return null}
      chunks.push(value)
    }
    const bytes=new Uint8Array(size)
    let offset=0
    for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength}
    return new TextDecoder('utf-8',{fatal:true}).decode(bytes)
  }finally{reader.releaseLock()}
}
async function stableUuid(key){
  const digest=[...new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(key)))].slice(0,16)
  digest[6]=(digest[6]&15)|0x40;digest[8]=(digest[8]&63)|0x80
  const x=digest.map(v=>v.toString(16).padStart(2,'0')).join('')
  return `${x.slice(0,8)}-${x.slice(8,12)}-${x.slice(12,16)}-${x.slice(16,20)}-${x.slice(20)}`
}
export async function documentAssistantBridge(request,env){
  if(env.JPDA_BRIDGE_ENABLED!=='true')return json({ok:false,error:'bridge_disabled'},404)
  if(request.method!=='POST')return json({ok:false,error:'method_not_allowed'},405)
  const secret=env.JPDA_BRIDGE_SECRET
  if(typeof secret!=='string'||secret.length<32)return json({ok:false,error:'bridge_not_configured'},503)
  const timestamp=request.headers.get('X-DA-Timestamp')||''
  if(!/^\d{13}$/.test(timestamp)||Math.abs(Date.now()-Number(timestamp))>300000)
    return json({ok:false,error:'expired_signature'},401)
  let raw;
  try{raw=await readSignedBody(request)}
  catch{return json({ok:false,error:'invalid_body'},400)}
  if(raw===null)return json({ok:false,error:'payload_too_large'},413)
  if(!await verify(secret,`${timestamp}\n${raw}`,request.headers.get('X-DA-Signature')))
    return json({ok:false,error:'invalid_signature'},401)
  let msg;try{msg=JSON.parse(raw)}catch{return json({ok:false,error:'invalid_json'},400)}
  if(msg?.source!=='jp-document-assistant'||!['task','members'].includes(msg?.payload?.operation)||
    typeof msg?.idempotency_key!=='string'||!/^jda:homeflow:[a-f0-9]{16,64}$/i.test(msg.idempotency_key)||
    request.headers.get('Idempotency-Key')!==msg.idempotency_key)
    return json({ok:false,error:'invalid_source'},400)
  const actor=msg.actor_user_id
  // A request signed by the document Worker may carry a HomeFlow identity
  // that it just verified live. The legacy static allowlist remains required
  // for requests without that explicit identity source. The actor must still
  // exist in this HomeFlow household database, checked below.
  const verifiedSsoActor=msg.identity_source==='homeflow_sso';
  if(typeof actor!=='string'||!USER.test(actor)||
    !(verifiedSsoActor||allowed(env.JPDA_BRIDGE_ALLOWED_USERS,actor)))
    return json({ok:false,error:'actor_not_authorized'},403)
  const member=await env.DB.prepare('SELECT hm.household_id,hm.user_id FROM household_members hm JOIN users u ON u.id=hm.user_id WHERE hm.user_id=?1 AND u.disabled_at IS NULL LIMIT 1').bind(actor).first()
  if(!member)return json({ok:false,error:'member_not_found'},403)
  // Only the mapped, signed household member can read the two-person picker.
  // No phone, email, password or unrelated family profile is returned.
  if(msg.payload.operation==='members'){
    try{
      const result=await env.DB.prepare(`SELECT hm.user_id id,COALESCE(NULLIF(u.login_name,''),'家庭成员') label
        FROM household_members hm JOIN users u ON u.id=hm.user_id
        WHERE hm.household_id=?1 AND u.disabled_at IS NULL ORDER BY u.login_name LIMIT 2`).bind(member.household_id).all()
      const members=(result.results||[]).filter(x=>USER.test(String(x.id||'')))
        .map(x=>({id:x.id,label:String(x.label||'家庭成员').slice(0,60),self:x.id===actor}))
      if(!members.some(x=>x.self))return json({ok:false,error:'member_not_found'},403)
      return json({ok:true,members})
    }catch{return json({ok:false,error:'members_unavailable'},503)}
  }
  const p=msg.payload
  if(typeof p.title!=='string'||!p.title.trim()||p.title.length>150||!safeDate(p.dueOn)||
    !['private','household'].includes(p.visibility)||p.remindEnabled===undefined||typeof p.remindEnabled!=='boolean')
    return json({ok:false,error:'invalid_task'},400)
  if(p.assignee!=null && (typeof p.assignee!=='string'||!USER.test(p.assignee)))
    return json({ok:false,error:'invalid_assignee'},400)
  if(p.visibility==='private'&&p.assignee && p.assignee!==actor)return json({ok:false,error:'private_assignment_forbidden'},403)
  const bonus=p.bonusPoints===undefined?0:p.bonusPoints;
  if(!Number.isSafeInteger(bonus)||bonus<0||bonus>10000)return json({ok:false,error:'invalid_bonus'},400)
  if(p.reminderOnly!==undefined&&typeof p.reminderOnly!=='boolean')
    return json({ok:false,error:'invalid_reminder_only'},400)
  const reminderOnly=p.reminderOnly===true;
  if(reminderOnly&&(!p.remindEnabled||bonus!==0))
    return json({ok:false,error:'reminder_only_requires_notification_and_zero_bonus'},422)
  const assignedOther=!!p.assignee&&p.assignee!==actor;
  if(assignedOther&&(p.visibility!=='household'||(!reminderOnly&&bonus<1)))
    return json({ok:false,error:'other_assignee_requires_confirmed_bonus'},422)
  if(!assignedOther&&bonus!==0)
    return json({ok:false,error:'bonus_only_for_other_assignee'},422)
  const id=await stableUuid(msg.idempotency_key)
  const body={title:p.title,notes:'文书助手确认事项',visibility:p.visibility,dueOn:p.dueOn,
    assigneeUserId:p.assignee||null,remindEnabled:p.remindEnabled,reminderOnly,clientRequestId:id,bonusPoints:bonus}
  const session={user_id:member.user_id,household_id:member.household_id}
  const delegated=new Request(new URL('/api/tasks',request.url),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
  const response=await tasksRoute(delegated,env.DB,'/api/tasks',session)
  const result=await response.json().catch(()=>({}))
  if(!response.ok||!result.ok||!result.id)return json({ok:false,error:result.error||'target_rejected'},response.status>=400?response.status:503)
  if(!result.replayed){
    try{if(p.visibility==='household')await bumpHouseholdRevision(env.DB,session)
      else await bumpMemberRevision(env.DB,session)}catch{ /* successful task is authoritative; do not retry insertion */ }
  }
  return json({ok:true,remote_id:result.id,reused:!!result.replayed})
}
