// Synthetic Auth/browser regression. Runs only with the disposable Supabase stack.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright';
const app='http://127.0.0.1:4173', api='http://127.0.0.1:54321', mail='http://127.0.0.1:54324';
const status=JSON.parse(readFileSync(process.argv[2],'utf8'));
const target=new URL(status.API_URL);
assert.ok(['http://127.0.0.1:54321','http://localhost:54321'].includes(target.origin)&&target.pathname==='/'&&!target.search&&!target.hash&&!target.username&&!target.password);
assert.equal(process.env.DOCKER_HOST,'unix:///var/run/docker.sock');
const key=status.ANON_KEY, admin=status.SERVICE_ROLE_KEY;
assert.ok(key&&admin&&key!==admin,'local keys required');
const root=new URL('../../',import.meta.url);
const html=readFileSync(new URL('index.html',root));
const sdk=readFileSync(new URL('assets/vendor/supabase-2.121.0.js',root));
const sql=statement=>execFileSync('docker',['exec','-i','supabase_db_ht-m0-ci','psql','-X','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1','-Atq','-f','-'],{input:statement,encoding:'utf8'}).trim();
const request=async(path,body,token=key)=>{
  const response=await fetch(api+path,{method:'POST',redirect:'error',headers:{apikey:token,Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
  let data=null;try{data=await response.json()}catch{}
  return {status:response.status,data};
};
const server=createServer((req,res)=>{
  const pathname=new URL(req.url,app).pathname;
  if(req.method!=='GET'){res.writeHead(405).end();return;}
  if(pathname==='/'||pathname==='/index.html'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}).end(html);return;}
  if(pathname==='/assets/vendor/supabase-2.121.0.js'){res.writeHead(200,{'Content-Type':'text/javascript','Cache-Control':'no-store'}).end(sdk);return;}
  if(['/assets/app.js','/assets/dom-safety.js'].includes(pathname)){res.writeHead(200,{'Content-Type':'text/javascript','Cache-Control':'no-store'}).end(readFileSync(new URL('.'+pathname,root)));return;}
  res.writeHead(404).end();
});
const email='m3b-'+randomUUID()+'@example.com', password='Synthetic-test-only!123', changed='Synthetic-reset-only!456';
const deniedEmail='denied-'+randomUUID()+'@example.com';
let browser,stage='startup';
let contexts=[];
const connect=async({inject=true,tamper=false,failLoad=false,invalidConfig=false}={})=>{
  const ctx=await browser.newContext({serviceWorkers:'block',viewport:{width:375,height:812}});
  contexts.push(ctx);
  if(inject)await ctx.addInitScript(cfg=>{window.__HT_TEST_CONFIG__=cfg;},{url:invalidConfig?'https://invalid.example':api,key});
  const evidence={apiCalls:0, stateWrites:0, reset:[], stateReads:0};
  await ctx.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url());
    // Hard allowlist: no real site, production API, CDN, font or external provider traffic.
    if(![app,api].includes(u.origin))return route.abort('blockedbyclient');
    if(u.origin===api){
      evidence.apiCalls++;
      if(u.pathname==='/auth/v1/recover')evidence.reset.push(u.searchParams.get('redirect_to'));
      if(u.pathname==='/rest/v1/app_state'){
        if(req.method()==='GET'){evidence.stateReads++;if(failLoad)return route.fulfill({status:500,contentType:'application/json',body:'{"message":"synthetic load failure"}'});}
        else if(req.method()!=='OPTIONS')evidence.stateWrites++;
      }
    }
    if(tamper&&u.origin===app&&u.pathname.endsWith('/supabase-2.121.0.js'))
      return route.fulfill({contentType:'text/javascript',body:'window.supabase={createClient:()=>{throw new Error("tampered")}};'});
    return route.continue();
  });
  const page=await ctx.newPage();return {ctx,page,evidence};
};
const login=async(page,pwd=password)=>{
  await page.locator('#authEmail').fill(email);
  await page.locator('#authPassword').fill(pwd);
  await page.getByRole('button',{name:'Anmelden',exact:true}).click();
};
const logout=async(page)=>{
  await page.locator('#appRoot button[aria-label="Konto"]:visible').first().click();
  await page.locator('#accountOverlay button').filter({hasText:'Abmelden'}).click();
  await page.locator('#authFormLogin').waitFor({state:'visible'});
};
const findResetLink=async()=>{
  for(let i=0;i<30;i++){
    const list=await fetch(mail+'/api/v1/messages',{redirect:'error',signal:AbortSignal.timeout(5000)}).then(r=>r.json());
    const m=list.messages?.find(x=>x.To?.some(t=>t.Address===email));
    if(m){
      const detail=await fetch(mail+'/api/v1/message/'+encodeURIComponent(m.ID),{redirect:'error',signal:AbortSignal.timeout(5000)}).then(r=>r.json());
      const links=[...(detail.HTML||'').matchAll(/href=["']([^"']+)["']/gi)].map(x=>x[1].replaceAll('&amp;','&'));
      for(const link of links){
        let u;try{u=new URL(link)}catch{continue;}
        if(u.pathname.endsWith('/verify')&&u.searchParams.get('type')==='recovery'){
          assert.ok(u.origin===api||u.origin==='http://localhost:54321','reset verify URL not local');
          assert.equal(u.searchParams.get('redirect_to'),app+'/','reset destination not canonical');
          // Ensure local gateway address (localhost is equivalent, browser allowlist is numeric).
          return api+u.pathname+u.search;
        }
      }
    }
    await delay(1000);
  }
  throw Error('local reset email missing');
};
try{
  stage='direct signup disabled';
  const refused=await request('/auth/v1/signup',{email:deniedEmail,password});
  assert.ok([400,403,422].includes(refused.status)&&refused.data?.error_code==='signup_disabled','signup must be specifically rejected');
  assert.equal(sql("select count(*) from auth.users where email='"+deniedEmail+"';"),'0');
  stage='local account provision';
  const provision=await request('/auth/v1/admin/users',{email,password,email_confirm:true},admin);
  assert.ok([200,201].includes(provision.status),'admin provision failed');
  const uid=provision.data?.id;assert.match(uid,/^[0-9a-f-]{36}$/i);
  const legacy={habits:[],entries:{},happiness:{},media:[],mediaLog:{}};
  sql("insert into public.app_state(user_id,data) values ('"+uid+"','"+JSON.stringify(legacy)+"'::jsonb);");
  const baseline=sql("select data::text||'|'||server_revision::text||'|'||updated_at::text from public.app_state where user_id='"+uid+"';");
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(4173,'127.0.0.1',resolve);});
  browser=await chromium.launch({headless:true,args:['--disable-preconnect','--dns-prefetch-disable','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1']});

  stage='fail-closed bootstrap, missing/invalid config and tampered SDK';
  for(const options of [{inject:false},{invalidConfig:true},{tamper:true}]){
    const t=await connect(options);
    await t.page.goto(app+'/',{waitUntil:'domcontentloaded'});
    await t.page.locator('#authError.show').waitFor();
    assert.ok(await t.page.locator('#authEmail').isDisabled());
    assert.equal(t.evidence.apiCalls,0,'unexpected Auth request on bootstrap error');
    await t.ctx.close();
  }
  stage='real browser login/logout/navigation';
  const t=await connect();
  await t.page.goto(app+'/',{waitUntil:'domcontentloaded'});
  assert.equal(await t.page.getByRole('button',{name:'Neues Konto erstellen'}).count(),0);
  assert.equal(await t.page.evaluate(()=>typeof window.handleSignUp),'undefined');
  await login(t.page);
  await t.page.locator('#appRoot').waitFor({state:'visible',timeout:30000});
  stage='SDK compatibility with MFA and CAS RPC';
  const compatibility=await t.page.evaluate(async()=>{
    const mfa=await sb.auth.mfa.getAuthenticatorAssuranceLevel();
    const rpc=await sb.rpc('save_app_state_v2',{p_expected_revision:0,p_request_id:crypto.randomUUID(),p_state:{}});
    return {level:mfa.data?.currentLevel,mfaOk:!mfa.error,rpcCode:rpc.error?.code};
  });
  assert.deepEqual(compatibility,{level:'aal1',mfaOk:true,rpcCode:'22023'});
  stage='real browser navigation and logout';
  await t.page.locator('#tab-rueckblick').click();
  await t.page.locator('#tab-heute').click();
  await logout(t.page);
  assert.equal(t.evidence.stateWrites,0);
  await t.ctx.close();

  stage='failed state load cannot save default';
  const f=await connect({failLoad:true});
  await f.page.goto(app+'/',{waitUntil:'domcontentloaded'});
  await login(f.page);
  await f.page.locator('#loadErrorActions').waitFor({state:'visible',timeout:30000});
  assert.ok(f.evidence.stateReads>0);
  assert.equal(f.evidence.stateWrites,0);
  assert.equal(await f.page.locator('#appRoot').isVisible(),false);
  await f.ctx.close();

  stage='real local password reset with manipulated URL';
  const r=await connect();
  await r.page.goto(app+'/?redirectTo=https%3A%2F%2Finvalid.example%2F#irrelevant',{waitUntil:'domcontentloaded'});
  await r.page.getByRole('button',{name:'Passwort vergessen?'}).click();
  await r.page.locator('#forgotEmail').fill(email);
  await r.page.getByRole('button',{name:'Link senden'}).click();
  await r.page.locator('#authMessageScreen').waitFor({state:'visible',timeout:30000});
  assert.deepEqual(r.evidence.reset,[app+'/']);
  stage='local reset email and canonical recovery link';
  const link=await findResetLink();
  stage='recovery UI before state load';
  await r.page.goto(link,{waitUntil:'domcontentloaded'});
  await r.page.locator('#authFormRecovery').waitFor({state:'visible',timeout:30000});
  assert.equal(await r.page.locator('#appRoot').isVisible(),false);
  assert.equal(r.evidence.stateReads,0,'recovery must not load state before reset completion');
  stage='password change, logout and login with new password';
  await r.page.locator('#recoveryPassword').fill(changed);
  await r.page.getByRole('button',{name:'Passwort speichern'}).click();
  await r.page.locator('#appRoot').waitFor({state:'visible',timeout:30000});
  await logout(r.page);
  await login(r.page,changed);
  await r.page.locator('#appRoot').waitFor({state:'visible',timeout:30000});
  assert.equal(r.evidence.stateWrites,0);
  assert.equal(sql("select data::text||'|'||server_revision::text||'|'||updated_at::text from public.app_state where user_id='"+uid+"';"),baseline,'read-only Auth tests changed state');
  console.log('PASS M3b.1: signup disabled, no user created, bootstrap fail-closed, real browser login/logout/navigation, failed load no write, local email reset and new password login');
}catch{
  // Never emit passwords, JWTs, reset URLs, HTML or browser trace into public CI logs.
  console.error('M3b.1 failed at stage: '+stage);
  process.exitCode=1;
}finally{
  for(const ctx of contexts)await ctx.close().catch(()=>{});
  if(browser)await browser.close();
  if(server.listening)await new Promise(resolve=>server.close(resolve));
}
