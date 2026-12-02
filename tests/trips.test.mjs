import assert from 'node:assert/strict'
import test from 'node:test'
import {validatedTripPayload} from '../worker/trips.js'
function payload(){
  return {format:'homeflow.trip',schemaVersion:1,importSourceId:'example-trip',
    trip:{externalId:'trip-1',title:'旅行',destination:'上海',startDate:'2026-12-20',endDate:'2026-12-26',
      timeZone:'Asia/Shanghai',participants:['adult-a'],currency:'JPY',
      budget:{amount:200000,currency:'JPY',status:'estimate'},
      days:[{date:'2026-12-20',items:[{externalId:'d1-arrival',title:'酒店入住',startTime:null,endTime:null,
        category:'lodging',bookingStatus:'not_booked',place:{name:'酒店'},verification:{status:'unverified'}}]}],
      tasks:[{externalId:'task-docs',title:'护照',dueDate:null,assignee:'adult-a',visibility:'private'}]}}
}
test('valid ChatGPT HomeFlow Trip v1 passes import validation',()=>{
  assert.equal(validatedTripPayload(payload()),null)
})
test('invalid or duplicate itinerary items rejected',()=>{
  const v=payload()
  v.trip.days[0].items.push({...v.trip.days[0].items[0]})
  assert.equal(validatedTripPayload(v),'invalid_itinerary')
})
test('out-of-range dates and money rejected',()=>{
  const v=payload()
  v.trip.days[0].date='2026-12-27'
  assert.equal(validatedTripPayload(v),'invalid_day')
  const z=payload()
  z.trip.budget.amount=-1000
  assert.equal(validatedTripPayload(z),'invalid_trip')
})
test('unknown schema versions rejected',()=>{
  const v=payload();v.schemaVersion=2
  assert.equal(validatedTripPayload(v),'invalid_header')
})

test('structured travel budget is validated without counting meal breakdown twice',()=>{
 const p=payload();Object.assign(p.trip.budget,{estimatedAmount:1500,categories:[{label:'Hotel',amount:1000,status:'confirmed'},{label:'Meals',amount:500,status:'estimate'}],dailyMeals:[{date:'2026-12-20',amount:500}],note:'Reserve'});
 assert.equal(validatedTripPayload(p),null);
 p.trip.budget.estimatedAmount=1499;assert.equal(validatedTripPayload(p),'invalid_budget');
 p.trip.budget.estimatedAmount=1500;p.trip.budget.dailyMeals[0].date='2026-12-27';assert.equal(validatedTripPayload(p),'invalid_budget');
 p.trip.budget.dailyMeals=[];p.trip.budget.categories[0].amount=-1;assert.equal(validatedTripPayload(p),'invalid_budget');
})
test('packing, tasks and bookings cannot collide with itinerary progress IDs',()=>{
 const p=payload();p.trip.packingLists=[{externalId:'pack-list',owner:'shared',items:[{externalId:'d1-arrival',label:'Cable',quantity:1}]}];
 assert.equal(validatedTripPayload(p),'invalid_packing');
 p.trip.packingLists[0].items[0].externalId='cable';assert.equal(validatedTripPayload(p),null);
 p.trip.bookings=[{externalId:'cable',title:'Hotel',kind:'hotel',status:'booked'}];assert.equal(validatedTripPayload(p),'invalid_booking');
})
