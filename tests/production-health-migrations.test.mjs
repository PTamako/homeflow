import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {verifiedDatabase} from '../worker/security.js'

const extra={finance_migrations_ready:8,recent_migrations_ready:5,prepaid_alert_migrations_ready:2,credit_card_alert_migration_ready:1,credit_card_alert_columns_ready:7,credit_card_alert_index_ready:1,
 reminder_columns_ready:2,reminder_guard_triggers_ready:3,
 finance_tables_ready:15,finance_indexes_ready:8,finance_triggers_ready:8,
 coupon_tables_ready:2,coupon_triggers_ready:5,travel_triggers_ready:2,
 monthly_triggers_ready:5,savings_triggers_ready:4,points_triggers_ready:10,
 rewards_tables_ready:5,rewards_triggers_ready:4}
function dbFor(overrides={}){
 const rows={database_name:'homeflow',baseline_ready:1,...extra,...overrides}
 const statements=[]
 const db={prepare(sql){statements.push(sql);return {first:async()=>new Proxy(rows,{
  get(target,key){return key in target?target[key]:1}
 })}}}
 return {db,statements}
}
test('quick preflight requires ALL 0061–0065 production migrations',async()=>{
 const live=dbFor()
 assert.equal(await verifiedDatabase({APP_ENV:'production',DB:live.db},{quick:true}),true)
 for(const migration of ['0061_hidden_deleted_shared_approval_history.sql',
   '0062_dismissed_applied_approval_history.sql',
   '0063_expand_applied_ledger_approval_dismissal.sql',
   '0064_reminder_only_no_points.sql',
   '0065_extend_active_sessions_to_30_days.sql'])
   assert.ok(live.statements[0].includes(migration),migration)
 const missing=dbFor({recent_migrations_ready:4})
 assert.equal(await verifiedDatabase({APP_ENV:'production',DB:missing.db},{quick:true}),false)
})
test('health check fails closed on missing reminder-only columns or scoring guards',async()=>{
 const live=dbFor()
 assert.equal(await verifiedDatabase({APP_ENV:'production',DB:live.db}),true)
 assert.ok(live.statements[0].includes("pragma_table_info('tasks')"))
 assert.ok(live.statements[0].includes("instr(sql,'reminder_only')"))
 for(const missingField of ['recent_migrations_ready','reminder_columns_ready','reminder_guard_triggers_ready']){
  const broken=dbFor({[missingField]:0})
  assert.equal(await verifiedDatabase({APP_ENV:'production',DB:broken.db}),false,missingField)
 }
})

test('0068 migration and its actual delivery schema are required by production health',async()=>{
 const sqlite=new DatabaseSync(':memory:')
 try{
  const manifest=readFileSync(new URL('../scripts/check_migrations.py',import.meta.url),'utf8')
  const block=manifest.split('MIGRATIONS=[')[1].split(']')[0]
  const names=[...block.matchAll(/"(\d{4}_[^"]+\.sql)"/g)].map(x=>x[1])
  for(const name of names)
   sqlite.exec(readFileSync(new URL('../migrations/'+name,import.meta.url),'utf8'))
  sqlite.exec("INSERT INTO environment_identity(key,database_name) VALUES('current','homeflow')")
  sqlite.exec('CREATE TABLE d1_migrations(name TEXT PRIMARY KEY)')
  for(const name of names)sqlite.prepare('INSERT INTO d1_migrations VALUES(?)').run(name)
  // A new binding handle forces a fresh preflight after each deliberate break.
  let lastSql=''
  const env=()=>({APP_ENV:'production',DB:{prepare(sql){
   lastSql=sql
   return{first:async()=>sqlite.prepare(sql).get()}
  }}})
  assert.equal(await verifiedDatabase(env(),{quick:true}),true)
  assert.equal(await verifiedDatabase(env()),true)
  const schemaScans=sqlite.prepare('EXPLAIN QUERY PLAN '+lastSql).all()
   .filter(row=>/\bSCAN sqlite_master\b/i.test(row.detail))
  assert.equal(schemaScans.length,1,'deep health must scan schema objects once, not once per guard')
  sqlite.exec("DELETE FROM d1_migrations WHERE name='0068_credit_card_spending_alert_deliveries.sql'")
  assert.equal(await verifiedDatabase(env(),{quick:true}),false,'hot path must reject missing migration')
  assert.equal(await verifiedDatabase(env()),false,'health must reject missing migration')
  sqlite.exec("INSERT INTO d1_migrations VALUES('0068_credit_card_spending_alert_deliveries.sql')")
  sqlite.exec('SAVEPOINT delivery_schema')
  sqlite.exec('DROP INDEX idx_credit_card_alert_deliveries_owner')
  assert.equal(await verifiedDatabase(env()),false,'a recorded migration is not enough without the index')
  sqlite.exec('ROLLBACK TO delivery_schema')
  sqlite.exec('DROP TABLE credit_card_spending_alert_deliveries')
  assert.equal(await verifiedDatabase(env()),false,'a recorded migration is not enough without the table')
  sqlite.exec('ROLLBACK TO delivery_schema')
  assert.equal(await verifiedDatabase(env()),true)
  for(const [type,name] of [
   ['TRIGGER','points_task_completed'],
   ['TRIGGER','trg_household_approval_owner_review'],
   ['VIEW','dual_completion_splits'],
   ['INDEX','idx_today_actions_original'],
   ['TABLE','member_revisions']
  ]){
   sqlite.exec(`DROP ${type} ${name}`)
   assert.equal(await verifiedDatabase(env()),false,`${name} must still fail closed`)
   sqlite.exec('ROLLBACK TO delivery_schema')
  }
  sqlite.exec(`DROP VIEW monthly_achievement_eligible;
   CREATE VIEW monthly_achievement_eligible AS SELECT 1 AS stale_definition`)
  assert.equal(await verifiedDatabase(env()),false,'object names cannot substitute for validated view definitions')
  sqlite.exec('ROLLBACK TO delivery_schema')
  assert.equal(await verifiedDatabase(env()),true)
 }finally{sqlite.close()}
})
