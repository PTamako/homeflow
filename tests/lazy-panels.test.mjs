import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
import vm from 'node:vm'
import * as Vue from 'vue'
import {compile} from '@vue/compiler-dom'
import {parse} from '@vue/compiler-sfc'
import {defineLazyPanel} from '../src/lazy-panel.mjs'

const {createRenderer,defineComponent,h,nextTick,onMounted,ref,watch}=Vue
const flush=async()=>{await new Promise(setImmediate);await nextTick()}
const deferred=()=>{
  let resolve,reject
  const promise=new Promise((yes,no)=>{resolve=yes;reject=no})
  return {promise,resolve,reject}
}
const moduleOf=component=>({default:component,[Symbol.toStringTag]:'Module'})

// Vue's real renderer exercises async setup, forwarding, v-if and v-show.
// A tiny host is enough: these lifecycle tests do not depend on browser layout.
function host(){
  const node=(type,text='')=>({type,text,children:[],props:{},style:{},parent:null,
    tagName:type.toUpperCase(),addEventListener(){},removeEventListener(){}})
  const renderer=createRenderer({
    createElement:tag=>node(tag),createText:text=>node('#text',text),
    createComment:text=>node('#comment',text),
    setText:(el,text)=>{el.text=text},
    setElementText:(el,text)=>{el.text=text;el.children=[]},
    parentNode:el=>el.parent,
    nextSibling:el=>el.parent?.children[el.parent.children.indexOf(el)+1]||null,
    patchProp:(el,key,_old,value)=>{el.props[key]=value},
    insert(el,parent,anchor=null){
      if(el.parent)el.parent.children.splice(el.parent.children.indexOf(el),1)
      const at=anchor?parent.children.indexOf(anchor):-1
      parent.children.splice(at<0?parent.children.length:at,0,el);el.parent=parent
    },
    remove(el){
      if(el.parent)el.parent.children.splice(el.parent.children.indexOf(el),1)
      el.parent=null
    }
  })
  return {root:node('root'),mount(component){
    const app=renderer.createApp(component)
    app.mount(this.root)
    return ()=>app.unmount()
  }}
}
const nodes=(el,predicate)=>[
  ...(predicate(el)?[el]:[]),...el.children.flatMap(child=>nodes(child,predicate))
]
const textOf=el=>(el.type==='#comment'?'':el.text)+el.children.map(textOf).join('')
const button=(root,label)=>nodes(root,el=>el.type==='button'&&textOf(el)===label)[0]

test('lazy panels wait for opening, then forward current props, events, slots and exposed refs',async()=>{
  const pending=deferred(),opened=ref(false),actor=ref('alice'),instance=ref(null)
  let loads=0
  const saved=[]
  const Actual=defineComponent({
    props:['userId'],emits:['saved'],
    setup(props,{emit,slots,expose}){
      expose({currentUser:()=>props.userId})
      return ()=>h('button',{onClick:()=>emit('saved',props.userId)},[
        props.userId,...slots.default()
      ])
    }
  })
  const Panel=defineLazyPanel(()=>{loads++;return pending.promise},'测试面板')
  assert.equal(loads,0)
  const ui=host(),unmount=ui.mount(defineComponent({setup:()=>()=>opened.value
    ?h(Panel,{ref:instance,userId:actor.value,onSaved:id=>saved.push(id)},()=>h('span',' · 内容'))
    :h('p','今天')}))
  await flush()
  assert.equal(loads,0,'a hidden panel must not start an import')
  opened.value=true;await flush()
  assert.equal(loads,1)
  assert.equal(nodes(ui.root,el=>el.props.role==='status').length,1)
  assert.match(textOf(ui.root),/正在打开测试面板/)
  actor.value='bob';await flush()
  pending.resolve(moduleOf(Actual));await flush()
  assert.equal(textOf(ui.root),'bob · 内容')
  assert.equal(instance.value.currentUser(),'bob')
  button(ui.root,'bob · 内容').props.onClick()
  assert.deepEqual(saved,['bob'])
  opened.value=false;await flush();opened.value=true;await flush()
  assert.equal(loads,1,'a successfully loaded module is reused')
  assert.equal(textOf(ui.root),'bob · 内容')
  unmount()
})

