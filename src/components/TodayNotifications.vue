<script setup lang="ts">
import {sessionFetch as fetch} from '../session-fetch.mjs'
import {computed,nextTick,ref,watch} from 'vue'
import AppIcon from './AppIcon.vue'
import ImportantReminders from './ImportantReminders.vue'
import {notificationStatus,notificationTitle,notificationMessageRemainder} from '../notification-status.mjs'

type Notice={
 id:string;kind:'task'|'routine'|'shopping'|'family'|'system';sourceId:string|null;dedupeKey:string|null;
 title:string;message:string;deliveryStatus:'sent'|'partial'|'failed'|'quiet'|'app_only';
 sentDevices:number;failedDevices:number;createdAt:string;readAt:string|null;lastCompletionKey?:string|null;
 senderUserId:string|null;recipientUserId:string;senderName:string;recipientName:string
}
const props=defineProps<{active:boolean;todayDate:string;userId:string;todayEntryKeys:string[];
 memberProfiles:Array<{memberUserId:string|null;displayName:string}>;
 focusNotificationId:string;focusNotificationVersion?:string|null;focusRequest:number}>()
const emit=defineEmits<{unreadChange:[number];openPlan:[string,string,string,boolean];focusHandled:[string]}>()
const expanded=ref(false),view=ref<'pending'|'received'|'sent'>('received')
const notices=ref<Notice[]>([]),cursor=ref<string|null>(null),unread=ref(0)
// A response belongs to one account, JST date and notification tab.
// Keep the previous page in memory during same-tab refreshes, but never
// render it under a newly selected tab while the new request is pending.
const loadedNoticeScope=ref('')
const noticeScope=computed(()=>[props.userId,props.todayDate,view.value].join('|'))
const visibleNotices=computed(()=>view.value!=='pending'&&
 loadedNoticeScope.value===noticeScope.value?notices.value:[])
