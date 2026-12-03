// Only household ledger additions/mutations and prepaid expenses require owner review.
// Personal card purchases/settlements, prepaid top-ups, points, investment/bank
// movements and cross-app document sync are outside the household approval scope.
const ledgerEntries=new Set([
 'finance.entry.create',
 'finance.entry.update',
 'finance.entry.delete',
 'finance.entry.restore'
]);
export const ledgerOnly=env=>env?.OWNER_REVIEW_SCOPE_MODE==='household_ledger_only';
export function ownerReviewAllowed(x){
 if(!x||x.source_app!=='kakebo'||x.target_app!=='kakebo')return false;
 if(x.resource_type==='shared_entry_mutation')return ledgerEntries.has(x.operation);
 if(x.resource_type==='finance_entry')return x.operation==='finance.entry.create';
 // A prepaid spend is an expense entry; a top-up is an asset movement and is excluded.
 return x.resource_type==='prepaid_action'&&x.operation==='finance.prepaid.spend';
}
export const ownerReviewSql=` AND source_app='kakebo' AND target_app='kakebo'
 AND ((resource_type='shared_entry_mutation' AND operation IN
 ('finance.entry.create','finance.entry.update','finance.entry.delete','finance.entry.restore'))
 OR (resource_type='finance_entry' AND operation='finance.entry.create')
 OR (resource_type='prepaid_action' AND operation='finance.prepaid.spend'))`;
