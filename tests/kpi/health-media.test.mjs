import test from 'node:test';
import assert from 'node:assert/strict';
import { dailyHealthSeries, healthReference, sportSummary, mediaSummary } from '../../src/kpi/health-media.mjs';

const healthSpec={metric:'sleep',unit:'h',source:'synthetic-device',dayConvention:'wake-day'};
const daily=(day,value,complete=true,overrides={})=>({...healthSpec,day,value,complete,...overrides});
test('K10 reference: 60 calendar days, >=14 complete observations, population SD and zero preserved',()=>{
  const rows=[daily('2026-11-02',0),...Array.from({length:13},(_,i)=>
    daily('2026-12-'+String(i+1).padStart(2,'0'),i<6?0:2)),
    daily('2026-11-01',99),daily('2026-12-01',0),daily('2026-12-25',99,false),
    daily('2026-12-26',null),daily('2026-12-27',99,true,{source:'other'}),
    daily('2026-12-27',99,true,{dayConvention:'sleep-start'}),
    daily('2027-01-01',99),daily('2027-01-02',99)];
  const opts={...healthSpec,before:'2027-01-01',asOf:'2027-01-01'};
  const ref=healthReference(rows,opts);
  assert.deepEqual([ref.start,ref.end,ref.n,ref.mean,ref.sd,ref.lower,ref.upper],
    ['2026-11-02','2027-01-01',14,1,1,0,2.5]);
  const sparse=healthReference(rows.filter(r=>r.day!=='2026-11-02'),opts);
  assert.deepEqual([sparse.n,sparse.mean,sparse.lower,sparse.upper],[13,null,null,null]);
  assert.throws(()=>healthReference(rows,{...opts,before:'2027-01-02'}),/FUTURE_OBSERVATION/);
  assert.throws(()=>healthReference([...rows,daily('2026-12-01',3)],opts),/CONFLICTING_DAILY_MEASUREMENT/);
});
test('K10 daily observations distinguish missing, zero, incomplete and future',()=>{
  const data=dailyHealthSeries([daily('2026-12-01',0),daily('2026-12-02',null),
    daily('2026-12-04',8,false),daily('2026-12-05',9),daily('2026-12-06',9)],
    {...healthSpec,start:'2026-12-01',end:'2026-12-06',asOf:'2026-12-04'});
  assert.deepEqual(data.series,[
    {day:'2026-12-01',value:0,complete:true},{day:'2026-12-02',value:null,complete:true},
    {day:'2026-12-04',value:8,complete:false}]);
  assert.equal(data.meanCompleteDays,0); assert.equal(data.completeKnownDays,1);
});
const p={start:'2026-12-01',end:'2027-02-01',asOf:'2027-01-15'};
const a=(activityId,day,sport,distanceKm,durationSeconds,extra={})=>({
  activityId,day,sport,distanceKm,durationSeconds,source:'device',...extra});
