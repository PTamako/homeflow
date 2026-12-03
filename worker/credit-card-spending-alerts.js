import {ensureScheduledNotification} from './notifications.js'

// The bridge verifies the original ledger owner. A display-name change or an
// unrelated settings save must not create another event for the same threshold.
const validDate=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&
 !Number.isNaN(Date.parse(value+'T00:00:00Z'))&&
 new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value
const duration=item=>(Date.parse(item.periodEnd)-Date.parse(item.periodStart))/86400000
const validPeriod=item=>{
 const days=duration(item)
 switch(item.periodType??'yearly'){
  case 'yearly':return days>=364&&days<=365
  case 'monthly':case 'billing':return days>=27&&days<=30
  case 'custom':return days>=0&&days<=3659
  default:return false
 }
}
const validItem=item=>item&&typeof item.alertId==='string'&&/^[0-9a-f]{32}$/.test(item.alertId)&&
 typeof item.name==='string'&&item.name.trim().length>0&&item.name.length<=80&&!/[\x00-\x1f]/.test(item.name)&&
 Number.isSafeInteger(item.version)&&item.version>=1&&Number.isSafeInteger(item.amount)&&item.amount>=0&&
 validDate(item.periodStart)&&validDate(item.periodEnd)&&item.periodStart<=item.periodEnd&&
 validPeriod(item)&&
 (item.ruleName===undefined||(typeof item.ruleName==='string'&&item.ruleName.length<=60&&!/[\x00-\x1f]/.test(item.ruleName)))&&
 typeof item.lowerEnabled==='boolean'&&typeof item.upperEnabled==='boolean'&&
 (item.lowerEnabled||item.upperEnabled)&&
 (!item.lowerEnabled||(Number.isSafeInteger(item.lowerThresholdJpy)&&item.lowerThresholdJpy>0&&item.lowerThresholdJpy<=100000000))&&
 (!item.upperEnabled||(Number.isSafeInteger(item.upperThresholdJpy)&&item.upperThresholdJpy>0&&item.upperThresholdJpy<=100000000))&&
 (!item.lowerEnabled||!item.upperEnabled||item.lowerThresholdJpy<item.upperThresholdJpy)
const money=n=>'¥'+n.toLocaleString('ja-JP')
const dayLabel=value=>value.replaceAll('-','/')
const weekBefore=day=>new Date(Date.parse(day+'T00:00:00Z')-7*86400000).toISOString().slice(0,10)

// Legacy bridge responses remain supported until the coordinated release.
// Explicit period types defer lower alerts until the period has ended.
const withinWindow=(item,day)=>item.periodStart<=day&&
 (item.periodEnd>=day||(item.periodType!==undefined&&item.periodEnd>=weekBefore(day)))
export function creditCardSpendingAlertEvents(item,day){
 if(!validItem(item)||!validDate(day)||!withinWindow(item,day))return []
 const period='统计周期 '+dayLabel(item.periodStart)+'～'+dayLabel(item.periodEnd)
 const result=[]
 for(const side of ['lower','upper']){
  if(side==='lower'&&item.periodType!==undefined&&day<=item.periodEnd)continue
  const threshold=item[side+'ThresholdJpy']
  const outside=side==='lower'?item.amount<threshold:item.amount>threshold
  if(!item[side+'Enabled']||!outside)continue
  const policy=[item.alertId,item.periodStart,item.periodEnd,threshold].join(':')
  const label=side==='lower'?'下限':'上限'
  const condition=side==='lower'?'低于':'超过'
  // A former reached-lower marker must not consume a below-lower alert.
  // Keep upper identities so previously delivered upper alerts stay deduped.
  const identity=side==='lower'?(item.periodType===undefined?'lower-below':'lower-period-end'):side
  result.push({kind:'system',
   id:'credit-card-spending-'+identity+'-'+policy.replaceAll(':','-'),
   alertOnceKey:identity+':'+policy,periodEnd:item.periodEnd,
   deliveryWindowEnd:item.periodType===undefined?item.periodEnd:
    new Date(Date.parse(item.periodEnd+'T00:00:00Z')+7*86400000).toISOString().slice(0,10),
   dueOn:day,daysBefore:0,title:item.name+(item.ruleName?' · '+item.ruleName:'')+' · 消费'+condition+label,
   message:period+'，累计消费 '+money(item.amount)+'，'+condition+label+' '+money(threshold)+
    (side==='upper'&&day<=item.periodEnd?'，请留意后续支出。':'。'),
   priority:side==='upper'?'important':'normal'})
 }
 return result
}

