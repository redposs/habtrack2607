import test from 'node:test';
import assert from 'node:assert/strict';
import {migrateState} from '../../src/state/state-v2.mjs';
import {happinessMetrics,happinessReference,insightGroups,presenceGroups,KPI_START_VALUES} from '../../src/kpi/wellbeing-insights.mjs';
const R=(start,end)=>({start,end}),today='2027-01-07';
const s=migrateState({habits:[{id:'a',name:'A',options:[{id:'p',label:'Recorded',points:0}]}],
 entries:{'2027-01-02':{a:'p'}},happiness:{'2026-12-31':4,'2027-01-02':6,'2027-01-04':8,'2027-01-07':10}}).state;
test('rolling Happiness calendar window and min3, today separate, null not 0',()=>{
 const x=happinessMetrics(s,R('2027-01-01','2027-01-08'),{today});
 assert.equal(KPI_START_VALUES.happinessMin,3);assert.equal(x.daily[1].rolling7,null);assert.equal(x.daily[1].n,2);
 assert.equal(x.daily[3].rolling7,6);assert.equal(x.n,2);assert.equal(x.average,7);assert.equal(x.distribution[5].days,1);
 assert.equal(x.today.value,10);assert.ok(x.today.provisional);assert.equal(x.today.rolling7,8);
});
test('configurable threshold and historical references exclude lookahead',()=>{
 const x=happinessMetrics(s,R('2027-01-01','2027-01-04'),{today,minObservations:2});
 assert.equal(x.daily[1].rolling7,5);assert.equal(happinessReference(s,R('2026-12-30','2027-01-04'),{before:'2027-01-04'}).mean,5);
 assert.equal(happinessReference(s,R('2026-12-30','2027-01-04'),{before:'2027-01-04',mode:'same_weekday'}).mean,null);
 assert.throws(()=>happinessReference(s,R('2026-12-30','2027-01-05'),{before:'2027-01-04'}),/LOOKAHEAD_REFERENCE/);
});
test('explicit yes/no separate unknown, insufficient groups suppress difference',()=>{
 const groups={'2027-01-01':'yes','2027-01-02':'yes','2027-01-03':'no','2027-01-04':'unknown'};
 const targets={'2027-01-01':6,'2027-01-02':8,'2027-01-03':4,'2027-01-04':9};
 const x=insightGroups({groups,targets,today,range:R('2027-01-01','2027-01-05')});
 assert.equal(x.groups.yes.n,2);assert.equal(x.groups.no.n,1);assert.equal(x.excluded.unknownGroup,1);assert.equal(x.difference,null);
 const y=insightGroups({groups,targets,today,range:R('2027-01-01','2027-01-05'),minGroup:1});
 assert.equal(y.groups.yes.mean,7);assert.equal(y.groups.no.mean,4);assert.equal(y.difference,3);assert.equal(y.causalClaim,false);
});
test('lag1 pairwise complete within period, today provisional and zero valid',()=>{
 const groups={'2027-01-01':'yes','2027-01-02':'no','2027-01-03':'yes','2027-01-06':'no','2027-01-07':'yes'};
 const targets={'2027-01-02':0,'2027-01-03':2,'2027-01-04':null,'2027-01-07':8,'2027-01-08':9};
 const r=insightGroups({groups,targets,today,range:R('2027-01-01','2027-01-08'),lag:1,minGroup:1});
 assert.equal(r.groups.yes.mean,0);assert.equal(r.groups.no.mean,2);assert.equal(r.difference,-2);
 assert.equal(r.excluded.missingTarget,1);assert.equal(r.excluded.provisional,1);assert.equal(r.excluded.outsideWindow,1);
});
test('entry presence only on explicitly eligible days, not actual absence',()=>{
 const groups=presenceGroups(s,['2027-01-02','2027-01-04','2027-01-04'],{habitId:'a'});
 assert.deepEqual(groups,{'2027-01-02':'with_entry','2027-01-04':'without_entry'});
 const r=insightGroups({groups,targets:{'2027-01-02':6,'2027-01-04':8},today,range:R('2027-01-01','2027-01-05'),mode:'entry_presence',minGroup:1});
 assert.equal(r.groups.with_entry.n,1);assert.equal(r.groups.without_entry.n,1);assert.ok(r.selectionCaveat);
 assert.throws(()=>insightGroups({groups,targets:{},today}),/INVALID_OBSERVATION/);
});
