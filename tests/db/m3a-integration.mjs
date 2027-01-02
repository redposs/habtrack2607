// Only called by branch-restricted ephemeral CI. Never use a hosted endpoint.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {legacy} from '../fixtures/legacy-state.mjs';
import {migrateState} from '../../src/state/state-v2.mjs';
import {decodeStoredRow,saveStateV2} from '../../src/state/persistence.mjs';
const [statusPath,migrationPath]=process.argv.slice(2);
const status=JSON.parse(readFileSync(statusPath,'utf8'));
const endpoint=new URL(status.API_URL);
assert.equal(endpoint.protocol,'http:');assert.ok(['127.0.0.1','localhost'].includes(endpoint.hostname));assert.equal(endpoint.port,'54321');
assert.equal(endpoint.pathname,'/');assert.ok(!endpoint.username&&!endpoint.password&&!endpoint.search&&!endpoint.hash);
assert.equal(process.env.DOCKER_HOST,'unix:///var/run/docker.sock');
const base='http://127.0.0.1:54321', key=status.ANON_KEY;
assert.ok(key);
const sql=(statement)=>execFileSync('docker',['exec','-i','supabase_db_ht-m0-ci','psql','-X','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1','--single-transaction','-Atq','-f','-'],{input:statement,encoding:'utf8'}).trim();
const request=async(path,{token=key,method='GET',body,prefer}={})=>{
  const response=await fetch(base+path,{method,redirect:'error',headers:{apikey:key,Authorization:'Bearer '+token,'Content-Type':'application/json',...(prefer?{Prefer:prefer}:{})},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
  let data=null;const raw=await response.text();if(raw)try{data=JSON.parse(raw)}catch{}
  return {status:response.status,data};
};
const signup=async()=>{
  const email='m3a-'+randomUUID()+'@example.com', password='Synthetic-test-only!123';
  const adminKey=status.SERVICE_ROLE_KEY;assert.ok(adminKey,'local admin key required');
  const provision=await fetch(base+'/auth/v1/admin/users',{method:'POST',redirect:'error',
    headers:{apikey:adminKey,Authorization:'Bearer '+adminKey,'Content-Type':'application/json'},
    body:JSON.stringify({email,password,email_confirm:true}),signal:AbortSignal.timeout(20000)});
  assert.ok([200,201].includes(provision.status),'local admin user provisioning');
  const r=await request('/auth/v1/token?grant_type=password',{method:'POST',body:{email,password}});
  assert.equal(r.status,200,'synthetic login');assert.ok(r.data?.access_token);
  const uid=r.data.user.id;assert.match(uid,/^[0-9a-f-]{36}$/i);
  return {uid,token:r.data.access_token};
};
const get=async(user,uid=user.uid)=>{
  const r=await request('/rest/v1/app_state?select=user_id,data,updated_at,server_revision&user_id=eq.'+uid,{token:user.token});
  assert.equal(r.status,200,'owner read');return r.data;
};
const rpc=(user,expected,id,state)=>request('/rest/v1/rpc/save_app_state_v2',{token:user?.token??key,method:'POST',body:{p_expected_revision:expected,p_request_id:id,p_state:state}});
const expectSaved=(r,revision)=>{assert.equal(r.status,200,'RPC HTTP');assert.deepEqual(r.data,{status:'saved',revision});};
const expectConflict=(r,revision)=>{assert.equal(r.status,200,'RPC conflict HTTP');assert.deepEqual(r.data,{status:'conflict',revision});};
const denied=r=>assert.ok([401,403].includes(r.status)||r.data?.code==='42501','permission denied');
const invalid=r=>{assert.equal(r.status,400,'invalid request HTTP status');assert.equal(r.data?.code,'22023');};
const draft=migrateState(legacy).state;
const stateAt=(revision,marker)=>({...structuredClone(draft),revision,syntheticMarker:marker});
let authReady=false;
for(let i=0;i<15;i++){
  try {if((await request('/auth/v1/health')).status===200){authReady=true;break;}} catch {}
  await delay(1000);
}
assert.ok(authReady,'Auth readiness after reset');
const a=await signup(), b=await signup();
sql(readFileSync(new URL('./app_state.baseline.synthetic.sql',import.meta.url),'utf8'));
// Synthetic pre-existing v1 document, before candidate migration; B has no row.
sql("insert into public.app_state(user_id,data) values ('"+a.uid+"', '"+JSON.stringify(legacy).replaceAll("'","''")+"'::jsonb);");
sql(readFileSync(migrationPath,'utf8'));
sql("notify pgrst, 'reload schema';");
let ready=false;
for(let i=0;i<15;i++){
  const r=await request('/rest/v1/app_state?select=server_revision',{token:a.token});
  if(r.status===200){ready=true;break;}await delay(1000);
}
assert.ok(ready,'PostgREST schema reload');
assert.equal(sql("select has_table_privilege('authenticated','public.app_state','TRUNCATE') or has_table_privilege('anon','public.app_state','TRUNCATE') or has_table_privilege('service_role','public.app_state','TRUNCATE');"),'f');
assert.equal(sql("select rolbypassrls or rolsuper or rolcanlogin from pg_roles where rolname='app_state_writer_v2';"),'f');
const before=(await get(a))[0];
assert.deepEqual(before.data,legacy);assert.equal(before.server_revision,0);
assert.deepEqual(await get(b,a.uid),[]);assert.deepEqual(await get(a,b.uid),[]);
{const r=await rpc(null,0,randomUUID(),stateAt(0,'anon')); if(r.status===404) assert.equal(r.data?.code,'PGRST202'); else denied(r);}
invalid(await rpc(a,0,randomUUID(),{...stateAt(0,'downgrade'),schemaVersion:1}));
invalid(await rpc(a,0,randomUUID(),{...stateAt(0,'bad'),entries:[]}));
invalid(await rpc(a,0,randomUUID(),stateAt(100,'revision injection')));
invalid(await rpc(a,0,randomUUID(),{...stateAt(0,'bad nested'),habits:[null]}));
{const bad=stateAt(0,'blank');bad.habits[0].name='\t';invalid(await rpc(a,0,randomUUID(),bad));}
{const bad=stateAt(0,'overflow');bad.entries['2026-12-29'].h_a.pointsSnapshot=1e308;bad.entries['2026-12-29'].h_b.pointsSnapshot=1e308;invalid(await rpc(a,0,randomUUID(),bad));}

invalid(await rpc(a,0,randomUUID(),{...stateAt(0,'bad nested'),entries:{'bad':null}}));
invalid(await rpc(a,0,randomUUID(),{...stateAt(0,'bad reference'),entries:{'2027-01-01':{h_a:{day:'2027-01-01',habitId:'h_a',optionId:'o_a'}}}}));
for(const [method,suffix,body,prefer] of [
  ['POST','',{user_id:a.uid,data:legacy},'resolution=merge-duplicates'],
  ['PATCH','?user_id=eq.'+a.uid,{data:legacy}],
  ['DELETE','?user_id=eq.'+a.uid],
  ['POST','',{user_id:b.uid,data:legacy}],
  ['PATCH','?user_id=eq.'+b.uid,{data:legacy}]
]) denied(await request('/rest/v1/app_state'+suffix,{token:a.token,method,body,prefer}));
assert.deepEqual((await get(a))[0],before);
console.log('PASS M3a: baseline preserved, owner isolation, anon/direct writes and downgrade denied');
const requestId=randomUUID();
expectSaved(await rpc(a,0,requestId,stateAt(0,'legacy conversion')),1);
const saved=(await get(a))[0];assert.equal(saved.server_revision,1);assert.equal(saved.data.revision,1);
assert.deepEqual(saved.data.media,legacy.media);assert.deepEqual(saved.data.unknownExtension,legacy.unknownExtension);
expectSaved(await rpc(a,0,requestId,stateAt(0,'legacy conversion')),1);
assert.deepEqual((await get(a))[0],saved);
expectConflict(await rpc(a,0,requestId,stateAt(0,'changed retry payload')),1);
expectConflict(await rpc(a,null,requestId,stateAt(null,'legacy conversion')),1);
expectConflict(await rpc(a,0,randomUUID(),stateAt(0,'stale')),1);
const racers=await Promise.all([rpc(a,1,randomUUID(),stateAt(1,'race 1')),rpc(a,1,randomUUID(),stateAt(1,'race 2'))]);
assert.ok(racers.every(x=>x.status===200));assert.deepEqual(racers.map(x=>x.data.status).sort(),['conflict','saved']);assert.ok(racers.every(x=>x.data.revision===2));
assert.equal((await get(a))[0].server_revision,2);
expectConflict(await rpc(a,0,requestId,stateAt(0,'legacy conversion')),2);
const firsts=await Promise.all([rpc(b,null,randomUUID(),stateAt(null,'first 1')),rpc(b,null,randomUUID(),stateAt(null,'first 2'))]);
assert.ok(firsts.every(x=>x.status===200));assert.deepEqual(firsts.map(x=>x.data.status).sort(),['conflict','saved']);assert.ok(firsts.every(x=>x.data.revision===1));
assert.equal((await get(b))[0].data.revision,1);
assert.equal((await get(a))[0].server_revision,2);
assert.deepEqual(await get(b,a.uid),[]);assert.deepEqual(await get(a,b.uid),[]);
console.log('PASS M3a: atomic legacy/first/concurrent saves, stale conflict, exact retry without mutation');
// Real adapter call with authenticated transport against isolated RPC.
const loaded=decodeStoredRow((await get(a))[0]);
const result=await saveStateV2(async(_name,args)=>{const r=await rpc(a,args.p_expected_revision,args.p_request_id,args.p_state);return r.status===200?{data:r.data}:{error:true}},loaded.state,loaded.revision,randomUUID());
assert.equal(result.status,'saved');assert.equal(result.revision,3);assert.equal((await get(a))[0].server_revision,3);
console.log('PASS M3a: centralized persistence adapter against real local REST RPC');