test('K10 sport: canonical-ID dedup, per-activity pace/speed, monthly medians separated by sport',()=>{
  const first=a('1','2026-12-01','run',5,1800,{elevationMeters:0,pulseBpm:120});
  const rows=[first,{...first,source:'second'},a('2','2026-12-02','run',5,1200),
    a('3','2026-12-03','ride',20,3600),a('4','2027-01-05','run',0,0),
    a('5','2027-01-16','run',10,3000),a('6','2027-02-01','run',10,3000)];
  const s=sportSummary(rows,p);
  assert.equal(s.n,4);
  assert.deepEqual(s.activities[0].sources,['device','second']);
  assert.deepEqual([s.activities[0].speedKmh,s.activities[0].paceSecondsPerKm],[10,360]);
  const runDec=s.monthly.find(g=>g.sport==='run'&&g.month==='2026-12');
  assert.deepEqual(runDec.metrics.speedKmh,{unit:'km/h',n:2,median:12.5});
  assert.deepEqual(runDec.metrics.paceSecondsPerKm,{unit:'s/km',n:2,median:300});
  assert.deepEqual(runDec.metrics.elevationMeters,{unit:'m',n:1,median:0});
  assert.deepEqual(runDec.metrics.pulseBpm,{unit:'bpm',n:1,median:120});
  const jan=s.monthly.find(g=>g.month==='2027-01');
  assert.deepEqual(jan.metrics.speedKmh,{unit:'km/h',n:0,median:null});
  assert.equal(sportSummary(rows,{...p,sport:'ride'}).n,1);
  assert.throws(()=>sportSummary([first,{...first,distanceKm:6}],p),/CONFLICTING_ACTIVITY/);
});
const rate=(value,min,max,source)=>({value,min,max,source});
test('K11 completion, documented type link days, zero ratings, paired rating scales and no inferred consumption',()=>{
  const works=[
    {mediaId:'b1',type:'book',status:'done',end:'2026-12-02',ownRating:rate(0,0,10,'own'),
      publicRating:rate(4,0,5,'provider-a'),pages:300},
    {mediaId:'b2',type:'book',status:'done',end:'2027-01-01',ownRating:rate(10,0,10,'own')},
    {mediaId:'m1',type:'movie',status:'done',end:'2026-12-03',ownRating:rate(5,0,10,'own'),
      publicRating:rate(2,0,4,'provider-b'),minutes:120},
    {mediaId:'t1',type:'tv',status:'started'},
    {mediaId:'t2',type:'tv',status:'done',end:'2027-01-16',ownRating:rate(10,0,10,'own')},
    {mediaId:'old',type:'book',status:'done',end:'2026-11-30'},
    {mediaId:'m2',type:'movie',status:'done',end:'2027-01-15'},
    {mediaId:'unknown',type:'book',status:'done'}];
  const l=(day,mediaId)=>({day,mediaId,source:'manual'});
  const links=[l('2026-12-01','b1'),l('2026-12-01','b1'),l('2026-12-01','b2'),
    l('2026-12-02','b1'),l('2026-12-01','m1'),l('2026-12-01','t1'),
    l('2026-12-01','missing'),l('2027-01-16','t1')];
  const m=mediaSummary(works,links,p);
  assert.equal(m.completed,3); assert.equal(m.provisionalToday.completed,1);
  assert.deepEqual(m.completedByType,{book:2,movie:1,tv:0});
  assert.deepEqual(m.documentedLinkDaysByType,{book:2,movie:1,tv:1});
  assert.equal(m.orphanLinks,1); assert.equal(m.consumptionVolume,null);
  assert.deepEqual(m.ownRating,{n:3,mean:5,scale:{min:0,max:10},meanNormalized:50,sources:['own']});
  assert.equal(m.pairedRatings.n,2);
  assert.deepEqual([m.pairedRatings.ownMeanNormalized,m.pairedRatings.publicMeanNormalized,
    m.pairedRatings.meanDifferenceNormalized],[25,65,-40]);
  assert.deepEqual(m.pairedRatings.publicSources,['provider-a','provider-b']);
  assert.deepEqual(mediaSummary(works,links,{...p,type:'movie'}).documentedLinkDaysByType,{book:0,movie:1,tv:0});
  assert.throws(()=>mediaSummary([{...works[0],ownRating:rate(0,1,10,'own')}],[],p),/INVALID_RATING/);
  const empty=mediaSummary([],[],p);
  assert.equal(empty.ownRating.mean,null); assert.equal(empty.pairedRatings.meanDifferenceNormalized,null);
});

test('K10/K11 current date separate from elapsed metrics',()=>{
  const d=dailyHealthSeries([daily('2027-01-15',8,true)],{...healthSpec,...p});
  assert.equal(d.completeKnownDays,0);assert.equal(d.meanCompleteDays,null);assert.equal(d.today.value,8);
  const aToday=a('a','2027-01-15','run',5,1800);
  const sport=sportSummary([aToday],p);assert.equal(sport.n,0);assert.equal(sport.provisionalToday.length,1);
  const works=[{mediaId:'b',type:'book',status:'done',end:'2027-01-15'}];
  const m=mediaSummary(works,[{mediaId:'b',source:'manual',day:'2027-01-15'}],p);
  assert.equal(m.completed,0);assert.deepEqual(m.provisionalToday,{completed:1,documentedLinkTypes:['book'],orphanLinks:0});
});
test('cross-range duplicate activity conflict and malformed rating shapes fail closed',()=>{
  const early=a('same','2026-11-30','run',5,1800);
  assert.throws(()=>sportSummary([early,{...early,day:'2026-12-01'}],p),/CONFLICTING_ACTIVITY/);
  const w={mediaId:'b',type:'book',status:'done',end:'2026-12-02'};
  for(const ownRating of [4,{},[],{value:undefined}])assert.throws(()=>mediaSummary([{...w,ownRating}],[],p),/INVALID_RATING/);
  assert.equal(mediaSummary([{...w,ownRating:null}],[],p).ownRating.n,0);
});
