import test from 'node:test';
import assert from 'node:assert/strict';
import {migrateState} from '../../src/state/state-v2.mjs';
import {habitMetrics,dailyHabitScore,compareHabitPeriods,strictLikeForLike} from '../../src/kpi/habits.mjs';
import {addDays,daysBetween,calendarDays,periodRange,equalElapsedRanges} from '../../src/kpi/calendar.mjs';
const R=(start,end)=>({start,end});
const today='2027-01-04',range=R('2027-01-01','2027-01-04');
const raw=()=>({habits:[
  {id:'a',name:'A',options:[{id:'p',label:'Positive',points:2},{id:'z',label:'Zero',points:0}]},
  {id:'b',name:'B',options:[{id:'p',label:'Negative',points:-1}]}
],entries:{'2027-01-01':{a:'p',b:'p'},'2027-01-02':{a:'z'}},happiness:{'2027-01-03':7}});
const state=()=>migrateState(raw()).state;
test('K01–06 signed/zero/missing, independent hand oracle',()=>{
  const x=habitMetrics(state(),range,{today});
  assert.equal(x.score,1);assert.equal(x.average,0.5);assert.equal(x.observedDays,2);assert.equal(x.coverage,2/3);
  assert.deepEqual(x.daily.map(d=>[d.status,d.score,d.cumulative]),[['complete',1,1],['complete',0,1],['missing',null,null]]);
  assert.deepEqual(x.frequencyByHabit,[{habitId:'a',days:2},{habitId:'b',days:1}]);
  assert.equal(x.scoreableDays,2);assert.equal(x.knownEntries,3);assert.equal(x.today,null);
});
test('filter uses scoped denominator and habit+option identity not option ID alone',()=>{
  const x=habitMetrics(state(),range,{today,filter:{optionRefs:[{habitId:'b',optionId:'p'}]}});
  assert.equal(x.score,-1);assert.equal(x.average,-1);assert.equal(x.observedDays,1);assert.equal(x.coverage,1/3);
  assert.deepEqual(x.frequencyByOption,[{habitId:'b',optionId:'p',days:1}]);
  const empty=habitMetrics(state(),range,{today,filter:{habitIds:[]}});
  assert.equal(empty.score,null);assert.equal(empty.average,null);assert.equal(empty.coverage,0);
});
test('unknown points block official score, distinct from missing; cumulative never resumes as known',()=>{
  const x=raw();x.entries['2027-01-02'].b='missing';x.entries['2027-01-03']={a:'p'};
  const m=habitMetrics(migrateState(x).state,range,{today});
  assert.equal(m.status,'incomplete');assert.equal(m.score,null);assert.equal(m.average,null);
  assert.equal(m.knownSubtotal,3);assert.equal(m.observedDays,3);assert.equal(m.unknownDays,1);assert.equal(m.scoreableDays,2);
  assert.deepEqual(m.daily.map(d=>d.cumulative),[1,null,null]);assert.equal(m.daily[2].knownCumulative,3);
  assert.equal(habitMetrics(migrateState(x).state,range,{today,filter:{habitIds:['a']}}).score,4);
});
test('no records versus explicit zero, unknown-only, happiness-only',()=>{
  const s=state();assert.equal(dailyHabitScore(s,'2027-01-02',{today}).score,0);
  assert.equal(dailyHabitScore(s,'2027-01-03',{today}).status,'missing');
  const x=raw();x.entries={'2027-01-01':{a:'absent'}};
  const m=habitMetrics(migrateState(x).state,range,{today});
  assert.equal(m.score,null);assert.equal(m.knownSubtotal,null);assert.equal(m.observedDays,1);
});
test('today is provisional, future excluded and empty elapsed coverage null',()=>{
  const x=raw();x.entries[today]={a:'p'};x.entries['2027-01-05']={a:'p'};
  const s=migrateState(x).state;
  const m=habitMetrics(s,R('2027-01-01','2027-01-06'),{today});
  assert.equal(m.score,1);assert.equal(m.calendarDays,3);assert.equal(m.today.score,2);assert.ok(m.today.provisional);
  const zero=habitMetrics(s,R(today,'2027-01-06'),{today});assert.equal(zero.coverage,null);
  assert.throws(()=>dailyHabitScore(s,'2027-01-05',{today}),/FUTURE_DAY/);
});
test('civil date arithmetic DST/leap/year/month/ISO week and rolling90',()=>{
  assert.equal(addDays('2027-03-28',1),'2027-03-29');assert.equal(daysBetween('2027-03-27','2027-03-29'),2);
  assert.equal(daysBetween('2027-10-30','2027-11-01'),2);
  assert.equal(addDays('2024-02-28',1),'2024-02-29');assert.equal(addDays('2027-12-31',1),'2028-01-01');
  assert.deepEqual(periodRange('week','2027-01-01'),R('2026-12-28','2027-01-04'));
  assert.deepEqual(periodRange('month','2027-02-20'),R('2027-02-01','2027-03-01'));
  assert.equal(calendarDays(periodRange('rolling90',today)).length,90);
  assert.throws(()=>calendarDays(R('2027-01-02','2027-01-01')),/INVALID_RANGE/);
});
test('ongoing comparison matches completed elapsed days and shorter prior period',()=>{
  const c=R('2027-03-01','2027-04-01'),p=R('2027-02-01','2027-03-01');
  const w=equalElapsedRanges(c,p,'2027-03-31');
  assert.equal(w.days,28);assert.deepEqual(w.current,R('2027-03-01','2027-03-29'));
  const x=compareHabitPeriods(state(),R('2027-01-01','2027-02-01'),R('2026-12-01','2027-01-01'),{today});
  assert.equal(x.windows.mode,'equal_elapsed_days');assert.deepEqual(x.windows.lengths,{current:3,previous:3});assert.equal(x.current.score,1);
  assert.equal(x.previous.score,null);assert.equal(x.scoreDifference,null);
  const full=compareHabitPeriods(state(),c,p,{today:'2027-04-01'});assert.deepEqual(full.windows.lengths,{current:31,previous:28});
});
function captured(s,day,h,option,point,rev){
  s.entries[day]??={};
  s.entries[day][h]={day,habitId:h,optionId:option,pointsSnapshot:point,habitNameSnapshot:h,optionLabelSnapshot:option,categorySnapshot:null,
   optionRevision:rev,capturedAt:day+'T12:00:00Z',source:'manual',provenance:{points:'captured',habitName:'captured',optionLabel:'captured',category:'unknown'},issues:[]};
}
test('strict LFL common observed revisions and exact weights; overall kept, unknown legacy excluded',()=>{
  const s=state();
  captured(s,'2026-12-31','a','p',2,1);captured(s,'2027-01-01','a','p',2,1);
  captured(s,'2026-12-31','b','p',-1,1);captured(s,'2027-01-01','b','p',-2,2);
  delete s.entries['2027-01-02'].a;
  const x=strictLikeForLike(s,R('2027-01-01','2027-01-04'),R('2026-12-30','2027-01-01'),{today});
  assert.deepEqual(x.includedHabits,['a']);assert.ok(x.excludedHabits[0].reasons.includes('VERSION_CHANGED'));
  assert.equal(x.current.score,2);assert.equal(x.previous.score,2);assert.equal(x.overall.current.score,0);
  const legacy=strictLikeForLike(state(),R('2027-01-02','2027-01-04'),R('2027-01-01','2027-01-02'),{today});
  assert.equal(legacy.current.score,null);assert.ok(legacy.excludedHabits.length>0);
});
test('LFL excludes whole habit when a selected option is only observed in one period',()=>{
  const s=state();captured(s,'2026-12-31','a','p',2,1);captured(s,'2027-01-01','a','p',2,1);
  captured(s,'2027-01-02','a','z',0,1);
  const x=strictLikeForLike(s,range,R('2026-12-29','2027-01-01'),{today,filter:{habitIds:['a']}});
  assert.deepEqual(x.includedHabits,[]);assert.ok(x.excludedHabits[0].reasons.includes('OPTION_NOT_OBSERVED_IN_BOTH'));
  const scoped=strictLikeForLike(s,range,R('2026-12-29','2027-01-01'),{today,filter:{optionRefs:[{habitId:'a',optionId:'p'}]}});
  assert.deepEqual(scoped.includedHabits,['a']);
});
test('LFL provisional today requires same verified option revision and weight',()=>{
  const s=state();captured(s,'2026-12-31','a','p',2,1);captured(s,'2027-01-01','a','p',2,1);
  delete s.entries['2027-01-02'].a;
  captured(s,today,'a','z',4,2);
  const x=strictLikeForLike(s,R('2027-01-01','2027-01-05'),R('2026-12-29','2027-01-01'),{today,filter:{habitIds:['a']}});
  assert.deepEqual(x.includedHabits,['a']);assert.equal(x.provisionalToday.score,null);assert.equal(x.provisionalToday.excludedUnverifiedEntries,1);
  captured(s,today,'a','p',2,1);
  const y=strictLikeForLike(s,R('2027-01-01','2027-01-05'),R('2026-12-29','2027-01-01'),{today,filter:{habitIds:['a']}});
  assert.equal(y.provisionalToday.score,2);assert.equal(y.provisionalToday.excludedUnverifiedEntries,0);
});
