import test from 'node:test'
import assert from 'node:assert/strict'
import {notificationsRoute} from '../worker/notifications.js'

for(const declared of [null,'10']){
 test('notification acknowledgement bounds actual streamed bytes with Content-Length '+declared,async()=>{
  let pulls=0,cancelled=false,queries=0
  const stream=new ReadableStream({
   pull(controller){
    pulls++
    controller.enqueue(new TextEncoder().encode(pulls===1?
     '{"expectedCompletionKey":null,"padding":"'+'x'.repeat(8000):'x'.repeat(8000)))
    if(pulls===10){controller.enqueue(new TextEncoder().encode('"}'));controller.close()}
   },
   cancel(){cancelled=true}
  })
  const headers={'content-type':'application/json'}
  if(declared!==null)headers['content-length']=declared
  const path='/api/notifications/11111111-1111-4111-8111-111111111111/read'
  const request=new Request('https://homeflow.invalid'+path,{method:'POST',headers,body:stream,duplex:'half'})
  const response=await notificationsRoute(request,{prepare(){queries++;throw Error('unexpected database write')}},
   path,{user_id:'member',household_id:'home'})
  assert.equal(response.status,400)
  assert.equal((await response.json()).error,'invalid_input')
  assert.equal(queries,0)
  assert.equal(cancelled,true)
  assert.ok(pulls<10,'the route must stop before consuming the whole request')
 })
}
