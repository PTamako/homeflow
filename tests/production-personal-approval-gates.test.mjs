import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {ledgerOnly,ownerReviewAllowed} from '../worker/approval-scope.js'
const config=readFileSync(new URL('../wrangler.toml',import.meta.url),'utf8')
const flag=(key)=>new RegExp('^'+key+'\\s*=\\s*"true"\\s*$','m').test(config)
const off=(key)=>new RegExp('^'+key+'\\s*=\\s*"false"\\s*$','m').test(config)
test('production never reopens retired personal approval executors',()=>{
  assert.match(config,/^OWNER_REVIEW_SCOPE_MODE\s*=\s*"household_ledger_only"\s*$/m)
  assert.equal(ledgerOnly({OWNER_REVIEW_SCOPE_MODE:'household_ledger_only'}),true)
  for(const key of ['DOCUMENT_STUDY_EXECUTION_ENABLED','DOCUMENT_TASK_EXECUTION_ENABLED',
    'BANK_TRANSFER_APPROVAL_EXECUTION_ENABLED','BANK_TRANSFER_APPROVAL_SUBMISSION_ENABLED',
    'CARD_SETTLEMENT_APPROVAL_EXECUTION_ENABLED','CARD_SETTLEMENT_APPROVAL_SUBMISSION_ENABLED',
    'POINTS_APPROVAL_EXECUTION_ENABLED','POINTS_APPROVAL_SUBMISSION_ENABLED',
    'SBI_CASH_APPROVAL_EXECUTION_ENABLED','SBI_CASH_APPROVAL_SUBMISSION_ENABLED',
    'CROSS_MEMBER_TRANSFER_CONSENTS_ENABLED']) assert.ok(off(key),key)
  for(const key of ['APPROVALS_ENABLED','APPROVAL_EXECUTION_ENABLED','DOCUMENT_EXECUTION_ENABLED',
    'DOCUMENT_APPROVAL_SUBMISSION_ENABLED','SHARED_ENTRY_APPROVAL_EXECUTION_ENABLED',
    'CARD_APPROVAL_EXECUTION_ENABLED','PREPAID_APPROVAL_EXECUTION_ENABLED']) assert.ok(flag(key),key)
  for(const [target,operation] of [['homeflow','document.sync.homeflow'],['it-study-platform','document.sync.study']])
    assert.equal(ownerReviewAllowed({source_app:'jp-document-assistant',target_app:target,operation,resource_type:'document_sync_candidate'}),false)
  assert.equal(ownerReviewAllowed({source_app:'jp-document-assistant',target_app:'kakebo',operation:'document.sync.finance',resource_type:'document_sync_candidate'}),false)
})
