// Pure, offline-only state conversion. No persistence, network, seed or clock.
export const CURRENT_SCHEMA = 2;
const own = (o, k) => Object.hasOwn(o, k);
const plain = o => o !== null && typeof o === 'object' &&
  (Object.getPrototypeOf(o) === Object.prototype || Object.getPrototypeOf(o) === null);
const str = x => typeof x === 'string' && x.trim().length > 0;
const finite = x => typeof x === 'number' && Number.isFinite(x);
const forbidden = new Set(['__proto__', 'prototype', 'constructor']);
const fail = code => { throw new StateValidationError(code); };
export class StateValidationError extends Error {
  constructor(code) { super(code); this.name = 'StateValidationError'; this.code = code; }
}

// Reject non-JSON input and dangerous keys instead of silently losing fields.
// Error codes never contain user values.
function copyJson(x, stack = new Set()) {
  if (x === null || typeof x === 'string' || typeof x === 'boolean' || finite(x)) return x;
  if ((!Array.isArray(x) && !plain(x)) || stack.has(x)) fail('NON_JSON');
  stack.add(x);
  let y;
  if (Array.isArray(x)) {
    if (Object.keys(x).length !== x.length) fail('NON_JSON_ARRAY');
    y = Array.from({length: x.length}, (_, i) => {
      if (!own(x, i)) fail('NON_JSON_ARRAY');
      return copyJson(x[i], stack);
    });
  } else {
    y = {};
    for (const k of Object.keys(x)) {
      if (forbidden.has(k)) fail('UNSAFE_KEY');
      y[k] = copyJson(x[k], stack);
    }
  }
  stack.delete(x);
  return y;
}

export function validDay(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y,m,d] = s.split('-').map(Number);
  if (y < 1 || m < 1 || m > 12 || d < 1) return false;
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  return d <= [31, leap ? 29 : 28,31,30,31,30,31,31,30,31,30,31][m-1];
}
function id(x) { return str(x) && !forbidden.has(x); }
function version(s) {
  if (!plain(s)) fail('INVALID_STATE');
  if (!own(s,'schemaVersion') || s.schemaVersion === 1) return 1;
  if (s.schemaVersion === 2) return 2;
  fail('UNSUPPORTED_VERSION');
}
function catalog(s) {
  if (!Array.isArray(s.habits) || !plain(s.entries)) fail('INVALID_STATE_SHAPE');
  const habits = new Map();
  for (const h of s.habits) {
    if (!plain(h) || !id(h.id) || !Array.isArray(h.options)) fail('INVALID_HABIT');
    if (habits.has(h.id)) fail('DUPLICATE_HABIT');
    const options = new Map();
    for (const o of h.options) {
      if (!plain(o) || !id(o.id)) fail('INVALID_OPTION');
      if (options.has(o.id)) fail('DUPLICATE_OPTION');
      options.set(o.id,o);
    }
    habits.set(h.id,{h,options});
  }
  for (const [day, e] of Object.entries(s.entries)) {
    if (!validDay(day) || !plain(e)) fail('INVALID_DAY');
    for (const h of Object.keys(e)) if (!id(h)) fail('INVALID_ENTRY_ID');
  }
  return habits;
}

