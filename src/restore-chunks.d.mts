export declare const RESTORE_MAX_BYTES:number
export declare const RESTORE_MAX_ITEMS:number
export type RestoreChunk={dataset:string;items:unknown[]}
export declare function planRestoreChunks(records:Record<string,unknown[]>,order:readonly string[]):RestoreChunk[]
