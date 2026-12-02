// Owner-only credit-card spending threshold events from the private Kakeibo binding.
const validDate=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&
 !Number.isNaN(Date.parse(value+'T00:00:00Z'))&&
 new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value
const validItem=item=>item&&typeof item.name==='string'&&item.name.length>0&&item.name.length<=80&&
 Number.isSafeInteger(item.version)&&item.version>=1&&Number.isSafeInteger(item.amount)&&item.amount>=0&&
 validDate(item.periodStart)&&validDate(item.periodEnd)&&item.periodStart<=item.periodEnd&&
 typeof item.lowerEnabled==='boolean'&&typeof item.upperEnabled==='boolean'&&
 (!item.lowerEnabled||(Number.isSafeInteger(item.lowerThresholdJpy)&&item.lowerThresholdJpy>0&&item.lowerThresholdJpy<=100000000))&&
 (!item.upperEnabled||(Number.isSafeInteger(item.upperThresholdJpy)&&item.upperThresholdJpy>0&&item.upperThresholdJpy<=100000000))&&
 (!item.lowerEnabled||!item.upperEnabled||item.lowerThresholdJpy<item.upperThresholdJpy)
const money=n=>'¥'+n.toLocaleString('ja-JP')
const dayLabel=value=>value.replaceAll('-','/')
export function creditCardSpendingAlertEvents(item,day,hash){
 if(!validItem(item)||!validDate(day)||!hash)return []
 const period='统计周期 '+dayLabel(item.periodStart)+'～'+dayLabel(item.periodEnd)
 const result=[]
 if(item.lowerEnabled&&item.amount>=item.lowerThresholdJpy){
  result.push({kind:'system',
   id:'credit-card-spending-lower-'+hash+'-'+item.periodStart+'-'+item.version,
   alertOnceKey:'lower:'+hash+':'+item.periodStart+':'+item.version,
   dueOn:day,daysBefore:0,title:item.name+' · 消费达到下限',
   message:period+'，累计消费 '+money(item.amount)+'，已达到下限 '+money(item.lowerThresholdJpy)+'。',
   priority:'normal'})
 }
 if(item.upperEnabled&&item.amount>=item.upperThresholdJpy){
  result.push({kind:'system',
   id:'credit-card-spending-upper-'+hash+'-'+item.periodStart+'-'+item.version,
   alertOnceKey:'upper:'+hash+':'+item.periodStart+':'+item.version,
   dueOn:day,daysBefore:0,title:item.name+' · 消费达到上限',
   message:period+'，累计消费 '+money(item.amount)+'，已达到上限 '+money(item.upperThresholdJpy)+'，请留意后续支出。',
   priority:'important'})
 }
 return result
}
export async function loadCreditCardSpendingAlertEvents(env,member,day){
 if(!env.KAKEBO_LEDGER_SERVICE||!env.DB)return []
 if(!validDate(day)||!member?.user_id||!member?.household_id)return []
 const url=new URL('https://kakeibo.internal/api/internal/credit-card-spending-alerts')
 url.searchParams.set('householdId',member.household_id)
 url.searchParams.set('ownerUserId',member.user_id)
 url.searchParams.set('day',day)
 const response=await env.KAKEBO_LEDGER_SERVICE.fetch(url.toString(),{method:'GET'})
 if(!response.ok)throw Error('credit_card_alert_private_projection_unavailable')
 const data=await response.json()
 if(data?.ok!==true||data.householdId!==member.household_id||
  data.ownerUserId!==member.user_id||data.day!==day||
  !Array.isArray(data.items)||data.items.length>100||!data.items.every(validItem))
  throw Error('credit_card_alert_owner_scope_mismatch')
 const result=[]
 for(const item of data.items){
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(item.name))
  const hash=[...new Uint8Array(digest).slice(0,16)].map(x=>x.toString(16).padStart(2,'0')).join('')
  const events=creditCardSpendingAlertEvents(item,day,hash)
  for(const event of events){
   const seen=await env.DB.prepare(`SELECT 1 FROM credit_card_spending_alert_deliveries
    WHERE household_id=?1 AND recipient_user_id=?2 AND alert_key=?3`)
    .bind(member.household_id,member.user_id,event.alertOnceKey).first()
   if(!seen)result.push(event)
  }
 }
 return result
}
