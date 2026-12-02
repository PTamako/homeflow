// Keep every portable restore request inside the Worker's actual UTF-8 body
// limit. Preview and confirmed writes deliberately share the same chunk plan.
export const RESTORE_MAX_BYTES=100000
export const RESTORE_MAX_ITEMS=15
// A trip imported through the 300KB plan API can grow through later item edits.
// D1 can store at most 2,000,000 bytes in one row. JSON-stringifying its saved
// JSON plan can double quotes/backslashes; reserve an ordinary envelope too.
// Only the single-trip endpoint accepts this larger, still bounded request.
export const RESTORE_TRIP_MAX_ROW_BYTES=2000000
export const RESTORE_SINGLE_MAX_BYTES=2*RESTORE_TRIP_MAX_ROW_BYTES+RESTORE_MAX_BYTES
const encoder=new TextEncoder()
const bytes=value=>encoder.encode(JSON.stringify(value)??'null').byteLength

export function planRestoreChunks(records,order){
 const chunks=[]
 for(const dataset of order){
  const recordsForDataset=records[dataset]||[]
  if(!Array.isArray(recordsForDataset))throw Error('备份数据集格式不正确：'+dataset)
  // Count the whole JSON envelope, including the mode flag and array brackets.
  const envelopeBytes=Math.max(
   bytes({dataset,items:[],preview:true}),bytes({dataset,items:[],confirm:true}))
  let items=[],chunkBytes=envelopeBytes
  for(let index=0;index<recordsForDataset.length;index++){
   const item=recordsForDataset[index]
   const itemBytes=bytes(item)
   const id=typeof item?.id==='string'?'，ID '+item.id.slice(0,100):''
   if(dataset==='trips'&&typeof item?.plan_json==='string'&&
      encoder.encode(item.plan_json).byteLength>RESTORE_TRIP_MAX_ROW_BYTES)
    throw Error('备份记录过大，无法恢复：'+dataset+' 第 '+(index+1)+' 条'+id+
     '（旅行计划已超过数据库整行 '+RESTORE_TRIP_MAX_ROW_BYTES+' 字节上限）。尚未写入任何记录。')
   if(envelopeBytes+itemBytes>RESTORE_MAX_BYTES){
    const single={dataset,items:[item],single:true}
    const singleBytes=Math.max(bytes({...single,preview:true}),bytes({...single,confirm:true}))
    if(dataset==='trips'&&singleBytes<=RESTORE_SINGLE_MAX_BYTES){
     if(items.length){chunks.push({dataset,items});items=[];chunkBytes=envelopeBytes}
     chunks.push(single)
     continue
    }
    const limit=dataset==='trips'?RESTORE_SINGLE_MAX_BYTES:RESTORE_MAX_BYTES
    const needed=dataset==='trips'?singleBytes:envelopeBytes+itemBytes
    throw Error('备份记录过大，无法恢复：'+dataset+' 第 '+(index+1)+' 条'+id+
     '（请求需 '+needed+' 字节，上限 '+limit+' 字节）。尚未写入任何记录。')
   }
   if(items.length&&(items.length>=RESTORE_MAX_ITEMS||
      chunkBytes+1+itemBytes>RESTORE_MAX_BYTES)){
    chunks.push({dataset,items})
    items=[];chunkBytes=envelopeBytes
   }
   chunkBytes+=itemBytes+(items.length?1:0)
   items.push(item)
  }
  if(items.length)chunks.push({dataset,items})
 }
 // Return only after ALL datasets have passed the single-record size check.
 // Callers must obtain the complete plan before sending any request.
 return chunks
}
