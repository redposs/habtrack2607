/* M3b.2: local, dependency-free guards for the existing v1 UI. No persistence or network. */
'use strict';
const forbiddenKeys=new Set(['__proto__','constructor','prototype']);
const isRecord=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null);
const isSafeId=v=>typeof v==='string'&&v.trim().length>0&&!v.includes('\0')&&!forbiddenKeys.has(v);
const isFiniteValue=v=>typeof v==='number'&&Number.isFinite(v);
const isRating=v=>Number.isInteger(v)&&v>=1&&v<=10;
const isDay=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const isMediaType=v=>['book','movie','tv'].includes(v);
const optional=(v,check)=>v===undefined||v===null||check(v);
const isText=v=>typeof v==='string'&&!v.includes('\0');
const isTextList=v=>Array.isArray(v)&&v.every(isText);
const isSafeNumber=v=>isFiniteValue(v)&&Math.abs(v)<=Number.MAX_SAFE_INTEGER;
const isMediaRef=v=>typeof v==='string'&&(/^(?:ol:\/works\/\w+|tmdb:(?:movie|tv):\d+)$/.test(v));
const safeMediaInfo=v=>optional(v,info=>isRecord(info)&&['genres','countries'].every(k=>optional(info[k],isTextList))&&['pages','minutes','episodes'].every(k=>optional(info[k],n=>isSafeNumber(n)&&n>=0))&&optional(info.average,n=>isSafeNumber(n)&&n>=0&&n<=10));
function isSafeMediaWork(m){
  return isRecord(m)&&safeJsonTree(m)&&isText(m.title)&&['by','cover','ref'].every(k=>optional(m[k],isText))&&optional(m.year,v=>isText(v)||Number.isInteger(v))&&safeMediaInfo(m.info);
}
function safeJsonTree(value){
  if(value===null||typeof value==='boolean'||typeof value==='string')return true;
  if(typeof value==='number')return Number.isFinite(value);
  if(Array.isArray(value))return value.every(safeJsonTree);
  return isRecord(value)&&Object.entries(value).every(([k,v])=>!forbiddenKeys.has(k)&&safeJsonTree(v));
}
function validateLegacyState(s){
  if(!isRecord(s)||!safeJsonTree(s)||!Array.isArray(s.habits)||!isRecord(s.entries))return false;
  const ids=new Set();
  for(const h of s.habits){
    if(!isRecord(h)||!isSafeId(h.id)||ids.has(h.id)||!isText(h.name)||!optional(h.category,isText)||!optional(h.media,v=>v===''||isMediaType(v))||!Array.isArray(h.options)||!h.options.length)return false;
    ids.add(h.id); const opts=new Set();
    for(const o of h.options){
      if(!isRecord(o)||!isSafeId(o.id)||opts.has(o.id)||!isText(o.label)||!isSafeNumber(o.points)||!optional(o.pointsHistory,v=>Array.isArray(v)&&v.every(p=>isRecord(p)&&isDay(p.before)&&isSafeNumber(p.points))))return false;
      opts.add(o.id);
    }
  }
  // Legacy deletion intentionally leaves historical references. Preserve those, never interpret them as new actions.
  const refMap=(v)=>isRecord(v)&&Object.entries(v).every(([d,row])=>isDay(d)&&isRecord(row)&&Object.entries(row).every(([key,id])=>isSafeId(key)&&(id===null||isSafeId(id))));
  if(!refMap(s.entries)||!optional(s.mediaLog,refMap)||!optional(s.happiness,v=>isRecord(v)&&Object.entries(v).every(([d,r])=>isDay(d)&&(r===null||isRating(r)))))return false;
  if(!optional(s.media,v=>Array.isArray(v)))return false;
  const mediaIds=new Set();
  for(const m of s.media??[]){
    if(!isSafeMediaWork(m)||!isSafeId(m.id)||mediaIds.has(m.id)||!isMediaType(m.type)||!optional(m.status,v=>['want','running','done'].includes(v))||!optional(m.start,v=>v===''||isDay(v))||!optional(m.end,v=>v===''||isDay(v))||!optional(m.rating,isRating))return false;
    if((m.status==='running'&&!isDay(m.start))||(m.status==='done'&&!isDay(m.end))||(m.start&&m.end&&m.start>m.end))return false;
    mediaIds.add(m.id);
  }
  if(!optional(s.garmin,g=>isRecord(g)&&optional(g.habit,isSafeId)&&optional(g.from,isDay)&&optional(g.done,d=>isRecord(d)&&Object.entries(d).every(([k,v])=>isSafeId(k)&&(v===true||v===false||v===0||v===1)))))return false;
  return true;
}
function safeCoverUrl(value){
  if(typeof value!=='string'||value.trim()!==value||/[\u0000-\u0020\\]/.test(value))return null;
  let u;try{u=new URL(value)}catch{return null;}
  if(u.protocol!=='https:'||u.username||u.password||u.port||u.search||u.hash)return null;
  // Exact origins and provider paths. No arbitrary outbound image requests.
  if(u.hostname==='covers.openlibrary.org'&&/^\/b\/id\/\d+-[SML]\.jpg$/.test(u.pathname))return u.href;
  if(u.hostname==='image.tmdb.org'&&/^\/t\/p\/w185\/[A-Za-z0-9_-]+\.(?:jpg|jpeg|png|webp)$/.test(u.pathname))return u.href;
  return null;
}
function safeHealthConnections(rows){
  return Array.isArray(rows)&&rows.every(c=>isRecord(c)&&safeJsonTree(c)&&['garmin','apple'].includes(c.source)&&optional(c.note,isText)&&optional(c.connected_at,v=>isText(v)&&Number.isFinite(Date.parse(v)))&&optional(c.synced_at,v=>isText(v)&&Number.isFinite(Date.parse(v)))&&optional(c.key_error,v=>typeof v==='boolean'))&&new Set(rows.map(c=>c.source)).size===rows.length;
}
const isNonnegativeNumber=v=>isSafeNumber(v)&&v>=0;
function safeAppleImportUrl(value,base){
  if(!isText(value))return null;
  try{const u=new URL(value), b=new URL(base);
    if(u.origin!==b.origin||u.username||u.password||u.hash||u.pathname!=='/functions/v1/health-import'||[...u.searchParams.keys()].join(',')!=='key'||!u.searchParams.get('key'))return null;
    if(u.protocol!=='https:'&&!(u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname)))return null;
    return u.href;
  }catch{return null;}
}
function validateHealthRows(rows){
  if(!Array.isArray(rows))return false;
  const keys=new Set();
  for(const r of rows){
    if(!isRecord(r)||!safeJsonTree(r)||!['activity','day','sleep'].includes(r.kind)||!isSafeId(r.id)||!isDay(r.day)||!isRecord(r.data))return false;
    const k=JSON.stringify([r.kind,r.id]);if(keys.has(k))return false;keys.add(k);
    const d=r.data;
    if(['id','day','zones','vo2','best1','best5','best10','best40','sets'].some(x=>Object.hasOwn(d,x)))return false;
    if(r.kind==='activity'){
      if(!['run','ride','other'].includes(d.sport)||!isText(d.type)||!optional(d.name,isText)||!isText(d.start)||!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(d.start)||!['meters','seconds','heartRate','climb'].every(x=>optional(d[x],isNonnegativeNumber))||!['z1','z2','z3','z4','z5','vo2','best1','best5','best10','best40','sets'].every(x=>optional(r[x],isNonnegativeNumber)))return false;
    }else{
      if(r.id!==r.day)return false;
      const numbers=r.kind==='day'?['steps','pulse','low','high']:['seconds','deep','light','rem','pulse'];
      if(!numbers.every(x=>optional(d[x],isNonnegativeNumber)))return false;
      if(r.kind==='sleep'&&!['start','end'].every(x=>optional(d[x],v=>isText(v)&&/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/.test(v)&&isDay(v.slice(0,10)))))return false;
      if(r.kind==='sleep'){
        if((d.start==null)!==(d.end==null))return false;
        if(d.start!=null&&(d.end.slice(0,10)!==r.day||d.start>=d.end||Date.parse(d.end+':00Z')-Date.parse(d.start+':00Z')>48*36e5))return false;
      }
      if(r.kind==='day'&&!['stepHours','pulseHours'].every(x=>optional(d[x],v=>Array.isArray(v)&&v.length===24&&v.every(n=>n===null||isNonnegativeNumber(n)))))return false;
    }
  }
  return true;
}
/* The legacy renderer uses fixed, reviewed fragments (HTML/SVG). Parse only into an inert
 * template, validate its vocabulary, then insert nodes. Text/attribute data is encoded at
 * construction; this gate is defense in depth, not a generic sanitizer for arbitrary HTML. */
