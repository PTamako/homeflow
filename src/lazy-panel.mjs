import {defineAsyncComponent,defineComponent,h,shallowRef} from 'vue'

// Keep Vue's prop/event/slot/ref forwarding and module-request deduplication.
// A failed download waits for an explicit retry instead of leaving an empty
// page, repeatedly fetching offline, or reloading away unsaved form inputs.
export function defineLazyPanel(loader,label,onReload){
  const retryRequest=shallowRef(null)
  const reloadRequired=shallowRef(false)
  function retry(){
    const resume=retryRequest.value
    if(!resume||reloadRequired.value)return
    retryRequest.value=null
    resume()
  }
  const LoadingPanel=defineComponent({
    name:'LazyPanelStatus',
    setup:()=>()=>h('section',{
      class:'panel',role:retryRequest.value?'alert':'status',
      'aria-busy':retryRequest.value?'false':'true'
    },[
      h('p',{class:retryRequest.value?'error':'hint'},retryRequest.value
        ?'暂时无法打开'+label+'，请检查网络后'+(reloadRequired.value?'刷新应用。':'重试。')
        :'正在打开'+label+'…'),
      retryRequest.value?h('div',{
        style:{display:'flex',flexWrap:'wrap',gap:'8px'}
      },[
        !reloadRequired.value?h('button',{type:'button',class:'outline',onClick:retry},'重试'):null,
        onReload?h('button',{type:'button',class:'outline',onClick:onReload},'刷新应用'):null
      ]):null
    ])
  })
  return defineAsyncComponent({
    loader,
    loadingComponent:LoadingPanel,
    delay:0,
    suspensible:false,
    // Leave the loader pending until the user chooses. Vue's retry callback
    // repeats the import and resolves every still-mounted waiting instance.
    onError(error,resume){
      // Vite remembers a CSS preload even when its link fails. Repeating that
      // import would skip the stylesheet and mount an unstyled panel. Keep
      // the current page intact and use App's confirmed refresh in this case.
      reloadRequired.value=!!onReload&&/^Unable to preload CSS for /.test(error.message)
      retryRequest.value=resume
    }
  })
}