const loading=ref(false),moreBusy=ref(false),error=ref(''),reading=ref<string|null>(null),bulkReading=ref(false)
const highlightedId=ref('')
const pendingReminders=ref<{refresh:()=>Promise<void>|void}|null>(null)
let generation=0
let viewEpoch=0
// A push deep-link performs its own focused load. Do not start a second
// ordinary tab request that invalidates it on the next Vue watcher tick.
let focusedReceivedLoad=false
// Capture the row touched before any live-refresh can move a different row beneath the finger.
let pressedReadId:string|null=null
function timeOf(value:string|null){
 if(!value)return ''
 const iso=value.includes('T')?value:value.replace(' ','T')+'Z'
 const n=Date.parse(iso)
 return Number.isFinite(n)?new Intl.DateTimeFormat('zh-CN',{
   timeZone:'Asia/Tokyo',hour:'2-digit',minute:'2-digit',hour12:false
 }).format(new Date(n)):''
}
function readStateLabel(item:Notice){
 if(item.readAt)return view.value==='sent'?'对方已读':'已读'
 return view.value==='sent'?'对方未读':'未读'
}
function deliveryDetail(item:Notice){
 // Own completion replaces the morning reminder in the inbox without sending
 // a second Push. The original reminder's status is not a completion delivery.
 if(item.sentDevices>0)return item.failedDevices>0?'部分推送已受理':'推送服务已受理'
 if(item.deliveryStatus==='quiet')return '安静时段 · 暂不推送'
 if(item.deliveryStatus==='failed')return '推送失败 · 已保留站内'
 return '仅应用内'
}
function deliveryTone(item:Notice){
 if(item.sentDevices>0)return item.failedDevices>0?'partial':'sent'
 return item.deliveryStatus==='failed'?'partial':'app-only'
}
// Resolve notification participants from the household's existing linked profiles.
// Keep login emails out of the UI and avoid extra D1 queries for each notice.
// The existing inbox kind CHECK stays unchanged. A goal notice is a system
// notification whose server-generated identity embeds the exact goal/period.
function wishTarget(item:Notice){
 if(item.kind!=='system'||!item.sourceId||!item.dedupeKey)return null
 const match=/^scheduled:wish:([0-9a-f-]{36}):[0-9]{4}-[0-9]{2}-[0-9]{2}:(?:0|1|3|7)$/.exec(item.dedupeKey)
 return match&&match[1]===item.sourceId?{id:match[1]}:null
}
function savingsTarget(item:Notice){
 if(item.kind!=='system'||!item.sourceId||!item.dedupeKey)return null
 const match=/^scheduled:goal:([0-9a-f-]{36}):(once|[0-9]{4}(?:-[0-9]{2})?):(due|advance|pending|result):[0-9]{4}-[0-9]{2}-[0-9]{2}:[0-9]+$/.exec(item.dedupeKey)
 if(!match||match[1]!==item.sourceId)return null
 return {id:match[1],periodKey:match[2]}
}
function memberDisplayName(userId:string|null){
 if(!userId)return '系统提醒'
 const profile=props.memberProfiles.find(p=>p.memberUserId===userId)
 return profile?.displayName?.trim()||'未设置姓名'
}
async function load(reset=true,focusId=''):Promise<boolean>{
 if(!props.active||(!reset&&loadedNoticeScope.value!==noticeScope.value))return false
 const request=++generation,day=props.todayDate,account=props.userId
 const requestedView=view.value,requestedScope=noticeScope.value
 if(reset){loading.value=true;error.value='';cursor.value=null}
 else moreBusy.value=true
 try{
  const params=new URLSearchParams({view:requestedView==='pending'?'received':requestedView})
  if(!reset&&cursor.value)params.set('before',cursor.value)
  if(reset&&focusId&&requestedView==='received')params.set('focus',focusId)
  const response=await fetch('/api/notifications/today?'+params,{
    credentials:'same-origin',cache:'no-store'
  })
  if(!response.ok)throw Error('通知读取失败')
  const data=await response.json()
  if(request!==generation||day!==props.todayDate||account!==props.userId||
     requestedView!==view.value||!props.active)return false
  if(requestedView!=='pending'){
   const items:Notice[]=data.items||[]
   if(reset){
    const focused=data.focusItem as Notice|null
    notices.value=focused&&!items.some(item=>item.id===focused.id)?[focused,...items]:items
    highlightedId.value=focusId
   }else{
    const existing=new Set(notices.value.map(item=>item.id))
    notices.value=[...notices.value,...items.filter(item=>!existing.has(item.id))]
   }
   cursor.value=data.nextCursor||null
   loadedNoticeScope.value=requestedScope
  }
  unread.value=Math.max(0,Number(data.unreadCount)||0)
  emit('unreadChange',unread.value)
  // Push arriving while the pending tab is open should immediately remove delivered items.
  if(requestedView==='pending')await pendingReminders.value?.refresh()
  return true
 }catch(e){
  if(request===generation)error.value=(e as Error).message
  return false
 }finally{
  if(request===generation){loading.value=false;moreBusy.value=false}
 }
}
async function changeReadState(item:Notice,markAsRead:boolean){
 if(item.recipientUserId!==props.userId||reading.value||bulkReading.value||
   (markAsRead?!!item.readAt:!item.readAt))return
 // Capture identity and revision BEFORE awaiting a network request. Do not
 // mutate an old Vue row reference after a background refresh replaces it.
 const id=item.id,revision=item.lastCompletionKey??null
 const account=props.userId,scope=noticeScope.value,epoch=viewEpoch
 reading.value=id
 error.value=''
 try{
  const endpoint=markAsRead?'read':'unread'
  const r=await fetch('/api/notifications/'+encodeURIComponent(id)+'/'+endpoint,{
   method:'POST',credentials:'same-origin',cache:'no-store',
   headers:{'content-type':'application/json'},
   body:JSON.stringify({expectedCompletionKey:revision})
  })
  if(account!==props.userId||scope!==noticeScope.value||epoch!==viewEpoch)return
  if(r.status===409){
   await load(true)
   error.value='这条通知刚刚更新，请确认最新内容后再标记'
   return
  }
  if(!r.ok)throw Error(markAsRead?'标记已读失败':'标记未读失败')
  const data=await r.json()
  if(data.notificationId!==id||data.read!==markAsRead)
   throw Error('通知身份校验失败，请刷新重试')
  if(account!==props.userId||scope!==noticeScope.value||epoch!==viewEpoch)return
  // Invalidate any stale list fetch begun before this write was acknowledged.
  generation++
  loading.value=false
  moreBusy.value=false
  const updatedAt=markAsRead?new Date().toISOString():null
  const visible=notices.value.find(row=>row.id===id)
  if(visible&&visible.lastCompletionKey===revision)
   notices.value=notices.value.map(row=>row.id===id?{...row,readAt:updatedAt}:row)
  else void load(true)
  unread.value=Math.max(0,Number(data.unreadCount)||0)
  // One source of truth for Today's red dot and the Home Screen PWA badge.
  emit('unreadChange',unread.value)
 }catch(e){if(account===props.userId&&scope===noticeScope.value&&epoch===viewEpoch)error.value=(e as Error).message}
 finally{if(reading.value===id)reading.value=null}
}
async function markAllRead(){
 if(!props.active||view.value!=='received'||unread.value===0||
   bulkReading.value||reading.value)return
 const account=props.userId,day=props.todayDate,epoch=viewEpoch
 bulkReading.value=true
 error.value=''
 try{
  const response=await fetch('/api/notifications/today/read-all',{
   method:'POST',credentials:'same-origin',cache:'no-store'
  })
  if(!response.ok)throw Error('一键已读失败，请重试')
  const data=await response.json()
  if(data.ok!==true||!Number.isInteger(data.unreadCount)||data.unreadCount<0)
   throw Error('未读数量同步失败，请刷新重试')
  if(account!==props.userId||day!==props.todayDate||view.value!=='received'||epoch!==viewEpoch)return
  // Ignore any list response initiated before the write completed.
  generation++
  loading.value=false
  moreBusy.value=false
  const now=new Date().toISOString()
  notices.value=notices.value.map(row=>
   row.recipientUserId===account&&!row.readAt?{...row,readAt:now}:row)
  unread.value=data.unreadCount
  emit('unreadChange',unread.value)
  if(unread.value>0)void load(true)
 }catch(e){
  if(account===props.userId&&day===props.todayDate&&epoch===viewEpoch)
   error.value=(e as Error).message
 }finally{bulkReading.value=false}
}
async function readClicked(item:Notice,markAsRead:boolean){
 const touchedId=pressedReadId
 pressedReadId=null
 // If a live refresh rearranged items between touch-down and click, don't
 // accidentally treat the newly positioned row as the user's selection.
 if(touchedId&&touchedId!==item.id){void load(true);return}
 await changeReadState(item,markAsRead)
}
async function markRead(item:Notice){await readClicked(item,true)}
async function markUnread(item:Notice){await readClicked(item,false)}
const isPrepaidAlert=(item:Notice)=>item.kind==='system'&&
  (item.dedupeKey?.startsWith('scheduled:system:prepaid-low-balance-')||
  item.dedupeKey?.startsWith('scheduled:system:prepaid-high-balance-'))
