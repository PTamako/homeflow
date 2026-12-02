import type {AsyncComponentLoader,Component} from 'vue'

export declare function defineLazyPanel<T extends Component>(
  loader:AsyncComponentLoader<T>,label:string,onReload?:()=>void|Promise<void>
):T
