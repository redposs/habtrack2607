import {validateStateV2,validDay} from '../state/state-v2.mjs';
import {calendarDays,checkedRange,contains,elapsedRange,daysBetween,equalElapsedRanges} from './calendar.mjs';
const pairKey=(a,b)=>JSON.stringify([a,b]);
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const safeSum=a=>{const s=a.reduce((n,x)=>n+x,0);if(!finite(s))throw new RangeError('KPI_OVERFLOW');return s;};
function compileFilter(filter={}){
  const set=(v,check)=>{if(v===undefined)return null;if(!Array.isArray(v)||v.some(x=>!check(x)))throw new TypeError('INVALID_FILTER');return new Set(v.map(x=>typeof x==='string'?x:pairKey(x.habitId,x.optionId)));};
  const text=x=>typeof x==='string'&&x.trim().length>0;
  if(!filter||typeof filter!=='object'||Array.isArray(filter)||
    Object.keys(filter).some(k=>!['habitIds','optionRefs'].includes(k)))throw new TypeError('INVALID_FILTER');
  const h=set(filter.habitIds,text),o=set(filter.optionRefs,x=>x&&text(x.habitId)&&text(x.optionId));
  return e=>(!h||h.has(e.habitId))&&(!o||o.has(pairKey(e.habitId,e.optionId)));
}
function entriesOn(s,d,select){return Object.values(s.entries[d]??{}).filter(select);}
function dayRow(s,d,select){
  const es=entriesOn(s,d,select),known=es.filter(e=>e.pointsSnapshot!==null),unknown=es.length-known.length;
  const subtotal=known.length?safeSum(known.map(e=>e.pointsSnapshot)):null;
  return {day:d,status:!es.length?'missing':unknown?'incomplete':'complete',score:!es.length||unknown?null:subtotal,
    knownSubtotal:subtotal,entries:es.length,knownEntries:known.length,unknownEntries:unknown};
}
function aggregate(s,range,today,select){
  const r=checkedRange(range),elapsed=elapsedRange(r,today),days=calendarDays(elapsed);
  let cumulative=0,knownCumulative=0,knownSeen=false,unknownSeen=false;
  const byHabit=new Map(),byOption=new Map();
  const daily=days.map(d=>{
    const row=dayRow(s,d,select);
    for(const e of entriesOn(s,d,select)){
      if(!byHabit.has(e.habitId))byHabit.set(e.habitId,new Set());
      byHabit.get(e.habitId).add(d);
      const k=pairKey(e.habitId,e.optionId);
      if(!byOption.has(k))byOption.set(k,{habitId:e.habitId,optionId:e.optionId,days:new Set()});
      byOption.get(k).days.add(d);
    }
    if(row.knownSubtotal!==null){knownSeen=true;knownCumulative=safeSum([knownCumulative,row.knownSubtotal]);}
    if(row.status==='incomplete')unknownSeen=true;
    if(row.score!==null)cumulative=safeSum([cumulative,row.score]);
    return {...row,cumulative:row.entries&&!unknownSeen?cumulative:null,
      knownCumulative:row.entries&&knownSeen?knownCumulative:null};
  });
  const observed=daily.filter(x=>x.entries>0),knownDays=observed.filter(x=>x.status==='complete').length;
  const knownEntries=safeSum(observed.map(x=>x.knownEntries)),unknownEntries=safeSum(observed.map(x=>x.unknownEntries));
  const status=!observed.length?'missing':unknownEntries?'incomplete':'complete';
  const score=status==='complete'?safeSum(observed.map(x=>x.score)):null;
  return {range:r,elapsed,today:contains(r,today)?{...dayRow(s,today,select),provisional:true}:null,daily,
    status,score,average:score===null?null:score/observed.length,
    knownSubtotal:knownSeen?knownCumulative:null,observedDays:observed.length,scoreableDays:knownDays,
    knownEntries,unknownEntries,unknownDays:observed.length-knownDays,
    calendarDays:days.length,coverage:days.length?observed.length/days.length:null,
    frequencyByHabit:[...byHabit].map(([habitId,d])=>({habitId,days:d.size})),
    frequencyByOption:[...byOption.values()].map(({habitId,optionId,days:d})=>({habitId,optionId,days:d.size}))};
}
// K01–K06. Today's observation is returned separately, never counted in
// elapsed denominators or official period totals. No writable state is created.
export function habitMetrics(input,range,{today,filter}={}){
  return aggregate(validateStateV2(input),range,today,compileFilter(filter));
}
export function dailyHabitScore(input,day,{today,filter}={}){
  if(!validDay(today)||!validDay(day))throw new RangeError('INVALID_DAY');
  if(day>today)throw new RangeError('FUTURE_DAY');
  return {...dayRow(validateStateV2(input),day,compileFilter(filter)),provisional:day===today};
}
function comparisonWindows(current,previous,today){
  const c=checkedRange(current),p=checkedRange(previous);
  if(p.end>c.start)throw new RangeError('OVERLAPPING_COMPARISON');
  const matched=c.end>today||p.end>today;
  const w=matched?equalElapsedRanges(c,p,today):{current:c,previous:p,days:null,todayInCurrent:false,original:{current:c,previous:p}};
  return {...w,mode:matched?'equal_elapsed_days':'full_completed_periods',
    lengths:{current:daysBetween(w.current.start,w.current.end),previous:daysBetween(w.previous.start,w.previous.end)}};
}
export function compareHabitPeriods(input,current,previous,{today,filter}={}){
  if(!validDay(today))throw new RangeError('INVALID_DAY');
  const s=validateStateV2(input),select=compileFilter(filter),w=comparisonWindows(current,previous,today);
  const a=aggregate(s,w.current,today,select),b=aggregate(s,w.previous,today,select);
  return {windows:w,current:a,previous:b,
    provisionalToday:contains(w.original.current,today)?{...dayRow(s,today,select),provisional:true}:null,
    scoreDifference:a.score===null||b.score===null?null:safeSum([a.score,-b.score]),
    averageDifference:a.average===null||b.average===null?null:safeSum([a.average,-b.average])};
}
// K07 strict observed-snapshot comparison. A habit is included only when
// all its selected observed options have counterparts with one documented,
// equal revision and one equal captured point value in both periods.
// This establishes comparability for observations, not availability on days
// without records. An optional weaker same-ID comparison is not conflated.
export function strictLikeForLike(input,current,previous,{today,filter}={}){
  if(!validDay(today))throw new RangeError('INVALID_DAY');
  const s=validateStateV2(input),w=comparisonWindows(current,previous,today),c=w.current,p=w.previous,select=compileFilter(filter);
  function collect(range){
    const map=new Map();
    for(const d of calendarDays(elapsedRange(range,today)))for(const e of entriesOn(s,d,select)){
      if(!map.has(e.habitId))map.set(e.habitId,new Map());
      const m=map.get(e.habitId);if(!m.has(e.optionId))m.set(e.optionId,[]);
      m.get(e.optionId).push(e);
    }
    return map;
  }
  const a=collect(c),b=collect(p),included=[],excluded=[];
  for(const h of new Set([...a.keys(),...b.keys()])){
    const x=a.get(h),y=b.get(h),reasons=new Set();
    if(!x||!y)reasons.add('HABIT_NOT_OBSERVED_IN_BOTH');
    else for(const o of new Set([...x.keys(),...y.keys()])){
      if(!x.has(o)||!y.has(o)){reasons.add('OPTION_NOT_OBSERVED_IN_BOTH');continue;}
      const es=[...x.get(o),...y.get(o)];
      if(es.some(e=>e.optionRevision===null||e.pointsSnapshot===null||e.provenance.points!=='captured'))
        reasons.add('VERSION_OR_WEIGHT_UNVERIFIED');
      else{
        if(new Set(es.map(e=>e.optionRevision)).size!==1)reasons.add('VERSION_CHANGED');
        if(new Set(es.map(e=>e.pointsSnapshot)).size!==1)reasons.add('WEIGHT_CHANGED');
      }
    }
    if(reasons.size)excluded.push({habitId:h,reasons:[...reasons]});else included.push(h);
  }
  const chosen=new Set(included),same=e=>select(e)&&chosen.has(e.habitId);
  // Today's new options/version are provisional, not automatically comparable
  // merely because the habit's historical options were comparable.
  const comparableToday=e=>{
    if(!same(e)||e.provenance.points!=='captured')return false;
    const observed=a.get(e.habitId)?.get(e.optionId)?.[0];
    return !!observed&&e.optionRevision===observed.optionRevision&&e.pointsSnapshot===observed.pointsSnapshot;
  };
  const cur=aggregate(s,c,today,same),prev=aggregate(s,p,today,same);
  return {windows:w,basis:'strict_observed_option_revision_and_weight',availabilityOnMissingDays:'not_verified',
    provisionalToday:contains(w.original.current,today)?{...dayRow(s,today,comparableToday),provisional:true,excludedUnverifiedEntries:entriesOn(s,today,select).filter(e=>!comparableToday(e)).length}:null,
    includedHabits:included,excludedHabits:excluded,current:cur,previous:prev,
    scoreDifference:cur.score===null||prev.score===null?null:safeSum([cur.score,-prev.score]),
    averageDifference:cur.average===null||prev.average===null?null:safeSum([cur.average,-prev.average]),
    overall:{current:aggregate(s,c,today,select),previous:aggregate(s,p,today,select)}};
}
