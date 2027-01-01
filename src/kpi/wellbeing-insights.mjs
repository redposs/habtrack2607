import {validateStateV2,validDay} from '../state/state-v2.mjs';
import {calendarDays,contains,elapsedRange,checkedRange,addDays,weekday,periodRange} from './calendar.mjs';
const mean=a=>{if(!a.length)return null;const total=a.reduce((s,x)=>s+x,0);const m=Number.isFinite(total)?total/a.length:a.reduce((s,x)=>s+x/a.length,0);if(!Number.isFinite(m))throw new RangeError('KPI_OVERFLOW');return m;};
function minN(n,max=Infinity){if(!Number.isSafeInteger(n)||n<1||n>max)throw new RangeError('INVALID_THRESHOLD');return n;}
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const assertToday=t=>{if(!validDay(t))throw new RangeError('INVALID_DAY');};
export const KPI_START_VALUES=Object.freeze({timezone:'Europe/Berlin',happinessMin:3,insightGroupMin:5});
function hVal(s,d){return s.happiness?.[d]??null;}
function hRow(s,d,min){
  const vals=Array.from({length:7},(_,i)=>hVal(s,addDays(d,-i))).filter(x=>x!==null);
  return {day:d,value:hVal(s,d),rolling7:vals.length>=min?mean(vals):null,n:vals.length,windowDays:7};
}
// K08: date labels already fixed at import/capture; today's data separate.
export function happinessMetrics(input,range,{today,minObservations=KPI_START_VALUES.happinessMin,minWeekdayObservations=1}={}){
  assertToday(today);minN(minObservations,7);minN(minWeekdayObservations);
  const s=validateStateV2(input),r=checkedRange(range),elapsed=elapsedRange(r,today),daily=calendarDays(elapsed).map(d=>hRow(s,d,minObservations));
  const values=daily.filter(x=>x.value!==null),distribution=Array.from({length:10},(_,i)=>({value:i+1,days:values.filter(x=>x.value===i+1).length}));
  const weekdays=Array.from({length:7},(_,i)=>{const a=values.filter(x=>weekday(x.day)===i).map(x=>x.value);
    return {weekday:i+1,n:a.length,mean:a.length>=minWeekdayObservations?mean(a):null};});
  return {range:r,elapsed,daily,average:mean(values.map(x=>x.value)),n:values.length,distribution,weekdays,
    minObservations,minWeekdayObservations,today:contains(r,today)?{...hRow(s,today,minObservations),provisional:true}:null};
}
// Reference supplied explicitly, and may not include the comparison day or
// future days. For weekday mode choose the corresponding weekday subset.
export function happinessReference(input,range,{before,mode='overall'}={}){
  assertToday(before);if(!['overall','previous_period','same_weekday'].includes(mode))throw new TypeError('INVALID_REFERENCE_MODE');
  const r=checkedRange(range);if(r.end>before)throw new RangeError('LOOKAHEAD_REFERENCE');
  const s=validateStateV2(input),vals=calendarDays(r).filter(d=>mode!=='same_weekday'||weekday(d)===weekday(before)).map(d=>hVal(s,d)).filter(x=>x!==null);
  return {mode,range:r,n:vals.length,mean:mean(vals)};
}
function dayMap(x,validator){
  if(!x||typeof x!=='object'||Array.isArray(x))throw new TypeError('INVALID_OBSERVATIONS');
  for(const [d,v] of Object.entries(x))if(!validDay(d)||!validator(v))throw new TypeError('INVALID_OBSERVATION');
  return x;
}
// K09 groups explicitly supplied from documented semantic observations; not
// inferred from signs or missing entries. 'with/without entry' mode is distinct
// and requires explicit eligible journal days (documented independently).
export function insightGroups({groups,targets,today,range,lag=0,minGroup=KPI_START_VALUES.insightGroupMin,mode='explicit'}){
  assertToday(today);minN(minGroup);if(lag!==0&&lag!==1)throw new RangeError('INVALID_LAG');
  if(mode!=='explicit'&&mode!=='entry_presence')throw new TypeError('INVALID_GROUP_MODE');
  const labels=mode==='explicit'?['yes','no']:['with_entry','without_entry'];
  dayMap(groups,x=>x===null||x==='unknown'||labels.includes(x));dayMap(targets,x=>x===null||finite(x));
  const r=checkedRange(range??periodRange('rolling90',today)),values=Object.fromEntries(labels.map(x=>[x,[]]));
  const excluded={unknownGroup:0,missingTarget:0,outsideWindow:0,provisional:0};
  for(const d of calendarDays(r)){
    if(d>today)continue;
    const g=Object.hasOwn(groups,d)?groups[d]:null;
    if(!labels.includes(g)){excluded.unknownGroup++;continue;}
    const t=addDays(d,lag);
    if(!contains(r,t)||t>today){excluded.outsideWindow++;continue;}
    if(!Object.hasOwn(targets,t)||targets[t]===null){excluded.missingTarget++;continue;}
    if(d===today||t===today){excluded.provisional++;continue;}
    values[g].push(targets[t]);
  }
  const stats=Object.fromEntries(labels.map(k=>[k,{n:values[k].length,mean:values[k].length>=minGroup?mean(values[k]):null}]));
  const [a,b]=labels,ready=stats[a].mean!==null&&stats[b].mean!==null;
  const difference=ready?stats[a].mean-stats[b].mean:null;if(difference!==null&&!finite(difference))throw new RangeError('KPI_OVERFLOW');
  return {mode,range:r,lag,minGroup,groups:stats,difference,status:ready?'descriptive':'insufficient_data',
    excluded,causalClaim:false,selectionCaveat:mode==='entry_presence'};
}
export function presenceGroups(input,eligibleDays,{habitId,optionId}={}){
  const s=validateStateV2(input);if(typeof habitId!=='string'||!habitId||!Array.isArray(eligibleDays)||
    (optionId!==undefined&&(typeof optionId!=='string'||!optionId)))throw new TypeError('INVALID_PRESENCE_INPUT');
  const out={};
  for(const d of new Set(eligibleDays)){
    assertToday(d);
    // Caller establishes independent documentation of eligible days; missing
    // Habit entry is not equivalent to explicit 'no' or true non-occurrence.
    const e=Object.hasOwn(s.entries[d]??{},habitId)?s.entries[d][habitId]:null;
    out[d]=e&&(optionId===undefined||e.optionId===optionId)?'with_entry':'without_entry';
  }
  return out;
}