// v1: first history item with day < before; chronological order strictly increasing.
// Ambiguous history is not repaired or sorted. No point value is invented.
function historyPoints(o, day) {
  const h = o.pointsHistory;
  if (h !== undefined && h !== null) {
    if (!Array.isArray(h)) return {value:null, issue:'INVALID_HISTORY'};
    let last = '';
    for (const row of h) {
      if (!plain(row) || !validDay(row.before) || row.before <= last || !finite(row.points))
        return {value:null, issue:'INVALID_HISTORY'};
      last=row.before;
    }
    for (const row of h) if (day < row.before) return {value:row.points, issue:null};
  }
  return finite(o.points) ? {value:o.points,issue:null} : {value:null,issue:'UNKNOWN_POINTS'};
}
const snap = x => str(x) ? x : null;
function entry(day, habitId, optionId, h, o) {
  const issues=[];
  if (!h) issues.push('MISSING_HABIT');
  else if (!o) issues.push('MISSING_OPTION');
  const p = o ? historyPoints(o,day) : {value:null,issue:null};
  if (p.issue) issues.push(p.issue);
  const habitNameSnapshot=snap(h?.name), optionLabelSnapshot=snap(o?.label), categorySnapshot=snap(h?.category);
  if (habitNameSnapshot===null) issues.push('UNKNOWN_HABIT_NAME');
  if (optionLabelSnapshot===null) issues.push('UNKNOWN_OPTION_LABEL');
  return {day,habitId,optionId,pointsSnapshot:p.value,habitNameSnapshot,optionLabelSnapshot,categorySnapshot,
    optionRevision:null,capturedAt:null,source:'legacy_unknown',
    provenance:{points:p.value===null?'unknown':'reconstructed',
      habitName:habitNameSnapshot===null?'unknown':'current_catalog',
      optionLabel:optionLabelSnapshot===null?'unknown':'current_catalog',
      category:categorySnapshot===null?'unknown':'current_catalog'}, issues};
}
function activeStatus(o) {
  if (!own(o,'status')) o.status='active';
  else if (!['active','archived'].includes(o.status)) fail('LEGACY_STATUS_COLLISION');
}
function validateStatus(o) {
  if (!['active','archived'].includes(o.status)) fail('INVALID_STATUS');
  if (own(o,'archivedOn') && !validDay(o.archivedOn)) fail('INVALID_ARCHIVE_DATE');
}
const nullableString = x => x===null || str(x);
function validUtcTimestamp(x) {
  return typeof x==='string' && /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d{1,3})?Z$/.test(x) &&
    validDay(x.slice(0,10)) && Number.isFinite(Date.parse(x));
}
function validProvenance(value, prov, allowed) {
  return value===null ? prov==='unknown' : allowed.includes(prov);
}
function validateV2Internal(s) {
  if (version(s)!==2) fail('INVALID_VERSION');
  const cat=catalog(s);
  if (!(s.revision===null || (Number.isSafeInteger(s.revision) && s.revision>=0))) fail('INVALID_REVISION');
  for (const {h, options} of cat.values()) {
    validateStatus(h);
    for(const o of options.values()) validateStatus(o);
  }
  for (const [d,day] of Object.entries(s.entries)) for(const [h,e] of Object.entries(day)) {
    if (!plain(e)||e.day!==d||e.habitId!==h||!id(e.optionId)) fail('INVALID_V2_ENTRY');
    if (!(e.pointsSnapshot===null || finite(e.pointsSnapshot)) ||
        !nullableString(e.habitNameSnapshot)||!nullableString(e.optionLabelSnapshot)||!nullableString(e.categorySnapshot))
      fail('INVALID_SNAPSHOT');
    if (!plain(e.provenance) ||
        !validProvenance(e.pointsSnapshot,e.provenance.points,['captured','reconstructed']) ||
        !validProvenance(e.habitNameSnapshot,e.provenance.habitName,['captured','current_catalog']) ||
        !validProvenance(e.optionLabelSnapshot,e.provenance.optionLabel,['captured','current_catalog']) ||
        !validProvenance(e.categorySnapshot,e.provenance.category,['captured','current_catalog'])) fail('INVALID_PROVENANCE');
    if (!(e.optionRevision===null || Number.isSafeInteger(e.optionRevision)&&e.optionRevision>=1) ||
        !(e.capturedAt===null || validUtcTimestamp(e.capturedAt)) ||
        !['manual','import','legacy_unknown'].includes(e.source) ||
        !Array.isArray(e.issues)||e.issues.some(x=>!str(x))) fail('INVALID_ENTRY_METADATA');
    if(e.source!=='legacy_unknown' && (e.pointsSnapshot===null || e.habitNameSnapshot===null ||
       e.optionLabelSnapshot===null || e.capturedAt===null || e.optionRevision===null ||
       e.provenance.points!=='captured'||e.provenance.habitName!=='captured'||e.provenance.optionLabel!=='captured'||
       (e.categorySnapshot!==null && e.provenance.category!=='captured'))) fail('INVALID_CAPTURED_ENTRY');
    if(e.pointsSnapshot===null && !e.issues.some(x=>['MISSING_HABIT','MISSING_OPTION','INVALID_HISTORY','UNKNOWN_POINTS'].includes(x))) fail('UNEXPLAINED_UNKNOWN_POINTS');
    const matched=cat.get(h)?.options.has(e.optionId);
    if (!matched && !(e.source==='legacy_unknown' && e.pointsSnapshot===null && (e.issues.includes('MISSING_HABIT')||e.issues.includes('MISSING_OPTION')))) fail('UNRESOLVED_REFERENCE');
  }
  if (!plain(s.migration)||s.migration.fromVersion!==1 || !Array.isArray(s.migration.unobservedEntries)) fail('INVALID_MIGRATION_META');
  const nullKeys=new Set();
  for(const x of s.migration.unobservedEntries) {
    if(!plain(x)||!validDay(x.day)||!id(x.habitId)||x.value!==null) fail('INVALID_LEGACY_NULL');
    const key=x.day+'\u0000'+x.habitId;
    if(nullKeys.has(key)||own(s.entries[x.day]??{},x.habitId)) fail('DUPLICATE_LEGACY_NULL');
    nullKeys.add(key);
  }
  if (own(s,'happiness') && (!plain(s.happiness) || Object.entries(s.happiness).some(([d,v])=>!validDay(d)||!(v===null||Number.isInteger(v)&&v>=1&&v<=10)))) fail('INVALID_HAPPINESS');
  if (own(s,'media')) {
    if(!Array.isArray(s.media)) fail('INVALID_MEDIA');
    const mediaIds=new Set();
    for(const m of s.media) {
      if(!plain(m)||!id(m.id)||mediaIds.has(m.id)) fail('INVALID_MEDIA_ID');
      mediaIds.add(m.id);
    }
  }
  if (own(s,'mediaLog')&&(!plain(s.mediaLog)||Object.entries(s.mediaLog).some(([d,x])=>!validDay(d)||!plain(x)||Object.entries(x).some(([h,m])=>!id(h)||!id(m))))) fail('INVALID_MEDIA_LOG');
  return s;
}
export function validateStateV2(input) {
  return validateV2Internal(copyJson(input));
}