const isKakeiboBill=(item:Notice)=>item.kind==='system'&&
  !!item.dedupeKey?.startsWith('scheduled:system:kakeibo:')
const isCreditCardSpendingAlert=(item:Notice)=>item.kind==='system'&&
  !!item.dedupeKey?.startsWith('scheduled:system:credit-card-spending-')
function ledgerNoticeLabel(item:Notice){
 if(isPrepaidAlert(item))return '记账本预警'
 if(isKakeiboBill(item))return '记账本'
 if(isCreditCardSpendingAlert(item))return '信用卡消费预警'
 return ''
}
// Keep notification content intact in D1 / Push; shorten only the wallet
// description in the Today UI. Unexpected message formats pass through.
function noticeSummary(item:Notice){
 if(!isPrepaidAlert(item))return item.message
 const m=/^当前余额\s*(¥[\d,]+)，(下限|上限)\s*(¥[\d,]+)\s*(以下|以上)。请检查(?:是否需要充值|余额)。$/.exec(item.message)
 if(!m)return item.message
 return '余额 '+m[1]+'，'+(m[2]==='下限'?'达到或低于下限 ':'达到上限 ')+m[3]
}
async function open(item:Notice){
 // Open immediately while the user gesture is active (iOS may block popups
 // opened only after the asynchronous mark-read request).
 if(isPrepaidAlert(item)||isKakeiboBill(item)){
  window.open('https://kakeibo-f17.pages.dev/','_blank','noopener,noreferrer')
  if(view.value==='received')await markRead(item)
  return
 }
 if(isCreditCardSpendingAlert(item)){
  window.open('https://kakeibo-f17.pages.dev/','_blank','noopener,noreferrer')
  if(view.value==='received')await markRead(item)
  return
 }
 if(view.value==='received')await markRead(item)
 if(item.sourceId&&['task','routine','shopping'].includes(item.kind)){
   const done=item.message.startsWith('已完成 · ')
   const period=done&&item.kind==='routine'
     ?item.message.match(/ · (\d{4}-\d{2}-\d{2})$/)?.[1]||'':''
   emit('openPlan',item.kind,item.sourceId,period,done)
 }else{
   const goal=savingsTarget(item)
   if(goal)emit('openPlan','goal',goal.id,goal.periodKey,false)
   else {
     const wish=wishTarget(item)
     if(wish)emit('openPlan','wish',wish.id,'',false)
   }
 }
}
async function showIncomingNotification(id:string){
 if(!props.active||!/^[a-f0-9-]{36}$/i.test(id))return
 focusedReceivedLoad=true
 expanded.value=true
 view.value='received'
 // Load the actual scoped row first; never auto-read an unseen replacement
 // simply because a historical Push still points to the same inbox ID.
 const version=props.focusNotificationVersion
 let loaded=false
 try{loaded=await load(true,id)}
 finally{focusedReceivedLoad=false}
 const focused=loaded?notices.value.find(item=>item.id===id):null
 const versionMatches=(version==null||version==='scheduled')
   ?!focused?.lastCompletionKey:version===focused?.lastCompletionKey
 if(focused&&versionMatches)await changeReadState(focused,true)
 else if(focused&&!versionMatches)
   error.value='这条通知已有新内容，旧推送不会将新消息标记已读'
 emit('focusHandled',id)
 await nextTick()
 document.getElementById('today-notification-'+id)?.scrollIntoView({block:'center',behavior:'smooth'})
}
watch(()=>[props.todayDate,props.userId,props.active],()=>{void load(true)},{immediate:true})
watch(()=>[props.focusRequest,props.active],()=>{
 if(props.active&&props.focusRequest>0&&props.focusNotificationId)
  void showIncomingNotification(props.focusNotificationId)
},{immediate:true})
watch(view,()=>{
 viewEpoch++
 if(focusedReceivedLoad&&view.value==='received')return
 // Switching to pending does not fetch an inbox page; explicitly invalidate
 // any in-flight received/sent response so it cannot repaint stale rows.
 generation++
 loading.value=false;moreBusy.value=false
 highlightedId.value='';pressedReadId=null
 if(view.value!=='pending')void load(true)
})
defineExpose({refresh:()=>load(true)})
</script>

