<script setup lang="ts">
import {sessionFetch as fetch} from '../session-fetch.mjs'
import DateField from './DateField.vue'
import MoneyInput from './MoneyInput.vue'
import {savingsPeriodDisplay} from '../savings-period-display.mjs'
import {computed,onMounted,ref,watch} from 'vue'
import AppIcon from './AppIcon.vue'
import StatusBadge from './StatusBadge.vue'
import PageToast from './PageToast.vue'
import ConfirmActionSheet from './ConfirmActionSheet.vue'
import {useConfirmAction} from '../use-confirm-action'
import {usePageToast} from '../page-toast'
type Item=Record<string,any>
const props=defineProps<{trips:Item[];goals:Item[];owner:boolean;canAdjust?:boolean;embeddedKind?:'trip'|'goal';embeddedId?:string;initialPeriodKey?:string;fixedPeriodKey?:string;initialCompletedPeriods?:string[]}>()
const emit=defineEmits<{completed:[completed:boolean,periodKey:string]}>()
const available=ref(false),checked=ref(false),kind=ref<'trip'|'goal'>(props.embeddedKind||'trip'),target=ref(props.embeddedId||'')
const start=ref(''),end=ref(''),entries=ref<Item[]>([]),links=ref<Item[]>([])
const nextCursor=ref<string|null>(null),busy=ref(false),error=ref('')
let linksRequest=0,candidatesRequest=0
const linkedPageSize=5
const linkedVisibleCount=ref(linkedPageSize)
const visibleLinks=computed(()=>links.value.slice(0,linkedVisibleCount.value))
const {toast,notify,clear:clearToast}=usePageToast()
const {request:confirmRequest,confirmAction,accept:acceptConfirm,cancel:cancelConfirm}=useConfirmAction()
const options=computed(()=>kind.value==='trip'?props.trips:props.goals)
const selected=computed(()=>options.value.find(x=>x.id===target.value))
const canModify=computed(()=>kind.value==='goal'?
  (props.canAdjust===true||props.owner&&!props.embeddedId):props.owner||props.canAdjust===true)
const sanitizedTripTotal=ref(0),sanitizedTripCount=ref(0)
const total=computed(()=>!props.owner&&kind.value==='trip'
  ?sanitizedTripTotal.value:links.value.reduce((n,item)=>n+Number(item.entry?.amount||0),0))
const linkedTripCount=computed(()=>!props.owner&&kind.value==='trip'
  ?sanitizedTripCount.value:links.value.filter(x=>x.entry).length)
const adjustment=ref(0),opening=ref(0),rewardCreditYen=ref(0),net=ref(0),netLoaded=ref(false),netBusy=ref(false)
const periodKey=ref(''),periodFuture=ref(false),personalEstimate=ref(!props.owner)
const completedPeriods=ref<string[]>(props.initialCompletedPeriods||[])
const currentMarkKey=computed(()=>recurringGoal.value?String(periodKey.value):'once')
const alreadyCompleted=computed(()=>completedPeriods.value.includes(currentMarkKey.value))
const confirmBusy=ref(false)
const goalMode=computed(()=>selected.value?.goal_mode||'once')
const recurringGoal=computed(()=>kind.value==='goal'&&goalMode.value!=='once')
const lockedPeriod=computed(()=>recurringGoal.value&&!!props.fixedPeriodKey)
const goalStartOn=computed(()=>String(selected.value?.start_on||''))
const periodDisplay=computed(()=>recurringGoal.value?
  savingsPeriodDisplay(selected.value,String(periodKey.value),dateYmd()):null)
const modeLabel=computed(()=>goalMode.value==='monthly'?'每月':goalMode.value==='yearly'?'每年':'累计')
function defaultPeriodKey(){
 const today=dateYmd(),start=goalStartOn.value
 const mode=goalMode.value
 const nowKey=mode==='yearly'?today.slice(0,4):today.slice(0,7)
 const startKey=mode==='yearly'?start.slice(0,4):start.slice(0,7)
 return startKey&&startKey>nowKey?startKey:nowKey
}
const tripLinksReady=ref(false),tripSettingsReady=ref(false),savedTripAdjustment=ref(0)
const tripActualReady=computed(()=>tripLinksReady.value&&tripSettingsReady.value)
const actualWithAdjustment=computed(()=>total.value+savedTripAdjustment.value)
const tripActualRemaining=computed(()=>selected.value?.currency==='JPY'&&tripActualReady.value?Number(selected.value.budgetAmount||0)-actualWithAdjustment.value:null)
const goalTotal=computed(()=>(recurringGoal.value?0:opening.value)+net.value+Number(adjustment.value||0)+
  (recurringGoal.value?0:rewardCreditYen.value))