export function summarizeState(input) {
  const s=validateStateV2(input);
  let observed=0, known=0, unknown=0, knownPointSubtotal=0;
  let catalogIssues=0;
  // Preserve corrupt legacy catalog payloads rather than guessing values;
  // signal quality issues for review. This is not a writable-schema gate.
  for(const h of s.habits) {
    if(!str(h.name)) catalogIssues++;
    for(const o of h.options) if(!str(o.label)||historyPoints(o,'9999-12-31').issue) catalogIssues++;
  }
  for(const day of Object.values(s.entries)) for(const e of Object.values(day)) {
    observed++;
    if(e.pointsSnapshot===null) unknown++;
    else {known++; knownPointSubtotal+=e.pointsSnapshot;}
  }
  if(!finite(knownPointSubtotal)) fail('TOTAL_OVERFLOW');
  return {observed,known,unknown,knownPointSubtotal,legacyUnobserved:s.migration.unobservedEntries.length,catalogIssues};
}

// Does not set a server revision or write anywhere. 'revision:null' is a draft;
// the later server/CAS work package must establish a real revision.
export function migrateState(input) {
  const s=copyJson(input);
  const v=version(s);
  if(v===2) return {state:validateV2Internal(s),report:summarizeState(s)};
  const cat=catalog(s);
  if(own(s,'revision')||own(s,'migration')) fail('LEGACY_METADATA_COLLISION');
  const out={...s,schemaVersion:CURRENT_SCHEMA,revision:null,migration:{fromVersion:1,unobservedEntries:[]},entries:{}};
  for(const h of out.habits) {
    activeStatus(h);
    for(const o of h.options) activeStatus(o);
  }
  for(const [d,day] of Object.entries(s.entries)) {
    out.entries[d]={};
    for(const [h,opt] of Object.entries(day)) {
      if(opt===null) {out.migration.unobservedEntries.push({day:d,habitId:h,value:null});continue;}
      if(!id(opt)) fail('INVALID_LEGACY_OPTION_ID');
      const match=cat.get(h);
      out.entries[d][h]=entry(d,h,opt,match?.h,match?.options.get(opt));
    }
  }
  validateV2Internal(out);
  return {state:out,report:summarizeState(out)};
}
// Read any supported version without modifying its input or storing anything.
export const readState = migrateState;

// Catalog-only archival, leaves all snapshot values and historical references
// unchanged. This is a pure prototype, not an app edit/save path.
export function archiveCatalogItem(input,{habitId,optionId=null,day}) {
  const s=validateStateV2(input);
  if(!validDay(day)) fail('INVALID_ARCHIVE_DATE');
  const h=s.habits.find(x=>x.id===habitId);
  const o=optionId===null?h:h?.options.find(x=>x.id===optionId);
  if(!o) fail('UNKNOWN_CATALOG_ITEM');
  o.status='archived';
  if(!own(o,'archivedOn')) o.archivedOn=day;
  return validateV2Internal(s);
}
