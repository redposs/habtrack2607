// M3a: central persistence adapter, not connected to the existing UI (M4).
// Transport is injected, owns auth/session handling. It must return {data,error}.
import {readState,validateStateV2,summarizeState} from './state-v2.mjs';
const safeRevision = n => Number.isSafeInteger(n) && n >= 0;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export class PersistenceError extends Error {
  constructor(code){super(code);this.code=code;this.name='PersistenceError';}
}
const fail = code => {throw new PersistenceError(code);};
export function decodeStoredRow(row) {
  if(row === null) return {status:'missing',revision:null,state:null};
  if(!row || !safeRevision(row.server_revision) || !row.data) fail('INVALID_ROW');
  const {state,report}=readState(row.data);
  if(row.server_revision===0) {
    if(row.data.schemaVersion===2 || state.revision!==null) fail('REVISION_MISMATCH');
  } else if(row.data.schemaVersion!==2 || state.revision!==row.server_revision) fail('REVISION_MISMATCH');
  return {status:'loaded',revision:row.server_revision,state,report};
}
export function prepareSave(state, expectedRevision, requestId) {
  if(expectedRevision!==null && (!safeRevision(expectedRevision)||expectedRevision===Number.MAX_SAFE_INTEGER)) fail('INVALID_EXPECTED_REVISION');
  if(typeof requestId!=='string'||!uuid.test(requestId)) fail('INVALID_REQUEST_ID');
  const clean=validateStateV2(state);
  // A legacy conversion has null revision and is only eligible for its explicitly loaded revision zero.
  if(clean.revision!==expectedRevision && !(clean.revision===null&&expectedRevision===0)) fail('STALE_DRAFT');
  if(summarizeState(clean).catalogIssues) fail('CATALOG_REVIEW_REQUIRED');
  clean.revision=expectedRevision;
  return {p_expected_revision:expectedRevision,p_request_id:requestId,p_state:clean};
}
export async function saveStateV2(rpc, state, expectedRevision, requestId) {
  const request=prepareSave(state,expectedRevision,requestId);
  let reply;
  try {reply=await rpc('save_app_state_v2', structuredClone(request));}
  catch {return {status:'uncertain',request};}
  // A transport error may mean the server committed; never blindly retry or overwrite.
  if(!reply || reply.error || !reply.data) return {status:'uncertain',request};
  const result=reply.data;
  if(result.status==='conflict' && (result.revision===null||safeRevision(result.revision)))
    return {status:'conflict',revision:result.revision};
  if(result.status==='saved' && result.revision===(expectedRevision??0)+1)
    return {status:'saved',revision:result.revision,state:{...request.p_state,revision:result.revision}};
  return {status:'uncertain',request};
}