const goalProgress=computed(()=>Math.max(0,Math.min(100,goalTotal.value/Number(selected.value?.target_amount||1)*100)))
const goalPeriodDue=computed(()=>{
  const g=selected.value,today=dateYmd()
  if(!g||kind.value!=='goal')return false
  if(!recurringGoal.value)return !g.start_on||g.start_on<=today
  const key=String(periodKey.value)
  if(!(goalMode.value==='monthly'?/^\d{4}-(0[1-9]|1[0-2])$/.test(key):/^\d{4}$/.test(key)))return false
  const end=goalMode.value==='monthly'
    ?new Date(Date.UTC(Number(key.slice(0,4)),Number(key.slice(5,7)),0)).toISOString().slice(0,10)
    :key+'-12-31'
  const last=g.target_on&&g.target_on<end?g.target_on:end
  return !!last&&last<today&&(!g.start_on||g.start_on<=last)
})
const signed=(amount:number)=>(amount<0?'−':amount>0?'+':'')+'¥'+Math.abs(Number(amount||0)).toLocaleString('ja-JP')

const fmt=(amount:number)=>'¥'+Number(amount||0).toLocaleString('ja-JP')
const dateYmd=()=>new Date(Date.now()+9*3600000).toISOString().slice(0,10)
function defaultDates(){
  const date=new Date(Date.now()-29*86400000+9*3600000)
  start.value=date.toISOString().slice(0,10)
  end.value=dateYmd()
}
const ledgerErrors:Record<string,string>={
  goal_not_funded:'家計簿收支差额估算尚未达到储值目标，本期继续保留未完成。',
  ledger_verification_unavailable:'家計簿联动不可用，无法核验达标，完成状态没有改变。',
  goal_creator_required:'关联储值计划需要由创建者本人完成核验。',
  invalid_goal_period:'期间还未到期或日期不正确，请检查储值计划日期。',
  ledger_auth_failed:'家計簿联动密钥验证失败：两边密钥必须完全相同，仅使用英文字母、数字、_ 或 -。',
  ledger_source_token_missing:'家計簿生产环境未读取到联动密钥，请检查 Pages Secret 并重新部署。',
  ledger_source_db_unavailable:'家計簿接口读取数据库失败，请检查生产 D1 绑定与日志。',
  ledger_source_unavailable:'家計簿接口暂时不可用（503），请检查 Pages 部署与运行日志。',
  ledger_endpoint_missing:'找不到家計簿联动接口（404），请确认生产部署包含对应 API。',
  ledger_access_blocked:'家計簿联动接口拒绝访问（403），请检查安全或访问规则。',
  ledger_network_error:'HomeFlow 无法连接家計簿接口，请检查网络或 Cloudflare 请求日志。',
  ledger_timeout:'家計簿接口响应超时，请稍后重试。',
  ledger_invalid_response:'家計簿接口返回的数据格式不正确。',
  ledger_upstream_unavailable:'家計簿接口返回错误，请检查 Cloudflare 运行日志。',
  ledger_connection_unavailable:'家計簿联动失败，当前无法定位具体原因。'
}
async function api(path:string,method='GET',payload?:unknown):Promise<any>{
  const r=await fetch('/api'+path,{method,credentials:'same-origin',cache:'no-store',
    ...(payload===undefined?{}:{headers:{'content-type':'application/json'},body:JSON.stringify(payload)})})
  const data=await r.json()
  if(!r.ok)throw Error(ledgerErrors[data.error]||data.error||'操作失败')
  return data
}
async function refreshCompletionMarks(){
  if(kind.value!=='goal'||!target.value)return
  try{
    const result=await api('/goals/'+encodeURIComponent(target.value))
    if(Array.isArray(result.completedPeriods))
      completedPeriods.value=result.completedPeriods.filter((x:unknown)=>typeof x==='string')
  }catch(e){error.value=(e as Error).message}
}
async function confirmGoalCompleted(){
  if(kind.value!=='goal'||!selected.value||confirmBusy.value||!goalPeriodDue.value)return
  const key=currentMarkKey.value,wasCompleted=alreadyCompleted.value
  if(!wasCompleted&&!await confirmAction({
    title:'确认储值估算达标',confirmLabel:'按估算确认完成',
    message:personalEstimate.value?
      '只根据本人录入的期初金额、调整额及适用奖励估算进度，不读取家庭收支，也不代表银行实际存款。\n请核实金额后再确认完成。':
      'HomeFlow 仅根据家計簿家庭收支净额、期初金额、手动调整及虚拟奖励估算储值进度，并未核验银行实际存款。\n请先核对实际储值金额，确认后将依据该估算更新完成状态及相关积分。'
  }))return
  confirmBusy.value=true;error.value=''
  try{
    // The server recomputes the Kakebo cash-flow estimate plus saved settings,
    // regardless of any client-rendered progress bar.
    await api('/plans/complete','POST',{
      kind:'goal',id:target.value,periodKey:key,completed:!wasCompleted
    })
    if(wasCompleted)completedPeriods.value=completedPeriods.value.filter(x=>x!==key)
    else completedPeriods.value=[...completedPeriods.value,key]
    notify(wasCompleted?'已撤销本期达标确认':personalEstimate.value?'已按本人记录估算确认完成':'已按家庭收支估算确认完成')
    emit('completed',!wasCompleted,key)
  }catch(e){error.value=(e as Error).message}
  finally{confirmBusy.value=false}
}
async function settleRecurringGoal(){
 if(!recurringGoal.value||!selected.value||!goalPeriodDue.value||confirmBusy.value)return
 if(!await confirmAction({
   title:'按收支估算结算',confirmLabel:'确认按估算结算',
   message:personalEstimate.value?
     '本期仅依据本人记录的调整额估算，不读取家庭账本、不代表银行实际存款。\n请先核实金额，确认后将更新结算记录。':
     '结算依据是家計簿家庭收支净额加手动调整，并非银行实际存款记录。\n系统自动结算同样采用这一估算口径；确认前请核对本期实际储值，结算可能改变家庭积分。'
 }))return
 confirmBusy.value=true;error.value=''
 try{
   const data=await api('/goals/'+encodeURIComponent(target.value)+'/periods/settle','POST',
     {periodKey:String(periodKey.value)})
   const key=String(periodKey.value)
   if(data.status==='met'){
     if(!completedPeriods.value.includes(key))completedPeriods.value=[...completedPeriods.value,key]
   }else completedPeriods.value=completedPeriods.value.filter(x=>x!==key)
   notify(data.status==='met'?(personalEstimate.value?'本期已结算 · 本人记录估算达标':'本期已结算 · 收支估算达标'):
     '本期已结算 · 不足 '+fmt(Math.max(0,Number(data.differenceAmount||0)))+'，记录已保存')
   emit('completed',data.status==='met',key)
 }catch(e){error.value=(e as Error).message}
 finally{confirmBusy.value=false}
}
async function detect(){
  if(!props.owner&&!['goal','trip'].includes(props.embeddedKind||''))return
  try{
    const status=await api('/finance/status')
    available.value=!!status.connected;checked.value=true
    if(available.value&&target.value)await Promise.all([refreshSettings(),refreshLinks()])
  }catch(e){error.value=(e as Error).message;checked.value=true}
}
async function loadGoalNet(){
  if(kind.value!=='goal'||!target.value||
    (recurringGoal.value?!periodKey.value:(!start.value||!end.value)))return
  const requestedId=target.value,requestedKey=periodKey.value
  const requestedStart=start.value,requestedEnd=end.value
  netBusy.value=true;netLoaded.value=false;periodFuture.value=false
  try{
    const params=new URLSearchParams({targetId:requestedId})
    if(recurringGoal.value)params.set('periodKey',requestedKey)
    else{params.set('start',requestedStart);params.set('end',requestedEnd)}
    const data=await api('/finance/goal/net?'+params.toString())
    if(kind.value!=='goal'||target.value!==requestedId||
      (recurringGoal.value?periodKey.value!==requestedKey:
       start.value!==requestedStart||end.value!==requestedEnd))return
    net.value=Number(data.net||0)
    personalEstimate.value=data.calculationBasis==='personal_manual_estimate'
    if(recurringGoal.value){start.value=String(data.start||'');end.value=String(data.end||'')}
    periodFuture.value=!!data.notStarted;netLoaded.value=true
  }catch(e){error.value=(e as Error).message}
  finally{netBusy.value=false}
}
async function refreshSettings(){
  tripSettingsReady.value=false;savedTripAdjustment.value=0
  adjustment.value=0;opening.value=0;rewardCreditYen.value=0;net.value=0;netLoaded.value=false;periodFuture.value=false
  if(!available.value||!target.value)return
  const requestedId=target.value,requestedKind=kind.value,requestedKey=periodKey.value
  try{
    const params=new URLSearchParams({type:requestedKind,targetId:requestedId})
    if(recurringGoal.value)params.set('periodKey',requestedKey)
    const data=await api('/finance/settings?'+params.toString())
    if(requestedId!==target.value||requestedKind!==kind.value||
      (recurringGoal.value&&requestedKey!==periodKey.value))return
    adjustment.value=Number(data.adjustmentAmount||0)
    if(requestedKind==='trip'){savedTripAdjustment.value=adjustment.value;tripSettingsReady.value=true}
    opening.value=recurringGoal.value?0:Number(data.openingAmount||0)
    rewardCreditYen.value=recurringGoal.value?0:Number(data.rewardCreditYen||0)
    if(requestedKind==='goal'){
      if(data.periodStart&&data.periodEnd){start.value=data.periodStart;end.value=data.periodEnd}
      await loadGoalNet()
    }
  }catch(e){error.value=(e as Error).message}
}
async function saveSettings(){
  if(!target.value)return
  const amount=Number(adjustment.value)
  if(!Number.isSafeInteger(amount)||Math.abs(amount)>100000000000){
    error.value='调整额请输入有效的整数日元';return
  }
  busy.value=true;error.value='';clearToast()
  try{
    const payload:Record<string,unknown>={type:kind.value,targetId:target.value,adjustmentAmount:amount}
    if(recurringGoal.value)payload.periodKey=periodKey.value
    else{
      payload.periodStart=kind.value==='goal'?start.value:null
      payload.periodEnd=kind.value==='goal'?end.value:null
    }
    await api('/finance/settings','PUT',payload)
    if(kind.value==='trip'){savedTripAdjustment.value=amount;tripSettingsReady.value=true}
    notify(recurringGoal.value?'本期调整额已保存，如已结算请重新核验':'调整额和设置已保存，不会修改家計簿')
    if(kind.value==='goal')await loadGoalNet()
  }catch(e){error.value=(e as Error).message}
  finally{busy.value=false}
}
async function refreshLinks(){
  const request=++linksRequest,requestedId=target.value,requestedKind=kind.value
  links.value=[];sanitizedTripTotal.value=0;sanitizedTripCount.value=0;tripLinksReady.value=false
  if(!available.value||!target.value||kind.value!=='trip')return
  try{
    const data=await api('/finance/links?type='+encodeURIComponent(requestedKind)+'&targetId='+encodeURIComponent(requestedId))
    if(request!==linksRequest||requestedId!==target.value||requestedKind!==kind.value)return
    links.value=data.items||[];tripLinksReady.value=true
    if(data.summaryOnly){sanitizedTripTotal.value=Number(data.total||0);sanitizedTripCount.value=Number(data.linkedCount||0)}
  }catch(e){
    if(request===linksRequest&&requestedId===target.value&&requestedKind===kind.value)
      error.value=(e as Error).message
  }
}
async function loadCandidates(more=false){
  if(busy.value||!available.value||!start.value||!end.value||!target.value)return
  const request=++candidatesRequest,requestedId=target.value,requestedKind=kind.value
  const requestedStart=start.value,requestedEnd=end.value
  busy.value=true;error.value='';clearToast()
  try{
    const params=new URLSearchParams({start:requestedStart,end:requestedEnd})
    if(more&&nextCursor.value)params.set('cursor',nextCursor.value)
    const data=await api('/finance/candidates?'+params.toString())
    if(request!==candidatesRequest||requestedId!==target.value||requestedKind!==kind.value||
      requestedStart!==start.value||requestedEnd!==end.value)return
    entries.value=more?[...entries.value,...(data.entries||[])]:data.entries||[]
    nextCursor.value=data.nextCursor||null
  }catch(e){
    if(request===candidatesRequest&&requestedId===target.value&&requestedKind===kind.value&&
      requestedStart===start.value&&requestedEnd===end.value)error.value=(e as Error).message
  }
  finally{busy.value=false}
}
async function linkEntry(entry:Item){
  if(!target.value)return
  busy.value=true;error.value=''
  try{
    await api('/finance/links','POST',{type:kind.value,targetId:target.value,entryId:entry.id})
    await refreshLinks();notify('已关联家計簿支出，不会重复记账')
  }catch(e){error.value=(e as Error).message}finally{busy.value=false}
}
async function unlink(item:Item){
  busy.value=true;error.value=''
  try{
    await api('/finance/links/'+encodeURIComponent(item.linkId),'DELETE')
    await refreshLinks();notify('已取消关联，原记账明细不受影响')
  }catch(e){error.value=(e as Error).message}finally{busy.value=false}
}
function resetGoalPeriod(){
  if(kind.value!=='goal')return
  if(recurringGoal.value)periodKey.value=props.fixedPeriodKey||props.initialPeriodKey||defaultPeriodKey()
  else if(goalStartOn.value){start.value=goalStartOn.value;end.value=dateYmd()}
}
watch([kind,target],()=>{
  entries.value=[];nextCursor.value=null;linkedVisibleCount.value=linkedPageSize
  const previousKey=periodKey.value
  resetGoalPeriod()
  void refreshLinks()
  if(periodKey.value===previousKey||!recurringGoal.value)void refreshSettings()
})
watch(kind,()=>{target.value=''})
watch(periodKey,()=>{
  if(lockedPeriod.value&&periodKey.value!==props.fixedPeriodKey){
    periodKey.value=props.fixedPeriodKey||''
    return
  }
  if(recurringGoal.value&&available.value)void refreshSettings()
})
watch([kind,target,start,end],()=>{
  // Date/project changes invalidate the previous candidate page and cursor,
  // including a request whose response arrives after the filters changed back.
  candidatesRequest++
  entries.value=[];nextCursor.value=null
  if(!recurringGoal.value)netLoaded.value=false
})
watch(selected,value=>{
  if(!value)return
  if(kind.value==='goal'){resetGoalPeriod();return}
  const s=value.startOn||value.start_on
  const e=value.endOn||value.end_on
  if(s&&e){
    const days=Math.round((Date.parse(e+'T00:00:00Z')-Date.parse(s+'T00:00:00Z'))/86400000)
    if(days<=90&&days>=0){start.value=s;end.value=e}
  }
})
onMounted(()=>{
  defaultDates()
  const x=selected.value
  if(kind.value==='goal')resetGoalPeriod()
  else if(x&&kind.value==='trip'){
    const s=x.startOn||x.start_on,e=x.endOn||x.end_on
    if(s&&e&&Date.parse(e)-Date.parse(s)<=90*86400000){start.value=s;end.value=e}
  }
  void detect()
  // Focused navigation already fetched completion marks by ID; avoid
  // a duplicate D1 lookup when opening from Today.
  if(kind.value==='goal'&&!props.initialPeriodKey)void refreshCompletionMarks()
})
</script>
<template>
  <section v-if="owner||embeddedKind==='goal'||embeddedKind==='trip'" class="finance-card" :class="{embedded:!!embeddedId}">
    <h2 class="finance-title"><AppIcon name="wallet" :size="20" /> {{ embeddedId?(kind==='trip'?'旅行支出':'储值收支'):'记账本收支' }}</h2>
    <div v-if="!checked" class="hint">正在检查连接状态…</div>
    <p v-else-if="!available" class="hint">
      暂时无法连接记账本，请稍后重试。
    </p>
    <template v-else>
      <div v-if="!embeddedId" class="fields">
        <label>关联对象
          <select v-model="kind"><option value="trip">旅行计划</option><option value="goal">储值计划</option></select>
        </label>
        <label>选择项目
          <select v-model="target"><option value="">请选择</option>
            <option v-for="item in options" :key="item.id" :value="item.id">{{ item.title }}</option>
          </select>
        </label>
      </div>
      <template v-if="target">
        <div v-if="kind==='trip'" class="summary trip-finance-summary">
          <div class="trip-finance-stat"><span>已关联支出 · {{ linkedTripCount }} 笔</span><strong>{{ tripLinksReady?fmt(total):'待核实' }}</strong></div>
          <div class="trip-finance-stat"><span>已保存调整</span><b>{{ tripSettingsReady?signed(savedTripAdjustment):'待核实' }}</b></div>
          <div class="trip-finance-stat trip-finance-total"><span>旅行实际开销</span><strong>{{ tripActualReady?fmt(actualWithAdjustment):'待核实' }}</strong></div>
          <div v-if="tripActualRemaining!==null" class="trip-finance-stat"><span>{{ tripActualRemaining<0?'已超预算':'实际预算剩余' }}</span><strong>{{ fmt(Math.abs(tripActualRemaining)) }}</strong></div>
        </div>
        <div v-else class="summary">
          <span>{{ modeLabel }}目标金额 {{ fmt(Number(selected?.target_amount||0)) }}</span>
          <span v-if="!recurringGoal">期初储值额 {{ fmt(opening) }}</span>
          <span v-if="!personalEstimate">{{ recurringGoal?'本期':'所选期间' }}家庭收支净额（估算） {{ netLoaded?signed(net):'尚未读取' }}</span>
          <span v-else>个人记录口径 · 不读取家庭收支</span>
          <span>本{{ recurringGoal?'期':'' }}手动调整 {{ signed(Number(adjustment)||0) }}</span>
          <span v-if="kind==='goal'&&!recurringGoal&&rewardCreditYen>0" class="reward-credit-line">
            家庭奖励抵扣额度 +¥{{ Number(rewardCreditYen).toLocaleString('ja-JP') }}
          </span>
          <strong v-if="netLoaded">储值进度估算 {{ signed(goalTotal) }}</strong>
          <small v-if="netLoaded">估算完成率 {{ goalProgress.toFixed(1) }}%</small>
          <small>已确认实际存款：未核验（未接入银行余额）。</small>
          <small v-if="periodFuture"><StatusBadge code="not_started" label="期间尚未开始" /></small>
          <small v-else-if="personalEstimate">仅根据本人期初金额、调整额及适用奖励估算，不核验银行存款；不会查询或修改家庭账本。</small>
          <small v-else>以上为家庭净收支加期初金额、手动调整及虚拟奖励的估算，不代表实际存款。手动调整也不是入金凭证；奖励不写入家計簿。自动结算与积分按此估算口径计算。</small>
        </div>
        <small v-if="kind==='trip'&&!owner" class="hint">共享旅行只显示已关联消费的合计，原始账单仍仅管理员可查看。</small>
        <label v-if="canModify" class="adjustment-label">调整额（日元，可为负数）
          <MoneyInput v-model="adjustment" :min="-100000000000" :max="100000000000" allow-negative :disabled="!canModify" />
        </label>
        <div v-if="recurringGoal" class="fields">
          <div v-if="lockedPeriod" class="locked-period">
            <span>结算期间</span>
            <strong>{{ goalMode==='monthly'?periodKey.replace('-','年')+'月':periodKey+'年' }}</strong>
          </div>
          <label v-else-if="goalMode==='monthly'">选择月份
            <span class="finance-month-picker">
              <input v-model="periodKey" type="month" :min="goalStartOn.slice(0,7)||undefined" />
              <button type="button" class="finance-month-reset" :disabled="periodKey===defaultPeriodKey()"
                aria-label="重置选择月份" @click="periodKey=defaultPeriodKey()">重置</button>
            </span>
          </label>
          <label v-else>选择年份
            <input v-model="periodKey" type="number" inputmode="numeric" max="9998"
              :min="Number(goalStartOn.slice(0,4))||1900" step="1"/></label>
          <div v-if="periodDisplay" class="period-info">
            <small>本期：{{ periodDisplay.start }} ～ {{ periodDisplay.end }}</small>
            <small>统计截至：{{ netLoaded?end:'尚未读取' }}</small>
            <small>状态：<StatusBadge :code="periodDisplay.status.startsWith('未开始')?'not_started':periodDisplay.status.startsWith('进行中')?'active':'verification_pending'" :label="periodDisplay.status.split(' · ')[0]" /><template v-if="periodDisplay.status.includes(' · ')"> · {{ periodDisplay.status.split(' · ').slice(1).join(' · ') }}</template></small>
          </div>
        </div>
        <div v-else-if="owner||kind==='goal'" class="fields">
          <label>起始日期<DateField v-model="start" :min="kind==='goal'?goalStartOn||undefined:undefined" /></label>
          <label>结束日期<DateField v-model="end" :min="start||undefined" /></label>
        </div>
        <div class="finance-actions">
          <button v-if="canModify" type="button" :disabled="busy" @click="saveSettings">保存{{ recurringGoal?'本期':'' }}调整额{{ kind==='goal'&&!recurringGoal?'和期间':'' }}</button>
          <button v-if="kind==='goal'" type="button" :disabled="netBusy||busy" @click="loadGoalNet">
            {{ netBusy?'读取中…':personalEstimate?'刷新本人估算':'刷新收支差额' }}
          </button>
          <button v-else-if="owner" type="button" :disabled="busy" @click="loadCandidates(false)">{{ busy?'查询中…':'选择家計簿账单' }}</button>
        </div>
        <div v-if="kind==='goal'&&canModify" class="goal-completion-panel">
          <p v-if="!recurringGoal&&alreadyCompleted" class="hint"><StatusBadge code="met" label="收支估算已达标" /></p>
          <p v-else-if="!recurringGoal&&!goalPeriodDue" class="hint"><StatusBadge code="not_started" label="储值计划尚未开始" /></p>
          <button v-if="recurringGoal" type="button" :disabled="confirmBusy||busy||!goalPeriodDue"
            @click="settleRecurringGoal">{{ confirmBusy?'正在核验…':personalEstimate?'按本人记录结算本期':'按收支估算结算本期' }}</button>
          <button v-else type="button" :disabled="confirmBusy||busy||!goalPeriodDue" @click="confirmGoalCompleted">
            {{ confirmBusy?'正在核验…':alreadyCompleted?'撤销达标确认':'按估算确认完成' }}
          </button>
          <small class="hint">请先保存调整，并核对实际储值。{{ personalEstimate?'仅依据本人记录估算，不读取家庭收支，也不验证银行存款。':'系统只核对收支估算，不验证银行存款。' }}</small>
        </div>
        <template v-if="kind==='trip'&&owner">
          <h3 v-if="links.length" class="trip-finance-list-title">已关联 · {{ links.length }} 笔</h3>
          <div v-for="row in visibleLinks" :key="row.linkId" class="line">
            <span><template v-if="row.entry">{{ row.entry.date }}</template><StatusBadge v-else code="deleted" label="原账目已删除" /> · {{ row.entry?.merchant||('明细 #'+row.entryId) }}
              <small v-if="row.entry">{{ fmt(row.entry.amount) }}</small><small v-else><StatusBadge code="verification_pending" label="未找到明细" /></small></span>
            <button type="button" class="unlink" @click="unlink(row)" :disabled="busy">移除关联</button>
          </div>
          <button v-if="links.length>visibleLinks.length" type="button" class="more"
            @click="linkedVisibleCount+=linkedPageSize">加载更多</button>
          <h3 v-if="entries.length" class="trip-finance-list-title">可选择账单 · {{ entries.length }} 笔</h3>
          <div v-for="row in entries" :key="row.id" class="line">
            <span>{{ row.date }} · {{ row.merchant||row.category }}<small>{{ fmt(row.amount) }}</small></span>
            <StatusBadge v-if="links.some(x=>String(x.entryId)===String(row.id))" code="linked" />
            <button v-else type="button" :disabled="busy" @click="linkEntry(row)">关联</button>
          </div>
          <button v-if="nextCursor" type="button" class="more" :disabled="busy" @click="loadCandidates(true)">加载更多支出</button>
        </template>
      </template>
    </template>
    <p v-if="error" role="alert" class="error">{{ error }}</p>
    <PageToast :toast="toast" />
    <ConfirmActionSheet v-if="confirmRequest" :request="confirmRequest"
      @confirm="acceptConfirm" @cancel="cancelConfirm" />
  </section>
