import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {backupRoute} from '../worker/backup.js'

function fixture(){
  const sqlite=new DatabaseSync(':memory:')
  sqlite.exec(`
    CREATE TABLE family_profiles(id TEXT,type TEXT,display_name TEXT,birthday TEXT,relation TEXT,
      adopted_on TEXT,weight_grams INTEGER,notes TEXT,household_id TEXT,archived_at TEXT);
    CREATE TABLE tasks(id TEXT,title TEXT,notes TEXT,visibility TEXT,due_on TEXT,completed_at TEXT,
      created_at TEXT,household_id TEXT,deleted_at TEXT,creator_user_id TEXT);
    CREATE TABLE trips(id TEXT,household_id TEXT,created_by TEXT,visibility TEXT,plan_json TEXT);
    CREATE TABLE today_plan_actions(kind TEXT,source_id TEXT,original_on TEXT,title TEXT,
      action TEXT,postponed_to TEXT,acted_at TEXT,household_id TEXT,acted_by TEXT);
  `)
  for(const table of ['anniversaries','routines','wishes','goals','shopping_items','memories','pet_health_records'])
    sqlite.exec(`CREATE TABLE ${table}(id TEXT,household_id TEXT,created_by TEXT,visibility TEXT,deleted_at TEXT)`)
  const plan={format:'homeflow.trip',schemaVersion:1,trip:{
    days:[{items:[{externalId:'day-shared',title:'Visible day'}]}],
    tasks:[
      {externalId:'task-shared',title:'Visible task',visibility:'household'},
      {externalId:'task-private',title:'SECRET_PRIVATE_TASK',visibility:'private'},
      {externalId:'task-selected',title:'SECRET_SELECTED_TASK',visibility:'selected_members'},
    ],
    packingLists:[
      {externalId:'bag-shared',visibility:'household',items:[{externalId:'pack-shared',label:'Visible packing'}]},
      {externalId:'bag-private',visibility:'private',items:[{externalId:'pack-private',label:'SECRET_PRIVATE_PACKING'}]},
      {externalId:'bag-selected',visibility:'selected_members',items:[{externalId:'pack-selected',label:'SECRET_SELECTED_PACKING'}]},
    ],
    bookings:[
      {externalId:'book-shared',title:'Visible booking',visibility:'household'},
      {externalId:'book-private',title:'SECRET_PRIVATE_BOOKING',visibility:'private'},
      {externalId:'book-selected',title:'SECRET_SELECTED_BOOKING',visibility:'selected_members'},
    ],
    reminders:[{target:'task-shared'},{target:'task-private'},{target:'task-selected'},
      {target:'pack-shared'},{target:'pack-private'},{target:'pack-selected'}],
  }}
  const raw=JSON.stringify(plan)
  const insert=sqlite.prepare('INSERT INTO trips VALUES(?,?,?,?,?)')
  insert.run('shared','home','alice','household',raw)
  insert.run('private','home','alice','private',raw)
  insert.run('foreign','other-home','alice','household',raw)
  insert.run('legacy','home','alice','household','{"private":"SECRET_MALFORMED"')
  const db={prepare(sql){const st=sqlite.prepare(sql);let args=[];return{
    bind(...values){args=values;return this},async all(){return{results:st.all(...args)}}
  }},batch(statements){return Promise.all(statements.map(st=>st.all()))}}
  const exportFor=async user=>{
    const response=await backupRoute(new Request('https://homeflow.invalid/api/export'),db,
      {household_id:'home',user_id:user})
    assert.equal(response.status,200)
    return response.json()
  }
  return{sqlite,raw,exportFor}
}

test('JSON backup excludes another member\'s private and selected-member trip content',async()=>{
  const {sqlite,exportFor}=fixture()
  try{
    const before=sqlite.prepare('SELECT * FROM trips ORDER BY id').all()
    const result=await exportFor('bob')
    assert.deepEqual(result.records.trips.map(row=>row.id),['shared','legacy'])
    assert.doesNotMatch(JSON.stringify(result),/SECRET_/)
    const plan=JSON.parse(result.records.trips[0].plan_json).trip
    assert.deepEqual(plan.tasks.map(x=>x.externalId),['task-shared'])
    assert.deepEqual(plan.packingLists.map(x=>x.externalId),['bag-shared'])
    assert.deepEqual(plan.bookings.map(x=>x.externalId),['book-shared'])
    assert.deepEqual(plan.reminders.map(x=>x.target),['task-shared','pack-shared'])
    assert.equal(result.records.trips[1].plan_json,null)
    assert.deepEqual(sqlite.prepare('SELECT * FROM trips ORDER BY id').all(),before)
  }finally{sqlite.close()}
})

test('trip creator keeps the complete original plan in JSON backup',async()=>{
  const {sqlite,raw,exportFor}=fixture()
  try{
    const result=await exportFor('alice')
    assert.deepEqual(result.records.trips.map(row=>row.id),['shared','private','legacy'])
    assert.equal(result.records.trips[0].plan_json,raw)
    assert.equal(result.records.trips[1].plan_json,raw)
    assert.match(result.records.trips[2].plan_json,/SECRET_MALFORMED/)
  }finally{sqlite.close()}
})
