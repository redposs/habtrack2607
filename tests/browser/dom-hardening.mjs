// M3b.2 browser verification. The local SDK is real; every API/provider response is synthetic.
// No external requests and no database writes. Real Auth/CAS is covered by auth-entry/m3a-integration.
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {createServer} from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright';
const app='http://127.0.0.1:4173',api='http://127.0.0.1:54321';
const root=new URL('../../',import.meta.url);
const scriptPolicy="script-src 'self'; script-src-attr 'none'; object-src 'none'; base-uri 'none'";
const files=new Map([
  ['/index.html',['index.html','text/html; charset=utf-8']],
  ['/assets/app.js',['assets/app.js','text/javascript; charset=utf-8']],
  ['/assets/dom-safety.js',['assets/dom-safety.js','text/javascript; charset=utf-8']],
  ['/assets/vendor/supabase-2.121.0.js',['assets/vendor/supabase-2.121.0.js','text/javascript; charset=utf-8']]
]);
const server=createServer((req,res)=>{
  const u=new URL(req.url,app);
  if(req.method!=='GET'||u.origin!==app){res.writeHead(405).end();return;}
  if(u.searchParams.has('csp')||u.pathname.startsWith('/__csp-probe'))res.setHeader('Content-Security-Policy',scriptPolicy);
  res.setHeader('Cache-Control','no-store');
  if(u.pathname==='/__csp-probe'){
    // Same-origin, harmless sentinel: policy should deny inline script, inline event, and eval.
    res.writeHead(200,{'Content-Type':'text/html'}).end('<!doctype html><meta charset="utf-8"><script>window.__inline=1</script><button onclick="window.__event=1">probe</button><script src="/__csp-probe.js"></script>');return;
  }
  if(u.pathname==='/__csp-probe.js'){
    res.writeHead(200,{'Content-Type':'text/javascript'}).end("window.__external=1;try{eval('window.__eval=1')}catch(e){window.__evalBlocked=true}");return;
  }
  const f=files.get(u.pathname==='/'?'/index.html':u.pathname);
  if(f&&existsSync(new URL(f[0],root))){res.writeHead(200,{'Content-Type':f[1]}).end(readFileSync(new URL(f[0],root)));return;}
  res.writeHead(404).end();
});
const clone=x=>structuredClone(x);
const fmt=d=>d.toISOString().slice(0,10);
const today=fmt(new Date()),ago=n=>fmt(new Date(Date.now()-n*86400000));
const uid='11111111-2222-4333-8444-555555555555',email='fixture@example.invalid';
const user={id:uid,aud:'authenticated',role:'authenticated',email,app_metadata:{provider:'email',providers:['email']},user_metadata:{},created_at:new Date().toISOString()};
const key='sb_publishable_m3b2_synthetic_only';
const b64=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
const session={
  access_token:b64({alg:'HS256',typ:'JWT'})+'.'+b64({sub:uid,role:'authenticated',aud:'authenticated',aal:'aal1',exp:Math.floor(Date.now()/1000)+3600,iat:Math.floor(Date.now()/1000)})+'.c3ludGhldGlj',
  refresh_token:'synthetic-refresh-token',token_type:'bearer',expires_in:3600,user
};
const glyph='Äö 東京 "Zitat" & <Wert>';
const marker='<img data-m3b-canary="yes" src="https://outside.invalid/sentinel" onerror="window.__m3bCanary=1">';
const hid="h_Ä'\"<&",oid="o_ä'\"<&",mid="m_ö'\"<&";
const title='Titel '+glyph+' '+marker,habitName='Habit '+glyph+' '+marker,optionLabel='Option '+glyph;
const acceptedCover='https://covers.openlibrary.org/b/id/42-M.jpg';
const rejectedCover='https://covers.openlibrary.org.outside.invalid/b/id/42-M.jpg';
const book={id:mid,type:'book',status:'running',title,by:'Autor '+glyph,year:'2025',start:ago(2),end:null,rating:null,cover:acceptedCover,ref:null,info:{pages:99,genres:['Roman']}};
const initial={
  habits:[{id:hid,name:habitName,category:'Kategorie '+glyph,media:'',options:[{id:oid,label:optionLabel,points:2}]},{id:'h_second',name:'Bewegung',category:'Test',media:'',options:[{id:'o_second',label:'Erledigt',points:1}]}],
  entries:{[ago(2)]:{[hid]:oid},[ago(1)]:{h_second:'o_second'}},happiness:{[ago(1)]:7},
  media:[book,{id:'m_rejected',type:'movie',status:'want',title:'Unzulässiges Cover',by:'Test',year:'2025',start:null,end:null,rating:null,cover:rejectedCover,ref:null,info:{minutes:95,genres:['Drama']}}],
  mediaLog:{},unknownExtension:{keep:['x',null,7]}
};
const healthConnections=[
  {source:'apple',connected_at:new Date().toISOString(),synced_at:new Date().toISOString(),key_error:false,note:'Quelle '+glyph+' '+marker},
  {source:'garmin',connected_at:new Date().toISOString(),synced_at:new Date().toISOString(),key_error:false,note:null}
];
const healthRows=[
  {kind:'activity',id:'fixture-activity',day:ago(1),data:{sport:'other',type:'walking',name:'Spaziergang '+glyph+' '+marker,start:'08:00',seconds:1200,meters:1800,heartRate:90}},
  {kind:'activity',id:'fixture-activity2',day:ago(2),data:{sport:'other',type:'fixture_unknown',name:'Sport '+glyph+' '+marker,start:'08:00',seconds:900,meters:1500,heartRate:95}},
  {kind:'day',id:ago(1),day:ago(1),data:{steps:8000,pulse:65}},
  {kind:'sleep',id:ago(1),day:ago(1),data:{seconds:27000,pulse:54,start:ago(2)+'T23:00',end:ago(1)+'T06:30'}}
];
const pixel=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+Xs5YAAAAASUVORK5CYII=','base64');
const cors={'access-control-allow-origin':app,'access-control-allow-methods':'GET,POST,PATCH,PUT,DELETE,OPTIONS','access-control-allow-headers':'*'};
let browser,stage='startup';
const contexts=[];
function check(condition,label){assert.ok(condition,label);}
async function connect({csp=false,viewport={width:1280,height:800},data=initial,connections=healthConnections,rows=healthRows,invalidProvider=false}={}){
  const ctx=await browser.newContext({serviceWorkers:'block',viewport,timezoneId:'UTC',acceptDownloads:true});
  contexts.push(ctx);
  await ctx.addInitScript(cfg=>{
    window.__HT_TEST_CONFIG__=cfg; window.__m3bCanary=0; window.__m3bViolations=[];
    document.addEventListener('securitypolicyviolation',e=>window.__m3bViolations.push(e.effectiveDirective));
  },{url:api,key});
  const evidence={writes:[],reads:0,provider:0,healthReads:0,garminSync:0,rejected:[],pageErrors:[],state:clone(data)};
  const json=(route,body,status=200)=>route.fulfill({status,headers:cors,contentType:'application/json',body:JSON.stringify(body)});
  await ctx.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url()),method=req.method();
    if(u.origin===app&&method==='GET')return route.continue();
    if(u.origin===api){
      if(method==='OPTIONS')return route.fulfill({status:204,headers:cors});
      if(u.pathname==='/auth/v1/token'&&method==='POST')return json(route,session);
      if(u.pathname==='/auth/v1/user'&&method==='GET')return json(route,user);
      if(u.pathname==='/auth/v1/logout'&&method==='POST')return route.fulfill({status:204,headers:cors});
      if(u.pathname==='/rest/v1/app_state'&&method==='GET'){
        evidence.reads++;
        return json(route,[{data:evidence.state}]);
      }
      if(u.pathname==='/rest/v1/app_state'&&method==='POST'){
        const body=req.postDataJSON();
        evidence.writes.push(clone(body));
        if(body.user_id!==uid||!body.data)return json(route,{message:'fixture unexpected body'},400);
        evidence.state=clone(body.data);
        return route.fulfill({status:201,headers:cors});
      }
      if(u.pathname==='/rest/v1/health_connections'&&method==='GET')return json(route,connections);
      if(u.pathname==='/rest/v1/health_data'&&method==='GET'){evidence.healthReads++;return json(route,rows);}
      if(u.pathname==='/functions/v1/garmin-sync'&&method==='POST'&&req.postDataJSON()?.action==='sync'){evidence.garminSync++;return json(route,{ok:true});}
      if(u.pathname==='/functions/v1/media-search'&&method==='POST'){
        evidence.provider++;
        return json(route,{results:[{ref:'tmdb:movie:42',title:'Provider '+glyph+' '+marker,by:'Regie '+glyph,year:'2024',cover:invalidProvider?'javascript:window.__m3bCanary=1':null,info:{minutes:91,genres:['Drama']}}]});
      }
    }
    // Real providers never contacted, even for legitimate URLs.
    if(method==='GET'&&u.origin==='https://openlibrary.org'&&u.pathname==='/search.json'){
      evidence.provider++;
      return json(route,{docs:[{key:'/works/OL42W',title:'Provider '+glyph+' '+marker,author_name:['Autor '+glyph],first_publish_year:2024,cover_i:42,number_of_pages_median:100,ratings_count:7,ratings_average:4,subject:['fiction']}]});
    }
    if(method==='GET'&&['https://covers.openlibrary.org','https://image.tmdb.org'].includes(u.origin)&&(/^\/b\/id\/\d+-[SML]\.jpg$/.test(u.pathname)||/^\/t\/p\/w185\/[\w.-]+$/.test(u.pathname))){
      return route.fulfill({status:200,contentType:'image/png',body:pixel});
    }
    if(method==='GET'&&['https://fonts.googleapis.com','https://fonts.gstatic.com','https://cdn.jsdelivr.net'].includes(u.origin)){
      return route.fulfill({status:200,contentType:'text/css',body:''});
    }
    evidence.rejected.push({origin:u.origin,path:u.pathname,method});return route.abort('blockedbyclient');
  });
  const page=await ctx.newPage();
  page.setDefaultTimeout(9000);
  page.on('pageerror',e=>evidence.pageErrors.push(process.env.HT_LOCAL_CHROMIUM?e.message:'pageerror'));
  page.on('dialog',async dialog=>{evidence.pageErrors.push('dialog');await dialog.dismiss();});
  await page.goto(app+'/'+(csp?'?csp=1':''),{waitUntil:'domcontentloaded'});
  await page.locator('#authEmail').fill(email);
  await page.locator('#authPassword').fill('Synthetic-only-123!');
  await page.getByRole('button',{name:'Anmelden',exact:true}).click();
  return {ctx,page,evidence,csp};
}
async function ready(t){await t.page.locator('#appRoot').waitFor({state:'visible'});await t.page.locator('#habitList').waitFor({state:'visible'});check(t.evidence.reads>0,'state fetched via fixture transport');}
async function waitWrite(t,count,expected){
  for(let i=0;i<50&&t.evidence.writes.length<count;i++)await delay(100);
  await delay(450); // duplicate delegated handlers/debounced writes must not silently issue another write
  assert.equal(t.evidence.writes.length,count,'exact number of writes');
  const body=t.evidence.writes[count-1];
  assert.deepEqual(Object.keys(body).sort(),['data','updated_at','user_id']);
  assert.equal(body.user_id,uid);
  check(Number.isFinite(Date.parse(body.updated_at)),'valid write timestamp');
  assert.deepEqual(body.data,expected,'fixture update must preserve exact unrelated fields and legacy identity');
  assert.deepEqual(t.evidence.state,expected);
}
async function showTab(t,name){await t.page.locator('#tab-'+name).click();await t.page.locator('#screen-'+name).waitFor({state:'visible'});await verifyDom(t);}
async function verifyDom(t,{allowLoadError=false}={}){
  const result=await t.page.evaluate(()=>({
    canary:window.__m3bCanary,
    injected:document.querySelectorAll('[data-m3b-canary]').length,
    handler:[...document.querySelectorAll('*')].some(el=>[...el.attributes].some(a=>/^on/i.test(a.name))),
    forbiddenUrl:[...document.querySelectorAll('[src],[href]')].some(el=>[el.getAttribute('src'),el.getAttribute('href')].filter(Boolean).some(v=>/^\s*javascript:/i.test(v))),
    violations:window.__m3bViolations.filter(v=>v.startsWith('script-src'))
  }));
  assert.equal(result.canary,0,'canary must not execute');
  assert.equal(result.injected,0,'marker is text, never an element');
  assert.equal(result.handler,false,'no inline event attributes, even in hidden templates');
  assert.equal(result.forbiddenUrl,false,'no script URL');
  assert.deepEqual(result.violations,[],'normal app path must have no script-CSP violations');
  assert.deepEqual(t.evidence.pageErrors,[],'no unhandled runtime exceptions/dialogs');
  assert.deepEqual(t.evidence.rejected,[],'no external or unexpected request attempt');
}
function byData(page,selector,fields){return page.locator(selector).filter({visible:true}).all().then(async ls=>{
  for(const l of ls){const values=await l.evaluate(el=>({...el.dataset}));if(Object.entries(fields).every(([k,v])=>values[k]===v))return l;}
  throw Error('required data-bound control missing');
});}
async function readOnlyNavigation(t){
  const {page}=t;
  await verifyDom(t);
  check((await page.locator('#habitList').textContent()).includes(habitName),'exact literal habit label');
  await page.locator('#screen-heute [data-view="month"]').click(); await verifyDom(t);
  await page.locator('#screen-heute [data-view="week"]').click();
  await showTab(t,'rueckblick');
  await page.locator('#screen-rueckblick [data-period="week"]').click(); await verifyDom(t);
  await showTab(t,'muster');
  await page.locator('#screen-muster [data-period="all"]').click();await verifyDom(t);
  await showTab(t,'medien');
  check((await page.locator('#mediaLists').textContent()).includes(title),'exact literal media title');
  check(await page.locator('#mediaLists img[src="'+acceptedCover+'"]').count()>0,'permitted cover');
  assert.equal(await page.locator('#mediaLists img[src="'+rejectedCover+'"]').count(),0,'disallowed cover must not become request');
  await page.locator('#screen-medien [data-mediaview="stats"]').click();await verifyDom(t);
  await page.locator('#screen-medien [data-mediaview="items"]').click();
  // Existing media ID with quotes must remain actionable and editable.
  const mediaBtn=page.locator('#mediaLists button.open').filter({hasText:title}).first();
  await mediaBtn.click(); await page.locator('#mediaOverlay.open').waitFor();
  assert.equal(await page.locator('#mediaFormTitle').textContent(),title);
  await page.locator('#mediaOverlay button[aria-label="Schließen"]').click();
  await showTab(t,'gesundheit');
  await page.locator('#healthBody button[data-source="garmin"]').waitFor();await verifyDom(t);
  await page.locator('#healthBody button[data-source="garmin"]').click();
  await page.locator('#sourceOverlay.open').waitFor();
  check((await page.locator('#sourceCard').textContent()).includes('Garmin'),'source view accessible');
  await page.locator('#sourceCard button[aria-label="Schließen"]').click();
  await page.locator('#healthBody button[data-view="body"]').click();await verifyDom(t);
  for(const detail of ['sleep','night','pulse','steps']){
    await page.locator('#healthBody button[data-detail="'+detail+'"]').click();
    await page.locator('#healthBody button[data-period="year"]').click();await verifyDom(t);
    await page.locator('#healthBack').click();await verifyDom(t);
  }
  await showTab(t,'heute');
  assert.equal(t.evidence.writes.length,0,'navigation and viewing must not write');
  assert.deepEqual(t.evidence.state,initial);
}
async function positiveWrites(t){
  const {page}=t,expected=clone(initial);
  await page.getByRole('button',{name:'Bearbeiten',exact:true}).click();
  await page.locator('#habitOverlay.open').waitFor();
  await page.locator('#habitListManage button.open').filter({hasText:habitName}).click();
  await page.locator('#habitFormOverlay.open').waitFor();
  assert.equal(await page.locator('#habitNameInput').inputValue(),habitName);
  assert.equal(await page.locator('#optionsContainer .optlabel').first().inputValue(),optionLabel);
  // A local edit with literal markup/quotes must not be encoded a second time.
  expected.habits[0].name='Bearbeitet '+glyph+' '+marker;
  await page.locator('#habitNameInput').fill(expected.habits[0].name);
  await page.locator('#habitFormOverlay').getByRole('button',{name:'Speichern',exact:true}).click();
  await waitWrite(t,1,expected); await verifyDom(t);
  // Sort via data-bound existing buttons, retain original ID.
  await page.locator('#habitListManage button[aria-label]').filter({visible:true}).all().then(async buttons=>{
    const matching=[];for(const b of buttons){if((await b.getAttribute('aria-label'))===expected.habits[0].name+' nach unten')matching.push(b);}
    assert.equal(matching.length,1);await matching[0].click();
  });
  [expected.habits[0],expected.habits[1]]=[expected.habits[1],expected.habits[0]];
  await waitWrite(t,2,expected);
  await page.locator('#habitOverlay button[aria-label="Schließen"]').click();
  // Toggle exactly one habit on today; no duplicate listener after rerender.
  const cell=await byData(page,'#habitList button[data-cell]',{cell:today,habit:hid});
  await cell.click();expected.entries[today]={[hid]:oid};await waitWrite(t,3,expected);
  assert.equal(await (await byData(page,'#habitList button[data-cell]',{cell:today,habit:hid})).getAttribute('aria-pressed'),'true');
  await page.locator('#happinessWeek button[data-cell="'+today+'"]').click();
  await page.locator('#happinessWeek button[data-happiness="8"]').click();
  expected.happiness[today]=8;await waitWrite(t,4,expected);
  // Provider result is inert text, positive search fixture actually hits real SDK/application transport.
  await showTab(t,'medien');
  await page.locator('#mediaLists').getByRole('button',{name:'Hinzufügen',exact:true}).click();
  await page.locator('#mediaQuery').fill('test book');
  await page.locator('#mediaResults').getByText('Provider '+glyph+' '+marker,{exact:true}).waitFor();
  check(t.evidence.provider>0,'provider fixture used');
  await verifyDom(t);
  await page.locator('#mediaOverlay button[aria-label="Schließen"]').click();
  // Finish existing media, preserving exact data.
  await page.locator('#mediaLists button.open').filter({hasText:title}).click();
  await page.locator('#mediaDetails button[data-status="done"]').click();
  await page.locator('#mediaDetails button[data-rating="8"]').click();
  await page.locator('#mediaDetails').getByRole('button',{name:'Speichern',exact:true}).click();
  const saved=expected.media.find(m=>m.id===mid);saved.status='done';saved.end=today;saved.rating=8;
  await waitWrite(t,5,expected);await verifyDom(t);
  // Add a new habit via the actual form and validate generated keys separately.
  await showTab(t,'heute');
  await page.getByRole('button',{name:'Bearbeiten',exact:true}).click();
  await page.getByRole('button',{name:'Neuer Habit',exact:true}).click();
  await page.locator('#habitNameInput').fill('Neuer Habit '+glyph);
  await page.locator('#habitCategoryInput').fill('Kategorie');
  await page.locator('#optionsContainer .optlabel').fill('Option '+glyph);
  await page.locator('#optionsContainer .optpoints').fill('3');
  const generatedOption=await page.locator('#optionsContainer .optionrow').getAttribute('data-id');
  check(typeof generatedOption==='string'&&generatedOption.length>0,'option ID assigned');
  await page.locator('#habitFormOverlay').getByRole('button',{name:'Speichern',exact:true}).click();
  for(let i=0;i<50&&t.evidence.writes.length<6;i++)await delay(100);
  const added=t.evidence.writes[5]?.data.habits.at(-1);
  check(typeof added?.id==='string'&&added.id.length>0&&!expected.habits.some(h=>h.id===added.id),'new distinct habit ID');
  expected.habits.push({id:added.id,name:'Neuer Habit '+glyph,category:'Kategorie',options:[{id:generatedOption,label:'Option '+glyph,points:3}],media:''});
  await waitWrite(t,6,expected);
  await page.locator('#habitOverlay button[aria-label="Schließen"]').click();
  // Account confirmation timer restores nodes and handlers without a delete.
  await page.locator('#screen-heute button[aria-label="Konto"]').click();
  const danger=page.locator('#accountOverlay button.danger');
  await danger.click();check((await danger.textContent()).includes('Wirklich'),'confirm arm shown');
  await delay(3200);check((await danger.textContent()).includes('Alle Daten löschen'),'confirm restores original content');
  assert.equal(t.evidence.writes.length,6,'cancel by timeout must not mutate');
  const downloaded=page.waitForEvent('download');
  await page.getByRole('button',{name:/Backup herunterladen/}).click();
  const download=await downloaded;
  const path=await download.path();
  check(download.suggestedFilename().endsWith('.json'),'JSON download');
  const exported=JSON.parse(readFileSync(path,'utf8'));delete exported.health;
  assert.deepEqual(exported,expected,'JSON export exact state');
  await page.locator('#accountOverlay button').filter({hasText:'Abmelden'}).click();
  await page.locator('#authFormLogin').waitFor({state:'visible'});
  await verifyDom(t);
}
try{
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(4173,'127.0.0.1',resolve);});
  browser=await chromium.launch({headless:true,...(process.env.HT_LOCAL_CHROMIUM?{executablePath:process.env.HT_LOCAL_CHROMIUM==='1'?'/usr/bin/chromium':process.env.HT_LOCAL_CHROMIUM}:{}),
    args:['--disable-preconnect','--dns-prefetch-disable','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1']});
  stage='desktop with enforced script CSP, positive and negative literal render, fixture writes';
  const desktop=await connect({csp:true});await ready(desktop);
  await readOnlyNavigation(desktop);await positiveWrites(desktop);await desktop.ctx.close();
  console.log('PASS M3b.2 desktop CSP, navigation, provider and exact fixture write roundtrip');
  stage='mobile without CSP, literal render and navigation';
  const mobile=await connect({viewport:{width:375,height:812}});await ready(mobile);
  await readOnlyNavigation(mobile);await verifyDom(mobile);await mobile.ctx.close();
  console.log('PASS M3b.2 mobile without CSP, literal rendering and navigation');
  stage='manual media without optional info, media linking and same-session invalid reload';
  const linkState=clone(initial);linkState.habits[0].media='book';
  const link=await connect({data:linkState,connections:[],rows:[]});await ready(link);
  const linkExpected=clone(linkState);
  const workCell=await byData(link.page,'#habitList button[data-cell]',{cell:today,habit:hid});
  await workCell.click();
  await link.page.locator('#mediaOverlay.open').waitFor();
  linkExpected.entries[today]={[hid]:oid};await waitWrite(link,1,linkExpected);
  await (await byData(link.page,'#mediaResults button[data-pick]',{pick:mid})).click();
  linkExpected.mediaLog[today]={[hid]:mid};await waitWrite(link,2,linkExpected);
  check((await link.page.locator('#habitList button.worklink').textContent()).includes(title),'linked work title unchanged');
  await showTab(link,'medien');
  await link.page.locator('#mediaLists').getByRole('button',{name:'Hinzufügen',exact:true}).click();
  const manualTitle='Eigener Titel '+glyph+' '+marker;
  await link.page.locator('#mediaQuery').fill(manualTitle);
  await link.page.locator('#mediaResults button[data-result]').filter({hasText:'selbst eintragen'}).click();
  await link.page.locator('#mediaDetails').getByRole('button',{name:'Speichern',exact:true}).click();
  for(let i=0;i<50&&link.evidence.writes.length<3;i++)await delay(100);
  const manual=link.evidence.writes[2]?.data.media.at(-1);
  check(typeof manual?.id==='string'&&manual.id.length>0&&!linkExpected.media.some(m=>m.id===manual.id),'new distinct media ID');
  linkExpected.media.push({id:manual.id,type:'book',status:'want',title:manualTitle,by:'',year:'',cover:null,ref:null,start:null,end:null,rating:null});
  await waitWrite(link,3,linkExpected);await verifyDom(link);
  // Same user remains signed in. Simulate an Auth refresh/reload callback while a save timer is pending.
  const badReload=clone(linkExpected);badReload.happiness[today]='8" '+marker;
  link.evidence.state=badReload;
  await link.page.evaluate(async()=>{scheduleSave(); await showApp();});
  await link.page.locator('#loadErrorActions:visible').waitFor();
  assert.equal(await link.page.locator('#appRoot').isVisible(),false);
  // A stale attempted save after failure must not write previously loaded state.
  await link.page.evaluate(()=>saveState());
  await delay(500);await verifyDom(link,{allowLoadError:true});
  assert.equal(link.evidence.writes.length,3);assert.deepEqual(link.evidence.state,badReload);
  await link.ctx.close();
  console.log('PASS M3b.2 Media linking, manual media without metadata, invalid same-user reload prevents pending/stale writes');
  stage='malformed values cannot introduce markup, script or write';
  const malformed=[
    (()=>{const x=clone(initial);x.happiness[today]='7" '+marker;return x})(),
    (()=>{const x=clone(initial);x.habits[0].options[0].points='2" '+marker;return x})(),
    (()=>{const x=clone(initial);x.media[0].type='book" '+marker;return x})(),
    (()=>{const x=clone(initial);x.habits[0].id='__proto__';return x})(),
    (()=>{const x=clone(initial);x.entries[today]={[hid]:'not-present'};return x})()
  ];
  for(const [index,data] of malformed.entries()){
    stage='malformed fixture '+(index+1)+' cannot introduce markup, script or write';
    const t=await connect({data,connections:[],rows:[]});
    // Structurally invalid values must fail closed instead of silently saving repaired state.
    await t.page.locator('#loadErrorActions:visible, #appRoot:visible').first().waitFor({state:'visible'});
    if(await t.page.locator('#appRoot').isVisible()){await showTab(t,'medien');}
    await delay(500);await verifyDom(t,{allowLoadError:true});
    assert.equal(t.evidence.writes.length,0);assert.deepEqual(t.evidence.state,data);
    await t.ctx.close();
  }
  stage='invalid media provider URL remains inert';
  const provider=await connect({invalidProvider:true,connections:[],rows:[]});await ready(provider);
  await showTab(provider,'medien');
  await provider.page.locator('#mediaLists').getByRole('button',{name:'Hinzufügen',exact:true}).click();
  await provider.page.locator('#mediaTypes button[data-type="movie"]').click();
  await provider.page.locator('#mediaQuery').fill('synthetic film');
  for(let i=0;i<40&&provider.evidence.provider===0;i++)await delay(100);
  check(provider.evidence.provider>0,'movie provider fixture requested');
  await delay(500);await verifyDom(provider);
  assert.equal(provider.evidence.writes.length,0);assert.deepEqual(provider.evidence.state,initial);
  await provider.ctx.close();
  stage='valid Garmin automatic fixture write, invalid identity must not write';
  const sportState=clone(initial);sportState.garmin={habit:'h_second',from:ago(5),done:{}};
  const source=[{...healthConnections[1],synced_at:new Date(Date.now()-2*3600000).toISOString()}];
  const activity={kind:'activity',id:'activity-3',day:ago(3),data:{sport:'run',type:'running',name:'Testlauf',start:'08:00',seconds:1200,meters:3000,heartRate:90}};
  const validHealth=await connect({data:sportState,connections:source,rows:[activity]});
  await ready(validHealth);
  const expectedHealth=clone(sportState);expectedHealth.entries[ago(3)]={h_second:'o_second'};expectedHealth.garmin.done['activity-3']=1;
  await waitWrite(validHealth,1,expectedHealth);
  check(validHealth.evidence.garminSync>0&&validHealth.evidence.healthReads>0,'synthetic health sync used');
  await verifyDom(validHealth);await validHealth.ctx.close();
  // An upstream JSON object must not override its row identity or turn a key into prototype access.
  const broken=clone(activity);broken.data.id='__proto__';broken.data.day=today;
  const invalidHealth=await connect({data:sportState,connections:source,rows:[broken]});
  await ready(invalidHealth);
  for(let i=0;i<30&&invalidHealth.evidence.healthReads===0;i++)await delay(100);
  check(invalidHealth.evidence.healthReads>0,'invalid import actually fetched');
  await delay(1100);await verifyDom(invalidHealth);
  assert.equal(invalidHealth.evidence.writes.length,0);assert.deepEqual(invalidHealth.evidence.state,sportState);
  await invalidHealth.ctx.close();
  stage='CSP enforcement negative probe';
  const probe=await browser.newContext({serviceWorkers:'block'});contexts.push(probe);
  await probe.route('**/*',r=>new URL(r.request().url()).origin===app?r.continue():r.abort('blockedbyclient'));
  const pp=await probe.newPage();await pp.goto(app+'/__csp-probe');
  await pp.locator('button').click();
  assert.deepEqual(await pp.evaluate(()=>({external:window.__external,inline:window.__inline||0,event:window.__event||0,eval:window.__eval||0,evalBlocked:window.__evalBlocked})),{external:1,inline:0,event:0,eval:0,evalBlocked:true});
  await probe.close();
  console.log('PASS M3b.2 browser: desktop CSP and mobile no-CSP, literal rendering, fixture roundtrip, navigation, provider/health, malformed states, CSP probe; no real API/DB writes or external network');
}catch(error){
  console.error('M3b.2 FAILED: '+stage+' ('+error.name+')');
  if(process.env.HT_LOCAL_CHROMIUM)console.error(error.stack);
  process.exitCode=1;
}finally{
  for(const ctx of contexts)await ctx.close().catch(()=>{});
  if(browser)await browser.close();
  if(server.listening)await new Promise(resolve=>server.close(resolve));
}