<template>
 <section class="panel today-notifications" aria-label="今日通知">
  <div class="notice-heading">
   <button type="button" class="notice-expand" :aria-expanded="expanded" @click="expanded=!expanded">
    <span v-if="unread>0" class="notice-red-dot" aria-hidden="true"></span>
    <AppIcon name="bell" :size="19"/>
    <b>今日通知</b>
    <span v-if="unread>0" class="notice-unread-count">{{ unread }} 条未读</span>
   </button>
   <button type="button" class="notice-text-button" @click="expanded=!expanded">{{ expanded?'收起':'查看' }}</button>
  </div>
  <p v-if="todayDate.endsWith('-12-31')" class="annual-points-warning" role="alert">
    <strong>请在今日内用完所有积分</strong>
    <small>明日 00:00（日本时间）所有积分、贡献分与成长经验将清零。</small>
  </p>
  <div v-if="expanded" class="notice-content">
   <div class="notice-tabs" role="group" aria-label="通知分类">
    <button type="button" :aria-pressed="view==='pending'" :class="{active:view==='pending'}"
      @click="view='pending'">待提醒</button>
    <button type="button" :aria-pressed="view==='received'" :class="{active:view==='received'}"
      @click="view='received'">我收到的</button>
    <button type="button" :aria-pressed="view==='sent'" :class="{active:view==='sent'}"
      @click="view='sent'">我发送的</button>
    <button v-if="view==='received'&&unread>0" type="button" class="notice-read-all"
      aria-label="将今天收到的所有未读通知标记为已读"
      :disabled="loading||bulkReading||!!reading"
      @click="markAllRead">{{ bulkReading?'处理中…':'一键已读' }}</button>
   </div>
   <div v-if="view==='pending'" class="notice-reminder-list">
    <ImportantReminders :today-date="todayDate" :today-entry-keys="todayEntryKeys"
      compact mode="list" ref="pendingReminders"
      @open-plan="(kind,id,periodKey,done)=>emit('openPlan',kind,id,periodKey,done)" />
   </div>
   <template v-else>
   <p v-if="loading||(!error&&loadedNoticeScope!==noticeScope)" class="notice-muted" role="status">正在读取…</p>
   <p v-else-if="error" class="notice-error" role="alert">{{ error }} <button type="button" @click="load(true)">重试</button></p>
   <p v-else-if="!visibleNotices.length" class="notice-empty">今天暂无通知</p>
   <div v-for="item in visibleNotices" :id="'today-notification-'+item.id" :key="item.id"
     :class="['notice-item',{'notice-focused':highlightedId===item.id,
        'notice-item--annual':item.dedupeKey?.startsWith('scheduled:system:annual-points-expiry:'),
        'notice-item--ledger':!!ledgerNoticeLabel(item),
        'notice-item--ledger-alert':isPrepaidAlert(item)}]">
    <div class="notice-item-top">
     <div class="notice-item-heading">
      <b>{{ notificationTitle(item) }}</b>
      <span v-if="ledgerNoticeLabel(item)" class="notice-ledger-badge">{{ ledgerNoticeLabel(item) }}</span>
      <span v-if="notificationStatus(item)"
        :class="['notice-task-status','notice-task-status-'+notificationStatus(item)?.tone]">
       {{ notificationStatus(item)?.label }}
      </span>
     </div>
     <span class="notice-state">
      <span :class="['notice-state-label',{'notice-state-read':view==='sent'&&!!item.readAt,'notice-state-unread':!item.readAt}]">{{ readStateLabel(item) }}</span>
      <span v-if="item.readAt" class="notice-state-time">{{ timeOf(item.readAt) }}</span>
     </span>
    </div>
    <p v-if="item.message">
     <template v-if="notificationStatus(item)">
      <strong :class="['notice-message-status','notice-message-status-'+notificationStatus(item)?.tone]">{{ notificationStatus(item)?.label }}</strong>{{ notificationMessageRemainder(item) }}
     </template>
     <template v-else>{{ noticeSummary(item) }}</template>
    </p>
    <div class="notice-bottom">
     <small>{{ view==='sent'?'发送给：'+memberDisplayName(item.recipientUserId):'来自：'+memberDisplayName(item.senderUserId) }} · {{ timeOf(item.createdAt) }}<template v-if="view==='sent'"> · <span :class="['notice-delivery','notice-delivery-'+deliveryTone(item)]">{{ deliveryDetail(item) }}</span></template></small>
     <div class="notice-item-actions">
      <button v-if="view==='received'&&!item.readAt"
        type="button" :disabled="!!reading||bulkReading" @pointerdown="pressedReadId=item.id" @click="markRead(item)">标记已读</button>
      <button v-if="view==='received'&&item.readAt"
        type="button" :disabled="!!reading||bulkReading" @pointerdown="pressedReadId=item.id" @click="markUnread(item)">标记未读</button>
      <button v-if="isPrepaidAlert(item)||isKakeiboBill(item)||(item.sourceId&&(['task','routine','shopping'].includes(item.kind)||savingsTarget(item)||wishTarget(item)))"
        type="button" @click="open(item)">{{ (isPrepaidAlert(item)||isKakeiboBill(item))?'打开记账本':savingsTarget(item)?'查看储值':wishTarget(item)?'查看心愿':'查看计划' }}</button>
     </div>
    </div>
   </div>
   <button v-if="cursor&&!loading" type="button" class="notice-more"
    :disabled="moreBusy" @click="load(false)">{{ moreBusy?'读取中…':'加载更多' }}</button>
   </template>
  </div>
 </section>
