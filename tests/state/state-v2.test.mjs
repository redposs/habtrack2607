import test from 'node:test';
import assert from 'node:assert/strict';
import {migrateState,readState,validateStateV2,archiveCatalogItem,validDay,StateValidationError} from '../../src/state/state-v2.mjs';
import {legacy,cloneLegacy} from '../fixtures/legacy-state.mjs';
const error=(fn,code)=>assert.throws(fn,e=>e instanceof StateValidationError&&e.code===code);

test('independent expected values at history boundaries, negative and zero',()=>{
  const {state:s,report:r}=migrateState(legacy);
  const known=[['2026-12-29','h_a',2],['2026-12-29','h_b',-1],['2026-12-30','h_a',0],['2027-01-02','h_a',3]];
  for(const [d,h,p] of known) assert.equal(s.entries[d][h].pointsSnapshot,p);
  assert.deepEqual(r,{observed:6,known:4,unknown:2,knownPointSubtotal:4,legacyUnobserved:1,catalogIssues:0});
  assert.equal(s.entries['2026-12-30'].h_a.provenance.points,'reconstructed');
  assert.equal(s.entries['2026-12-30'].h_a.capturedAt,null);
  assert.equal(s.entries['2026-12-30'].h_a.optionRevision,null);
});
test('all observed IDs and legacy null location preserved, no invented entry for Happiness-only',()=>{
  const {state:s}=migrateState(legacy);
  for(const [d,day] of Object.entries(legacy.entries))for(const[h,o]of Object.entries(day)){
    if(o===null) { assert.ok(!Object.hasOwn(s.entries[d],h)); assert.ok(s.migration.unobservedEntries.some(x=>x.day===d&&x.habitId===h&&x.value===null)); }
    else assert.equal(s.entries[d][h].optionId,o);
  }
  assert.ok(!Object.hasOwn(s.entries,'2027-01-05'));
});
test('orphan options and habits survive as unknown with original IDs',()=>{
  const {state:s}=migrateState(legacy);
  assert.equal(s.entries['2027-01-03'].h_missing.pointsSnapshot,null);
  assert.ok(s.entries['2027-01-03'].h_missing.issues.includes('MISSING_HABIT'));
  assert.ok(s.entries['2027-01-03'].h_b.issues.includes('MISSING_OPTION'));
  assert.equal(s.entries['2027-01-03'].h_b.habitNameSnapshot,'Example B');
  assert.equal(s.entries['2027-01-03'].h_b.provenance.habitName,'current_catalog');
});
test('all nonmigrated fields remain intact; no mutation or aliasing',()=>{
  const input=cloneLegacy(),before=structuredClone(input);
  const {state:s}=migrateState(input);
  for(const k of ['happiness','media','mediaLog','garmin','unknownExtension'])assert.deepEqual(s[k],input[k]);
  assert.deepEqual(s.habits[0].options[0].futureOptionField,input.habits[0].options[0].futureOptionField);
  s.media[0].title='Changed'; s.habits[0].options[0].points=99;
  assert.deepEqual(input,before);
});
test('determinism and v2 read/migration idempotence',()=>{
  const a=migrateState(legacy),b=migrateState(cloneLegacy());
  assert.deepEqual(a,b);assert.equal(JSON.stringify(a),JSON.stringify(b));
  assert.deepEqual(readState(a.state),a);
  assert.notStrictEqual(readState(a.state).state,a.state);
  assert.equal(a.state.schemaVersion,2);assert.equal(a.state.revision,null);
});
test('archiving catalog or changing current labels/points keeps snapshots',()=>{
  const {state:s}=migrateState(legacy);
  const archived=archiveCatalogItem(s,{habitId:'h_a',optionId:'o_a',day:'2027-01-07'});
  archived.habits[0].options[0].points=42;
  archived.habits[0].options[0].label='New label';
  archived.habits[0].name='New name';
  assert.deepEqual(validateStateV2(archived).entries,s.entries);
  assert.equal(s.habits[0].options[0].status,'active');
  assert.equal(archived.habits[0].options[0].status,'archived');
  const h=archiveCatalogItem(archived,{habitId:'h_a',day:'2027-01-08'});
  assert.deepEqual(h.entries,s.entries);assert.equal(h.habits[0].status,'archived');
});
test('invalid duplicate or unsorted history is not repaired',()=>{
  for(const history of [
    [{before:'2027-01-02',points:0},{before:'2026-12-30',points:2}],
    [{before:'2026-12-30',points:2},{before:'2026-12-30',points:1}],
    [{before:'2027-02-30',points:0}],
    [{before:'2026-12-30',points:'2'}]
  ]){
    const x=cloneLegacy();x.habits[0].options[0].pointsHistory=history;
    const {state:s,report:r}=migrateState(x);
    assert.equal(s.entries['2026-12-29'].h_a.pointsSnapshot,null);
    assert.ok(s.entries['2026-12-29'].h_a.issues.includes('INVALID_HISTORY'));
    assert.equal(r.catalogIssues,1);
    assert.deepEqual(s.habits[0].options[0].pointsHistory,history);
  }
});
test('invalid legacy point string and unknown names preserved not guessed',()=>{
  const x=cloneLegacy();x.habits[0].name='';x.habits[0].options[0].label='';x.habits[0].options[0].points='3';
  const e=migrateState(x).state.entries['2027-01-02'].h_a;
  assert.equal(e.pointsSnapshot,null);assert.equal(e.habitNameSnapshot,null);assert.equal(e.optionLabelSnapshot,null);
});
test('explicit empty state is valid but absent/malformed input never seeded',()=>{
  assert.equal(migrateState({habits:[],entries:{}}).report.observed,0);
  for(const x of [null,{},[],{habits:[],entries:null}])assert.throws(()=>readState(x),StateValidationError);
});
test('unsupported schema, malformed IDs and duplicate identities hard stop',()=>{
  error(()=>migrateState({...cloneLegacy(),schemaVersion:3}),'UNSUPPORTED_VERSION');
  const x=cloneLegacy();x.habits.push(x.habits[0]);error(()=>migrateState(x),'DUPLICATE_HABIT');
  const y=cloneLegacy();y.habits[0].options.push(y.habits[0].options[0]);error(()=>migrateState(y),'DUPLICATE_OPTION');
  const z=cloneLegacy();z.entries['2026-12-29'].h_a=0;error(()=>migrateState(z),'INVALID_LEGACY_OPTION_ID');
});
test('date validation is calendar based, independent of DST/UTC',()=>{
  for(const d of ['2024-02-29','2027-03-28','2027-10-31','2027-01-01'])assert.ok(validDay(d));
  for(const d of ['2027-02-29','2027-13-01','2027-02-30','2027-1-01','0000-01-01'])assert.ok(!validDay(d));
  const x=cloneLegacy();x.entries['2027-02-30']={h_a:'o_a'};error(()=>migrateState(x),'INVALID_DAY');
});
test('prototype pollution and non-JSON inputs rejected',()=>{
  error(()=>migrateState(JSON.parse('{"habits":[],"entries":{},"__proto__":{"bad":true}}')),'UNSAFE_KEY');
  const x=cloneLegacy();x.habits[0].options[0].points=Infinity;error(()=>migrateState(x),'NON_JSON');
  const y=cloneLegacy();y.cycle=y;error(()=>migrateState(y),'NON_JSON');
});
test('v2 validator rejects mismatched IDs, missing metadata, fake provenance',()=>{
  const a=migrateState(legacy).state;
  const x=structuredClone(a);x.entries['2026-12-29'].h_a.habitId='h_b';error(()=>validateStateV2(x),'INVALID_V2_ENTRY');
  const y=structuredClone(a);delete y.revision;error(()=>validateStateV2(y),'INVALID_REVISION');
  const z=structuredClone(a);z.entries['2026-12-30'].h_a.provenance.points='unknown';error(()=>validateStateV2(z),'INVALID_PROVENANCE');
  const q=structuredClone(a);q.entries['2026-12-29'].h_a.optionId='unrelated';error(()=>validateStateV2(q),'UNRESOLVED_REFERENCE');
});
test('metadata collisions and malformed domain fields do not silently overwrite',()=>{
  error(()=>migrateState({...cloneLegacy(),revision:0}),'LEGACY_METADATA_COLLISION');
  const x=cloneLegacy();x.happiness['2027-01-05']=11;error(()=>migrateState(x),'INVALID_HAPPINESS');
  const y=cloneLegacy();y.mediaLog['2026-12-29'].h_a=4;error(()=>migrateState(y),'INVALID_MEDIA_LOG');
});
test('new captured entries require known captured snapshots, revision and canonical timestamp',()=>{
  const base=migrateState(legacy).state;
  const x=structuredClone(base),e=x.entries['2026-12-29'].h_a;
  e.source='manual';error(()=>validateStateV2(x),'INVALID_CAPTURED_ENTRY');
  e.provenance={points:'captured',habitName:'captured',optionLabel:'captured',category:'captured'};
  e.optionRevision=1;e.capturedAt='2027-01-01T24:00:00Z';error(()=>validateStateV2(x),'INVALID_ENTRY_METADATA');
  e.capturedAt='2027-01-01T23:59:59Z';assert.ok(validateStateV2(x));
  e.pointsSnapshot=null;e.provenance.points='unknown';error(()=>validateStateV2(x),'INVALID_CAPTURED_ENTRY');
});
test('unknown points must be explained; malformed legacy catalog signaled in report',()=>{
  const x=cloneLegacy();x.habits[0].name='';x.habits[0].options[0].label='';
  const r=migrateState(x);assert.equal(r.report.catalogIssues,2);
  const a=structuredClone(r.state);a.entries['2027-01-03'].h_b.issues=[];error(()=>validateStateV2(a),'UNEXPLAINED_UNKNOWN_POINTS');
  const media=cloneLegacy();media.media.push(media.media[0]);error(()=>migrateState(media),'INVALID_MEDIA_ID');
});
