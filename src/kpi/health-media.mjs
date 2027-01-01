// K10 / K11: pure offline KPIs. The adapter supplies local journal days, normalized
// observations, source and units. No implicit clock, calendar-day inference, or joins to live state.
import { validDay } from '../state/state-v2.mjs';

const fail = code => { throw new RangeError(code); };
const text = x => typeof x === 'string' && x.trim().length > 0;
const day = x => { if (!validDay(x)) fail('INVALID_DAY'); return x; };
const nonnegative = x => {
  if (x == null) return null;
  if (!Number.isFinite(x) || x < 0) fail('INVALID_MEASUREMENT');
  return x;
};
const list = x => { if (!Array.isArray(x)) fail('INVALID_ROWS'); return x; };
const checked = x => { if (!Number.isFinite(x)) fail('KPI_OVERFLOW'); return x; };
const mean = xs => xs.length ? checked(xs.reduce((a,b) => a+b,0)/xs.length) : null;
const median = xs => {
  const s = [...xs].sort((a,b) => a-b), n = s.length;
  return n ? (n%2 ? s[(n-1)/2] : s[n/2-1]/2+s[n/2]/2) : null;
};
function priorDays(d,n) {
  const t = new Date(d+'T00:00:00Z');
  t.setUTCDate(t.getUTCDate()-n);
  const out = t.toISOString().slice(0,10);
  return day(out);
}
function range({start,end,asOf}) {
  day(start); day(end); day(asOf);
  if (start > end) fail('INVALID_INTERVAL');
  return d => d >= start && d < end && d <= asOf;
}
const HEALTH_UNITS = {steps:['steps/day'], pulse:['bpm'], nightPulse:['bpm'], sleep:['min','h']};

// One normalized daily value per {metric, source, unit, dayConvention, day}.
// Explicit completeness is mandatory; the reference excludes incomplete days and
// the observation day. A sleep dayConvention records upstream semantics, not an
// instruction to move dates. Identical duplicates collapse; conflicting values fail closed.
function healthRows(rows,{metric,source,unit,dayConvention}) {
  if (!Object.hasOwn(HEALTH_UNITS,metric) || !HEALTH_UNITS[metric].includes(unit) ||
      !text(source) || !text(dayConvention)) fail('INVALID_HEALTH_SERIES');
  const byDay = new Map();
  for (const r of list(rows)) {
    if (r.metric !== metric || r.source !== source || r.unit !== unit ||
        r.dayConvention !== dayConvention) continue;
    day(r.day);
    if (typeof r.complete !== 'boolean') fail('UNKNOWN_COMPLETENESS');
    const value = nonnegative(r.value);
    const previous = byDay.get(r.day);
    if (previous && (previous.value !== value || previous.complete !== r.complete))
      fail('CONFLICTING_DAILY_MEASUREMENT');
    byDay.set(r.day,{day:r.day,value,complete:r.complete});
  }
  return [...byDay.values()].sort((a,b) => a.day.localeCompare(b.day));
}
export function dailyHealthSeries(rows,options) {
  const included = range(options), series = healthRows(rows,options).filter(r=>included(r.day));
  const values = series.filter(r=>r.day<options.asOf && r.complete && r.value!==null).map(r=>r.value);
  return {metric:options.metric,unit:options.unit,source:options.source,
    dayConvention:options.dayConvention,series,today:series.find(r=>r.day===options.asOf)??null,completeKnownDays:values.length,
    meanCompleteDays:mean(values)};
}
export function healthReference(rows,options) {
  const {before,asOf,metric,unit,source,dayConvention} = options;
  day(before); day(asOf);
  if (before>asOf) fail('FUTURE_OBSERVATION');
  const start = priorDays(before,60);
  const xs = healthRows(rows,options).filter(r=>r.day>=start && r.day<before &&
      r.complete && r.value!==null).map(r=>r.value);
  const base = {metric,unit,source,dayConvention,start,end:before,n:xs.length,
    minimum:14,method:'mean ± 1.5 population SD',lower:null,upper:null,mean:null,sd:null};
  if (xs.length<14) return base;
  const m = mean(xs), sd = Math.sqrt(mean(xs.map(x=>(x-m)**2)));
  return {...base,mean:m,sd,lower:Math.max(0,m-1.5*sd),upper:checked(m+1.5*sd)};
}

const SPORT_UNITS = {distanceKm:'km',durationSeconds:'s',speedKmh:'km/h',
  paceSecondsPerKm:'s/km',elevationMeters:'m',pulseBpm:'bpm'};
