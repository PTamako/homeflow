import test from 'node:test'
import assert from 'node:assert/strict'
import {readTextBody,readBody} from '../worker/security.js'
import {oauthRoute} from '../worker/oauth.js'
import {approvalVerificationRoute} from '../worker/approval-verification.js'
import {approvalSubmissionRoute} from '../worker/approval-submission.js'
import {documentApprovalSubmissionRoute} from '../worker/document-approval-submission.js'
import {documentApprovalStatusRoute} from '../worker/document-approval-status.js'
import {sharedEntryApprovalStatusRoute} from '../worker/shared-entry-approval-status.js'
import {crossMemberConsentSubmissionRoute} from '../worker/cross-member-consent-submission.js'
import {crossMemberConsentProofRoute} from '../worker/cross-member-consent-proof.js'
import {recurringFinancePolicySubmissionRoute} from '../worker/recurring-finance-policy-submission.js'
import {recurringFinanceReservationRoute} from '../worker/recurring-finance-reservations.js'
import {recurringFinanceExecutionRoute} from '../worker/recurring-finance-execution.js'
import {tripsRoute} from '../worker/trips.js'
import {portableRoute} from '../worker/portable.js'

function oversized(path,headers={},totalChunks=100){
 let pulled=0,cancelled=false
 const body=new ReadableStream({
  pull(controller){
   pulled++
   if(pulled===totalChunks+1)controller.close()
   else controller.enqueue(new TextEncoder().encode(' '.repeat(1024)))
  },cancel(){cancelled=true}
 })
 const request=new Request('https://homeflow.invalid'+path,{method:'POST',headers,body,duplex:'half'})
 return{request,assertBounded(){
  assert.equal(cancelled,true,'oversized stream must be cancelled before the end')
  assert.ok(pulled<totalChunks,'must not consume the entire untrusted body')
 }}
}
const secret='a'.repeat(64)
const env={APP_ENV:'production',OAUTH_ENABLED:'true',APPROVALS_ENABLED:'true',
 APPROVAL_VERIFICATION_ENABLED:'true',APPROVAL_VERIFICATION_SECRET:secret,
 APPROVAL_SUBMISSION_ENABLED:'true',DOCUMENT_APPROVAL_SUBMISSION_ENABLED:'true',
 DOCUMENT_APPROVAL_SUBMISSION_SECRET:secret,SHARED_ENTRY_APPROVAL_SUBMISSION_ENABLED:'true',
 SHARED_ENTRY_SUBMISSION_SECRET:secret,CROSS_MEMBER_TRANSFER_CONSENTS_ENABLED:'true',
 CROSS_MEMBER_TRANSFER_PROOF_ENABLED:'true',CROSS_MEMBER_TRANSFER_PROOF_SECRET:secret,
 RECURRING_FINANCE_AUTH_ENABLED:'true',RECURRING_FINANCE_POLICY_SUBMISSION_ENABLED:'true',
 RECURRING_FINANCE_POLICY_SUBMISSION_SECRET:secret,RECURRING_LEGACY_OWNER_REVIEW_ENABLED:'true',RECURRING_FINANCE_RESERVATIONS_ENABLED:'true',
 RECURRING_FINANCE_RESERVATION_SECRET:secret,RECURRING_FINANCE_EXECUTION_PROOF_ENABLED:'true',
 RECURRING_FINANCE_EXECUTION_PROOF_SECRET:secret,RECURRING_FINANCE_EXECUTION_RECORD_SECRET:secret,
 DB:{prepare(){throw Error('invalid input must not query or mutate user data')}}}