async function readStates(db,member,events){
 const states=new Map()
 // At most 80 keys plus two identity parameters per statement (D1 binding limit).
 for(let offset=0;offset<events.length;offset+=80){
  const keys=events.slice(offset,offset+80).map(event=>event.alertOnceKey)
  const {results=[]}=await db.prepare(`SELECT alert_key,triggered_on,inbox_registered
   FROM credit_card_spending_alert_deliveries
   WHERE household_id=?1 AND recipient_user_id=?2
    AND alert_key IN (${keys.map((_,i)=>'?'+(i+3)).join(',')})`)
   .bind(member.household_id,member.user_id,...keys).all()
  for(const row of results)states.set(row.alert_key,row)
 }
 return states
}

export async function loadCreditCardSpendingAlertEvents(env,member,day,onInboxChanged=()=>{}){
 if(!env.KAKEBO_LEDGER_SERVICE||!env.DB)return []
 if(!validDate(day)||!member?.user_id||!member?.household_id)return []
 const url=new URL('https://kakeibo.internal/api/internal/credit-card-spending-alerts')
 url.searchParams.set('householdId',member.household_id)
 url.searchParams.set('ownerUserId',member.user_id)
 url.searchParams.set('day',day)
 const response=await env.KAKEBO_LEDGER_SERVICE.fetch(url.toString(),{method:'GET'})
 // Other family members are not owners of the original ledger. Never infer
 // access from household membership, and never fall back to a public endpoint.
 if(response.status===403)return []
 if(!response.ok)throw Error('credit_card_alert_private_projection_unavailable')
 const data=await response.json()
 if(data?.ok!==true||data.householdId!==member.household_id||
  data.ownerUserId!==member.user_id||data.day!==day||
  !Array.isArray(data.items)||data.items.length>200||
  !data.items.every(item=>validItem(item)&&withinWindow(item,day))||
  new Set(data.items.map(item=>[item.alertId,item.periodStart,item.periodEnd].join(':'))).size!==data.items.length)
  throw Error('credit_card_alert_owner_scope_mismatch')
 const events=data.items.flatMap(item=>creditCardSpendingAlertEvents(item,day))
 const activeIds=new Set(events.map(event=>event.id))
 const {results:notices=[]}=await env.DB.prepare(`SELECT id,source_id,local_day,read_at,sent_devices
  FROM notification_inbox WHERE household_id=?1 AND recipient_user_id=?2
   AND kind='system' AND dedupe_key LIKE 'scheduled:system:credit-card-spending-%'
   ORDER BY local_day DESC LIMIT 1001`)
  .bind(member.household_id,member.user_id).all()
 if(notices.length>1000)throw Error('credit_card_alert_inbox_limit')
 const inbox=new Map(notices.map(notice=>[notice.source_id,notice]))
 // Disabled/archived cards, corrected totals, and changed policies cannot
 // revive a quiet-hour notice, even if the amount returns to range that day.
 // Already read or delivered history remains intact.
 for(const notice of notices){
  if(!activeIds.has(notice.source_id)&&notice.local_day<=day&&!notice.read_at&&!notice.sent_devices){
   const deleted=await env.DB.prepare(`DELETE FROM notification_inbox WHERE id=?1
    AND household_id=?2 AND recipient_user_id=?3 AND local_day<=?4
    AND read_at IS NULL AND sent_devices=0`)
    .bind(notice.id,member.household_id,member.user_id,day).run()
   if(Number(deleted.meta?.changes||0)>0)onInboxChanged()
  }
 }
 if(!events.length)return []
 let states=await readStates(env.DB,member,events)
 const newEvents=events.filter(event=>!states.has(event.alertOnceKey))
 if(newEvents.length){
  const inserts=[]
  for(let offset=0;offset<newEvents.length;offset+=19){
   const group=newEvents.slice(offset,offset+19)
   inserts.push(env.DB.prepare(`INSERT OR IGNORE INTO credit_card_spending_alert_deliveries
    (household_id,recipient_user_id,alert_key,triggered_on,period_end) VALUES
    ${group.map((_,row)=>'('+Array.from({length:5},(_,col)=>'?'+(row*5+col+1)).join(',')+')').join(',')}`)
    .bind(...group.flatMap(event=>[member.household_id,member.user_id,event.alertOnceKey,day,event.deliveryWindowEnd||event.periodEnd])))
  }
  await env.DB.batch(inserts)
  // A concurrent Cron can reserve the same event around JST midnight. Its
  // committed first day, rather than this request's day, is authoritative.
  states=await readStates(env.DB,member,events)
 }
 const result=[]
 for(const event of events){
  const state=states.get(event.alertOnceKey),notice=inbox.get(event.id)
  if(state&&notice&&state.inbox_registered!==1){
   // Recover a crash between inbox insertion and marker acknowledgement even
   // when the member has already read the notice. It must never reappear later.
   await env.DB.prepare(`UPDATE credit_card_spending_alert_deliveries SET inbox_registered=1
    WHERE household_id=?1 AND recipient_user_id=?2 AND alert_key=?3 AND inbox_registered=0`)
    .bind(member.household_id,member.user_id,event.alertOnceKey).run()
   state.inbox_registered=1
  }
  if(state&&notice&&state.triggered_on<weekBefore(day)&&notice.local_day<day&&!notice.read_at&&!notice.sent_devices){
   const deleted=await env.DB.prepare(`DELETE FROM notification_inbox WHERE id=?1
    AND household_id=?2 AND recipient_user_id=?3 AND local_day<?4
    AND read_at IS NULL AND sent_devices=0`)
    .bind(notice.id,member.household_id,member.user_id,day).run()
   if(Number(deleted.meta?.changes||0)>0)onInboxChanged()
  }
  if(!state||!validDate(state.triggered_on)||state.triggered_on>day||state.triggered_on<weekBefore(day))continue
  if(notice?.read_at)continue
  if(notice&&notice.local_day<day&&notice.sent_devices>0)continue
  // Once a delivered/read daily inbox record has expired, the annual marker
  // still prevents another notice. An interrupted initial registration retries.
  if(!notice&&state.inbox_registered===1)continue
  result.push({...event,dueOn:state.triggered_on,deliveryDay:state.triggered_on,
   alertRegistrationNeeded:state.inbox_registered!==1,
   existingNotificationId:notice?.id||null,
   advanceFromDay:notice&&notice.local_day<day?notice.local_day:null})
 }
 return result
}

