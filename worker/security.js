export const SESSION_COOKIE = '__Host-hf_session'
const encoder = new TextEncoder()
export const nowMs = () => Date.now()
export const randomToken = () => {
  const b = crypto.getRandomValues(new Uint8Array(32))
  return Array.from(b, n => n.toString(16).padStart(2, '0')).join('')
}
export const sha256 = async value => {
  const bytes = await crypto.subtle.digest('SHA-256', encoder.encode(value))
  return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('')
}
export function constantEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || !/^[0-9a-f]+$/.test(a+b)) return false
  let different = 0
  for (let i = 0; i < a.length; i++) different |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return different === 0
}
export const PASSWORD_ROUNDS = 100000
export async function hashPassword(password, salt = randomToken().slice(0,32), rounds = PASSWORD_ROUNDS) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:encoder.encode(salt),iterations:rounds}, key, 256)
  return { salt, rounds, verifier: Array.from(new Uint8Array(bits), n => n.toString(16).padStart(2, '0')).join('') }
}
export async function passwordMatches(password, user) {
  const rounds = Number(user.password_rounds) || PASSWORD_ROUNDS
  if (rounds !== 100000) return false
  const candidate = await hashPassword(password, user.password_salt, rounds)
  return constantEqualHex(candidate.verifier, user.password_verifier)
}
export function validPassword(value) {
  return typeof value === 'string' && value.length >= 12 && value.length <= 128 && encoder.encode(value).length <= 300
}
export function shortText(value, max = 120) {
  return typeof value === 'string' ? value.trim().slice(0,max + 1) : ''
}
export function validDate(value) {
  if (value === null || value === '') return true
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const x = new Date(value+'T00:00:00.000Z')
  return !Number.isNaN(x.getTime()) && x.toISOString().slice(0,10) === value
}
export const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), {
  status,
  headers:{
    'content-type':'application/json; charset=utf-8',
    'cache-control':'no-store',
    'x-content-type-options':'nosniff',
    'referrer-policy':'no-referrer',
    ...extra
  }
})
export function rejectMethod(request) {
  return json({error:'method_not_allowed'},405,{allow:'GET, POST, PATCH, DELETE'})
}
// Count the actual streamed bytes before decoding JSON, OAuth forms or the
// exact text used by a service-to-service HMAC. Content-Length is only a hint.
// Callers with an existing UTF-16 character cap use at most three bytes per
// code unit, then retain their character check to preserve valid Unicode input.
export async function readTextBody(request,maxBytes=16000) {
  const declared=request.headers.get('content-length')
  if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>maxBytes))return null
  if(!request.body)return null
  // Content-Length may be absent or false: reject excessive bytes while
  // streaming, before allocating an unbounded request body.
  const reader=request.body.getReader()
  const chunks=[]
  let size=0
  try{
    while(true){
      const {done,value}=await reader.read()
      if(done)break
      size+=value.byteLength
      if(size>maxBytes){
        await reader.cancel().catch(()=>{})
        return null
      }
      chunks.push(value)
    }
    const bytes=new Uint8Array(size)
    let offset=0
    for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength}
    return new TextDecoder('utf-8',{fatal:true}).decode(bytes)
  }catch{return null}
  finally{reader.releaseLock()}
}
export async function readBody(request) {
  const text=await readTextBody(request,16000)
  if(text===null)return null
  try{
    const value=JSON.parse(text)
    return value&&typeof value==='object'&&!Array.isArray(value)?value:null
  }catch{return null}
}
export function sameOrigin(request) {
  const origin = request.headers.get('origin')
  const site = request.headers.get('sec-fetch-site')
  return !!origin && origin === new URL(request.url).origin &&
    (!site || site === 'same-origin' || site === 'none')
}
export function cookieFrom(request) {
  const found=(request.headers.get('cookie')||'').match(/(?:^|;\s*)__Host-hf_session=([a-f0-9]{64})(?:;|$)/)
  return found?.[1]||null
}
export const cookieValue = token =>
  SESSION_COOKIE+'='+token+'; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=2592000'