const fragmentTags=new Set('a b br button circle datalist div h2 h3 i img input label li line ol option p path rect section select small span strong svg table tbody td text th thead tr tspan'.split(' '));
const fragmentAttrs=new Set('alt aria-expanded aria-hidden aria-label aria-live aria-pressed autocomplete class cx cy d data-all data-cell data-chart data-clear data-date data-days data-detail data-effect data-effect-view data-effects data-form-field data-habit data-happiness data-key data-kind data-last data-link data-mediayear data-open data-option data-period data-pick data-rating data-result data-share data-slots data-source data-sport data-status data-step data-view data-action data-habit-id data-media-id data-media-date disabled selected fill fill-opacity height href id inputmode list loading max min placeholder r rel role rx src step stroke stroke-linecap stroke-linejoin stroke-width style target text-anchor title type value viewbox width x x1 x2 y y1 y2'.split(' '));
const fragmentIds=new Set('appleNote appleUrl garminKey mediaError mediaNames rbCategory sourceError sourceSave'.split(' '));
const fragmentStyles=new Set('height width left right top bottom margin margin-top padding display font-weight font-size color background transform grid-column-start --v text-align cursor fill'.split(' '));
const styleValue=/^(?:-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?(?:px|%)?|(?:inherit|flex|default|center)|var\(--(?:cell-zero|happy(?:-[123])?|ink(?:-muted)?|on-accent|panel(?:-2)?|pill|score-(?:[0123]|neg-[12])|select|weight-semibold)\)|translateX\(-?(?:\d+(?:\.\d+)?|\.\d+)%\))$/i;
const colorValue=/^(?:none|transparent|currentColor|var\(--(?:cell-zero|happy(?:-[123])?|ink(?:-muted)?|on-accent|panel(?:-2)?|pill|score-(?:[0123]|neg-[12])|select)\)|color-mix\(in oklch, var\(--happy-3\) -?\d+%, var\(--happy-1\)\))$/i;
function checkedStyles(value){
  return value.split(';').filter(Boolean).every(part=>{const i=part.indexOf(':');return i>0&&fragmentStyles.has(part.slice(0,i).trim())&&styleValue.test(part.slice(i+1).trim());});
}
function renderMarkup(target,markup){
  if(typeof markup!=='string'||!target)throw new Error('DOM_RENDER_INPUT');
  const t=document.createElement('template');
  t.innerHTML=markup; // Sole inert parser; every destination is inventoried in tests/browser/dom-inventory.md.
  const seenIds=new Set();
  for(const el of t.content.querySelectorAll('*')){
    const tag=el.localName;
    if(!fragmentTags.has(tag)||!['http://www.w3.org/1999/xhtml','http://www.w3.org/2000/svg'].includes(el.namespaceURI))throw new Error('DOM_RENDER_TAG');
    for(const {name,value} of el.attributes){
      if(!fragmentAttrs.has(name.toLowerCase()))throw new Error('DOM_RENDER_ATTRIBUTE');
      if(name==='id'&&(!fragmentIds.has(value)||seenIds.has(value)))throw new Error('DOM_RENDER_ID');
      if(name==='id')seenIds.add(value);
      if(name==='src'&&(tag!=='img'||!safeCoverUrl(value)))throw new Error('DOM_RENDER_SRC');
      if(name==='href'&&(tag!=='a'||!['https://connect.garmin.com/app/settings/personalApiToken','shortcuts://run-shortcut?name=Habit%20Score'].includes(value)))throw new Error('DOM_RENDER_HREF');
      if(name==='style'&&!checkedStyles(value))throw new Error('DOM_RENDER_STYLE');
      if(['fill','stroke'].includes(name)&&!colorValue.test(value))throw new Error('DOM_RENDER_COLOR');
      if(name==='d'&&!/^[MLHVQZmlhvqz0-9., +\-e]*$/.test(value))throw new Error('DOM_RENDER_PATH');
    }
    if(tag==='img')el.addEventListener('error',()=>el.remove(),{once:true});
  }
  target.replaceChildren(t.content);
}