export async function ensureCreditCardSpendingNotification(db,notice){
 let changed=notice.existingNotificationId===notice.id?false:await ensureScheduledNotification(db,notice)
 if(notice.advanceFromDay){
  // Carry only an unread, entirely unsent notice into today's existing UI.
  // Keep its ID, creation time, read state, and original per-device claim day.
  const moved=await db.prepare(`UPDATE notification_inbox SET local_day=?1
   WHERE id=?2 AND household_id=?3 AND recipient_user_id=?4
    AND local_day=?5 AND read_at IS NULL AND sent_devices=0`)
   .bind(notice.localDay,notice.id,notice.householdId,notice.recipientId,notice.advanceFromDay).run()
  changed=changed||Number(moved.meta?.changes||0)>0
 }
 if(notice.alertRegistrationNeeded){
  // If either write is interrupted, the next pass can safely resume the same
  // deterministic inbox ID. The marker is never written before the inbox.
  await db.prepare(`UPDATE credit_card_spending_alert_deliveries SET inbox_registered=1
   WHERE household_id=?1 AND recipient_user_id=?2 AND alert_key=?3 AND inbox_registered=0`)
   .bind(notice.householdId,notice.recipientId,notice.alertOnceKey).run()
 }
 const saved=await db.prepare(`SELECT local_day,read_at FROM notification_inbox
  WHERE id=?1 AND household_id=?2 AND recipient_user_id=?3`)
  .bind(notice.id,notice.householdId,notice.recipientId).first()
 return {changed,eligible:!!saved&&saved.local_day===notice.localDay&&!saved.read_at}
}