</template>
<style scoped>
.finance-card{background:#fff;border:1px solid #eceae4;border-radius:18px;padding:18px;margin-top:16px}
.finance-card.embedded{background:transparent;border:0;border-radius:0;padding:0;margin:0;min-width:0}
.trip-finance-summary{gap:7px!important;padding:12px!important}
.trip-finance-stat{display:flex;gap:8px;align-items:center;justify-content:space-between;min-width:0}
.trip-finance-stat span{flex:1}
.trip-finance-stat strong{font-size:16px;white-space:nowrap}
.trip-finance-stat b{font-size:13px;white-space:nowrap}
.trip-finance-total{border-top:1px solid #d9e8db;padding-top:8px}
.trip-finance-total strong{font-size:20px}
.trip-finance-list-title{font-size:12px!important;color:#486f58;font-weight:750;margin:13px 0 4px!important}
.finance-card .line{min-width:0}
.finance-card .line button{flex:none;min-height:34px}
.finance-card h2{font-size:17px;margin:0 0 10px}.hint{font-size:12px;line-height:1.7;color:#839087}
.fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin:14px 0;min-width:0}
.fields label{font-size:12px;color:#607469;display:grid;gap:5px;min-width:0;max-width:100%}
.fields select,.fields input{border:1px solid #dce6dc;border-radius:10px;min-width:0;max-width:100%;box-sizing:border-box;width:100%;min-height:41px;padding:8px;background:#fff}
.finance-month-picker{display:flex;align-items:center;gap:6px;min-inline-size:0;max-inline-size:100%}
.finance-month-picker input{flex:1 1 auto;min-inline-size:0;width:auto}
.finance-month-picker .finance-month-reset{flex:0 0 auto;min-height:44px;padding:7px 10px;background:#edf6ef;color:#43866a}
.finance-month-picker .finance-month-reset:disabled{opacity:.45}
button{background:#488d6c;color:#fff;border:0;border-radius:9px;padding:9px 12px;font-size:12px}
button:disabled{opacity:.55}.summary{background:#eaf4ec;border-radius:12px;padding:14px;display:grid;gap:3px;margin:14px 0}
.summary strong{font-size:22px}.summary span,.summary small{font-size:12px;color:#587564}
.line{display:flex;align-items:center;justify-content:space-between;gap:10px;border-bottom:1px solid #f0eee9;padding:10px 0;font-size:12px}
.line span{min-width:0;overflow-wrap:anywhere}.line small{display:block;color:#7a9083;margin-top:3px}
.line .unlink{background:#f3f5ee;color:#758978}.more{margin-top:8px;background:#eef5ed;color:#488d6c}
.adjustment-label{display:grid;gap:6px;margin:12px 0;font-size:12px;color:#607469}
.adjustment-label input{width:100%;max-width:100%;box-sizing:border-box;border:1px solid #dce6dc;border-radius:10px;padding:9px;min-height:41px;background:#fff;color:#253a31}
.locked-period{display:grid;gap:5px;min-width:0;font-size:12px;color:#607469}
.locked-period strong{background:#f3f7f3;border:1px solid #dce6dc;border-radius:10px;padding:10px 12px;min-height:41px;box-sizing:border-box;font-size:15px;font-weight:600;color:#263f33}
.period-info{display:grid;gap:3px;grid-column:1/-1;font-size:12px;color:#607469}
.period-info small{font-size:12px;line-height:1.45}
.finance-actions{display:flex;flex-wrap:wrap;gap:8px}
.goal-completion-panel{display:grid;gap:8px;margin-top:14px;padding:12px;
  background:#f4f9f5;border:1px solid #dbe9dd;border-radius:11px}
.goal-completion-panel button{width:max-content;max-width:100%}
.goal-completion-panel .hint{margin:0}
.error{font-size:12px;color:#a94d37}.success{font-size:12px;color:#3f876a}
@media(max-width:720px){.fields{grid-template-columns:minmax(0,1fr)}}
</style>
