import test from 'node:test'
import assert from 'node:assert/strict'
import {ownerReviewAllowed,ownerReviewSql,ledgerOnly} from '../worker/approval-scope.js'

const base={source_app:'kakebo',target_app:'kakebo',resource_type:'shared_entry_mutation'}
test('shared household ledger create/update/delete/restore operations are reviewable',()=>{
 for(const operation of ['finance.entry.create','finance.entry.update','finance.entry.delete','finance.entry.restore'])
  assert.equal(ownerReviewAllowed({...base,operation}),true,operation)
})
test('legacy household ledger create and prepaid expenses remain reviewable',()=>{
 assert.equal(ownerReviewAllowed({...base,resource_type:'finance_entry',operation:'finance.entry.create'}),true)
 assert.equal(ownerReviewAllowed({...base,resource_type:'prepaid_action',operation:'finance.prepaid.spend'}),true)
})
test('personal card, asset movements and cross-app sync are excluded',()=>{
 const denied=[
  {...base,resource_type:'credit_card_purchase',operation:'finance.credit_card.purchase'},
  {...base,operation:'finance.credit_card.settlement'},
  {...base,resource_type:'prepaid_action',operation:'finance.prepaid.topup'},
  {...base,resource_type:'document_sync_candidate',source_app:'jp-document-assistant',operation:'document.sync.finance'},
  {...base,source_app:'homeflow',operation:'homeflow.shared_task.create'},
  {...base,target_app:'homeflow',operation:'document.sync.homeflow'},
  {...base,operation:'finance.points.redeem_purchase'},
  {...base,operation:'finance.sbi_cash.tsumitate'},
  {...base,operation:'finance.asset_transfer.bank_to_bank'}
 ]
 for(const intent of denied)assert.equal(ownerReviewAllowed(intent),false,JSON.stringify(intent))
})
test('the SQL feed mirrors the backend allowlist',()=>{
 assert.match(ownerReviewSql,/source_app='kakebo'/)
 assert.match(ownerReviewSql,/target_app='kakebo'/)
 for(const op of ['finance.entry.create','finance.entry.update','finance.entry.delete','finance.entry.restore','finance.prepaid.spend'])
  assert.ok(ownerReviewSql.includes(op))
 for(const op of ['finance.credit_card.purchase','finance.credit_card.settlement','finance.prepaid.topup','document.sync.finance','finance.points.redeem_purchase'])
  assert.ok(!ownerReviewSql.includes(op))
})
test('ledger-only mode is explicit and fail-closed when missing',()=>{
 assert.equal(ledgerOnly({OWNER_REVIEW_SCOPE_MODE:'household_ledger_only'}),true)
 assert.equal(ledgerOnly({}),false)
 assert.equal(ledgerOnly(null),false)
})