test('bounded text reader preserves split Unicode exactly for signed requests',async()=>{
 const text='{"名字":"白ちゃん🙂"}',bytes=new TextEncoder().encode(text)
 const request=new Request('https://homeflow.invalid/',{method:'POST',duplex:'half',
  body:new ReadableStream({start(controller){
   for(const byte of bytes)controller.enqueue(Uint8Array.of(byte))
   controller.close()
  }})})
 assert.equal(await readTextBody(request,bytes.length),text)
})
test('bounded text reader rejects invalid UTF-8 and deceptive Content-Length',async()=>{
 const invalid=new Request('https://homeflow.invalid/',{method:'POST',body:Uint8Array.of(0xe3,0x81)})
 assert.equal(await readTextBody(invalid,100),null)
 for(const declared of [undefined,'1']){
  const headers=declared?{'content-length':declared}:{}
  const stream=oversized('/',headers)
  assert.equal(await readTextBody(stream.request,1024),null)
  stream.assertBounded()
 }
 const tooLarge=new Request('https://homeflow.invalid/',{method:'POST',body:'{}',headers:{'content-length':'100001'}})
 assert.equal(await readTextBody(tooLarge,1000),null)
})
test('JSON helper retains its existing 16000-byte bound',async()=>{
 const valid=JSON.stringify({note:'白'.repeat(1000)})
 assert.deepEqual(await readBody(new Request('https://homeflow.invalid/',{method:'POST',body:valid})),JSON.parse(valid))
 const stream=oversized('/',{'content-length':'1'})
 assert.equal(await readBody(stream.request),null)
 stream.assertBounded()
})
for(const [path,status] of [['/api/oauth/token',400],['/api/oauth/session-introspect',401]]){
 test(path+' stops a large anonymous form before allocating the whole request',async()=>{
  const stream=oversized(path,{'content-type':'application/x-www-form-urlencoded','content-length':'1'})
  const response=await oauthRoute(stream.request,env,path,null)
  assert.equal(response.status,status)
  stream.assertBounded()
 })
}
const signedRoutes=[
 ['verify',approvalVerificationRoute,'kakeibo'],
 ['submit',approvalSubmissionRoute,'kakeibo'],
 ['document-submit',documentApprovalSubmissionRoute,'jp-document-assistant'],
 ['document-status',documentApprovalStatusRoute,'jp-document-assistant'],
 ['shared-entry-status',sharedEntryApprovalStatusRoute,'kakeibo-shared-entry'],
 ['consent-submit',crossMemberConsentSubmissionRoute,'kakeibo-cross-member'],
 ['consent-proof',crossMemberConsentProofRoute,'kakeibo-cross-member'],
 ['policy-submit',recurringFinancePolicySubmissionRoute,'kakeibo-recurring-policy'],
 ['reserve',(request,e)=>recurringFinanceReservationRoute(request,e,'reserve'),'kakeibo-recurring-finance'],
 ['execution-proof',(request,e)=>recurringFinanceExecutionRoute(request,e,'execution-proof'),'kakeibo-recurring-finance'],
]
for(const [name,route,client] of signedRoutes){
 test(name+' bounds body bytes before authenticating the HMAC',async()=>{
  const stream=oversized('/api/internal/'+name,{'content-type':'application/json',
   'x-approval-client':client,'x-approval-timestamp':String(Date.now()),
   'x-approval-signature':secret,'content-length':'1'})
  const response=await route(stream.request,env)
  assert.ok(response.status>=400&&response.status<500,'malformed request must be rejected')
  stream.assertBounded()
 })
}
for(const [path,route,error] of [
 ['/api/trips/import',tripsRoute,'import_too_large'],
 ['/api/portable/restore',portableRoute,'restore_chunk_too_large'],
]){
 test(path+' cancels an oversized chunked import before any database write',async()=>{
  const stream=oversized(path,{'content-type':'application/json','content-length':'1'},500)
  const response=await route(stream.request,env.DB,path,{household_id:'home',user_id:'alice'})
  assert.equal(response.status,413)
  assert.equal((await response.json()).error,error)
  stream.assertBounded()
  const malformed=await route(new Request('https://homeflow.invalid'+path,{method:'POST',body:'{'}),
   env.DB,path,{household_id:'home',user_id:'alice'})
  assert.equal(malformed.status,400)
  assert.equal((await malformed.json()).error,'invalid_json')
 })
}