test('download failure has an accessible manual retry and never reloads or retries by itself',async()=>{
  const attempts=[];let reloads=0
  const Panel=defineLazyPanel(()=>{
    const attempt=deferred();attempts.push(attempt);return attempt.promise
  },'管理中心',()=>{reloads++})
  const ui=host(),unmount=ui.mount(defineComponent({setup:()=>()=>h(Panel)}))
  attempts[0].reject(Error('offline'));await flush()
  assert.equal(attempts.length,1)
  assert.equal(reloads,0)
  const failure=nodes(ui.root,el=>el.props.role==='alert')[0]
  assert.equal(failure.props['aria-busy'],'false')
  assert.match(textOf(failure),/暂时无法打开管理中心/)
  button(ui.root,'刷新应用').props.onClick()
  assert.equal(reloads,1,'only the explicit action invokes App’s confirmed refresh')
  button(ui.root,'重试').props.onClick();await flush()
  assert.equal(attempts.length,2)
  assert.equal(nodes(ui.root,el=>el.props.role==='status').length,1)
  assert.equal(button(ui.root,'重试'),undefined,'a pending retry cannot be submitted twice')
  attempts[1].reject(Error('still offline'));await flush()
  assert.equal(attempts.length,2)
  button(ui.root,'重试').props.onClick();await flush()
  assert.equal(attempts.length,3)
  attempts[2].resolve(moduleOf(defineComponent({setup:()=>()=>h('p','管理已打开')})))
  await flush()
  assert.equal(textOf(ui.root),'管理已打开')
  assert.equal(reloads,1)
  unmount()
})

test('a late module cannot mount the previous account after leaving its panel',async()=>{
  const pending=deferred(),actor=ref('alice'),opened=ref(true),mounted=[]
  let loads=0
  const Actual=defineComponent({props:['userId'],setup(props){
    onMounted(()=>mounted.push(props.userId))
    return ()=>h('p','账号：'+props.userId)
  }})
  const Panel=defineLazyPanel(()=>{loads++;return pending.promise},'档案')
  const ui=host(),unmount=ui.mount(defineComponent({setup:()=>()=>opened.value
    ?h(Panel,{key:actor.value,userId:actor.value}):h('p','今天')}))
  opened.value=false;await flush();actor.value='bob'
  pending.resolve(moduleOf(Actual));await flush()
  assert.equal(textOf(ui.root),'今天')
  assert.deepEqual(mounted,[])
  opened.value=true;await flush()
  assert.deepEqual(mounted,['bob'])
  assert.equal(textOf(ui.root),'账号：bob')
  assert.equal(loads,1)
  unmount()
})

test('a failed Vite stylesheet never retries into an unstyled panel or refreshes without a tap',async()=>{
  const pending=deferred(),opened=ref(true)
  let imports=0,reloads=0
  const Panel=defineLazyPanel(()=>{imports++;return pending.promise},'家庭积分',()=>{reloads++})
  const ui=host(),unmount=ui.mount(defineComponent({setup:()=>()=>opened.value?h(Panel):h('p','今天')}))
  pending.reject(Error('Unable to preload CSS for /assets/HouseholdPoints-fingerprint.css'))
  await flush()
  assert.match(textOf(ui.root),/请检查网络后刷新应用/)
  assert.equal(button(ui.root,'重试'),undefined)
  assert.equal(imports,1);assert.equal(reloads,0)
  opened.value=false;await flush();opened.value=true;await flush()
  assert.equal(imports,1,'reopening keeps the failed import pending instead of skipping its CSS')
  button(ui.root,'刷新应用').props.onClick()
  assert.equal(reloads,1)
  unmount()
})

test('the actual App management gate preserves inactive cleanup and resets for another account',async()=>{
  const source=readFileSync(new URL('../src/App.vue',import.meta.url),'utf8')
  const gate=source.match(/const manageLoadedForUser=ref<string\|null>\(null\)\nwatch\([\s\S]*?\},\{immediate:true\}\)/)?.[0]
  const template=source.match(/<ManagePage\s[\s\S]*?\/>/)?.[0]
  assert.ok(gate&&template,'exercise the actual watcher and component markup')
  const code=compile('<main v-if="user">'+template+'</main>',{mode:'function',prefixIdentifiers:true}).code
  const render=new Function('Vue',code)(Vue)
  const tab=ref('today'),user=ref({id:'alice',role:'owner',loginName:'Alice'})
  const mounts=[],active=[];let imports=0
  const Actual=defineComponent({props:['userId','active'],setup(props){
    onMounted(()=>mounts.push(props.userId))
    watch(()=>props.active,value=>active.push([props.userId,value]),{immediate:true})
    return ()=>h('section','管理：'+props.userId)
  }})
  const ManagePage=defineLazyPanel(async()=>{imports++;return moduleOf(Actual)},'管理中心')
  const ui=host(),unmount=ui.mount(defineComponent({components:{ManagePage},render,setup(){
    const context={ref,watch,tab,user}
    vm.runInNewContext(stripTypeScriptTypes(gate)+'\nglobalThis.visit=manageLoadedForUser',context)
    return {tab,user,manageLoadedForUser:context.visit,manageRevisionCounter:0,
      members:[],profiles:[],currentJstDay:'2026-12-02',todayEntryKeys:[],logout(){}}
  }}))
  await flush();assert.equal(imports,0)
  tab.value='manage';await flush()
  assert.equal(imports,1);assert.deepEqual(mounts,['alice'])
  tab.value='today';await flush()
  assert.deepEqual(active.at(-1),['alice',false],'the existing inactive watcher still runs')
  assert.equal(nodes(ui.root,el=>el.type==='section')[0].style.display,'none')
  tab.value='manage';await flush()
  assert.deepEqual(mounts,['alice'],'ordinary tab changes keep Management mounted')
  tab.value='today';user.value=null;await flush()
  user.value={id:'bob',role:'member',loginName:'Bob'};await flush()
  assert.equal(textOf(ui.root),'','the new account has not opened Management')
  tab.value='manage';await flush()
  assert.deepEqual(mounts,['alice','bob'])
  assert.equal(imports,1,'only public code is reused, not the previous component state')
  assert.equal(textOf(ui.root),'管理：bob')
  unmount()
})

