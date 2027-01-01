import {validDay} from '../state/state-v2.mjs';
const DAY=86400000;
function check(d){if(!validDay(d))throw new RangeError('INVALID_DAY');return d;}
const ordinal=d=>Date.parse(check(d)+'T00:00:00Z')/DAY;
// UTC is only a representation of civil date labels; no activity timestamps
// are converted or shifted. A DST-short/long local date still counts once.
export function addDays(d,n){
  if(!Number.isSafeInteger(n))throw new RangeError('INVALID_DAY_OFFSET');
  const x=new Date((ordinal(d)+n)*DAY);
  if(!Number.isFinite(x.valueOf()))throw new RangeError('INVALID_DAY_OFFSET');
  return check(x.toISOString().slice(0,10));
}
export function daysBetween(start,end){return ordinal(end)-ordinal(start);}
export function checkedRange(range){
  if(!range||daysBetween(range.start,range.end)<0)throw new RangeError('INVALID_RANGE');
  return {start:range.start,end:range.end};
}
export function contains(range,d){return d>=range.start&&d<range.end;}
export function calendarDays(range){
  const r=checkedRange(range);const n=daysBetween(r.start,r.end);
  // Guard accidental multi-millennial allocation; no silently truncated period.
  if(n>36600)throw new RangeError('RANGE_TOO_LARGE');
  return Array.from({length:n},(_,i)=>addDays(r.start,i));
}
export function weekday(d){return (new Date(ordinal(d)*DAY).getUTCDay()+6)%7;}
export function periodRange(kind,anchor){
  check(anchor);
  if(kind==='week'){const start=addDays(anchor,-weekday(anchor));return {start,end:addDays(start,7)};}
  if(kind==='rolling90')return {start:addDays(anchor,-89),end:addDays(anchor,1)};
  const [ys,ms]=anchor.split('-');const y=Number(ys),m=Number(ms);
  if(kind==='month'){
    const start=ys+'-'+ms+'-01';
    const end=m===12?String(y+1).padStart(4,'0')+'-01-01':ys+'-'+String(m+1).padStart(2,'0')+'-01';
    return {start,end:check(end)};
  }
  if(kind==='year')return {start:ys+'-01-01',end:check(String(y+1).padStart(4,'0')+'-01-01')};
  throw new RangeError('INVALID_PERIOD');
}
export function elapsedRange(range,today){
  const r=checkedRange(range);check(today);
  const end=today<r.start?r.start:today<r.end?today:r.end;
  return {start:r.start,end};
}
export function equalElapsedRanges(current,previous,today){
  const c=checkedRange(current),p=checkedRange(previous);
  if(p.end>c.start)throw new RangeError('OVERLAPPING_COMPARISON');
  const ce=elapsedRange(c,today),pe=elapsedRange(p,today);
  const n=Math.min(daysBetween(ce.start,ce.end),daysBetween(pe.start,pe.end));
  return {current:{start:c.start,end:addDays(c.start,n)},previous:{start:p.start,end:addDays(p.start,n)},days:n,
    todayInCurrent:contains(c,today),original:{current:c,previous:p}};
}