</template>
<style scoped>
.today-notifications{margin:12px 0;padding:15px 18px;min-width:0}
.annual-points-warning{display:flex;flex-direction:column;gap:2px;border-left:3px solid #d12d39;
  background:#fff3f3;border-radius:6px;padding:9px 12px;margin:11px 0 0;color:#b42332;line-height:1.5}
.annual-points-warning strong{font-size:14px;color:#b42332}
.annual-points-warning small{font-size:11px;color:#b42332}
.notice-item--annual .notice-item-heading b,.notice-item--annual p{color:#b42332;font-weight:700}
.notice-heading{display:flex;align-items:center;justify-content:space-between;gap:10px}
.notice-expand{display:flex;align-items:center;gap:9px;min-width:0;padding:0;border:0;background:transparent;color:#304a3c;font-size:15px}
.notice-expand b{white-space:nowrap}
.notice-text-button,.notice-item-actions button,.notice-more{padding:5px 8px;border:0;background:transparent;color:#43866a;font-size:12px;font-weight:600}
.notice-red-dot{width:8px;height:8px;min-width:8px;border-radius:50%;background:#c83e48;flex:none}
.notice-unread-count{color:#9a6568;font-size:11px;white-space:nowrap}
.notice-muted{font-size:12px;color:#8a998f}
.notice-content{padding-top:13px}
.notice-tabs{display:flex;gap:8px;margin-bottom:4px;flex-wrap:wrap}
.notice-reminder-list{padding-top:5px}
.notice-tabs button{background:#f5f8f5;border:1px solid #dfebe2;border-radius:9px;padding:6px 12px;font-size:12px;color:#60766a}
.notice-tabs button.active{background:#e6f1e9;color:#35795e;border-color:#b7d7c3;font-weight:700}
.notice-tabs .notice-read-all{margin-left:auto;padding:6px 4px;background:transparent;border:0;color:#43866a;font-size:12px;font-weight:700;white-space:nowrap}
.notice-tabs .notice-read-all:disabled{opacity:.5;cursor:default}
.notice-item{padding:12px 0;border-top:1px solid #edf1ec;scroll-margin-top:24px}
.notice-item.notice-focused{background:#f2f8f2;border-radius:9px;padding:12px 9px}
.notice-item.notice-item--ledger{margin:6px 0;padding:11px 12px;border:1px solid #dfe8e2;
  border-left:3px solid #8cae9a;border-radius:10px;background:#fff}
.notice-item.notice-item--ledger-alert{border-color:#dfe8e2;border-left-color:#c4524a;background:#fff}
.notice-item--ledger .notice-item-heading{flex-wrap:nowrap}
.notice-item--ledger .notice-item-heading b{font-size:14px;font-weight:750;color:#30483c;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:0 1 auto;min-width:0}
.notice-item--ledger-alert .notice-item-heading b{color:#a5413a}
.notice-item--ledger p{font-size:12px;line-height:1.5;font-weight:550;color:#56695d}
.notice-item--ledger-alert p{color:#56695d}
.notice-ledger-badge{display:inline-flex;align-items:center;flex:none;white-space:nowrap;
  border-radius:5px;padding:2px 6px;background:#f4e2c2;color:#835013;
  font-size:11px;font-weight:700;line-height:1.35}
.notice-item--ledger-alert .notice-ledger-badge{background:#f8dedb;color:#a5413a}
.notice-item-top{display:flex;justify-content:space-between;align-items:flex-start;gap:10px}
.notice-item-heading{display:flex;align-items:center;gap:6px;min-width:0;flex:1;flex-wrap:wrap}
.notice-item-heading b{font-size:13px;overflow-wrap:anywhere}
.notice-task-status{display:inline-flex;align-items:center;flex:none;border-radius:6px;padding:2px 6px;font-size:11px;font-weight:700;line-height:1.3}
.notice-task-status-completed{color:var(--hf-success-text);background:var(--hf-success-bg)}
.notice-task-status-deferred{color:var(--hf-info-text);background:var(--hf-info-bg)}
.notice-task-status-pending{color:var(--hf-warning-text);background:var(--hf-warning-bg)}
.notice-task-status-skipped{color:var(--hf-muted-text);background:var(--hf-muted-bg)}
.notice-message-status{font-weight:700}
.notice-message-status-completed{color:var(--hf-success-text)}
.notice-message-status-deferred{color:var(--hf-info-text)}
.notice-message-status-pending{color:var(--hf-warning-text)}
.notice-message-status-skipped{color:var(--hf-muted-text)}
.notice-state{display:inline-flex;align-items:center;gap:4px;white-space:nowrap;color:#7a8e80;font-size:11px}
.notice-state-label{display:inline-block;border-radius:5px;padding:2px 5px}
.notice-state-read{color:var(--hf-success-text);background:var(--hf-success-bg);font-weight:700}
.notice-state-unread{color:var(--hf-danger-text);background:var(--hf-danger-bg);font-weight:700}
.notice-state-time{color:#7a8e80;font-weight:400}
.notice-item p{font-size:12px;color:#56695d;line-height:1.6;margin:6px 0}
.notice-bottom{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap}
.notice-bottom small{font-size:11px;color:#89988d;line-height:1.7}
.notice-delivery{display:inline-block;border-radius:5px;padding:1px 5px;font-weight:700;white-space:nowrap}
.notice-delivery-sent{color:var(--hf-info-text);background:var(--hf-info-bg)}
.notice-delivery-partial{color:var(--hf-warning-text);background:var(--hf-warning-bg)}
.notice-delivery-app-only{color:var(--hf-muted-text);background:var(--hf-muted-bg)}
.notice-item-actions{display:flex;gap:3px}
.notice-empty{text-align:center;color:#91a097;font-size:12px;padding:20px 0 8px}
.notice-error{font-size:12px;color:#a24e38}
.notice-more{display:block;margin:8px auto}
</style>