test('the actual authorize page stays exclusive during delayed consent, failure and retry while anonymous login remains usable',async()=>{
  const source=readFileSync(new URL('../src/App.vue',import.meta.url),'utf8')
  const template=parse(source).descriptor.template.content
  const code=compile(template,{
    mode:'function',prefixIdentifiers:true,expressionPlugins:['typescript']
  }).code
  const factory=stripTypeScriptTypes('function makeRender(Vue){'+code+'}\n')
  const render=new Function('Vue',factory+'return makeRender(Vue)')(Vue)
  const business=['GlobalSearch','TodayNotifications','LifePanel','ManagePage','HouseholdPoints']
  const mounted=[],attempts=[]
  const names=[...new Set([...template.matchAll(/<([A-Z][A-Za-z0-9]*)\b/g)].map(match=>match[1]))]
  const components=Object.fromEntries(names.map(name=>[name,defineComponent({
    name,setup(){
      if(business.includes(name))mounted.push(name)
      return ()=>h('span',{'data-component':name})
    }
  })]))
  components.OAuthConsent=defineLazyPanel(()=>{
    const attempt=deferred();attempts.push(attempt);return attempt.promise
  },'授权页面',()=>{})
  const user=ref({id:'alice',loginName:'Alice',role:'owner'})
  const ui=host(),unmount=ui.mount(defineComponent({components,render,setup:()=>({
    user,oauthLanding:true,authReady:true,authFailure:'',updateReady:false,
    toast:null,confirmRequest:null,error:'',authMode:'login',initialized:true,
    bootstrapIssue:null,login:'',password:'',displayName:'',householdName:'',
    bootstrapSecret:'',invite:'',recoveryCode:'',recoveryConfirm:'',loading:false,
    submitAuth(){}
  })}))
  const assertExclusive=()=>{
    assert.deepEqual(mounted,[],'business components must never mount on the consent route')
    assert.equal(nodes(ui.root,el=>el.type==='nav').length,0)
    assert.equal(nodes(ui.root,el=>el.props['data-component']==='GlobalSearch').length,0)
    assert.equal(nodes(ui.root,el=>el.type==='main'&&el.props['aria-label']==='授权登录').length,1)
  }
  await flush();assertExclusive()
  assert.equal(attempts.length,1)
  assert.match(textOf(ui.root),/正在打开授权页面/)
  assert.equal(nodes(ui.root,el=>el.props.role==='status').length,1)
  attempts[0].reject(Error('offline'));await flush();assertExclusive()
  assert.equal(nodes(ui.root,el=>el.props.role==='alert').length,1)
  button(ui.root,'重试').props.onClick();await flush();assertExclusive()
  assert.equal(attempts.length,2)
  attempts[1].resolve(moduleOf(defineComponent({setup:()=>()=>h('section',{
    role:'dialog','aria-label':'授权确认'
  },'允许并继续')})))
  await flush();assertExclusive()
  assert.match(textOf(ui.root),/允许并继续/)
  user.value=null;await flush()
  assert.equal(nodes(ui.root,el=>el.type==='main'&&el.props['aria-label']==='授权登录').length,0)
  assert.equal(nodes(ui.root,el=>el.type==='form').length,1)
  assert.equal(nodes(ui.root,el=>el.type==='input'&&el.props.autocomplete==='username').length,1)
  assert.match(textOf(ui.root),/登录 HomeFlow/)
  assert.deepEqual(mounted,[])
  unmount()
})
