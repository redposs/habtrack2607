import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeStoredRow,prepareSave,saveStateV2} from '../../src/state/persistence.mjs';
import {migrateState} from '../../src/state/state-v2.mjs';
import {cloneLegacy} from '../fixtures/legacy-state.mjs';
const id='11111111-1111-4111-8111-111111111111';
const legacy=cloneLegacy(), draft=migrateState(legacy).state;
test('missing, legacy and v2 rows are distinct; invalid rows fail closed',()=>{
  assert.equal(decodeStoredRow(null).status,'missing');
  assert.equal(decodeStoredRow({data:legacy,server_revision:0}).state.revision,null);
  assert.throws(()=>decodeStoredRow({data:{...draft,revision:2},server_revision:1}),/REVISION_MISMATCH/);
  assert.throws(()=>decodeStoredRow({data:legacy,server_revision:1}),/REVISION_MISMATCH/);
  assert.equal(decodeStoredRow({data:{...draft,revision:2},server_revision:2}).revision,2);
});
test('explicit expected revision and request ID, draft remains unchanged',()=>{
  assert.equal(prepareSave(draft,0,id).p_state.revision,0);
  assert.equal(draft.revision,null);
  assert.throws(()=>prepareSave(draft,2,id),/STALE_DRAFT/);
  assert.throws(()=>prepareSave(draft,0,'invalid'),/INVALID_REQUEST_ID/);
  assert.throws(()=>prepareSave(draft,Number.MAX_SAFE_INTEGER,id),/INVALID_EXPECTED_REVISION/);
});
test('saved and conflict replies, no retry after uncertain response',async()=>{
  let calls=0;
  let out=await saveStateV2(async(name,args)=>{calls++;assert.equal(name,'save_app_state_v2');assert.equal(args.p_expected_revision,0);return {data:{status:'saved',revision:1}}},draft,0,id);
  assert.equal(out.state.revision,1);
  out=await saveStateV2(async()=>({data:{status:'conflict',revision:3}}),draft,0,id);
  assert.deepEqual(out,{status:'conflict',revision:3});
  out=await saveStateV2(async()=>{calls++;throw Error('timeout')},draft,0,id);
  assert.equal(out.status,'uncertain');assert.equal(out.request.p_request_id,id);assert.equal(calls,2);
  assert.equal((await saveStateV2(async()=>({data:{status:'saved',revision:9}}),draft,0,id)).status,'uncertain');
});