// Canonical activityId is supplied by the upstream deduplication layer. Do not
// equate two differently identified activities using guessed time/distance tolerances.
// Repeated identical IDs collapse; inconsistent records fail instead of selecting a source.
export function sportSummary(rows,options) {
  const included = range(options), byId = new Map();
  for (const r of list(rows)) {
    day(r.day);
    if (!text(r.activityId) || !text(r.sport) || !text(r.source)) fail('INVALID_ACTIVITY');
    const a = {activityId:r.activityId,day:r.day,sport:r.sport,
      distanceKm:nonnegative(r.distanceKm),durationSeconds:nonnegative(r.durationSeconds),
      elevationMeters:nonnegative(r.elevationMeters),pulseBpm:nonnegative(r.pulseBpm)};
    const old = byId.get(a.activityId);
    if (old && JSON.stringify(old.activity)!==JSON.stringify(a)) fail('CONFLICTING_ACTIVITY');
    if (old) old.sources.add(r.source);
    else byId.set(a.activityId,{activity:a,sources:new Set([r.source])});
  }
  const activities = [...byId.values()].filter(x=>included(x.activity.day) && (options.sport==null || x.activity.sport===options.sport))
    .map(({activity:a,sources})=>({...a,sources:[...sources].sort(),
      speedKmh:a.distanceKm>0 && a.durationSeconds>0 ? checked(a.distanceKm/a.durationSeconds*3600) : null,
      paceSecondsPerKm:a.distanceKm>0 && a.durationSeconds>0 ? checked(a.durationSeconds/a.distanceKm) : null}));
  const elapsedActivities=activities.filter(a=>a.day<options.asOf), provisionalActivities=activities.filter(a=>a.day===options.asOf);
  const groups = new Map();
  for (const a of elapsedActivities) {
    const key = JSON.stringify([a.sport,a.day.slice(0,7)]);
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(a);
  }
  const monthly = [...groups.values()].map(g=>({sport:g[0].sport,month:g[0].day.slice(0,7),
    n:g.length,metrics:Object.fromEntries(Object.entries(SPORT_UNITS).map(([field,unit])=>{
      const xs=g.map(a=>a[field]).filter(x=>x!==null); return [field,{unit,n:xs.length,median:median(xs)}];
    }))})).sort((a,b)=>a.month.localeCompare(b.month)||a.sport.localeCompare(b.sport));
  return {n:elapsedActivities.length,units:{...SPORT_UNITS},activities:elapsedActivities,provisionalToday:provisionalActivities,monthly,
    comparison:'descriptive only; sport-specific comparability tolerances not specified'};
}

const MEDIA_TYPES = ['book','movie','tv'];
// Ratings have explicit documented numeric bounds/source; linear normalization
// to [0,100] is a display conversion, not evidence of psychometric equivalence.
function rating(r) {
  if (r==null) return null;
  if (typeof r!=='object'||Array.isArray(r)||!Object.hasOwn(r,'value')) fail('INVALID_RATING');
  if (r.value===null) return null;
  const {value,min,max,source} = r;
  if (![value,min,max].every(Number.isFinite) || !(max>min) || !Number.isFinite(max-min) ||
      value<min || value>max || !text(source)) fail('INVALID_RATING');
  return {value,min,max,source,normalized:(value-min)/(max-min)*100};
}
// Completion uses end date and done status, not start or planned duration.
// Links are explicit dated records; repeated links to one or multiple works on
// one day count once per type. Missing links imply unknown, not no consumption.
// Works/links already use canonical IDs; volumes are deliberately not inferred.
export function mediaSummary(works,links,options) {
  const included = range(options), byId = new Map();
  if (options.type!=null && !MEDIA_TYPES.includes(options.type)) fail('INVALID_MEDIA_TYPE');
  for (const w of list(works)) {
    if (!text(w.mediaId) || !MEDIA_TYPES.includes(w.type)) fail('INVALID_MEDIA');
    if (byId.has(w.mediaId)) fail('DUPLICATE_MEDIA');
    if (w.end!=null) day(w.end);
    byId.set(w.mediaId,w);
  }
  const allCompleted = [...byId.values()].filter(w=>w.status==='done' && w.end!=null && included(w.end)
    && (options.type==null || w.type===options.type));
  const completed=allCompleted.filter(w=>w.end<options.asOf),provisionalCompleted=allCompleted.filter(w=>w.end===options.asOf);
  const daysByType = new Map(MEDIA_TYPES.map(type=>[type,new Set()]));
  const provisionalTypes=new Set();
  let orphanLinks = 0, provisionalOrphans=0;
  for (const l of list(links)) {
    day(l.day);
    if (!included(l.day)) continue;
    if (!text(l.mediaId) || !text(l.source)) fail('INVALID_MEDIA_LINK');
    const w=byId.get(l.mediaId);
    if (!w) { if(l.day===options.asOf)provisionalOrphans++;else orphanLinks++; continue; }
    if (options.type==null || w.type===options.type) {if(l.day===options.asOf)provisionalTypes.add(w.type);else daysByType.get(w.type).add(l.day);}
  }
  const rated = completed.map(w=>({mediaId:w.mediaId,type:w.type,own:rating(w.ownRating),
    public:rating(w.publicRating)}));
  const own = rated.filter(w=>w.own!==null).map(w=>w.own);
  const paired = rated.filter(w=>w.own!==null && w.public!==null);
  const ownScales = new Set(own.map(r=>JSON.stringify([r.min,r.max])));
  const ownMean = ownScales.size===1 ? mean(own.map(r=>r.value)) : null;
  const onlyScale = ownScales.size===1 ? {min:own[0].min,max:own[0].max} : null;
  return {completed:completed.length,completedByType:Object.fromEntries(MEDIA_TYPES.map(type=>
      [type,completed.filter(w=>w.type===type).length])),
    documentedLinkDaysByType:Object.fromEntries([...daysByType].map(([type,days])=>[type,days.size])),
    orphanLinks,provisionalToday:{completed:provisionalCompleted.length,documentedLinkTypes:[...provisionalTypes].sort(),orphanLinks:provisionalOrphans},ownRating:{n:own.length,mean:ownMean,scale:onlyScale,
      meanNormalized:mean(own.map(r=>r.normalized)),sources:[...new Set(own.map(r=>r.source))].sort()},
    pairedRatings:{n:paired.length,ownMeanNormalized:mean(paired.map(w=>w.own.normalized)),
      publicMeanNormalized:mean(paired.map(w=>w.public.normalized)),
      meanDifferenceNormalized:mean(paired.map(w=>w.own.normalized-w.public.normalized)),
      publicSources:[...new Set(paired.map(w=>w.public.source))].sort(),works:paired},
    consumptionVolume:null};
}