export const eraseCookie = () =>
  SESSION_COOKIE+'=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0'
export async function sessionFor(request, db) {
  const token=cookieFrom(request)
  if (!token) return null
  const hash=await sha256(token)
  return db.prepare(`SELECT u.id AS user_id,u.login_name, m.household_id,m.role,
       h.display_name AS household_name
     FROM sessions s JOIN users u ON u.id=s.user_id
     JOIN household_members m ON m.user_id=u.id
     JOIN households h ON h.id=m.household_id
     WHERE s.token_hash=?1 AND s.expires_at>?2 AND u.disabled_at IS NULL LIMIT 1`)
    .bind(hash,nowMs()).first()
}
// One short-lived cache per physical binding handle: neither secrets nor user data
// are cached. A different binding or environment always forces a new identity read.
const dbIdentityCache=new WeakMap()
const DB_IDENTITY_TTL_MS=15000
// Full schema audit remains mandatory for /api/health and scheduled jobs.
// Ordinary authenticated API traffic uses a two-row indexed identity + migration
// preflight instead of scanning sqlite_master and table PRAGMAs on every isolate
// cold start. The health/deploy path still fails closed on missing triggers/views.
export async function verifiedDatabase(env,{quick=false}={}) {
  const expected=env.APP_ENV==='production'?'homeflow':env.APP_ENV==='preview'?'homeflow-preview':null
  if (!expected || !env.DB?.prepare) return false
  const now=Date.now(),cached=dbIdentityCache.get(env.DB)
  if(cached?.name===expected && cached.expiresAt>now && (quick||cached.deep))return true
  try {
    if(quick){
      const identity=await env.DB.prepare(`SELECT database_name,
        EXISTS(SELECT 1 FROM d1_migrations
          WHERE name='0052_achievement_thresholds.sql') AS baseline_ready,
        (SELECT COUNT(*) FROM d1_migrations WHERE name IN ('0053_oauth_code_exchange.sql','0054_household_approval_core.sql','0055_household_approval_execution_lease.sql','0056_document_task_apply.sql','0057_household_batch_reviews.sql','0058_cross_member_transfer_consents.sql','0059_recurring_financial_authorizations.sql','0060_recurring_execution_receipts.sql')) AS finance_migrations_ready,
        (SELECT COUNT(*) FROM d1_migrations WHERE name IN ('0061_hidden_deleted_shared_approval_history.sql','0062_dismissed_applied_approval_history.sql','0063_expand_applied_ledger_approval_dismissal.sql','0064_reminder_only_no_points.sql','0065_extend_active_sessions_to_30_days.sql')) AS recent_migrations_ready,
      (SELECT COUNT(*) FROM d1_migrations WHERE name IN ('0066_prepaid_owner_alert_observations.sql','0067_prepaid_upper_alert_observations.sql')) AS prepaid_alert_migrations_ready,
        EXISTS(SELECT 1 FROM d1_migrations WHERE name='0068_credit_card_spending_alert_deliveries.sql') AS credit_card_alert_migration_ready
        FROM environment_identity WHERE key='current' LIMIT 1`).first()
      const valid=identity?.database_name===expected && Number(identity.baseline_ready)===1 && Number(identity.finance_migrations_ready)===8 && Number(identity.recent_migrations_ready)===5 && Number(identity.prepaid_alert_migrations_ready)===2 && Number(identity.credit_card_alert_migration_ready)===1
      if(valid)dbIdentityCache.set(env.DB,{name:expected,expiresAt:now+DB_IDENTITY_TTL_MS,deep:false})
      else dbIdentityCache.delete(env.DB)
      return valid
    }
    // Evaluate every structural guard in one schema pass. Keep the same exact
    // counts and SQL-definition checks, rather than scanning sqlite_master once
    // per guard on every health request and scheduled invocation.
    const identity=await env.DB.prepare(`WITH schema_checks AS (
      SELECT COUNT(*) FILTER (WHERE type='index' AND name='idx_credit_card_alert_deliveries_owner') AS credit_card_alert_index_ready,
        COUNT(*) FILTER (WHERE type='trigger'
        AND name IN ('points_task_completed','points_routine_completed_insert','points_routine_completed_update')
        AND instr(sql,'reminder_only')>0) AS reminder_guard_triggers_ready,
        COUNT(*) FILTER (WHERE type='table' AND name IN ('oauth_authorization_codes','oauth_access_tokens','oauth_security_events','oauth_session_assertions','household_approval_requests','household_approval_events','document_task_applied_actions','household_approval_review_batches','household_cross_member_transfer_consents','household_cross_member_transfer_events','household_recurring_finance_policies','household_recurring_finance_events','household_recurring_finance_reservations','household_recurring_execution_receipts','household_recurring_execution_events')) AS finance_tables_ready,
        COUNT(*) FILTER (WHERE type='index' AND name IN ('idx_oauth_access_tokens_expiry','idx_household_approvals_pending','idx_household_approval_exec_leases','idx_document_task_applied_household','idx_review_batch_owner','idx_cross_transfer_consent_status','idx_recurring_policy_status','idx_recurring_execution_applied_household')) AS finance_indexes_ready,
        COUNT(*) FILTER (WHERE type='trigger' AND name IN ('trg_household_approval_owner_review','trg_approval_execution_claim_requires_nonce','trg_document_task_record_applied','trg_review_batch_full_preflight','trg_cross_transfer_consent_status_guard','trg_recurring_policy_transition','trg_recurring_execution_receipt_guard','trg_recurring_execution_auto_audit')) AS finance_triggers_ready,
        COUNT(*) FILTER (WHERE type='trigger' AND name='points_adjust_new_completion' AND instr(sql,'WHEN NEW.kind IN (''task'',''routine'')')>0) AS oneoff_rule_ready,
        COUNT(*) FILTER (WHERE type='view' AND name='monthly_achievement_eligible'
        AND instr(sql,'''master'',35,''tasks'',30')>0
        AND instr(sql,'''pet'',45,''pet'',15')>0
        AND instr(sql,'''streak'',60,''streak'',14')>0) AS achievement_rules_ready,
        COUNT(*) FILTER (WHERE type='table' AND name='notification_inbox'
        AND instr(sql,'''quiet''')>0 AND instr(sql,'''app_only''')>0) AS delivery_state_ready,
        COUNT(*) FILTER (WHERE type='table' AND name IN ('lottery_coupons','reward_coupon_discounts')) AS coupon_tables_ready,
        COUNT(*) FILTER (WHERE type='trigger' AND name IN ('lottery_coupon_granted','lottery_ticket_guard','lottery_ticket_claim','reward_shop_coupon_guard','reward_shop_coupon_claim')) AS coupon_triggers_ready,
        COUNT(*) FILTER (WHERE type='view' AND name='trip_completion_rewards') AS travel_view_ready,
        COUNT(*) FILTER (WHERE type='table' AND name='trip_reward_events') AS travel_events_ready,
        COUNT(*) FILTER (WHERE type='trigger' AND name IN
       ('trip_reward_award_on_completion','trip_reward_reverse_on_reopen')) AS travel_triggers_ready,
        COUNT(*) FILTER (WHERE type='index'
       AND name='idx_today_actions_original') AS action_index_ready,
        COUNT(*) FILTER (WHERE type='table'
       AND name='household_revisions') AS sync_table_ready,
        COUNT(*) FILTER (WHERE type='table'
       AND name='member_revisions') AS member_sync_ready,
        COUNT(*) FILTER (WHERE type='table'
       AND name='routine_occurrence_assignments') AS routine_assignments_ready,
        COUNT(*) FILTER (WHERE type='index'
       AND name='idx_routine_assignment_due') AS routine_assignment_index_ready,
        COUNT(*) FILTER (WHERE type='view' AND name='dual_completion_splits') AS joint_credits_ready,
        COUNT(*) FILTER (WHERE type='view' AND name='shopping_joint_credits') AS shopping_joint_ready,
        COUNT(*) FILTER (WHERE type='view'
       AND name='monthly_achievement_credits') AS achievement_credits_ready,
        COUNT(*) FILTER (WHERE type='table' AND name='monthly_achievement_awards') AS monthly_awards_ready,
        COUNT(*) FILTER (WHERE type='trigger' AND name LIKE 'monthly_achievement_%') AS monthly_triggers_ready,
        COUNT(*) FILTER (WHERE type='table' AND name='goal_completion_rewards') AS savings_rewards_ready,
        COUNT(*) FILTER (WHERE type='trigger' AND name IN
        ('points_goal_met','points_goal_reopened','points_goal_hidden','points_goal_restored')) AS savings_triggers_ready,
        COUNT(*) FILTER (WHERE type='table'
       AND name='completion_points') AS points_table_ready,
        COUNT(*) FILTER (WHERE type='trigger' AND name IN
       ('points_task_completed','points_task_reopened','points_task_visibility',
        'points_task_permanent_delete','points_routine_completed_insert',
        'points_routine_completed_update','points_routine_reopened',
        'points_routine_mark_deleted','points_routine_visibility',
        'points_routine_permanent_delete')) AS points_triggers_ready,
        COUNT(*) FILTER (WHERE type='table' AND name IN
       ('reward_items','reward_redemptions','weekly_challenge_awards',
        'reward_group_orders','reward_group_contributions')) AS rewards_tables_ready,
        COUNT(*) FILTER (WHERE type='trigger' AND name IN
       ('rewards_weekly_points_earned','rewards_weekly_points_revoked',
        'rewards_seed_new_household','rewards_group_funded')) AS rewards_triggers_ready
      FROM sqlite_master
    )
    SELECT database_name,
      (SELECT COUNT(*) FROM d1_migrations WHERE name IN ('0053_oauth_code_exchange.sql','0054_household_approval_core.sql','0055_household_approval_execution_lease.sql','0056_document_task_apply.sql','0057_household_batch_reviews.sql','0058_cross_member_transfer_consents.sql','0059_recurring_financial_authorizations.sql','0060_recurring_execution_receipts.sql')) AS finance_migrations_ready,
      (SELECT COUNT(*) FROM d1_migrations WHERE name IN ('0061_hidden_deleted_shared_approval_history.sql','0062_dismissed_applied_approval_history.sql','0063_expand_applied_ledger_approval_dismissal.sql','0064_reminder_only_no_points.sql','0065_extend_active_sessions_to_30_days.sql')) AS recent_migrations_ready,
      (SELECT COUNT(*) FROM d1_migrations WHERE name IN ('0066_prepaid_owner_alert_observations.sql','0067_prepaid_upper_alert_observations.sql')) AS prepaid_alert_migrations_ready,
      EXISTS(SELECT 1 FROM d1_migrations WHERE name='0068_credit_card_spending_alert_deliveries.sql') AS credit_card_alert_migration_ready,
      (SELECT COUNT(*) FROM pragma_table_info('credit_card_spending_alert_deliveries')
        WHERE name IN ('household_id','recipient_user_id','alert_key','triggered_on','period_end','inbox_registered','notified_at')) AS credit_card_alert_columns_ready,
      schema_checks.credit_card_alert_index_ready AS credit_card_alert_index_ready,
      (SELECT COUNT(*) FROM pragma_table_info('tasks') WHERE name='reminder_only') +
      (SELECT COUNT(*) FROM pragma_table_info('routines') WHERE name='reminder_only') AS reminder_columns_ready,
      schema_checks.reminder_guard_triggers_ready AS reminder_guard_triggers_ready,
      schema_checks.finance_tables_ready AS finance_tables_ready,
      schema_checks.finance_indexes_ready AS finance_indexes_ready,
      schema_checks.finance_triggers_ready AS finance_triggers_ready,
      (SELECT COUNT(*) FROM d1_migrations
       WHERE name='0046_reward_wish_savings_credit.sql') AS required_migration_ready,
      (SELECT COUNT(*) FROM d1_migrations WHERE name='0047_anniversary_archive.sql') AS anniversary_migration_ready,
      (SELECT COUNT(*) FROM d1_migrations WHERE name='0048_oneoff_five_points.sql') AS oneoff_migration_ready,
      schema_checks.oneoff_rule_ready AS oneoff_rule_ready,
      (SELECT COUNT(*) FROM pragma_table_info('anniversaries') WHERE name='archived_at') AS anniversary_archive_ready,
      (SELECT COUNT(*) FROM d1_migrations WHERE name='0041_household_lottery.sql') AS lottery_migration_ready,
      (SELECT COUNT(*) FROM d1_migrations WHERE name='0049_lottery_balanced_coupons.sql') AS coupon_migration_ready,
      (SELECT COUNT(*) FROM d1_migrations WHERE name='0050_notification_delivery_state.sql') AS delivery_migration_ready,
      (SELECT COUNT(*) FROM d1_migrations WHERE name='0051_private_media_cleanup.sql') AS media_migration_ready,
      (SELECT COUNT(*) FROM d1_migrations WHERE name='0052_achievement_thresholds.sql') AS achievement_migration_ready,
      schema_checks.achievement_rules_ready AS achievement_rules_ready,
      (SELECT COUNT(*) FROM pragma_table_info('media_assets') WHERE name='deleted_at') AS media_deleted_ready,
      schema_checks.delivery_state_ready AS delivery_state_ready,
      schema_checks.coupon_tables_ready AS coupon_tables_ready,
      schema_checks.coupon_triggers_ready AS coupon_triggers_ready,
       (SELECT COUNT(*) FROM pragma_table_info('reward_redemptions') WHERE name='goal_credit_yen') AS reward_credit_ready,
      schema_checks.travel_view_ready AS travel_view_ready,
      schema_checks.travel_events_ready AS travel_events_ready,
      schema_checks.travel_triggers_ready AS travel_triggers_ready,
      schema_checks.action_index_ready AS action_index_ready,
      schema_checks.sync_table_ready AS sync_table_ready,
      schema_checks.member_sync_ready AS member_sync_ready,
      (SELECT COUNT(*) FROM pragma_table_info('notification_inbox')
       WHERE name='last_completion_key') AS completion_read_ready,
      (SELECT COUNT(*) FROM pragma_table_info('goal_period_settlements')
       WHERE name='settlement_origin') AS settlement_origin_ready,
      schema_checks.routine_assignments_ready AS routine_assignments_ready,
      schema_checks.routine_assignment_index_ready AS routine_assignment_index_ready,
      schema_checks.joint_credits_ready AS joint_credits_ready,
      schema_checks.shopping_joint_ready AS shopping_joint_ready,
      (SELECT COUNT(*) FROM pragma_table_info('shopping_items') WHERE name='second_assignee_user_id') AS shopping_second_ready,
      (SELECT COUNT(*) FROM pragma_table_info('tasks') WHERE name='second_assignee_user_id') AS second_assignee_ready,
      (SELECT COUNT(*) FROM pragma_table_info('routine_occurrence_assignments') WHERE name='second_assignee_user_id') AS routine_second_ready,
      schema_checks.achievement_credits_ready AS achievement_credits_ready,
      schema_checks.monthly_awards_ready AS monthly_awards_ready,
      schema_checks.monthly_triggers_ready AS monthly_triggers_ready,
      schema_checks.savings_rewards_ready AS savings_rewards_ready,
      schema_checks.savings_triggers_ready AS savings_triggers_ready,
      schema_checks.points_table_ready AS points_table_ready,
      schema_checks.points_triggers_ready AS points_triggers_ready,
      schema_checks.rewards_tables_ready AS rewards_tables_ready,
      schema_checks.rewards_triggers_ready AS rewards_triggers_ready
      FROM environment_identity CROSS JOIN schema_checks WHERE key='current' LIMIT 1`).first()
    const valid=identity?.database_name===expected &&
      Number(identity.finance_migrations_ready)===8 &&
      Number(identity.recent_migrations_ready)===5 && Number(identity.prepaid_alert_migrations_ready)===2 &&
      Number(identity.credit_card_alert_migration_ready)===1 && Number(identity.credit_card_alert_columns_ready)===7 &&
      Number(identity.credit_card_alert_index_ready)===1 &&
      Number(identity.reminder_columns_ready)===2 &&
      Number(identity.reminder_guard_triggers_ready)===3 &&
      Number(identity.finance_tables_ready)===15 &&
      Number(identity.finance_indexes_ready)===8 &&
      Number(identity.finance_triggers_ready)===8 &&
      Number(identity.required_migration_ready)===1 &&
       Number(identity.anniversary_migration_ready)===1 &&
       Number(identity.oneoff_migration_ready)===1 &&
       Number(identity.oneoff_rule_ready)===1 &&
       Number(identity.anniversary_archive_ready)===1 &&
      Number(identity.lottery_migration_ready)===1 &&
      Number(identity.coupon_migration_ready)===1 &&
      Number(identity.delivery_migration_ready)===1 &&
      Number(identity.media_migration_ready)===1 &&
      Number(identity.achievement_migration_ready)===1 &&
      Number(identity.achievement_rules_ready)===1 &&
      Number(identity.media_deleted_ready)===1 &&
      Number(identity.delivery_state_ready)===1 &&
      Number(identity.coupon_tables_ready)===2 &&
      Number(identity.coupon_triggers_ready)===5 &&
       Number(identity.reward_credit_ready)===1 &&
      Number(identity.travel_view_ready)===1 &&
      Number(identity.travel_events_ready)===1 &&
      Number(identity.travel_triggers_ready)===2 &&
      Number(identity.joint_credits_ready)===1 &&
      Number(identity.shopping_joint_ready)===1 &&
      Number(identity.shopping_second_ready)===1 &&
      Number(identity.second_assignee_ready)===1 &&
      Number(identity.routine_second_ready)===1 &&
      Number(identity.action_index_ready)===1 &&
      Number(identity.sync_table_ready)===1 &&
      Number(identity.member_sync_ready)===1 &&
      Number(identity.completion_read_ready)===1 &&
      Number(identity.settlement_origin_ready)===1 &&
      Number(identity.routine_assignments_ready)===1 &&
      Number(identity.routine_assignment_index_ready)===1 &&
      Number(identity.achievement_credits_ready)===1 &&
      Number(identity.monthly_awards_ready)===1 &&
      Number(identity.monthly_triggers_ready)===5 &&
      Number(identity.savings_rewards_ready)===1 &&
      Number(identity.savings_triggers_ready)===4 &&
      Number(identity.points_table_ready)===1 &&
      Number(identity.points_triggers_ready)===10 &&
      Number(identity.rewards_tables_ready)===5 &&
      Number(identity.rewards_triggers_ready)===4
    if(valid)dbIdentityCache.set(env.DB,{name:expected,expiresAt:now+DB_IDENTITY_TTL_MS,deep:true})
    else dbIdentityCache.delete(env.DB)
    return valid
  }catch{dbIdentityCache.delete(env.DB);return false}
}
export function isValidLogin(login) {
  if(typeof login!=='string')return false
  // Keep existing 3–36 character usernames working unchanged.
  if(/^[a-zA-Z0-9._-]{3,36}$/.test(login))return true
  // Also allow an email as a login identifier. This is NOT email ownership verification.
  if(login.length>254||login.length<3)return false
  const parts=login.split('@')
  if(parts.length!==2)return false
  const [local,domain]=parts
  if(!local||local.length>64||local.startsWith('.')||local.endsWith('.')||local.includes('..'))return false
  if(!/^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local))return false
  if(!domain||domain.length>253||!domain.includes('.'))return false
  const labels=domain.split('.')
  return labels.every(label=>label.length<=63&&
    /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(label))
    &&labels[labels.length-1].length>=2
}
export const iso = () => new Date().toISOString()
