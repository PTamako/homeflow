export declare const RESTORE_MAX_BYTES:number
export declare const RESTORE_MAX_ITEMS:number
export declare const RESTORE_TRIP_MAX_ROW_BYTES:number
export declare const RESTORE_SINGLE_MAX_BYTES:number
export type RestoreChunk={dataset:string;items:unknown[];single?:true}
export declare function planRestoreChunks(records:Record<string,unknown[]>,order:readonly string[]):RestoreChunk[]
