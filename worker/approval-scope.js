// Only mutations to the shared household ledger require owner review.
// Personal card, prepaid, points, investment, bank and document sync actions
// are deliberately excluded from the household approval boundary.
const ledgerEntries=new Set([
 'finance.entry.create',
 'finance.entry.update',
 'finance.entry.delete',
 'finance.entry.restore'
]);
export const ledgerOnly=env=>env?.OWNER_REVIEW_SCOPE_MODE==='household_ledger_only';
export function ownerReviewAllowed(x){
 return !!x&&x.source_app==='kakebo'&&x.target_app==='kakebo'&&
  x.resource_type==='shared_entry_mutation'&&ledgerEntries.has(x.operation);
}
export const ownerReviewSql=` AND source_app='kakebo' AND target_app='kakebo'
 AND resource_type='shared_entry_mutation' AND operation IN
 ('finance.entry.create','finance.entry.update','finance.entry.delete','finance.entry.restore')`;
