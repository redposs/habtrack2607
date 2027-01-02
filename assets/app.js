
  // Fixed origins and reset destinations: no query/hash-driven configuration.
  // Local test setup is injected by the browser runner, never by a URL parameter.
  function resolveAuthConfig(){
    const {origin, pathname} = window.location;
    if(origin==='https://redposs.github.io' && ['/habtrack2607/','/habtrack2607/index.html'].includes(pathname)){
      return {url:'https://qykwaqnzayfisplyxctq.supabase.co',key:'sb_publishable_5k1ZIjkP2uTQBlGEtqNGZA_cWqYk8St',resetUrl:'https://redposs.github.io/habtrack2607/'};
    }
    if(origin==='http://127.0.0.1:4173' && ['/','/index.html'].includes(pathname)){
      const cfg=window.__HT_TEST_CONFIG__;
      if(cfg && cfg.url==='http://127.0.0.1:54321' && typeof cfg.key==='string' &&
        /^(?:eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|sb_publishable_[A-Za-z0-9_-]+)$/.test(cfg.key)){
        return {url:cfg.url,key:cfg.key,resetUrl:'http://127.0.0.1:4173/'};
      }
    }
    return null;
  }
  const authConfig=resolveAuthConfig();
  if(!authConfig || typeof window.supabase?.createClient!=='function'){
    const authError=document.getElementById('authError');
    authError.textContent='Anmeldung nicht verfügbar. Bitte prüfe die App-Adresse und lade die Seite erneut.';
    authError.classList.add('show');
    document.querySelectorAll('#authScreen input, #authScreen button').forEach(el=>{el.disabled=true;});
    throw new Error('AUTH_BOOTSTRAP_UNAVAILABLE');
  }
  const SUPABASE_URL=authConfig.url;
  const SUPABASE_KEY=authConfig.key;
  const AUTH_RESET_URL=authConfig.resetUrl;
  const sb=window.supabase.createClient(SUPABASE_URL,SUPABASE_KEY);
  let passwordRecoveryPending = new URLSearchParams(window.location.hash.slice(1)).get('type')==='recovery';
  let currentUser = null;
  let loadedUserId = null; // Nutzer, dessen Daten erfolgreich geladen wurden. Ohne Laden wird nie gespeichert.

  let state = { habits: [], entries: {} };
  let currentDate = new Date();
  let activeTab = 'heute';
  let editingHabitId = null;
  let saveTimer = null;

  /* ---------- helpers ---------- */
  function fmtDate(d){ const y=d.getFullYear(), m=String(d.getMonth()+1).padStart(2,'0'), day=String(d.getDate()).padStart(2,'0'); return y+'-'+m+'-'+day; }
  function parseDate(s){ const p=s.split('-').map(Number); return new Date(p[0], p[1]-1, p[2]); }
  function addDays(date,n){ const d=new Date(date); d.setDate(d.getDate()+n); return d; }
  function getRangeDates(startStr,endStr){ const res=[]; let d=parseDate(startStr); const endD=parseDate(endStr); while(d<=endD){ res.push(fmtDate(d)); d.setDate(d.getDate()+1); } return res; }
  function fmtScore(n){ return (n>0?'+':'')+n; }
  function round1(n){ return Math.round(n*10)/10; }
  function shortLabel(dateStr){ const d=parseDate(dateStr); return d.toLocaleDateString('de-DE',{day:'2-digit',month:'2-digit'}); }
  function genId(p){ return p+'_'+Math.random().toString(36).slice(2,9); }
  function escapeHtml(s){ return String(s).replace(/[&<>"'\r]/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;','\r':'&#13;'}[c])); }
  function habitById(id){ return state.habits.find(h=>h.id===id); }
  function hasEntries(d){ const day=state.entries[d]; if(!day) return false; return Object.keys(day).length>0; }

  /* Punkte einer Option an einem Tag. pointsHistory enthält frühere Werte, aufsteigend sortiert:
     { before:'2026-12-29', points:1 } heißt: an Tagen vor diesem Datum zählte die Option 1 Punkt. */
  function pointsOn(opt, dateStr){
    const past=(opt.pointsHistory||[]).find(p=>dateStr<p.before);
    return past ? past.points : opt.points;
  }

  function dayScore(dateStr, filter){
    const day = state.entries[dateStr]; if(!day) return 0;
    const catFilter = filter && filter.cat;
    const habitFilter = filter && filter.habit;
    let total=0;
    for(const habitId in day){
      const optId = day[habitId];
      if(optId==null) continue;
      const h = habitById(habitId); if(!h) continue;
      const cat = h.category || 'Ohne Kategorie';
      if(catFilter && !catFilter.includes(cat)) continue;
      if(habitFilter && !habitFilter.includes(habitId)) continue;
      const opt = h.options.find(o=>o.id===optId); if(!opt) continue;
      total += pointsOn(opt,dateStr);
    }
    return total;
  }



  /* ---------- Happiness ---------- */
  function happinessScore(dateStr){ return (state.happiness && state.happiness[dateStr]!=null) ? state.happiness[dateStr] : null; }
  function setHappiness(dateStr, value){
    if(!isDay(dateStr)||!isRating(value)) return;
    if(!state.happiness) state.happiness={};
    if(state.happiness[dateStr]===value){ delete state.happiness[dateStr]; }
    else { state.happiness[dateStr]=value; }
    scheduleSave();
    renderHeute();
  }



  /* ---------- storage (Supabase) ---------- */
  function seedState(){
    return {
      habits:[
        {id:'h_sport', name:'Sport', category:'Gesundheit', options:[{id:'o_sport_ja', label:'Sport gemacht', points:1}]},
        {id:'h_familie', name:'Familie', category:'Sozial', options:[{id:'o_fam_kontakt', label:'Kontakt gehabt', points:1}]},
        {id:'h_alkohol', name:'Alkohol', category:'Gesundheit', options:[
          {id:'o_alk_kein', label:'Kein Alkohol', points:1},
          {id:'o_alk_wenig', label:'Wenig Alkohol', points:-1},
          {id:'o_alk_viel', label:'Viel Alkohol', points:-2}
        ]}
      ],
      entries:{},
      happiness:{},
      media:[]
    };
  }

  async function loadState(){
    const userId = currentUser.id;
    try{
      const { data, error } = await sb.from('app_state').select('data').eq('user_id', userId).maybeSingle();
      if(error) throw error;
      if(!currentUser || currentUser.id!==userId) return false;
      const candidate=data ? data.data : seedState();
      if(!validateLegacyState(candidate)) throw new Error('INVALID_STORED_STATE');
      state=candidate;
      if(!state.happiness) state.happiness={};
      if(!state.media) state.media=[];
      loadedUserId = userId;
      if(!data){ await saveState(); }
      return true;
    }catch(e){
      console.error('Laden fehlgeschlagen');
      if(currentUser && currentUser.id===userId){ clearTimeout(saveTimer); loadedUserId=null; }
      return false;
    }
  }

  function scheduleSave(){
    clearTimeout(saveTimer);
    saveTimer=setTimeout(saveState, 350);
  }

  async function saveState(){
    if(!currentUser || loadedUserId!==currentUser.id) return;
    if(!validateLegacyState(state)){ showToast('Ungültige Daten. Es wurde nichts gespeichert.', 'danger'); return; }
    try{
      const { error } = await sb.from('app_state').upsert({ user_id: currentUser.id, data: state, updated_at: new Date().toISOString() });
      if(error) throw error;
    }catch(e){
      console.error('Speichern fehlgeschlagen');
      showToast('Speichern fehlgeschlagen. Bitte erneut versuchen.', 'danger');
    }
  }

  /* ---------- auth: UI-Zustände ---------- */
  function hideAllAuthSections(){
    document.getElementById('authFormLogin').style.display='none';
    document.getElementById('authFormForgot').style.display='none';
    document.getElementById('authFormRecovery').style.display='none';
    document.getElementById('authMessageScreen').style.display='none';
  }
  function showLoginForm(){
    hideAllAuthSections();
    document.getElementById('authFormLogin').style.display='';
    document.getElementById('authError').classList.remove('show');
  }
  function showForgotForm(){
    hideAllAuthSections();
    document.getElementById('authFormForgot').style.display='';
    document.getElementById('forgotError').classList.remove('show');
  }
  function showRecoveryForm(){
    hideAllAuthSections();
    document.getElementById('authFormRecovery').style.display='';
    document.getElementById('recoveryError').classList.remove('show');
  }
  function showAuthMessage(msg){
    hideAllAuthSections();
    document.getElementById('authMessageText').textContent = msg;
    document.getElementById('authMessageScreen').style.display='';
  }
  function showFieldError(id, msg){
    const el=document.getElementById(id);
    el.textContent=msg; el.classList.add('show');
  }

  /* ---------- auth: Aktionen ---------- */
  async function handleSignIn(){
    document.getElementById('authError').classList.remove('show');
    const email=document.getElementById('authEmail').value.trim();
    const password=document.getElementById('authPassword').value;
    if(!email||!password){ showFieldError('authError','Bitte E-Mail und Passwort eingeben.'); return; }
    passwordRecoveryPending=false;
    const { error } = await sb.auth.signInWithPassword({ email, password });
    if(error) showFieldError('authError', error.message);
  }

  async function handleForgotPassword(){
    document.getElementById('forgotError').classList.remove('show');
    const email=document.getElementById('forgotEmail').value.trim();
    if(!email){ showFieldError('forgotError','Bitte E-Mail eingeben.'); return; }
    const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: AUTH_RESET_URL });
    if(error){ showFieldError('forgotError', error.message); return; }
    showAuthMessage('Ein Link zum Zurücksetzen des Passworts wurde an '+email+' verschickt.');
  }

  async function handleUpdatePassword(){
    document.getElementById('recoveryError').classList.remove('show');
    const password=document.getElementById('recoveryPassword').value;
    if(!password || password.length<8){ showFieldError('recoveryError','Passwort muss mindestens 8 Zeichen haben.'); return; }
    const { error } = await sb.auth.updateUser({ password });
    if(error){ showFieldError('recoveryError', error.message); return; }
    showToast('Passwort geändert.');
    passwordRecoveryPending=false;
    showApp();
  }

  function handleLogout(){
    passwordRecoveryPending=false;
    closeAccountOverlay();
    sb.auth.signOut();
  }

  function setAppVisible(visible){
    ['appRoot','bottomNav'].forEach(id=>{ document.getElementById(id).style.display = visible ? '' : 'none'; });
  }
  function showLoadScreen(msg, isError){
    document.getElementById('loadMessage').textContent = msg;
    document.getElementById('loadErrorActions').style.display = isError ? '' : 'none';
    document.getElementById('loadScreen').classList.remove('hidden');
  }
  function hideLoadScreen(){ document.getElementById('loadScreen').classList.add('hidden'); }

  async function showApp(){
    if(passwordRecoveryPending) return;
    const userId = currentUser.id;
    document.getElementById('authScreen').classList.add('hidden');
    if(loadedUserId!==userId){
      setAppVisible(false);
      showLoadScreen('Daten werden geladen …', false);
    }
    const loaded=await loadState();
    if(!currentUser || currentUser.id!==userId) return;
    if(!loaded||loadedUserId!==userId){
      setAppVisible(false);
      showLoadScreen('Deine Daten konnten nicht geladen werden. Es wurde nichts verändert. Bitte prüfe deine Verbindung und versuche es erneut.', true);
      return;
    }
    hideLoadScreen();
    // Während des Ladens kann der Passwort-Reset-Bildschirm geöffnet worden sein.
    if(!document.getElementById('authScreen').classList.contains('hidden')) return;
    setAppVisible(true);
    document.getElementById('datePicker').value=fmtDate(currentDate);
    render();
    loadHealth();
  }

  function showAuthScreen(){
    clearTimeout(saveTimer);
    loadedUserId=null;
    health=emptyHealth(); appleUrl=''; closeSourceSheet();
    hideLoadScreen();
    document.getElementById('authScreen').classList.remove('hidden');
    setAppVisible(false);
    showLoginForm();
  }

  sb.auth.onAuthStateChange((event, session)=>{
    if(event === 'PASSWORD_RECOVERY'){
      passwordRecoveryPending=true;
      currentUser = session.user;
      hideLoadScreen();
      document.getElementById('authScreen').classList.remove('hidden');
      setAppVisible(false);
      showRecoveryForm();
      return;
    }
    if(session){
      currentUser=session.user;
      showApp();
    } else {
      currentUser=null;
      passwordRecoveryPending=false;
      showAuthScreen();
    }
  });

  async function initAuth(){
    const { data:{ session } } = await sb.auth.getSession();
    if(session){ currentUser=session.user; showApp(); }
    else { showAuthScreen(); }
  }

  /* ---------- Konto-Overlay ---------- */
  function openAccountOverlay(){
    document.getElementById('accountEmail').textContent = currentUser ? currentUser.email : '';
    document.getElementById('accountOverlay').classList.add('open');
  }
  function closeAccountOverlay(){
    document.getElementById('accountOverlay').classList.remove('open');
  }

  function openChangePasswordOverlay(){
    document.getElementById('currentPasswordInput').value='';
    document.getElementById('newPasswordInput').value='';
    document.getElementById('changePasswordError').classList.remove('show');
    document.getElementById('changePasswordOverlay').classList.add('open');
  }
  function closeChangePasswordOverlay(){
    document.getElementById('changePasswordOverlay').classList.remove('open');
  }

  async function handleChangePassword(){
    document.getElementById('changePasswordError').classList.remove('show');
    const currentPassword=document.getElementById('currentPasswordInput').value;
    const newPassword=document.getElementById('newPasswordInput').value;
    if(!currentPassword){ showFieldError('changePasswordError','Bitte aktuelles Passwort eingeben.'); return; }
    if(!newPassword || newPassword.length<8){ showFieldError('changePasswordError','Neues Passwort muss mindestens 8 Zeichen haben.'); return; }
    const { error: verifyError } = await sb.auth.signInWithPassword({ email: currentUser.email, password: currentPassword });
    if(verifyError){ showFieldError('changePasswordError','Aktuelles Passwort ist falsch.'); return; }
    const { error } = await sb.auth.updateUser({ password: newPassword });
    if(error){ showFieldError('changePasswordError', error.message); return; }
    closeChangePasswordOverlay();
    showToast('Passwort geändert.');
  }

  ['accountOverlay','habitOverlay','mediaOverlay'].forEach(id=>document.getElementById(id).addEventListener('click', e=>{ if(e.target.id===id) e.target.classList.remove('open'); }));

  /* ---------- toast ---------- */
  function showToast(msg, kind){
    kind = kind==='danger'?'danger':'success';
    const t=document.getElementById('toast');
    t.className='toast '+kind;
    t.querySelector('.ph').className='ph '+(kind==='danger'?'ph-warning-circle':'ph-check-circle');
    document.getElementById('toastMsg').textContent=msg;
    t.classList.add('show');
    clearTimeout(t._timer);
    t._timer=setTimeout(()=>t.classList.remove('show'),2200);
  }

  /* ---------- confirm-arm pattern (no native dialogs) ---------- */
  function armConfirm(btnEl, confirmLabel, action){
    if(btnEl.dataset.armed==='1'){
      btnEl.dataset.armed='0';
      btnEl._disarm();
      action();
    } else {
      btnEl.dataset.armed='1';
      const label=btnEl.querySelector('.grow')||btnEl;
      const original=[...label.childNodes];
      label.textContent=confirmLabel;
      btnEl.classList.add('armed');
      clearTimeout(btnEl._armTimer);
      btnEl._disarm=()=>{
        clearTimeout(btnEl._armTimer);
        btnEl.dataset.armed='0';
        label.replaceChildren(...original);
        btnEl.classList.remove('armed');
      };
      btnEl._armTimer=setTimeout(btnEl._disarm, 3000);
    }
  }

  /* ---------- tabs ---------- */
  function setTab(tab){ activeTab=tab; render(); window.scrollTo(0,0); }
  function render(){
    ['heute','rueckblick','muster','medien','gesundheit'].forEach(t=>{
      document.getElementById('tab-'+t).classList.toggle('active', activeTab===t);
      document.getElementById('screen-'+t).style.display = activeTab===t ? '' : 'none';
    });
    if(activeTab==='heute') renderHeute();
    else if(activeTab==='rueckblick') renderRueckblick();
    else if(activeTab==='muster') renderMuster();
    else if(activeTab==='medien') renderMedien();
    else renderHealth();
  }

  /* ---------- Heute screen ---------- */
  function prevDay(){ currentDate=addDays(currentDate,-1); renderHeute(); }
  function nextDay(){ currentDate=addDays(currentDate,1); renderHeute(); }
  function goToday(){ openCell=null; currentDate=new Date(); renderHeute(); }
  function jumpToDate(v){ if(isDay(v)){ openCell=null; currentDate=parseDate(v); renderHeute(); } }
  function goToDate(d){ openCell=null; currentDate=parseDate(d); activeTab='heute'; render(); window.scrollTo(0,0); }

  function toggleOption(habitId, optId){
    const candidate=habitById(habitId); if(!candidate || !candidate.options.some(o=>o.id===optId)) return;
    const dateStr=fmtDate(currentDate);
    if(!state.entries[dateStr]) state.entries[dateStr]={};
    if(state.entries[dateStr][habitId]===optId){
      delete state.entries[dateStr][habitId];
      if(Object.keys(state.entries[dateStr]).length===0) delete state.entries[dateStr];
      setMediaLink(dateStr, habitId, null);
    } else {
      state.entries[dateStr][habitId]=optId;
      if(!asksForWork(habitById(habitId), dateStr)) setMediaLink(dateStr, habitId, null);
    }
    scheduleSave();
    renderHeute();
    if(asksForWork(habitById(habitId), dateStr) && !linkedWork(dateStr, habitId)) openLinkSheet(habitId, dateStr);
  }

  const MIN_DAYS_FOR_AVERAGE = 5;
  let trendView = 'week';
  let openCell = null; // aufgeklappte Auswahl am gewählten Tag: {habit:id} oder {happiness:true}

  function fmtDecimal(n){ return fmtScore(round1(n)).replace('-','−').replace('.',','); }

  /* Sieben-Tage-Block, in dem der gewählte Tag liegt. Der jüngste Block endet heute. */
  function weekBlock(date){
    const today=parseDate(fmtDate(new Date()));
    const diff=Math.round((today-parseDate(fmtDate(date)))/864e5);
    const blocksBack=Math.floor(diff/7);
    const end=addDays(today,-7*blocksBack);
    return { blocksBack, dates:getRangeDates(fmtDate(addDays(end,-6)), fmtDate(end)) };
  }

  function habitPoints(habit, dateStr){
    const day=state.entries[dateStr];
    const opt=day && habit.options.find(o=>o.id===day[habit.id]);
    return opt ? pointsOn(opt,dateStr) : null;
  }

  /* "Kein Alkohol" steht unter "Alkohol": der Habit-Name muss im Knopf nicht wiederholt werden. */
  function shortOptionLabel(label, habitName){
    const suffix=' '+habitName.toLowerCase();
    return label.toLowerCase().endsWith(suffix) && label.length>suffix.length ? label.slice(0,-suffix.length) : label;
  }

  function signClass(points){ return points>0?'pos':(points<0?'neg':'zero'); }

  function renderDayHead(dateStr){
    const isToday=dateStr===fmtDate(new Date());
    document.getElementById('dayName').textContent=currentDate.toLocaleDateString('de-DE',{weekday:'long'});
    document.getElementById('dayDate').textContent=currentDate.toLocaleDateString('de-DE',currentDate.getFullYear()===new Date().getFullYear()?{day:'numeric',month:'long'}:{day:'numeric',month:'short',year:'numeric'});
    document.getElementById('datePicker').value=dateStr;
    document.getElementById('todayBtn').style.display=isToday?'none':'';
  }

  function renderDayScore(dateStr){
    const tracked=hasEntries(dateStr);
    const score=dayScore(dateStr,null);
    const num=document.getElementById('scoreNum');
    num.textContent=tracked?fmtDecimal(score):'–';
    num.className='scorebig '+(tracked?signClass(score):'');
  }

  /* Wie oft kam welcher Score in den 30 Tagen bis zum gewählten Tag vor, und wo liegt der Schnitt? */
  function renderScoreDistribution(dateStr){
    const scores=getRangeDates(fmtDate(addDays(currentDate,-29)),dateStr).filter(hasEntries).map(d=>dayScore(d,null));
    const own=hasEntries(dateStr)?Math.round(dayScore(dateStr,null)):null;
    const min=Math.min(-2,...scores.map(Math.round)), max=Math.max(3,...scores.map(Math.round));
    if(!Number.isSafeInteger(max-min)||max-min>1000){ document.getElementById('scoreDist').textContent='Score-Spanne zu groß für diese Darstellung.'; return; }
    const buckets=Array.from({length:max-min+1},(_,i)=>min+i);
    const counts=buckets.map(b=>scores.filter(v=>Math.round(v)===b).length);
    const top=Math.max(1,...counts), labelStep=Math.ceil(buckets.length/8);
    const sel=b=>b===own?' selected':'';
    const bars=buckets.map((b,i)=>'<i class="'+(counts[i]?signClass(b):'empty')+sel(b)+'" style="height:'+(counts[i]?Math.max(8,100*counts[i]/top)+'%':'2px')+'"></i>').join('');
    const labels=buckets.map(b=>'<span class="'+sel(b)+'">'+(b%labelStep===0||b===own?fmtDecimal(b):'')+'</span>').join('');
    let avgHtml='<div class="distavg" style="font-weight:400;color:inherit"><span>Schnitt ab '+MIN_DAYS_FOR_AVERAGE+' Tagen mit Eintrag</span></div>', avgText='';
    if(scores.length>=MIN_DAYS_FOR_AVERAGE){
      const avg=scores.reduce((a,v)=>a+v,0)/scores.length, pos=round1(100*(avg-min+.5)/buckets.length);
      avgHtml='<div class="distavg"><i style="left:'+pos+'%"></i><span style="left:'+pos+'%;transform:translateX(-'+pos+'%)">Ø '+fmtDecimal(avg)+'</span></div>';
      avgText=' Schnitt '+fmtDecimal(avg)+'.';
    }
    const aria='Tage je Score: '+buckets.map((b,i)=>counts[i]?fmtDecimal(b)+' an '+counts[i]:'').filter(Boolean).join(', ')+'.'+avgText;
    renderMarkup(document.getElementById('scoreDist'), 'Tage je Score, 30 Tage<div role="img" aria-label="'+escapeHtml(aria)+'"><div class="distbars">'+bars+'</div><div class="distlabels">'+labels+'</div>'+avgHtml+'</div>');
  }

  function dayAriaLabel(d){
    return parseDate(d).toLocaleDateString('de-DE',{weekday:'long',day:'numeric',month:'long'})+', '+(hasEntries(d)?'Score '+fmtDecimal(dayScore(d,null)):'kein Eintrag');
  }

  function renderTrend(dateStr, block){
    document.querySelectorAll('#screen-heute [data-view]').forEach(b=>b.setAttribute('aria-pressed', b.dataset.view===trendView));
    const month=trendView==='month', today=new Date();
    document.getElementById('trendBack').setAttribute('aria-label', month?'Monat davor':'Woche davor');
    document.getElementById('trendNext').setAttribute('aria-label', month?'Monat danach':'Woche danach');
    document.getElementById('trendNext').disabled = month ? dateStr.slice(0,7)>=fmtDate(today).slice(0,7) : block.blocksBack<=0;
    if(month) renderMonthGrid(dateStr);
    else renderWeekBars(dateStr, block);
  }

  function renderWeekBars(dateStr, block){
    document.getElementById('trendTitle').textContent = block.blocksBack===0 ? 'Letzte 7 Tage' : shortLabel(block.dates[0])+'–'+shortLabel(block.dates[6]);
    document.getElementById('trendKey').replaceChildren();
    const scores=block.dates.map(d=>hasEntries(d)?dayScore(d,null):null);
    const maxPos=Math.max(0,...scores), maxNeg=Math.max(0,...scores.map(v=>-v));
    const range=Math.max(3,maxPos+maxNeg);
    const zeroLine=100*maxNeg/range;
    renderMarkup(document.getElementById('trendBody'), '<div class="weekbars">'+block.dates.map((d,i)=>{
      const v=scores[i], size=100*Math.abs(v)/range;
      const cls=v===null?'none':signClass(v);
      const pos=v>0?'bottom:'+zeroLine+'%;height:'+size+'%':(v<0?'bottom:'+(zeroLine-size)+'%;height:'+size+'%':'bottom:'+zeroLine+'%;height:3px');
      return '<button type="button" class="daybar '+cls+(d===dateStr?' selected':'')+'" data-key="day-'+d+'" data-date="'+d+'" aria-label="'+escapeHtml(dayAriaLabel(d))+'" aria-pressed="'+(d===dateStr)+'">'+
        '<b>'+(v===null?'–':fmtDecimal(v))+'</b><span class="track"><span class="bar" style="'+pos+'"></span></span>'+
        '<span class="day">'+parseDate(d).toLocaleDateString('de-DE',{weekday:'short'}).replace('.','')+'</span></button>';
    }).join('')+'</div>');
  }

  function scoreShade(v){ return v>=3?'p3':v>=2?'p2':v>0?'p1':v===0?'zero':v>-2?'n1':'n2'; }

  function renderMonthGrid(dateStr){
    const y=currentDate.getFullYear(), m=currentDate.getMonth(), today=fmtDate(new Date());
    document.getElementById('trendTitle').textContent=currentDate.toLocaleDateString('de-DE',y===new Date().getFullYear()?{month:'long'}:{month:'short',year:'numeric'});
    renderMarkup(document.getElementById('trendKey'), '−2<span class="scale">'+['n2','n1','zero','p1','p2','p3'].map(c=>'<i class="shade-'+c+'"></i>').join('')+'</span>+3');
    const dates=getRangeDates(fmtDate(new Date(y,m,1)), fmtDate(new Date(y,m+1,0)));
    const offset=(new Date(y,m,1).getDay()+6)%7;
    renderMarkup(document.getElementById('trendBody'), '<div class="monthgrid">'+['Mo','Di','Mi','Do','Fr','Sa','So'].map(w=>'<span>'+w+'</span>').join('')+
      dates.map((d,i)=>'<button type="button" class="monthday '+(hasEntries(d)?'shade-'+scoreShade(dayScore(d,null)):'none')+(d===dateStr?' selected':'')+'"'+(i===0?' style="grid-column-start:'+(offset+1)+'"':'')+(d>today?' disabled':'')+' data-key="day-'+d+'" data-date="'+d+'" aria-label="'+escapeHtml(dayAriaLabel(d))+'" aria-pressed="'+(d===dateStr)+'">'+(i+1)+'</button>').join('')+'</div>');
  }

  function weekNames(block, dateStr){
    const withDate=trendView==='month' || block.blocksBack!==0;
    return '<div class="weekcols weeknames" aria-hidden="true">'+block.dates.map(d=>{
      const date=parseDate(d);
      return '<span'+(d===dateStr?' class="selected"':'')+'>'+date.toLocaleDateString('de-DE',{weekday:'short'}).replace('.','')+(withDate?'<br>'+date.getDate()+'.':'')+'</span>';
    }).join('')+'</div>';
  }
  function dayText(d){ return parseDate(d).toLocaleDateString('de-DE',{weekday:'long',day:'numeric',month:'long'}); }

  function renderHappinessWeek(dateStr, block){
    const values=block.dates.map(happinessScore), mean=meanOf(values);
    const isOpen=openCell!==null && openCell.happiness===true;
    document.getElementById('happinessValue').textContent=mean===null?'':'Ø '+fmtPlain(mean);
    renderMarkup(document.getElementById('happinessWeek'), weekNames(block,dateStr)+'<div class="weekcols" style="margin-top:8px">'+block.dates.map((d,i)=>{
      const v=values[i], sel=d===dateStr;
      return '<button type="button" class="cell happycell '+(v===null?'none':'set')+(sel?' selected':'')+'" style="--v:'+(v||0)+'" data-key="happy-'+d+'" data-cell="'+d+'" data-kind="happiness" aria-expanded="'+(isOpen&&sel)+'" aria-label="Happiness, '+dayText(d)+': '+(v===null?'offen':v+' von 10')+'">'+(v===null?'':v)+'</button>';
    }).join('')+'</div>'+(isOpen?'<div class="picker ten" role="group" aria-label="Happiness, '+dayText(dateStr)+'">'+Array.from({length:10},(_,i)=>i+1).map(n=>
      '<button type="button" data-key="happyval-'+n+'" data-happiness="'+n+'" aria-label="Happiness '+n+' von 10" aria-pressed="'+(n===happinessScore(dateStr))+'">'+n+'</button>').join('')+'</div>':''));
  }

  function renderHabitRows(dateStr, block){
    const list=document.getElementById('habitList');
    if(!state.habits.length){
      renderMarkup(list, '<p class="emptytext">Noch keine Habits. Tippe auf „Bearbeiten“ und lege den ersten an.</p>');
      return;
    }
    renderMarkup(list, weekNames(block,dateStr)+state.habits.map(h=>{
      const points=block.dates.map(d=>habitPoints(h,d)), many=h.options.length>1;
      const isOpen=openCell!==null && openCell.habit===h.id;
      const cells=block.dates.map((d,i)=>{
        const p=points[i], sel=d===dateStr, opt=p===null?null:h.options.find(o=>o.id===state.entries[d][h.id]);
        return '<button type="button" class="cell '+(p===null?'none':signClass(p)+(Math.abs(p)>=2?' strong':''))+(sel?' selected':'')+'" data-key="cell-'+escapeHtml(h.id)+'-'+d+'" data-cell="'+d+'" data-habit="'+escapeHtml(h.id)+'" aria-'+(many?'expanded="'+(isOpen&&sel):'pressed="'+(p!==null))+'" aria-label="'+escapeHtml(h.name+', '+dayText(d)+': '+(opt?opt.label+', '+fmtDecimal(p):'offen'))+'">'+(p===null?'':fmtDecimal(p))+'</button>';
      }).join('');
      const picker=isOpen?'<div class="picker" role="group" aria-label="'+escapeHtml(h.name+', '+dayText(dateStr))+'">'+h.options.map(o=>
        '<button type="button" data-key="opt-'+escapeHtml(JSON.stringify([h.id,o.id]))+'" data-habit="'+escapeHtml(h.id)+'" data-option="'+escapeHtml(o.id)+'" aria-pressed="'+((state.entries[dateStr]||{})[h.id]===o.id)+'">'+escapeHtml(shortOptionLabel(o.label,h.name))+' <small>'+fmtDecimal(pointsOn(o,dateStr))+'</small></button>').join('')+'</div>':'';
      const sum=points.some(p=>p!==null)?'<small>'+fmtDecimal(points.reduce((a,p)=>a+(p||0),0))+'</small>':'';
      const work=linkedWork(dateStr,h.id);
      const link=asksForWork(h,dateStr)?'<button type="button" class="worklink" data-key="link-'+escapeHtml(h.id)+'" data-link="'+escapeHtml(h.id)+'"'+(work?' aria-label="'+escapeHtml(work.title)+' ändern"':'')+'>'+(work?escapeHtml(work.title):MEDIA_TYPES[linkType(h)][0]+' wählen')+'</button>':'';
      return '<div class="habitrow"><h3><span>'+escapeHtml(h.name)+'</span>'+sum+link+'</h3><div class="weekcols">'+cells+'</div>'+picker+'</div>';
    }).join(''));
  }

  /* Tipp auf ein Feld: Der Tag wird gewählt. Eine einzelne Option schaltet sofort um, bei mehreren öffnet sich die Auswahl. */
  function tapCell(dateStr, habitId){
    const sameDay=dateStr===fmtDate(currentDate);
    currentDate=parseDate(dateStr);
    const habit=habitId ? habitById(habitId) : null;
    if(habit && habit.options.length===1){
      openCell=null;
      const optId=habit.options[0].id, wasSet=(state.entries[dateStr]||{})[habitId]===optId;
      toggleOption(habitId, optId);
      if(dateStr!==fmtDate(new Date())) showToast(habit.name+' am '+parseDate(dateStr).toLocaleDateString('de-DE',{day:'numeric',month:'long'})+(wasSet?' entfernt':' eingetragen'));
      return;
    }
    const wasOpen=sameDay && openCell!==null && (habit ? openCell.habit===habitId : openCell.happiness===true);
    openCell=wasOpen ? null : (habit ? {habit:habitId} : {happiness:true});
    renderHeute();
  }

  /* Pfeile: eine Woche oder in der Monatsansicht einen Monat weiter, aber nie über heute hinaus */
  function stepTrend(dir){
    let target=addDays(currentDate, 7*dir);
    if(trendView==='month'){
      const y=currentDate.getFullYear(), m=currentDate.getMonth()+dir;
      target=new Date(y, m, Math.min(currentDate.getDate(), new Date(y,m+1,0).getDate()));
    }
    const today=new Date();
    currentDate=target>today ? today : target;
    openCell=null;
    renderHeute();
  }

  function renderHeute(){
    const dateStr=fmtDate(currentDate);
    const block=weekBlock(currentDate);
    const focusKey=document.activeElement && document.activeElement.dataset.key;
    renderDayHead(dateStr);
    renderDayScore(dateStr);
    renderScoreDistribution(dateStr);
    renderTrend(dateStr, block);
    renderHappinessWeek(dateStr, block);
    renderHabitRows(dateStr, block);
    renderMediaToday(dateStr);
    if(focusKey){
      const el=[...document.querySelectorAll('#screen-heute [data-key]')].find(e=>e.dataset.key===focusKey);
      if(el) el.focus({preventScroll:true});
    }
  }

  document.getElementById('screen-heute').addEventListener('click', e=>{
    const btn=e.target.closest('button[data-key]');
    if(!btn) return;
    if(btn.dataset.view){ trendView=btn.dataset.view; openCell=null; renderHeute(); }
    else if(btn.dataset.step) stepTrend(Number(btn.dataset.step));
    else if(btn.dataset.link) openLinkSheet(btn.dataset.link, fmtDate(currentDate));
    else if(btn.dataset.cell) tapCell(btn.dataset.cell, btn.dataset.habit);
    else if(btn.dataset.date) jumpToDate(btn.dataset.date);
    else if(btn.dataset.happiness){ openCell=null; setHappiness(fmtDate(currentDate), Number(btn.dataset.happiness)); }
    else { openCell=null; toggleOption(btn.dataset.habit, btn.dataset.option); }
  });

  window.addEventListener('scroll', ()=>document.body.classList.toggle('scrolled', window.scrollY>4), {passive:true});

  /* ---------- Rückblick screen ---------- */
  const DAY_MS = 864e5;
  const rb = { period:'month', anchor:new Date(), metric:'score', selected:null, habit:null, category:null };

  /* Ein angetippter Habit oder eine gewählte Kategorie filtert den Score der ganzen Seite. */
  function rbFilter(){
    if(rb.habit && !habitById(rb.habit)) rb.habit=null;
    if(rb.category && !state.habits.some(h=>habitCategory(h)===rb.category)) rb.category=null;
    return rb.habit ? {habit:[rb.habit]} : rb.category ? {cat:[rb.category]} : null;
  }
  function habitCategory(h){ return h.category || 'Ohne Kategorie'; }

  function periodRange(period, anchor){
    const y=anchor.getFullYear(), m=anchor.getMonth();
    if(period==='week'){ const mon=addDays(anchor,-((anchor.getDay()+6)%7)); return [fmtDate(mon), fmtDate(addDays(mon,6))]; }
    if(period==='month') return [fmtDate(new Date(y,m,1)), fmtDate(new Date(y,m+1,0))];
    if(period==='year') return [y+'-01-01', y+'-12-31'];
    if(period==='quarter') return [fmtDate(addDays(anchor,-89)), fmtDate(anchor)];
    const logged=[...Object.keys(state.entries).filter(hasEntries), ...Object.keys(state.happiness||{})].sort();
    const today=fmtDate(new Date());
    return [logged.length && logged[0]<today ? logged[0] : today, today];
  }

  function stepAnchor(period, anchor, dir){
    const y=anchor.getFullYear(), m=anchor.getMonth();
    if(period==='week') return addDays(anchor,dir*7);
    return period==='month' ? new Date(y,m+dir,1) : new Date(y+dir,0,1);
  }

  function periodName(period, anchor, range){
    const thisYear=anchor.getFullYear()===new Date().getFullYear();
    if(period==='week') return shortLabel(range[0])+' bis '+shortLabel(range[1])+(thisYear?'':String(anchor.getFullYear()));
    if(period==='month') return anchor.toLocaleDateString('de-DE',thisYear?{month:'long'}:{month:'long',year:'numeric'});
    if(period==='year') return String(anchor.getFullYear());
    if(period==='quarter') return 'Letzte 90 Tage';
    return 'Seit '+parseDate(range[0]).toLocaleDateString('de-DE',{day:'numeric',month:'long',year:'numeric'});
  }

  function periodData(period, anchor, filter){
    const range=periodRange(period,anchor), today=fmtDate(new Date());
    const all=getRangeDates(range[0],range[1]);
    const dates=all.filter(d=>d<=today);
    let sum=0;
    return {
      name:periodName(period,anchor,range), length:all.length, start:range[0], dates,
      logged:dates.filter(hasEntries).length,
      scores:dates.map(d=>hasEntries(d)?dayScore(d,filter):null),
      happiness:dates.map(happinessScore),
      total:dates.map(d=>sum+=dayScore(d,filter)),
      isCurrent:range[1]>=today
    };
  }

  function meanOf(values){ const v=values.filter(x=>x!==null); return v.length ? v.reduce((a,x)=>a+x,0)/v.length : null; }

  /* Fasst Tageswerte zusammen: Tage bei Woche und Monat, sonst Wochen, ab etwa einem Jahr Monate. */
  function bucketize(data, values, unit){
    const buckets=[];
    data.dates.forEach((d,i)=>{
      const key=unit==='day'?i:unit==='week'?Math.floor(i/7):d.slice(0,7);
      const last=buckets[buckets.length-1];
      if(!last||last.key!==key) buckets.push({key,from:i,to:i}); else last.to=i;
    });
    buckets.forEach(b=>{ b.value=meanOf(values.slice(b.from,b.to+1)); });
    return buckets;
  }

  function axisTicks(data, period=rb.period){
    const d0=parseDate(data.start);
    if(data.length<=7) return Array.from({length:7},(_,i)=>[i,addDays(d0,i).toLocaleDateString('de-DE',{weekday:'short'}).replace('.','')]);
    if(period==='month') return [0,7,14,21,28].filter(i=>i<data.length).map(i=>[i,(i+1)+'.']);
    const starts=[];
    for(let d=new Date(d0.getFullYear(),d0.getMonth()+(d0.getDate()>1?1:0),1); ; d=new Date(d.getFullYear(),d.getMonth()+1,1)){
      const i=Math.round((d-d0)/DAY_MS);
      if(i>=data.length) break;
      starts.push([i,d]);
    }
    const step=[1,2,3,6,12,24].find(n=>starts.length/n<=6)||36;
    if(!starts.length) return [[0,shortLabel(data.start)]];
    return starts.filter(([,d])=>(d.getFullYear()*12+d.getMonth())%step===0).map(([i,d])=>[i, step>=12||(step>1&&d.getMonth()===0)?String(d.getFullYear()):d.toLocaleDateString('de-DE',{month:'short'}).replace('.','')]);
  }

  function niceTick(max){
    let t=1;
    for(let e=1; e<=max; e*=10) [1,2,5].forEach(f=>{ if(f*e<=max) t=f*e; });
    return t;
  }

  function renderRueckblick(){
    const cur=periodData(rb.period,rb.anchor,rbFilter());
    let prev=rb.period==='all' ? null : periodData(rb.period,stepAnchor(rb.period,rb.anchor,-1),rbFilter());
    if(prev && rb.period==='week') prev.name='Woche davor';
    const versus=!prev?'':rb.period==='week'?'zur Vorwoche':'zu '+(rb.period==='month'?stepAnchor(rb.period,rb.anchor,-1).toLocaleDateString('de-DE',{month:'short'}):prev.name);
    document.querySelectorAll('#screen-rueckblick [data-period]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.period===rb.period));
    document.querySelectorAll('#screen-rueckblick [data-metric]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.metric===rb.metric));
    document.getElementById('rbTitle').textContent=cur.name;
    document.getElementById('rbCoverage').textContent=cur.logged+' von '+cur.dates.length+(cur.dates.length===1?' Tag':' Tagen')+' eingetragen';
    document.getElementById('rbArrows').style.visibility=rb.period==='all'?'hidden':'';
    document.getElementById('rbNext').disabled=cur.isCurrent;
    const show=(id,key,fmt)=>{
      const v=meanOf(cur[key]), p=prev&&meanOf(prev[key]);
      document.getElementById(id).textContent=v===null?'–':fmt(v);
      const small=document.getElementById(id+'Prev');
      if(v===null||!prev||p===null){ small.textContent='Schnitt pro Tag'; return; }
      const diff=round1(v-p), cls=diff>0?'up':diff<0?'down':'';
      renderMarkup(small, '<span class="delta '+cls+'" title="'+prev.name+': '+fmt(p)+'"><span aria-hidden="true">'+(diff>0?'▲ ':diff<0?'▼ ':'±')+'</span>'+String(Math.abs(diff)).replace('.',',')+'<span class="sr">'+(diff>0?' höher':diff<0?' niedriger':'')+'</span></span>'+versus);
    };
    const fmtHappy=v=>String(round1(v)).replace('.',',');
    show('rbScore','scores',fmtDecimal);
    show('rbHappy','happiness',fmtHappy);
    const name=rb.habit?habitById(rb.habit).name:rb.category;
    document.getElementById('rbScoreName').textContent='Score'+(name?': '+name:'');
    renderRueckblickChart(cur,prev,fmtHappy,name);
    renderRueckblickHabits(cur,prev);
    renderRueckblickMedia();
  }

  function chartUnit(length){ return length<=31?'day':length<=400?'week':'month'; }

  /* Liefert [Startindex, Anzahl Tage] je Wochenende. n ist die Zahl der Tage im Zeitraum. */
  function weekendSpans(start, n){
    const spans=[];
    for(let i=0;i<n;i++){
      const wd=addDays(parseDate(start),i).getDay();
      if(wd===6) spans.push([i,i+1<n?2:1]);
      else if(wd===0&&i===0) spans.push([0,1]);
    }
    return spans;
  }

  function renderRueckblickHabits(cur, prev){
    const box=document.getElementById('rbHabits');
    const focused=document.activeElement&&document.activeElement.dataset.habit;
    const cats=[...new Set(state.habits.map(habitCategory))];
    const habits=state.habits.filter(h=>!rb.category||habitCategory(h)===rb.category);
    const W=Math.max(200,box.clientWidth-32), days=Math.max(cur.length,prev?prev.length:0), unit=chartUnit(cur.length), px=i=>i/days*W;
    const bands=unit==='day'?weekendSpans(cur.start,cur.length).map(([i,n])=>'<i class="band" style="left:'+(100*i/days).toFixed(2)+'%;width:'+(100*n/days).toFixed(2)+'%"></i>').join(''):'';
    const strong=unit==='day'?2:.75;
    const fill=v=>v===null?null:v===0?'var(--cell-zero)':v>0?(v>=strong?'var(--score-3)':unit!=='day'&&v<.35?'var(--score-1)':'var(--score-2)'):(v<=-strong?'var(--score-neg-2)':'var(--score-neg-1)');
    const rows=habits.map(h=>{
      const points=cur.dates.map(d=>habitPoints(h,d)), logged=points.filter(p=>p!==null);
      const cells=bucketize(cur,points.map((p,i)=>hasEntries(cur.dates[i])?(p||0):null),unit).map(b=>{
        const w=px(b.to-b.from+1), gap=Math.min(2,w*.2), c=fill(b.value);
        return '<rect x="'+(px(b.from)+gap/2).toFixed(1)+'" width="'+(w-gap).toFixed(1)+'" y="2" height="18" rx="'+Math.min(3,w/3).toFixed(1)+'" '+(c?'fill="'+c+'"':'fill="var(--panel)" stroke="var(--panel-2)"')+'/>';
      }).join('');
      const total=fmtDecimal(logged.reduce((a,p)=>a+p,0));
      return '<button type="button" class="rbhabit'+(rb.habit&&rb.habit!==h.id?' dim':'')+'" data-habit="'+escapeHtml(h.id)+'" aria-pressed="'+(rb.habit===h.id)+'"><span class="top"><span>'+escapeHtml(h.name)+'</span><small>'+logged.length+(logged.length===1?' Tag':' Tage')+'<b>'+total+'</b></small></span><svg aria-hidden="true" height="22" viewBox="0 0 '+W+' 22">'+cells+'</svg></button>';
    }).join('');
    const axis=axisTicks(cur).map(([i,t])=>{ const w=t.length*3.5; return '<text x="'+Math.min(W-w,Math.max(w,px(i+.5))).toFixed(1)+'" y="13" text-anchor="middle">'+t+'</text>'; }).join('');
    const select=cats.length>1?'<select id="rbCategory" aria-label="Kategorie"><option value="">Alle Kategorien</option>'+cats.map(c=>'<option value="'+escapeHtml(c)+'"'+(c===rb.category?' selected':'')+'>'+escapeHtml(c)+'</option>').join('')+'</select>':'';
    renderMarkup(box, '<div class="panelhead"><h2>'+(unit==='day'?'Tag für Tag':unit==='week'?'Woche für Woche':'Monat für Monat')+'</h2>'+select+'</div>'+
      (rows?'<div class="rbrows">'+bands+rows+'<svg class="rbaxis" aria-hidden="true" height="18" viewBox="0 0 '+W+' 18">'+axis+'</svg></div>':'<p class="emptytext">Noch keine Habits.</p>'));
    if(focused){ const el=[...box.querySelectorAll('[data-habit]')].find(b=>b.dataset.habit===focused); if(el) el.focus({preventScroll:true}); }
  }

  function renderRueckblickChart(cur, prev, fmtHappy, filterName){
    const box=document.getElementById('rbChart');
    const isScore=rb.metric==='score', key=isScore?'scores':'happiness';
    /* Happiness ist immer positiv, eine reine Summe stiege also auch in schlechten Phasen.
       Gesammelt wird deshalb der Abstand zum Schnitt des Zeitraums davor. */
    const ref=!isScore && prev && prev.happiness.filter(v=>v!==null).length>=3 ? meanOf(prev.happiness) : null;
    const clear=isScore&&filterName?'<button type="button" class="textbtn" data-clear="1"><i class="ph ph-x" aria-hidden="true"></i>Alle Habits</button>':'';
    const title='<h3><span>'+(isScore?'Gesammelte Punkte':ref===null?'Happiness im Verlauf':'Happiness gegenüber '+(rb.period==='week'?'der Vorwoche':prev.name))+'</span>'+clear+'</h3>';
    if(!cur[key].some(v=>v!==null)){ rb.selected=null; renderMarkup(box, title+'<p class="emptytext">Keine Einträge in diesem Zeitraum.</p>'); return; }
    if(prev && !prev[key].some(v=>v!==null)) prev=null;
    const W=Math.max(200,box.clientWidth-32), days=Math.max(cur.length,prev?prev.length:0);
    const x=i=>(i+.5)/days*W;
    const unit=chartUnit(cur.length);
    const buckets=bucketize(cur,cur[key],unit), mid=b=>x((b.from+b.to)/2);
    const path=pts=>pts.map((p,i)=>(i?'L':'M')+p[0].toFixed(1)+' '+p[1].toFixed(1)).join('');
    const line=(pts,color,w)=>'<path d="'+path(pts)+'" fill="none" stroke="'+color+'" stroke-width="'+w+'" stroke-linejoin="round" stroke-linecap="round"/>';
    const grid=(y,t)=>'<line x1="0" x2="'+W+'" y1="'+y+'" y2="'+y+'" stroke="var(--panel-2)"/><text x="'+W+'" y="'+(y-4)+'" text-anchor="end">'+t+'</text>';
    const color=isScore?'var(--score-3)':'var(--happy-3)', light=isScore?'var(--score-1)':'var(--happy-2)';
    const windowDays=cur.length<=31?7:30;
    let body='', H;
    if(unit==='day') weekendSpans(cur.start,cur.length).forEach(([i,n])=>{ body+='<rect class="weekend" x="'+(i/days*W).toFixed(1)+'" width="'+(n/days*W).toFixed(1)+'" y="0" height="@H" rx="4"/>'; });
    let lineAt;   /* Punkt und Beschriftung der Linie an einem Tag */
    const drawBars=(up,down,colorOf)=>{
      const scale=66/Math.max(3,up+down), zero=140+up*scale;
      buckets.forEach(b=>{
        if(b.value===null) return;
        const w=Math.min(28,Math.max(1.5,(b.to-b.from+1)/days*W*.76)), h=Math.max(2,Math.abs(b.value)*scale);
        body+='<rect x="'+(mid(b)-w/2).toFixed(1)+'" width="'+w.toFixed(1)+'" rx="'+Math.min(3,w/3).toFixed(1)+'" y="'+(b.value>0?zero-h:zero).toFixed(1)+'" height="'+h.toFixed(1)+'" fill="'+colorOf(b.value)+'"/>';
      });
      H=140+Math.max((up+down)*scale,10)+22;
    };
    if(isScore){
      const sums=[0,...cur.total,...(prev?prev.total:[])], hi=Math.max(1,...sums), lo=Math.min(0,...sums);
      const y=v=>18+(hi-v)/(hi-lo)*104, last=cur.total.length-1, tick=hi>=1?niceTick(hi):0;
      body+=grid(y(0),'0')+(tick&&y(0)-y(tick)>20?grid(y(tick),fmtDecimal(tick)):'');
      const low=lo<0?-niceTick(-lo):0;
      if(low&&y(low)-y(0)>20) body+=grid(y(low),fmtDecimal(low));
      lineAt=i=>[x(i),y(cur.total[i]),fmtDecimal(cur.total[i])];
      if(prev) body+=line(prev.total.map((v,i)=>[x(i),y(v)]),light,2.5);
      body+=line(cur.total.map((v,i)=>[x(i),y(v)]),color,3)+'<circle cx="'+x(last)+'" cy="'+y(cur.total[last])+'" r="5" fill="'+color+'" stroke="var(--pill)" stroke-width="2"/>';
      const vals=buckets.map(b=>b.value).filter(v=>v!==null), up=Math.max(0,...vals), down=Math.max(0,...vals.map(v=>-v));
      drawBars(up,down,v=>v<0?'var(--score-neg-2)':v===0?'var(--ink-muted)':'var(--score-2)');
    } else {
      let pts;
      if(ref!==null){
        let sum=0;
        const gaps=cur.happiness.map(v=>sum+=v===null?0:v-ref), hi=Math.max(0,...gaps), lo=Math.min(0,...gaps);
        const span=Math.max(10,hi-lo), y=v=>18+((hi+lo+span)/2-v)/span*104;
        body+=line([[0,y(0)],[W,y(0)]],light,2.5);
        pts=gaps.map((v,i)=>[x(i),y(v)]);
        lineAt=i=>[x(i),y(gaps[i]),fmtDecimal(gaps[i])];
      } else {
        const y=v=>126-v*10.8, mean=i=>meanOf(cur.happiness.slice(Math.max(0,i-windowDays+1),i+1));
        lineAt=i=>mean(i)===null?null:[x(i),y(mean(i)),'Ø '+fmtHappy(mean(i))];
        body+=grid(y(0),'0')+grid(y(5),'5')+grid(y(10),'10');
        pts=cur.happiness.map((_,i)=>[i,mean(i)]).filter(p=>p[1]!==null).map(p=>[x(p[0]),y(p[1])]);
      }
      const end=pts[pts.length-1];
      body+=line(pts,color,3)+'<circle cx="'+end[0]+'" cy="'+end[1]+'" r="5" fill="'+color+'" stroke="var(--pill)" stroke-width="2"/>';
      drawBars(10,0,()=>'var(--happy)');
    }
    axisTicks(cur).forEach(([i,t])=>{ const w=t.length*3.5; body+='<text x="'+Math.min(W-w,Math.max(w,x(i))).toFixed(1)+'" y="'+(H-4)+'" text-anchor="middle">'+t+'</text>'; });
    const per=unit==='day'?'Tag':unit==='week'?'Woche':'Monat';
    const sumOf=d=>d.total.length?fmtDecimal(d.total[d.total.length-1]):'0';
    const swatch=(c,t)=>'<span><i style="background:'+c+'"></i>'+t+'</span>';
    let info;
    if(isScore) info=swatch(color,cur.name+' '+sumOf(cur))+(prev?swatch(light,prev.name+' '+sumOf(prev)):'');
    else if(ref!==null) info=swatch(color,cur.name)+swatch(light,'Schnitt '+(rb.period==='week'?'Vorwoche':prev.name)+' '+fmtHappy(ref));
    else info=swatch(color,'Schnitt aus '+windowDays+' Tagen');
    info+='<span>Balken: '+(unit==='day'?(isScore?'Score':'Happiness')+' pro Tag':'Schnitt je '+per)+'</span>';
    const sel=rb.selected===null?null:buckets.find(b=>rb.selected>=b.from&&rb.selected<=b.to);
    if(sel){
      const d=cur.dates[sel.from], fmt=isScore?fmtDecimal:fmtHappy;
      const label=unit==='day'?parseDate(d).toLocaleDateString('de-DE',{weekday:'short',day:'numeric',month:'short'}):unit==='week'?'Woche ab '+shortLabel(d):parseDate(d).toLocaleDateString('de-DE',{month:'long',year:'numeric'});
      const value=sel.value===null?'kein Eintrag':(unit==='day'?(isScore?'Score ':'Happiness '):'Schnitt ')+fmt(sel.value);
      info='<span style="color:var(--ink)"><b style="font-weight:600">'+label+'</b> '+value+(isScore?', gesammelt '+fmtDecimal(cur.total[sel.to]):ref!==null?', gesammelt '+lineAt(sel.to)[2]:'')+'</span>'+(unit==='day'?'<button type="button" class="textbtn" data-open="'+d+'">Öffnen</button>':'');
      body=body.replace(/(<rect class="weekend"[^>]*>)*/,'$&'+'<rect x="'+(sel.from/days*W).toFixed(1)+'" width="'+((sel.to-sel.from+1)/days*W).toFixed(1)+'" y="0" height="'+(H-18)+'" rx="3" fill="var(--select)" fill-opacity=".8"/>');
      const at=lineAt(sel.to);
      if(at){
        const w=at[2].length*7.5+16, left=Math.min(W-w,Math.max(0,at[0]-w/2)), top=at[1]<36?at[1]+11:at[1]-35;
        body+='<circle cx="'+at[0]+'" cy="'+at[1]+'" r="6" fill="'+color+'" stroke="var(--pill)" stroke-width="2"/><rect class="callout" x="'+left+'" y="'+top+'" width="'+w+'" height="24" rx="8"/><text class="callouttext" x="'+(left+w/2)+'" y="'+(top+17)+'" text-anchor="middle">'+at[2]+'</text>';
      }
    }
    const aria=(isScore?'Gesammelte Punkte und Score':'Happiness')+' für '+cur.name+(isScore?', zusammen '+sumOf(cur):'');
    body=body.replace(/@H/g,H-18);
    renderMarkup(box, title+'<div class="rbkey" aria-live="polite">'+info+'</div><svg role="img" aria-label="'+escapeHtml(aria)+'" height="'+H.toFixed(0)+'" viewBox="0 0 '+W+' '+H.toFixed(0)+'" data-days="'+days+'" data-last="'+(cur.dates.length-1)+'">'+body+'</svg>');
  }

  document.getElementById('screen-rueckblick').addEventListener('click', e=>{
    const btn=e.target.closest('button');
    if(!btn) return;
    const {period,step,metric,open,habit,clear}=btn.dataset;
    if(open){ goToDate(open); return; }
    if(clear){ rb.habit=null; rb.category=null; }
    else if(habit){
      rb.habit=rb.habit===habit?null:habit; rb.metric='score';
      renderRueckblick();
      if(rb.habit) document.querySelector('#screen-rueckblick .rbtiles').scrollIntoView({behavior:'smooth',block:'start'});
      return;
    }
    else if(metric) rb.metric=metric;
    else if(period){ rb.period=period; rb.anchor=new Date(); rb.selected=null; }
    else if(step){ rb.anchor=stepAnchor(rb.period,rb.anchor,Number(step)); rb.selected=null; }
    else return;
    renderRueckblick();
  });
  document.getElementById('rbHabits').addEventListener('change', e=>{
    if(e.target.id!=='rbCategory') return;
    rb.category=e.target.value||null; rb.habit=null; rb.metric='score';
    renderRueckblick();
  });

  /* Antippen oder mit dem Finger über den Graphen ziehen zeigt die Werte des Tages. */
  (function(){
    const box=document.getElementById('rbChart');
    let drag=null;
    const dayAt=e=>{
      const svg=box.querySelector('svg');
      if(!svg) return null;
      const r=svg.getBoundingClientRect(), i=Math.floor((e.clientX-r.left)/r.width*Number(svg.dataset.days));
      return Math.max(0,Math.min(Number(svg.dataset.last),i));
    };
    const select=i=>{ if(i!==rb.selected){ rb.selected=i; renderRueckblick(); } };
    box.addEventListener('pointerdown', e=>{
      if(!e.target.closest('svg')) return;
      const i=dayAt(e);
      drag={before:rb.selected, start:i, moved:false};
      box.setPointerCapture(e.pointerId);
      select(i);
    });
    box.addEventListener('pointermove', e=>{
      if(!drag) return;
      const i=dayAt(e);
      if(i!==drag.start) drag.moved=true;
      select(i);
    });
    box.addEventListener('pointerup', ()=>{ if(drag&&!drag.moved&&drag.before===drag.start) select(null); drag=null; });
    box.addEventListener('pointercancel', ()=>{ if(drag) select(drag.before); drag=null; });
  })();
  window.addEventListener('resize', ()=>{ if(activeTab==='rueckblick') renderRueckblick(); else if(activeTab==='muster') renderMuster(); else if(activeTab==='gesundheit') renderHealth(); });

  /* ---------- Muster screen ---------- */
  const ms = { period:'all', anchor:new Date(), open:null, effectView:'diff' };
  const MIN_DAYS_PER_BAR = 3, MIN_DAYS_PER_HABIT = 5;

  function fmtPlain(v){ return String(round1(v)).replace('.',','); }

  function renderMuster(){
    const data=periodData(ms.period, ms.period==='quarter'?new Date():ms.anchor, null);
    document.querySelectorAll('#screen-muster [data-period]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.period===ms.period));
    document.getElementById('msTitle').textContent=data.name;
    document.getElementById('msCoverage').textContent=data.logged+' von '+data.dates.length+(data.dates.length===1?' Tag':' Tagen')+' eingetragen';
    document.getElementById('msArrows').style.visibility=ms.period==='year'?'':'hidden';
    document.getElementById('msNext').disabled=data.isCurrent;
    renderMusterWeekdays(data);
    renderMusterHabits(data);
    renderMusterScore(data);
  }

  /* Balken mit Zahl. groups: [{label, sub, value|null}], Werte dürfen negativ sein. */
  function valueBars(width, groups, plotHeight, minRange, fmt, colorOf, aria, weekend){
    const vals=groups.map(g=>g.value).filter(v=>v!==null);
    const up=Math.max(0,...vals), down=Math.max(0,...vals.map(v=>-v)), scale=plotHeight/Math.max(minRange,up+down);
    const gap=6, w=(width-gap*(groups.length-1))/groups.length, zero=18+up*scale, bottom=zero+down*scale+(down?18:0);
    let body='';
    groups.forEach((g,i)=>{
      const x=i*(w+gap), cx=(x+w/2).toFixed(1), v=g.value;
      if(v===null) body+='<text class="val" x="'+cx+'" y="'+(zero-6)+'" text-anchor="middle">–</text>';
      else {
        const h=Math.max(2,Math.abs(v)*scale);
        body+='<rect x="'+x.toFixed(1)+'" width="'+w.toFixed(1)+'" y="'+(v<0?zero:zero-h).toFixed(1)+'" height="'+h.toFixed(1)+'" rx="'+Math.min(6,h/2).toFixed(1)+'" fill="'+colorOf(v,g)+'"/>'+
          '<text class="val" x="'+cx+'" y="'+(v<0?zero+h+14:zero-h-5).toFixed(1)+'" text-anchor="middle">'+fmt(v)+'</text>';
      }
      if(weekend&&i>4) body+='<rect x="'+x.toFixed(1)+'" width="'+w.toFixed(1)+'" y="'+(bottom+4)+'" height="19" rx="6" fill="var(--cell-zero)"/>';
      if(g.label) body+='<text x="'+cx+'" y="'+(bottom+18).toFixed(1)+'" text-anchor="middle">'+escapeHtml(g.label)+'</text>';
      if(g.sub) body+='<text x="'+cx+'" y="'+(bottom+35).toFixed(1)+'" text-anchor="middle" style="font-size:12px">'+escapeHtml(g.sub)+'</text>';
    });
    const H=(bottom+(groups[0].sub?40:groups[0].label?25:2)).toFixed(0);
    return '<svg role="img" aria-label="'+escapeHtml(aria)+'" height="'+H+'" viewBox="0 0 '+width+' '+H+'">'+body+'</svg>';
  }

  function renderMusterWeekdays(data){
    const box=document.getElementById('msWeekdays'), W=Math.max(200,box.clientWidth-32);
    const names=['Mo','Di','Mi','Do','Fr','Sa','So'];
    const groupsOf=(values,labels)=>names.map((n,k)=>{
      const v=values.filter((x,i)=>x!==null&&(parseDate(data.dates[i]).getDay()+6)%7===k);
      return {label:labels?n:'', name:n, value:v.length>=MIN_DAYS_PER_BAR?meanOf(v):null};
    });
    const score=groupsOf(data.scores,false), happy=groupsOf(data.happiness,true);
    const best=g=>Math.max(...g.map(x=>x.value===null?-Infinity:x.value));
    const aria=(t,g,fmt)=>t+' je Wochentag: '+g.map(x=>x.name+' '+(x.value===null?'zu wenig Daten':fmt(x.value))).join(', ');
    const bs=best(score), bh=best(happy);
    const thin=[...score,...happy].some(g=>g.value===null);
    renderMarkup(box, '<h2>Wochentage</h2><p>Schnitt pro eingetragenem Tag'+(thin?', Zahlen ab '+MIN_DAYS_PER_BAR+' Tagen':'')+'</p><h3>Score</h3>'+
      valueBars(W,score,56,1,fmtDecimal,v=>v===bs?'var(--score-3)':v<0?'var(--score-neg-2)':'var(--score-2)',aria('Score',score,fmtDecimal))+
      '<h3>Happiness</h3>'+valueBars(W,happy,56,8,fmtPlain,v=>v===bh?'var(--happy-3)':'var(--happy-2)',aria('Happiness',happy,fmtPlain),true));
  }

  function pearsonCorrelation(xs, ys){
    const n = xs.length;
    if(n<2) return null;
    const meanX = xs.reduce((a,b)=>a+b,0)/n;
    const meanY = ys.reduce((a,b)=>a+b,0)/n;
    let num=0, denomX=0, denomY=0;
    for(let i=0;i<n;i++){
      const dx=xs[i]-meanX, dy=ys[i]-meanY;
      num+=dx*dy; denomX+=dx*dx; denomY+=dy*dy;
    }
    if(denomX===0 || denomY===0) return null;
    return num/Math.sqrt(denomX*denomY);
  }

  /* Vergleicht die Happiness an Tagen mit einer Option mit allen übrigen eingetragenen Tagen. */
  function habitEffects(data){
    const days=data.dates.map((d,i)=>({entry:state.entries[d],happy:data.happiness[i],logged:hasEntries(d)})).filter(x=>x.logged&&x.happy!==null);
    const rows=[];
    state.habits.forEach(h=>h.options.forEach(o=>{
      const w=days.filter(x=>x.entry[h.id]===o.id).map(x=>x.happy), wo=days.filter(x=>x.entry[h.id]!==o.id).map(x=>x.happy);
      const name=h.options.length===1?h.name:o.label.toLowerCase().includes(h.name.toLowerCase())?o.label:h.name+': '+o.label;
      const enough=w.length>=MIN_DAYS_PER_HABIT&&wo.length>=MIN_DAYS_PER_HABIT;
      rows.push({key:JSON.stringify([h.id,o.id]), name, count:w.length, withMean:meanOf(w), withoutMean:meanOf(wo), withoutCount:wo.length, diff:enough?meanOf(w)-meanOf(wo):null});
    }));
    return rows.sort((a,b)=>(b.diff===null?-Infinity:b.diff)-(a.diff===null?-Infinity:a.diff)||b.count-a.count);
  }

  function renderMusterHabits(data){
    const box=document.getElementById('msHabits'), rows=habitEffects(data);
    const focused=document.activeElement&&document.activeElement.dataset.effect;
    const max=Math.max(1.5,...rows.map(r=>Math.abs(r.diff||0)));
    const dayWord=n=>n+(n===1?' Tag':' Tage');
    const dots=ms.effectView==='means', means=rows.filter(r=>r.diff!==null).flatMap(r=>[r.withMean,r.withoutMean]);
    const lo=means.length?Math.floor(Math.min(...means)):1, hi=means.length?Math.max(lo+1,Math.ceil(Math.max(...means))):10, at=v=>(v-lo)/(hi-lo)*100;
    const toggle='<div class="segmented" role="group" aria-label="Darstellung">'+[['diff','Unterschied'],['means','Schnitt']].map(([k,t])=>'<button type="button" data-effect-view="'+k+'" aria-pressed="'+(ms.effectView===k)+'">'+t+'</button>').join('')+'</div>';
    const intro=dots?'<span class="msdot with"></span>mit dem Habit &nbsp; <span class="msdot without"></span>ohne &nbsp; Skala '+lo+' bis '+hi:'Happiness an Tagen mit dem Habit, verglichen mit Tagen ohne';
    renderMarkup(box, '<div class="mshead"><h2>Habits und Happiness</h2>'+toggle+'</div><p>'+intro+'</p>'+(rows.length?rows.map(r=>{
      const label='<span class="name">'+escapeHtml(r.name)+'<small>'+dayWord(r.count)+'</small></span>';
      if(r.diff===null) return '<div class="msrow thin">'+label+'<small>zu wenig Daten</small></div>';
      const v=round1(r.diff), cls=v>0?'pos':v<0?'neg':'', open=ms.open===r.key;
      const width=Math.max(1,Math.abs(r.diff)/max*50).toFixed(1);
      return '<button type="button" class="msrow" data-effect="'+escapeHtml(r.key)+'" aria-expanded="'+open+'">'+label+
        (dots?
        '<span class="dots"><i style="left:0;right:0"></i><i style="left:'+at(Math.min(r.withMean,r.withoutMean)).toFixed(1)+'%;width:'+(at(Math.max(r.withMean,r.withoutMean))-at(Math.min(r.withMean,r.withoutMean))).toFixed(1)+'%;background:'+(r.diff<0?'var(--score-neg-1)':'var(--happy-2)')+'"></i><i class="msdot without" style="left:'+at(r.withoutMean).toFixed(1)+'%"></i><i class="msdot with" style="left:'+at(r.withMean).toFixed(1)+'%"></i></span><span class="diff">'+fmtPlain(r.withMean)+'</span>'
        :
        '<span class="diffbar"><i style="'+(r.diff<0?'right':'left')+':50%;width:'+width+'%;background:'+(r.diff<0?'var(--score-neg-2)':'var(--score-2)')+'"></i></span>'+
        '<span class="diff '+cls+'">'+fmtDecimal(r.diff)+'</span>')+
        (open?'<small class="detail">Mit '+fmtPlain(r.withMean)+' an '+dayWord(r.count).replace(/Tage$/,'Tagen')+', ohne '+fmtPlain(r.withoutMean)+' an '+dayWord(r.withoutCount).replace(/Tage$/,'Tagen')+'</small>':'')+'</button>';
    }).join('')+'<p>Das zeigt, was zusammen auftritt, nicht was die Ursache ist.</p>':'<p class="emptytext">Noch keine Habits.</p>'));
    if(focused){ const el=[...box.querySelectorAll('[data-effect]')].find(b=>b.dataset.effect===focused); if(el) el.focus({preventScroll:true}); }
  }

  function renderMusterScore(data){
    const box=document.getElementById('msScore'), W=Math.max(200,box.clientWidth-32);
    const pairs=data.scores.map((s,i)=>[s,data.happiness[i]]).filter(p=>p[0]!==null&&p[1]!==null);
    const title='<h2>Score und Happiness</h2>';
    if(pairs.length<MIN_DAYS_PER_HABIT){ renderMarkup(box, title+'<p>Zu wenig Daten. Hier erscheint etwas ab '+MIN_DAYS_PER_HABIT+' Tagen mit Score und Happiness.</p>'); return; }
    const r=pearsonCorrelation(pairs.map(p=>p[0]),pairs.map(p=>p[1])), a=Math.abs(r||0);
    const lead=a<.2?'Kein klarer Zusammenhang zwischen Score und Happiness.':'Je höher der Score, desto '+(r>0?'höher':'niedriger')+' die Happiness.';
    const strength=a<.2?'':(a<.4?'Schwacher':a<.6?'Mittlerer':a<.8?'Starker':'Sehr starker')+' Zusammenhang';
    const lo=Math.min(...pairs.map(p=>Math.round(p[0]))), hi=Math.max(...pairs.map(p=>Math.round(p[0])));
    const size=Math.ceil((hi-lo+1)/8), groups=[];
    for(let from=size===1?lo:Math.floor(lo/size)*size; from<=hi; from+=size){
      const v=pairs.filter(p=>{ const s=Math.round(p[0]); return s>=from&&s<from+size; }).map(p=>p[1]);
      groups.push({label:fmtDecimal(from)+(size>1?'…':''), sub:v.length+' T.', value:v.length>=MIN_DAYS_PER_BAR?meanOf(v):null, count:v.length});
    }
    const color=v=>'color-mix(in oklch, var(--happy-3) '+Math.round((v-1)/9*100)+'%, var(--happy-1))';
    renderMarkup(box, title+'<p class="lead">'+lead+'</p><p>'+(r===null?'':(strength?strength+' (r = ':'r = ')+fmtDecimal(r).replace('+','')+(strength?')':'')+', ')+pairs.length+' Tage</p>'+
      '<h3>Happiness je Score</h3>'+valueBars(W,groups,86,8,fmtPlain,color,'Mittlere Happiness je Score: '+groups.map(g=>g.label+' '+(g.value===null?'zu wenig Daten':fmtPlain(g.value))).join(', ')));
  }

  document.getElementById('screen-muster').addEventListener('click', e=>{
    const btn=e.target.closest('button');
    if(!btn) return;
    const {period,step,effect,effectView}=btn.dataset;
    if(period){ ms.period=period; ms.anchor=new Date(); }
    else if(step) ms.anchor=stepAnchor('year',ms.anchor,Number(step));
    else if(effectView) ms.effectView=effectView;
    else if(effect) ms.open=ms.open===effect?null:effect;
    else return;
    renderMuster();
  });

  /* ---------- Habit-Verwaltung ---------- */
  function openHabitManager(){ renderHabitListManage(); document.getElementById('habitOverlay').classList.add('open'); }
  function closeOverlay(){ document.getElementById('habitOverlay').classList.remove('open'); }

  function renderHabitListManage(){
    const el=document.getElementById('habitListManage');
    if(!state.habits.length){ renderMarkup(el, '<p class="emptytext">Noch keine Habits. Lege den ersten an.</p>'); return; }
    renderMarkup(el, state.habits.map((h,i)=>'<div class="row">'+
      '<button class="open" data-action="habit-edit" data-habit-id="'+escapeHtml(h.id)+'" aria-label="'+escapeHtml(h.name)+' bearbeiten"><span class="grow">'+escapeHtml(h.name)+'<small>'+escapeHtml(habitCategory(h))+', '+h.options.length+(h.options.length===1?' Option':' Optionen')+'</small></span><i class="ph ph-pencil-simple end"></i></button>'+
      '<button class="iconbtn"'+(i===0?' disabled':'')+' data-action="habit-up" data-habit-id="'+escapeHtml(h.id)+'" aria-label="'+escapeHtml(h.name)+' nach oben"><i class="ph ph-caret-up"></i></button>'+
      '<button class="iconbtn"'+(i===state.habits.length-1?' disabled':'')+' data-action="habit-down" data-habit-id="'+escapeHtml(h.id)+'" aria-label="'+escapeHtml(h.name)+' nach unten"><i class="ph ph-caret-down"></i></button></div>').join(''));
  }

  function moveHabit(id, dir){
    const idx = state.habits.findIndex(h=>h.id===id);
    if(idx===-1) return;
    const newIdx = idx + dir;
    if(newIdx<0 || newIdx>=state.habits.length) return;
    const tmp = state.habits[idx];
    state.habits[idx] = state.habits[newIdx];
    state.habits[newIdx] = tmp;
    scheduleSave();
    renderHabitListManage();
    render();
  }

  function populateCategoryList(){
    const set=new Set(state.habits.map(h=>h.category).filter(Boolean));
    renderMarkup(document.getElementById('categoryList'), [...set].map(c=>'<option value="'+escapeHtml(c)+'">').join(''));
  }

  function openHabitForm(id){
    if(id!==null && !habitById(id)) return;
    editingHabitId=id;
    const isNew=!id;
    document.getElementById('formTitle').textContent= isNew? 'Neuer Habit':'Habit bearbeiten';
    document.getElementById('deleteHabitBtn').style.display= isNew? 'none':'inline-flex';
    const h = isNew
      ? {name:'',category:'',options:[{id:genId('o'),label:'',points:1}]}
      : JSON.parse(JSON.stringify(habitById(id)));
    document.getElementById('habitNameInput').value=h.name;
    document.getElementById('habitCategoryInput').value=h.category||'';
    document.getElementById('habitMediaInput').value=linkType(h);
    populateCategoryList();
    const container=document.getElementById('optionsContainer');
    container.replaceChildren();
    h.options.forEach(o=>addOptionRow(o.label,o.points,o.id));
    document.getElementById('habitFormOverlay').classList.add('open');
  }

  function closeHabitForm(){
    document.getElementById('habitFormOverlay').classList.remove('open');
    editingHabitId=null;
  }

  function addOptionRow(label,points,id){
    const container=document.getElementById('optionsContainer');
    const row=document.createElement('div');
    row.className='optionrow';
    row.dataset.id = id || genId('o');
    renderMarkup(row, '<input type="text" class="optlabel" aria-label="Bezeichnung" value="'+escapeHtml(label||'')+'" placeholder="Bezeichnung">'+
                     '<input type="number" class="optpoints" aria-label="Punkte" value="'+(points===undefined?1:points)+'" step="1">'+
                     '<button type="button" class="iconbtn" data-action="option-remove" aria-label="Option entfernen"><i class="ph ph-x"></i></button>');
    container.appendChild(row);
  }

  function saveHabit(){
    const name=document.getElementById('habitNameInput').value.trim();
    const category=document.getElementById('habitCategoryInput').value.trim();
    const rows=[...document.querySelectorAll('#optionsContainer .optionrow')];
    const options=rows.map(r=>({
      id:r.dataset.id,
      label:r.querySelector('.optlabel').value.trim(),
      points:Number(r.querySelector('.optpoints').value)
    })).filter(o=>o.label);
    if(options.some(o=>!isSafeId(o.id)||!isSafeNumber(o.points)||!Number.isInteger(o.points))||new Set(options.map(o=>o.id)).size!==options.length){ showToast('Bitte gültige Punkte und Optionen eingeben.', 'danger'); return; }
    if(!name){ showToast('Bitte einen Namen eingeben.', 'danger'); return; }
    if(!options.length){ showToast('Mindestens eine Option nötig.', 'danger'); return; }
    if(editingHabitId){
      const old=habitById(editingHabitId);
      const changed=[];
      options.forEach(o=>{
        const prev=old.options.find(x=>x.id===o.id);
        if(!prev) return;
        if(prev.pointsHistory) o.pointsHistory=prev.pointsHistory;
        if(prev.points!==o.points && optionUsedBeforeToday(old.id,o.id)) changed.push({option:o, from:prev.points});
      });
      if(changed.length){ askPointsChange({habitId:old.id, name, category, options, changed}); return; }
    }
    commitHabit(editingHabitId, name, category, options);
  }

  function optionUsedBeforeToday(habitId, optId){
    const today=fmtDate(new Date());
    return Object.keys(state.entries).some(d=>d<today && state.entries[d][habitId]===optId);
  }

  let pendingPointsChange = null;
  function askPointsChange(change){
    pendingPointsChange=change;
    renderMarkup(document.getElementById('pointsChangeList'), change.changed.map(c=>
      '<div class="row"><span class="grow">'+escapeHtml(c.option.label)+'</span><strong>'+fmtDecimal(c.from)+' → '+fmtDecimal(c.option.points)+'</strong></div>'
    ).join(''));
    document.getElementById('pointsChangeOverlay').classList.add('open');
    document.getElementById('pointsFromTodayBtn').focus();
  }
  function closePointsChange(){
    document.getElementById('pointsChangeOverlay').classList.remove('open');
    pendingPointsChange=null;
  }
  function applyPointsChange(retroactive){
    const change=pendingPointsChange;
    if(!change) return;
    const today=fmtDate(new Date());
    change.changed.forEach(({option,from})=>{
      if(retroactive){ delete option.pointsHistory; return; }
      const history=option.pointsHistory||[];
      // Zweite Änderung am selben Tag: der Wert für frühere Tage steht schon fest.
      if(!history.some(p=>p.before===today)) option.pointsHistory=[...history,{before:today, points:from}];
    });
    closePointsChange();
    commitHabit(change.habitId, change.name, change.category, change.options);
  }

  function commitHabit(habitId, name, category, options){
    let media=document.getElementById('habitMediaInput').value;
    // Ohne eigene Wahl gilt bei neuen Habits die Vermutung aus dem Namen
    if(!habitId && !media) media=linkType({name});
    if(habitId){
      const h=habitById(habitId);
      h.name=name; h.category=category; h.options=options; h.media=media;
    } else {
      state.habits.push({id:genId('h'), name, category, options, media});
    }
    scheduleSave();
    closeHabitForm();
    renderHabitListManage();
    render();
    showToast('Gespeichert.');
  }

  function deleteHabit(){
    if(!editingHabitId) return;
    state.habits=state.habits.filter(h=>h.id!==editingHabitId);
    scheduleSave();
    closeHabitForm();
    renderHabitListManage();
    render();
    showToast('Habit gelöscht.');
  }

  async function resetAllData(){
    if(Object.keys(health.sources).length || health.activities.length){
      const results=await Promise.all(Object.values(SOURCES).map(x=>sb.functions.invoke(x.fn,{ body:{ action:'disconnect' } })));
      if(results.some(r=>r.error||!r.data.ok)){ showToast('Löschen fehlgeschlagen. Bitte erneut versuchen.', 'danger'); return; }
      health=emptyHealth(); health.loaded=true;
    }
    state={habits:[],entries:{},happiness:{},media:[],mediaLog:{}};
    scheduleSave();
    closeAccountOverlay();
    render();
    showToast('Alle Daten gelöscht.');
  }

  /* ---------- Bücher, Filme, Serien ----------
     state.media: [{id, type:'book'|'movie'|'tv', title, by, year, cover, ref, status:'want'|'running'|'done', start, end, rating, info}]
     info: {genres, pages, minutes, episodes, countries, average} aus Open Library oder TMDB, average auf der Skala bis 10. Fehlt info, wird es nachgeladen.
     Medien geben keine Punkte und zählen nicht als Eintrag für den Tag. */
  const MEDIA_TYPES={ book:['Buch','Bücher'], movie:['Film','Filme'], tv:['Serie','Serien'] };
  let mediaFilter='all', mediaView='items', mediaYear=null; // mediaYear: Jahr als Text oder 'all'
  let mediaForm=null;   // {id|null, type, date, work, status, start, end, rating} und die Felder aus mediaFields
  let mediaSearchTimer=null, mediaSearchNo=0;

  function mediaCount(items){
    return Object.entries(MEDIA_TYPES).map(([t,names])=>{ const n=items.filter(m=>m.type===t).length; return n?n+' '+names[n===1?0:1]:''; }).filter(Boolean).join(', ');
  }
  function mediaDay(d){ return parseDate(d).toLocaleDateString('de-DE',d.slice(0,4)===String(new Date().getFullYear())?{day:'numeric',month:'long'}:{day:'numeric',month:'short',year:'numeric'}); }
  function coverHtml(m){
    const cover=safeCoverUrl(m.cover);
    const src=cover ? '<img src="'+escapeHtml(cover)+'" alt="" loading="lazy">' : '';
    return '<span class="cov '+(isMediaType(m.type)?m.type:'book')+'" aria-hidden="true">'+escapeHtml(m.title)+src+'</span>';
  }
  function mediaRow(m, line, date, canFinish){
    const sub=MEDIA_TYPES[m.type][0]+(m.by?', '+m.by:'');
    const end=canFinish ? '<button type="button" class="done" data-action="media-finish" data-media-id="'+escapeHtml(m.id)+'" data-media-date="'+escapeHtml(date)+'" aria-label="'+escapeHtml(m.title)+' beenden">Beendet</button>'
      : m.status==='done' && m.rating ? '<b class="rate" style="--v:'+Number(m.rating)+'" aria-label="Bewertung '+Number(m.rating)+' von 10">'+Number(m.rating)+'</b>' : '';
    return '<div class="mediarow"><button type="button" class="open" data-action="media-edit" data-media-id="'+escapeHtml(m.id)+'" data-media-date="'+escapeHtml(date)+'">'+coverHtml(m)+'<span class="grow">'+escapeHtml(m.title)+'<small>'+escapeHtml(sub)+'</small><small>'+line+'</small></span></button>'+end+'</div>';
  }

  function daysText(m, until){
    const n=linkedDays(m.id, until);
    return n && m.type!=='movie' ? ', an '+n+(n===1?' Tag ':' Tagen ')+(m.type==='book'?'gelesen':'gesehen') : '';
  }
  /* Heute: was an diesem Tag lief und was an ihm beendet wurde */
  function renderMediaToday(dateStr){
    const running=state.media.filter(m=>m.status!=='want' && m.start && m.start<=dateStr && !(m.end && m.end<=dateStr));
    const done=state.media.filter(m=>m.status==='done' && m.end===dateStr);
    renderMarkup(document.getElementById('mediaToday'), running.map(m=>mediaRow(m,(m.start===dateStr?'An diesem Tag angefangen':'Läuft seit '+mediaDay(m.start))+daysText(m,dateStr),dateStr,m.status==='running')).join('')
      +done.map(m=>mediaRow(m,'An diesem Tag beendet',dateStr,false)).join(''));
  }

  function renderRueckblickMedia(){
    const range=periodRange(rb.period,rb.anchor), all=rb.period==='all';
    const done=state.media.filter(m=>m.status==='done' && m.end && (all || (m.end>=range[0] && m.end<=range[1])));
    const btn=document.getElementById('rbMedia');
    btn.style.display=done.length?'':'none';
    renderMarkup(btn, '<span>'+mediaCount(done)+' beendet</span><i class="ph ph-caret-right"></i>');
  }

  function renderMedien(){
    document.querySelectorAll('#screen-medien [data-mediaview]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.mediaview===mediaView));
    document.querySelectorAll('#screen-medien [data-filter]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.filter===mediaFilter));
    if(mediaView==='stats'){ renderMediaStats(); return; }
    const today=fmtDate(new Date());
    const items=state.media.filter(m=>mediaFilter==='all'||m.type===mediaFilter);
    const running=items.filter(m=>m.status==='running').sort((a,b)=>b.start.localeCompare(a.start));
    const want=items.filter(m=>m.status==='want').reverse();
    const done=items.filter(m=>m.status==='done').sort((a,b)=>b.end.localeCompare(a.end));
    const grid=(list,line)=>'<div class="covgrid">'+list.map(m=>'<button type="button" data-action="media-edit" data-media-id="'+escapeHtml(m.id)+'" data-media-date="'+today+'" aria-label="'+escapeHtml(m.title)+' bearbeiten">'+coverHtml(m)+line(m)+'</button>').join('')+'</div>';
    const panel=(title,right,body)=>'<section class="panel mediapanel"><div class="panelhead"><h2>'+title+'</h2>'+right+'</div>'+body+'</section>';
    const years=[...new Set(done.map(m=>m.end.slice(0,4)))];
    renderMarkup(document.getElementById('mediaLists'), panel('Läuft','<button type="button" class="textbtn" data-action="media-add" data-media-date="'+today+'">Hinzufügen</button>',
        running.length?running.map(m=>mediaRow(m,'Seit '+mediaDay(m.start)+daysText(m,today),today,true)).join(''):'<p class="emptytext">'+(items.length?'Gerade läuft nichts.':'Noch nichts eingetragen. Tippe auf „Hinzufügen“ und suche einen Titel.')+'</p>')
      +(want.length?panel('Merkliste','<span class="avg">'+want.length+'</span>',grid(want,m=>MEDIA_TYPES[m.type][0])):'')
      +years.map(y=>{ const list=done.filter(m=>m.end.startsWith(y)); return panel('Beendet '+y,'<span class="avg">'+mediaCount(list)+'</span>',grid(list,m=>(m.rating?'<b>'+Number(m.rating)+'</b>, ':'')+parseDate(m.end).toLocaleDateString('de-DE',{day:'numeric',month:'short'}))); }).join(''));
  }
  document.getElementById('screen-medien').addEventListener('click', e=>{
    const btn=e.target.closest('[data-filter],[data-mediaview],[data-mediayear]');
    if(!btn) return;
    if(btn.dataset.filter) mediaFilter=btn.dataset.filter;
    else if(btn.dataset.mediaview){ mediaView=btn.dataset.mediaview; if(mediaView==='stats') fillMediaInfo(); }
    else mediaYear=btn.dataset.mediayear;
    renderMedien();
  });

  /* Länge: bei Büchern Seiten, bei Filmen Minuten, bei Serien Folgen */
  const MEDIA_LENGTH={ book:['pages','Seiten'], movie:['minutes','Minuten'], tv:['episodes','Folgen'] };
  const MEDIA_BY={ book:'Autor oder Autorin', movie:'Regie', tv:'Von' };
  function mediaFields(type, w){
    const info=w.info||{}, genre=(info.genres||[])[0]||'';
    return { title:w.title||'', by:w.by||'', year:w.year||'', genre, length:info[MEDIA_LENGTH[type][0]]||'' };
  }
  /* Namen, die für diese Art schon eingetragen sind */
  function knownNames(type){
    return [...new Set(state.media.filter(m=>m.type===type).flatMap(m=>(m.by||'').split(', ')).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'de'));
  }
  /* ---------- Habits mit Titeln verknüpfen ----------
     habit.media: 'book'|'movie'|'tv' oder '' für nichts. Fehlt es, entscheidet der Name, zum Beispiel „Lesen“.
     state.mediaLog: { '2026-12-29': { habitId: mediaId } } */
  function linkType(h){
    if(h.media!==undefined) return h.media;
    return /\b(ge)?lesen\b|\bb(uch|ücher)\b/i.test(h.name)?'book':/\b(filme?|kino)\b/i.test(h.name)?'movie':/\bserien?\b/i.test(h.name)?'tv':'';
  }
  /* Bei mehreren Optionen fragt die App nur bei Pluspunkten, also nicht bei „Nicht gelesen“. */
  function asksForWork(h, dateStr){
    if(!h || !linkType(h)) return false;
    const opt=h.options.find(o=>o.id===(state.entries[dateStr]||{})[h.id]);
    return !!opt && (h.options.length===1 || pointsOn(opt,dateStr)>0);
  }
  function linkedWork(dateStr, habitId){
    const id=((state.mediaLog||{})[dateStr]||{})[habitId];
    return id ? state.media.find(m=>m.id===id) || null : null;
  }
  function setMediaLink(dateStr, habitId, mediaId){
    if(!state.mediaLog) state.mediaLog={};
    const day={ ...state.mediaLog[dateStr] };
    if(mediaId) day[habitId]=mediaId; else delete day[habitId];
    if(Object.keys(day).length) state.mediaLog[dateStr]=day; else delete state.mediaLog[dateStr];
  }
  function linkedDays(mediaId, until){
    return Object.keys(state.mediaLog||{}).filter(d=>d<=until && Object.values(state.mediaLog[d]).includes(mediaId)).length;
  }
  function openLinkSheet(habitId, dateStr){
    openMediaSheet(null, dateStr, false, { habitId, date:dateStr, type:linkType(habitById(habitId)) });
  }
  function finishLink(mediaId){
    const link=mediaForm.link;
    setMediaLink(link.date, link.habitId, mediaId);
    scheduleSave();
    closeMediaSheet();
    render();
  }

  /* Gemerkte und laufende Titel, die beim Hinzufügen direkt zur Wahl stehen. Beim Verknüpfen auch solche, die an dem Tag liefen. */
  function openWorks(type, query){
    const q=(query||'').toLowerCase();
    return state.media.filter(m=>m.type===type && (m.status!=='done' || ranOnLinkDay(m)) && (!q || (m.title+' '+(m.by||'')).toLowerCase().includes(q)))
      .sort((a,b)=>(a.status==='running'?0:1)-(b.status==='running'?0:1));
  }
  function ranOnLinkDay(m){
    const link=mediaForm && mediaForm.link;
    return !!link && m.status==='done' && m.end>=link.date && (m.start||m.end)<=link.date;
  }
  function openWorksHtml(type, query){
    return openWorks(type,query).map(m=>'<button type="button" class="row" data-pick="'+escapeHtml(m.id)+'">'+coverHtml(m)+'<span class="grow">'+escapeHtml(m.title)+'<small>'+(m.status==='running'?'Läuft seit '+mediaDay(m.start):m.status==='done'?'Beendet am '+mediaDay(m.end):'Auf deiner Merkliste')+'</small></span><i class="ph ph-caret-right end"></i></button>').join('');
  }
  function showOpenWorks(){
    const box=document.getElementById('mediaResults'), html=openWorksHtml(mediaForm.type);
    box.style.display=html?'':'none';
    renderMarkup(box, html);
  }
  /* Gemerktes wird zu „Angefangen“, ein Film gleich zu „Beendet“ */
  function pickOpenWork(id){
    const m=state.media.find(x=>x.id===id), date=mediaForm.date, link=mediaForm.link;
    if(link && (m.status==='done' || (m.status==='running' && m.type!=='movie'))){
      if(m.status==='running' && link.date<m.start) m.start=link.date;
      finishLink(id);
      showToast(m.title+' verknüpft.');
      return;
    }
    openMediaSheet(id, date, false, link);
    if(m.type==='movie') setMediaStatus('done');
    else if(m.status==='want') setMediaStatus('running');
  }

  /* date: Tag, der für Start und Ende vorgeschlagen wird. finish: gleich auf „Beendet“ stellen */
  function openMediaSheet(id, date, finish, link){
    const m=id && state.media.find(x=>x.id===id);
    if((id && !m)||!isDay(date)) return;
    const today=fmtDate(new Date());
    if(date>today) date=today;
    mediaForm=m ? {id, type:m.type, date, work:m, status:finish?'done':m.status, start:m.start||'', end:m.end||(finish?date:''), rating:m.rating||null, ...mediaFields(m.type,m)}
      : {id:null, type:link?link.type:mediaFilter==='all'||activeTab!=='medien'?'book':mediaFilter, date, work:null, status:activeTab==='medien'?'want':'running', start:'', end:'', rating:null, ...mediaFields('book',{})};
    mediaForm.link=link||null;
    document.getElementById('mediaFormTitle').textContent=m?m.title:link?{book:'Welches Buch?',movie:'Welcher Film?',tv:'Welche Serie?'}[link.type]:'Hinzufügen';
    document.getElementById('mediaTypes').style.display=m||link?'none':'';
    document.getElementById('mediaSearchField').style.display=m?'none':'';
    document.getElementById('mediaQuery').value='';
    if(m) document.getElementById('mediaResults').style.display='none'; else showOpenWorks();
    mediaSearchNo++; clearTimeout(mediaSearchTimer);
    renderMediaTypes();
    renderMediaDetails();
    document.getElementById('mediaOverlay').classList.add('open');
    if(!m && !openWorks(mediaForm.type).length) document.getElementById('mediaQuery').focus();
  }
  function closeMediaSheet(){ mediaSearchNo++; clearTimeout(mediaSearchTimer); document.getElementById('mediaOverlay').classList.remove('open'); }

  function renderMediaTypes(){
    document.querySelectorAll('#mediaTypes [data-type]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.type===mediaForm.type));
  }

  /* Open Library kennt nur freie Schlagworte. Das Genre mit den meisten Treffern gewinnt, bei Gleichstand das frühere. */
  const BOOK_GENRES=[
    ['Science-Fiction',/science[ -]fiction|dystop|cyberpunk/i], ['Fantasy',/fantasy|wizard|magic|magie/i], ['Krimi',/myster|detective|crime|krimi|murder|police/i],
    ['Thriller',/thriller|suspense/i], ['Horror',/horror/i], ['Romantik',/romance|love stories|liebesroman/i], ['Historisch',/historical/i], ['Krieg',/\bwar\b|weltkrieg/i],
    ['Komödie',/humou?r|comedy|satire/i], ['Abenteuer',/adventure|abenteuer/i], ['Biografie',/biograph|memoir|autobiogra/i], ['Geschichte',/world history|^history$|civilization|geschichte/i],
    ['Ratgeber',/self-help|self-actualization|personal growth|habit|ratgeber/i], ['Sachbuch',/non-?fiction|science \/|business|economics|psychology|philosophy|politic/i], ['Comic',/comic|graphic novel|manga/i]
  ];
  const BOOK_GENRE_NAMES=['Roman',...BOOK_GENRES.map(g=>g[0])].sort((a,b)=>a.localeCompare(b,'de'));
  function bookGenre(subjects){
    const list=(subjects||[]).filter(t=>!/^(nyt|award|reading level|series):?/i.test(t));
    const isFiction=list.some(t=>/\bfiction\b|^roman$|novel/i.test(t.replace(/non-?fiction/i,'')));
    const factual=['Biografie','Geschichte','Ratgeber','Sachbuch'];
    let best=null, most=0;
    BOOK_GENRES.forEach(([name,re])=>{
      if(isFiction && factual.includes(name)) return;
      const n=list.filter(t=>re.test(t)).length;
      if(n>most){ best=name; most=n; }
    });
    return best || (isFiction?'Roman':null);
  }
  function bookInfo(d){
    const genre=bookGenre(d.subject);
    return { pages:d.number_of_pages_median||null, genres:genre?[genre]:[], average:(d.ratings_count||0)>=5?round1(d.ratings_average*2):null };
  }

  /* Titel, die vor der Auswertung eingetragen wurden, bekommen ihre Angaben nachträglich. Schlägt es fehl, folgt der nächste Versuch beim nächsten Öffnen der Auswertung. */
  let mediaInfoLoading=false;
  async function fillMediaInfo(){
    if(mediaInfoLoading) return;
    mediaInfoLoading=true;
    const userId=currentUser && currentUser.id;
    const missing=state.media.filter(m=>m.ref && !m.info);
    const books=[...new Set(missing.filter(m=>isMediaRef(m.ref)&&m.ref.startsWith('ol:')).map(m=>m.ref))], screens=[...new Set(missing.filter(m=>isMediaRef(m.ref)&&m.ref.startsWith('tmdb:')).map(m=>m.ref))];
    const infos=Object.create(null), chunks=(list,n)=>Array.from({length:Math.ceil(list.length/n)},(_,i)=>list.slice(i*n,i*n+n));
    const jobs=[
      (async()=>{ for(const part of chunks(books,20)){
        const params=new URLSearchParams({ q:'key:('+part.map(r=>'"'+r.slice(3)+'"').join(' OR ')+')', limit:'20', fields:'key,number_of_pages_median,ratings_average,ratings_count,subject' });
        const res=await fetch('https://openlibrary.org/search.json?'+params);
        if(!res.ok) throw new Error('Open Library: '+res.status);
        const docs=(await res.json()).docs;
        if(!Array.isArray(docs)) throw new Error('INVALID_MEDIA_RESPONSE');
        for(const d of docs){ const ref='ol:'+d.key; if(!part.includes(ref)||!isRecord(d)||!safeJsonTree(d)) continue; const info=bookInfo(d); if(safeMediaInfo(info)) infos[ref]=info; else throw new Error('INVALID_MEDIA_INFO'); }
      } })(),
      (async()=>{ for(const part of chunks(screens,20)){
        const { data, error }=await sb.functions.invoke('media-search',{ body:{ refs:part } });
        if(error) throw error;
        if(!isRecord(data?.infos)||!safeJsonTree(data.infos)) throw new Error('INVALID_MEDIA_INFO');
        for(const [ref,info] of Object.entries(data.infos)){ if(!part.includes(ref)||!safeMediaInfo(info)||!isRecord(info)) throw new Error('INVALID_MEDIA_INFO'); infos[ref]=info; }
      } })()
    ];
    const outcomes=await Promise.allSettled(jobs);
    if(outcomes.some(r=>r.status==='rejected')){ mediaInfoLoading=false; showToast('Medienangaben konnten nicht sicher geladen werden.', 'danger'); return; }
    mediaInfoLoading=false;
    if(!Object.keys(infos).length || !currentUser || currentUser.id!==userId || loadedUserId!==userId) return;
    state.media.forEach(m=>{ if(!m.info && infos[m.ref]) m.info=infos[m.ref]; });
    scheduleSave();
    if(activeTab==='medien') renderMedien();
  }

  /* ---------- Auswertung ----------
     Anzahl, Rekorde und Lesezeit zählen nur beendete Titel. Genres, Namen, Jahrzehnte und Länder zählen laufende mit. */
  const GENRE_ALIAS={ 'Science Fiction':'Science-Fiction', 'Sci-Fi & Fantasy':'Science-Fiction', 'Action & Adventure':'Action', 'War & Politics':'Krieg', 'Kriegsfilm':'Krieg', 'Liebesfilm':'Romantik', 'Dokumentarfilm':'Dokumentation', 'Historie':'Historisch', 'TV-Film':null };
  function fmtInt(n){ return Math.round(n).toLocaleString('de-DE'); }
  function fmtMinutes(min){ const h=Math.floor(min/60), m=min%60; return (h?h+' Std. ':'')+(m||!h?m+' Min.':''); }
  function countBy(items, keysOf){
    const map=new Map();
    items.forEach(m=>new Set(keysOf(m)).forEach(k=>{ if(k) map.set(k,[...(map.get(k)||[]),m]); }));
    return [...map].sort((a,b)=>b[1].length-a[1].length || a[0].localeCompare(b[0],'de'));
  }
  function statBars(rows){ // [{name, value, note}]
    const max=Math.max(...rows.map(r=>r.value));
    return rows.map(r=>'<div class="statbar"><span class="name">'+escapeHtml(r.name)+'</span><span class="track"><i style="width:'+(82*r.value/max).toFixed(1)+'%"></i>'+r.value+'</span><small>'+escapeHtml(r.note||'')+'</small></div>').join('');
  }
  function statRow(m, label, value){
    return '<div class="mediarow"><button type="button" class="open" data-action="media-edit" data-media-id="'+escapeHtml(m.id)+'" data-media-date="'+fmtDate(new Date())+'">'+coverHtml(m)+'<span class="grow"><small>'+escapeHtml(label)+'</small>'+escapeHtml(m.title)+'</span></button><span class="value">'+escapeHtml(value)+'</span></div>';
  }

  function renderMediaStats(){
    const today=fmtDate(new Date()), thisYear=today.slice(0,4);
    const finished=state.media.filter(m=>m.status==='done' && m.end && (mediaFilter==='all'||m.type===mediaFilter));
    const started=state.media.filter(m=>m.status==='running' && (mediaFilter==='all'||m.type===mediaFilter));
    const years=[...new Set([...finished.map(m=>m.end.slice(0,4)),thisYear])].sort();
    if(mediaYear===null || (mediaYear!=='all' && !years.includes(mediaYear))) mediaYear=started.length || finished.some(m=>m.end.startsWith(thisYear)) || !finished.length ? thisYear : years[years.length-2];
    const all=mediaYear==='all', pos=years.indexOf(mediaYear);
    const items=finished.filter(m=>all||m.end.startsWith(mediaYear)).sort((a,b)=>b.end.localeCompare(a.end));
    const running=all||mediaYear===thisYear ? started.sort((a,b)=>b.start.localeCompare(a.start)) : [], seen=[...items,...running];
    const books=items.filter(m=>m.type==='book'), films=items.filter(m=>m.type==='movie'), series=items.filter(m=>m.type==='tv');
    const info=m=>m.info||{}, sum=(list,f)=>list.reduce((a,m)=>a+(f(m)||0),0);
    const top=(list,f)=>list.reduce((a,m)=>a===null||f(m)>f(a)?m:a,null);
    const out=[]; let hidden=false;
    const panel=(ok,title,right,body)=>{ if(ok) out.push('<section class="panel mediapanel"><div class="panelhead"><h2>'+title+'</h2><span class="avg">'+right+'</span></div>'+body()+'</section>'); else hidden=true; };

    const arrow=(dir,label)=>{ const y=years[pos+dir]; return '<button type="button" class="iconbtn" aria-label="'+label+'" '+(y?'data-mediayear="'+y+'"':'disabled')+'><i class="ph ph-caret-'+(dir<0?'left':'right')+'"></i></button>'; };
    const nav='<div class="rbperiod medianav"><div><h2>'+(all?'Alle Jahre':mediaYear)+'</h2></div><button type="button" class="textbtn" data-mediayear="'+(all?years[years.length-1]:'all')+'">'+(all?'Nach Jahr':'Alle Jahre')+'</button>'+(all?'':'<div style="display:flex">'+arrow(-1,'Jahr davor')+arrow(1,'Jahr danach')+'</div>')+'</div>';

    const tile=(list,type,extra)=>list.length?'<div class="rbtile"><b>'+list.length+'</b><small>'+MEDIA_TYPES[type][list.length===1?0:1]+(extra?', '+extra:'')+'</small></div>':'';
    const pages=sum(books,m=>info(m).pages), minutes=sum(films,m=>info(m).minutes), episodes=sum(series,m=>info(m).episodes);
    const hours=minutes<120?[minutes,'Minuten']:[fmtInt(minutes/60),'Stunden'], epis=[fmtInt(episodes),episodes===1?'Folge':'Folgen'], meanRating=meanOf(items.map(m=>m.rating||null));
    const fact=(value,label)=>'<div class="rbtile"><b>'+value+'</b><small>'+label+'</small></div>';
    const amount=mediaFilter==='book'?pages&&[fmtInt(pages),'Seiten']:mediaFilter==='movie'?minutes&&hours:episodes&&epis;
    const tiles=mediaFilter==='all'
      ? tile(books,'book',pages?fmtInt(pages)+' Seiten':'')+tile(films,'movie',minutes?hours.join(' '):'')+tile(series,'tv',episodes?epis.join(' '):'')
      : items.length ? tile(items,mediaFilter,'')+(amount?fact(amount[0],amount[1]):'')+(meanRating===null?'':fact('Ø '+fmtPlain(meanRating),'Bewertung')) : running.length ? fact(running.length,running.length===1?'läuft gerade':'laufen gerade')+(mediaFilter==='book'&&sum(running,m=>info(m).pages)?fact(fmtInt(sum(running,m=>info(m).pages)),'Seiten insgesamt'):'') : '';

    // Laufendes und Beendetes: wenige Titel als Zeilen mit Angaben, viele als Cover
    const genreNames=m=>[...new Set((info(m).genres||[]).map(g=>Object.hasOwn(GENRE_ALIAS,g)?GENRE_ALIAS[g]:g).filter(Boolean))];
    const lengthText=m=>{ const n=info(m)[MEDIA_LENGTH[m.type][0]]; return !n?'':m.type==='movie'?fmtMinutes(n):fmtInt(n)+' '+(m.type==='tv'&&n===1?'Folge':MEDIA_LENGTH[m.type][1]); };
    const facts=m=>escapeHtml([genreNames(m)[0],lengthText(m)].filter(Boolean).join(', '));
    const daysSince=m=>Math.round((parseDate(today)-parseDate(m.start))/DAY_MS)+1;
    const shortDay=m=>parseDate(m.end).toLocaleDateString('de-DE',all?{day:'numeric',month:'short',year:'numeric'}:{day:'numeric',month:'short'});
    const listRow=(m,line,end)=>'<div class="mediarow"><button type="button" class="open" data-action="media-edit" data-media-id="'+escapeHtml(m.id)+'" data-media-date="'+today+'">'+coverHtml(m)+'<span class="grow">'+escapeHtml(m.title)+(facts(m)?'<small>'+facts(m)+'</small>':'')+'<small>'+line+'</small></span></button>'+end+'</div>';
    if(running.length) panel(true,'Läuft gerade','',()=>running.map(m=>{ const n=linkedDays(m.id,today); return listRow(m,n&&m.type!=='movie'?'An '+n+(n===1?' Tag ':' Tagen ')+(m.type==='book'?'gelesen':'gesehen'):'Seit '+mediaDay(m.start),'<span class="value">'+(daysSince(m)===1?'1 Tag':daysSince(m)+' Tage')+'</span>'); }).join(''));
    if(items.length) panel(true,{all:'Beendet',book:'Gelesen',movie:'Angeschaut',tv:'Angeschaut'}[mediaFilter],mediaFilter==='all'?'':'Neueste zuerst',()=>items.length<=5
      ? items.map(m=>listRow(m,shortDay(m),m.rating?'<b class="rate" style="--v:'+Number(m.rating)+'" aria-label="Bewertung '+Number(m.rating)+' von 10">'+Number(m.rating)+'</b>':'')).join('')
      : '<div class="covgrid">'+items.map(m=>'<button type="button" data-action="media-edit" data-media-id="'+escapeHtml(m.id)+'" data-media-date="'+today+'" aria-label="'+escapeHtml(m.title)+' bearbeiten">'+coverHtml(m)+(m.rating?'<b>'+Number(m.rating)+'</b>, ':'')+shortDay(m)+'</button>').join('')+'</div>');

    // Genres
    const withGenre=seen.filter(m=>genreNames(m).length);
    panel(withGenre.length,'Genres','Anzahl und Bewertung',()=>statBars(countBy(withGenre,genreNames).slice(0,6).map(([name,list])=>{
      const mean=meanOf(list.map(m=>m.rating||null));
      return { name, value:list.length, note:mean===null?'':'Ø '+fmtPlain(mean) };
    })));

    // Lesezeit
    const days=m=>Math.round((parseDate(m.end)-parseDate(m.start))/DAY_MS)+1;
    const timed=books.filter(m=>m.start), paced=timed.filter(m=>info(m).pages);
    if(mediaFilter==='all'||mediaFilter==='book') panel(timed.length,'Lesezeit','',()=>{
      const mean=Math.round(sum(timed,days)/timed.length), slow=top(timed,days), fast=top(timed,m=>-days(m)), fmt=n=>n+(n===1?' Tag':' Tage');
      return '<p class="lead">'+(timed.length===1?'Für dein erstes Buch hier hast du <b>'+fmt(mean)+'</b> gebraucht':'Im Schnitt brauchst du <b>'+fmt(mean)+'</b> für ein Buch')+(paced.length?', das sind rund <b>'+fmtInt(sum(paced,m=>info(m).pages)/sum(paced,days))+' Seiten am Tag</b>':'')+'.</p>'
        +(days(slow)!==days(fast)?statRow(fast,'Am schnellsten',fmt(days(fast)))+statRow(slow,'Am längsten',fmt(days(slow))):'');
    });

    // Rekorde
    const paged=books.filter(m=>info(m).pages), lengthy=films.filter(m=>info(m).minutes), rated=items.filter(m=>m.rating);
    const records=(paged.length>=2?statRow(top(paged,m=>info(m).pages),'Längstes Buch',fmtInt(info(top(paged,m=>info(m).pages)).pages)+' Seiten')+statRow(top(paged,m=>-info(m).pages),'Kürzestes Buch',fmtInt(info(top(paged,m=>-info(m).pages)).pages)+' Seiten'):'')
      +(lengthy.length>=2?statRow(top(lengthy,m=>info(m).minutes),'Längster Film',fmtMinutes(info(top(lengthy,m=>info(m).minutes)).minutes)):'')
      +(new Set(rated.map(m=>m.rating)).size>=2?statRow(top(rated,m=>m.rating),'Beste Bewertung',top(rated,m=>m.rating).rating):'');
    panel(records,'Rekorde','',()=>records);

    // Am häufigsten
    const frequent=(list,label)=>countBy(list,m=>(m.by||'').split(', ')).filter(([,l])=>l.length>=2).slice(0,2).map(([name,l])=>'<div class="mediarow"><span class="grow" style="font-weight:var(--weight-semibold)"><small>'+label+'</small>'+escapeHtml(name)+'</span><span class="value">'+mediaCount(l)+'</span></div>').join('');
    const often=[['book','Autor oder Autorin'],['movie','Regie'],['tv','Serien von']].map(([t,label])=>frequent(seen.filter(m=>m.type===t),label)).join('');
    panel(often,'Am häufigsten','',()=>often);

    // Du und die anderen
    const compared=rated.filter(m=>info(m).average), gap=m=>round1(m.rating-info(m).average);
    panel(compared.some(m=>gap(m)!==0) || compared.length>=3,'Du und die anderen','',()=>{
      const mean=round1(sum(compared,gap)/compared.length), up=top(compared,gap), down=top(compared,m=>-gap(m)), value=m=>m.rating+' statt '+fmtPlain(info(m).average);
      return (compared.length<2?'':'<p class="lead">'+(mean===0?'Du bewertest im Schnitt etwa wie andere.':'Du bewertest im Schnitt <b>'+fmtPlain(Math.abs(mean))+(Math.abs(mean)===1?' Punkt ':' Punkte ')+(mean>0?'besser':'strenger')+'</b> als andere.')+'</p>')
        +(gap(up)>0?statRow(up,'Gefiel dir besser',value(up)):'')+(gap(down)<0?statRow(down,'Gefiel dir weniger',value(down)):'');
    });

    // Zeitreise
    const dated=seen.filter(m=>/^\d{4}$/.test(m.year||'')), placed=seen.filter(m=>(info(m).countries||[]).length);
    panel(new Set(dated.map(m=>m.year)).size>=2,'Zeitreise','Erscheinungsjahr',()=>{
      const old=top(dated,m=>-m.year), young=top(dated,m=>Number(m.year)), decade=m=>Math.floor(m.year/10)*10;
      const counts=new Map(countBy(dated,m=>[String(decade(m))]).map(([d,l])=>[Number(d),l.length])), max=Math.max(...counts.values());
      // Lücken zeigen, solange alles in acht Spalten passt
      let list=Array.from({length:(decade(young)-decade(old))/10+1},(_,i)=>decade(old)+i*10);
      if(list.length>8) list=list.filter(d=>counts.has(d)).slice(-8);
      return (list.length===1?'':'<div class="decades">'+list.map(d=>{ const n=counts.get(d)||0; return '<div class="'+(n?'':'none')+'"><b>'+(n||'')+'</b><i style="height:'+(n?Math.round(10+54*n/max):3)+'px"></i>'+d+'</div>'; }).join('')+'</div>')
        +(old.year!==young.year?statRow(old,'Ältester Titel',old.year)+statRow(young,'Neuester Titel',young.year):'');
    });
    if(mediaFilter!=='book') panel(placed.length,'Länder',mediaFilter==='all'?'Filme und Serien':'',()=>{
      const names=new Intl.DisplayNames(['de'],{type:'region'});
      const country=c=>{ if(c==='US') return 'USA'; if(c==='GB') return 'Großbritannien'; try{ return names.of(c); }catch(e){ return c; } };
      return '<div class="chips">'+countBy(placed,m=>info(m).countries.map(country)).slice(0,10).map(([name,l])=>'<span>'+escapeHtml(name)+' <b>'+l.length+'</b></span>').join('')+'</div>';
    });

    // Happiness an Filmtagen
    const filmDays=new Set(films.map(m=>m.end)), happy={ with:[], without:[] };
    Object.keys(state.happiness||{}).filter(d=>d<=today && (all||d.startsWith(mediaYear))).forEach(d=>happy[filmDays.has(d)?'with':'without'].push(happinessScore(d)));
    if(mediaFilter==='all'||mediaFilter==='movie') panel(happy.with.length>=3 && happy.without.length>=3,'Happiness an Filmtagen','',()=>'<p class="lead">An Tagen mit Film lag deine Happiness bei <b>'+fmtPlain(meanOf(happy.with))+'</b>, sonst bei <b>'+fmtPlain(meanOf(happy.without))+'</b>.</p><p class="hint" style="margin:0">'+happy.with.length+' Filmtage, '+happy.without.length+' andere Tage</p>');

    renderMarkup(document.getElementById('mediaLists'), nav+(tiles?'<div class="rbtiles mediatiles">'+tiles+'</div>':'')+out.join('')
      +(seen.length?(hidden?'<p class="hint" style="text-align:center">Weitere Auswertungen erscheinen, sobald genug Titel beendet sind.</p>':''):'<p class="emptytext">Hier ist noch nichts eingetragen.</p>'));
  }

  /* ---------- Suche: Bücher direkt bei Open Library, Filme und Serien über die Supabase-Funktion ---------- */
  async function searchBooks(query){
    const params=new URLSearchParams({ q:query, lang:'de', limit:'8', fields:'key,title,author_name,first_publish_year,cover_i,number_of_pages_median,ratings_average,ratings_count,subject,editions,editions.title,editions.cover_i,editions.language' });
    const res=await fetch('https://openlibrary.org/search.json?'+params);
    if(!res.ok) throw new Error('Open Library: '+res.status);
    const docs=(await res.json()).docs;
    if(!Array.isArray(docs)||!safeJsonTree(docs)) throw new Error('INVALID_MEDIA_RESPONSE');
    const works=docs.map(d=>{
      // Der deutsche Titel steht nur in der deutschen Ausgabe.
      const ed=d.editions && d.editions.docs && d.editions.docs[0];
      const german=ed && (ed.language||[]).includes('ger') ? ed : null;
      const cover=(german && german.cover_i) || d.cover_i;
      return { ref:'ol:'+d.key, title:(german && german.title) || d.title, by:(d.author_name||[]).slice(0,2).join(', '), year:String(d.first_publish_year||''), cover:cover>0?'https://covers.openlibrary.org/b/id/'+cover+'-M.jpg':null, info:bookInfo(d) };
    });
    if(!works.every(w=>isSafeMediaWork(w)&&isMediaRef(w.ref))) throw new Error('INVALID_MEDIA_RESPONSE');
    return works;
  }
  async function searchScreen(type, query){
    const { data, error }=await sb.functions.invoke('media-search',{ body:{ type, query } });
    if(error) throw error;
    if(data.error){ const e=new Error(data.error); e.code=data.error; throw e; }
    if(!Array.isArray(data.results)||!data.results.every(w=>isSafeMediaWork(w)&&isMediaRef(w.ref))) throw new Error('INVALID_MEDIA_RESPONSE');
    return data.results;
  }

  function queueMediaSearch(delay){
    clearTimeout(mediaSearchTimer);
    const no=++mediaSearchNo, query=document.getElementById('mediaQuery').value.trim();
    mediaForm.work=null;
    renderMediaDetails();
    if(query.length<2){ showOpenWorks(); return; }
    showMediaResults([], query, 'Suche läuft …');
    mediaSearchTimer=setTimeout(async ()=>{
      const type=mediaForm.type;
      let results=[], note='';
      try{
        results=type==='book' ? await searchBooks(query) : await searchScreen(type, query);
        if(!results.length) note='Nichts gefunden.';
      }catch(e){
        console.error('Suche fehlgeschlagen');
        note=e.code==='no_key' ? 'Die Suche nach Filmen und Serien ist noch nicht eingerichtet.' : e.code==='bad_key' ? 'TMDB lehnt den hinterlegten Schlüssel ab.' : 'Die Suche ist gerade nicht erreichbar.';
      }
      if(no===mediaSearchNo) showMediaResults(results, query, note);
    }, delay);
  }

  let mediaResults=[];
  function showMediaResults(results, query, note){
    const box=document.getElementById('mediaResults');
    mediaResults=[...results, { ref:null, title:query, by:'', year:'', cover:null }];
    box.style.display='';
    renderMarkup(box, openWorksHtml(mediaForm.type,query)+(note?'<p class="hint">'+escapeHtml(note)+'</p>':'')+mediaResults.map((r,i)=>'<button type="button" class="row" data-result="'+i+'">'+
      (r.ref ? coverHtml({...r,type:mediaForm.type})+'<span class="grow">'+escapeHtml(r.title)+'<small>'+escapeHtml([r.year,r.by].filter(Boolean).join(', '))+'</small></span>'
             : '<i class="ph ph-pencil-simple"></i><span class="grow">„'+escapeHtml(query)+'“ selbst eintragen</span>')+'</button>').join(''));
  }

  /* Selbst eingetragene Titel haben alle Felder, Bücher aus der Suche nur Genre und Seiten. Filme und Serien aus der Suche sind vollständig. */
  const SCREEN_GENRE_NAMES=['Abenteuer','Action','Animation','Dokumentation','Drama','Familie','Fantasy','Historisch','Horror','Komödie','Krieg','Krimi','Musik','Mystery','Romantik','Science-Fiction','Thriller','Western'];
  function workFieldsHtml(){
    const f=mediaForm, manual=!f.work.ref;
    if(!manual && f.type!=='book') return '';
    const names=f.type==='book'?BOOK_GENRE_NAMES:SCREEN_GENRE_NAMES;
    const number=(key,label)=>'<label class="field">'+label+'<input type="number" inputmode="numeric" min="1" data-form-field="'+key+'" value="'+escapeHtml(f[key])+'"></label>';
    return (manual?'<label class="field">Titel<input type="text" autocomplete="off" data-form-field="title" value="'+escapeHtml(f.title)+'"></label>'+
      '<label class="field">'+MEDIA_BY[f.type]+'<input type="text" autocomplete="off" list="mediaNames" data-form-field="by" value="'+escapeHtml(f.by)+'"></label>'+
      '<datalist id="mediaNames">'+knownNames(f.type).map(n=>'<option value="'+escapeHtml(n)+'">').join('')+'</datalist>':'')+
      '<div class="fieldrow"><label class="field">Genre<select data-form-field="genre"><option value="">Offen</option>'+[...new Set([...names,f.genre].filter(Boolean))].map(g=>'<option'+(g===f.genre?' selected':'')+'>'+escapeHtml(g)+'</option>').join('')+'</select></label>'+
      number('length',MEDIA_LENGTH[f.type][1])+(manual?number('year','Jahr'):'')+'</div>';
  }

  function renderMediaDetails(){
    const f=mediaForm, box=document.getElementById('mediaDetails');
    if(!f.work){
      const linked=f.link && linkedWork(f.link.date,f.link.habitId);
      renderMarkup(box, f.link?'<button type="button" class="btn btn-soft btn-block" style="color:var(--score-3)" data-action="'+(linked?'media-unlink':'media-close')+'">'+(linked?'Verknüpfung entfernen':'Ohne Angabe')+'</button>':'');
      return;
    }
    const today=fmtDate(new Date());
    const seg=[['want','Merken'],['running','Angefangen'],['done','Beendet']].map(([v,t])=>'<button type="button" data-status="'+v+'" aria-pressed="'+(f.status===v)+'">'+t+'</button>').join('');
    const dateField=(key,label)=>'<label class="field">'+label+'<input type="date" data-form-field="'+key+'" max="'+today+'" value="'+escapeHtml(f[key])+'"></label>';
    renderMarkup(box, '<div class="segmented wide" role="group" aria-label="Status">'+seg+'</div>'+
      (f.status==='want'?'':'<div class="fieldrow">'+dateField('start',f.status==='done'?'Angefangen (freiwillig)':'Angefangen am')+(f.status==='done'?dateField('end','Beendet am'):'')+'</div>')+
      (f.status==='done'?'<p class="sheetlabel">Bewertung (freiwillig)</p><div class="picker ten" role="group" aria-label="Bewertung">'+Array.from({length:10},(_,i)=>i+1).map(n=>'<button type="button" data-rating="'+n+'" aria-label="'+n+' von 10" aria-pressed="'+(f.rating===n)+'">'+n+'</button>').join('')+'</div>':'')+
      workFieldsHtml()+
      '<p id="mediaError" class="autherror"></p>'+
      '<div class="formactions">'+(f.id?'<button type="button" class="btn btn-danger" data-action="media-delete">Löschen</button>':'')+'<button type="button" class="btn btn-primary" data-action="media-save" style="color:var(--on-accent)">Speichern</button></div>');
  }

  function setMediaStatus(status){
    mediaForm.status=status;
    if(status==='running' && !mediaForm.start) mediaForm.start=mediaForm.date;
    if(status==='done' && !mediaForm.end) mediaForm.end=mediaForm.date;
    renderMediaDetails();
  }

  document.getElementById('mediaQuery').addEventListener('input', ()=>queueMediaSearch(500));
  document.getElementById('mediaQuery').addEventListener('keydown', e=>{ if(e.key==='Enter') e.target.blur(); });
  document.getElementById('mediaOverlay').addEventListener('input', e=>{ if(mediaForm && ['title','by','genre','length','year','start','end'].includes(e.target.dataset.formField)) mediaForm[e.target.dataset.formField]=e.target.value; });
  document.getElementById('mediaOverlay').addEventListener('click', e=>{
    const btn=e.target.closest('button');
    if(!btn||!mediaForm) return;
    if(btn.dataset.pick){ if(state.media.some(m=>m.id===btn.dataset.pick)) pickOpenWork(btn.dataset.pick); }
    else if(btn.dataset.type&&isMediaType(btn.dataset.type)){ mediaForm.type=btn.dataset.type; renderMediaTypes(); queueMediaSearch(0); }
    else if(btn.dataset.result){
      mediaSearchNo++; clearTimeout(mediaSearchTimer);
      const index=Number(btn.dataset.result);
      if(!Number.isInteger(index)||!mediaResults[index])return;
      mediaForm.work=mediaResults[index];
      const w=mediaForm.work;
      Object.assign(mediaForm, mediaFields(mediaForm.type,w));
      renderMarkup(document.getElementById('mediaResults'), '<div class="row">'+coverHtml({...w,type:mediaForm.type})+'<span class="grow">'+escapeHtml(w.title)+'<small>'+escapeHtml([w.year,w.by].filter(Boolean).join(', '))+'</small></span><i class="ph ph-check-circle"></i></div>');
      setMediaStatus(mediaForm.type==='movie' && mediaForm.status==='running' ? 'done' : mediaForm.status);
    }
    else if(['want','running','done'].includes(btn.dataset.status)) setMediaStatus(btn.dataset.status);
    else if(btn.dataset.rating){ const n=Number(btn.dataset.rating); if(!isRating(n))return; mediaForm.rating=mediaForm.rating===n?null:n; renderMediaDetails(); }
  });

  function saveMedia(){
    const f=mediaForm, today=fmtDate(new Date());
    document.getElementById('mediaError').classList.remove('show');
    const start=f.status==='want'?null:f.start||null, end=f.status==='done'?f.end||null:null;
    if(!isMediaType(f.type)||!['want','running','done'].includes(f.status)||!isSafeMediaWork(f.work)||!optional(start,isDay)||!optional(end,isDay)||!optional(f.rating,isRating)){ showFieldError('mediaError','Ungültige Medienangaben.'); return; }
    if(f.status==='running' && !start){ showFieldError('mediaError','Bitte gib an, wann du angefangen hast.'); return; }
    if(f.status==='done' && !end){ showFieldError('mediaError','Bitte gib an, wann du fertig warst.'); return; }
    if((start && start>today) || (end && end>today)){ showFieldError('mediaError','Das Datum darf nicht in der Zukunft liegen.'); return; }
    if(start && end && start>end){ showFieldError('mediaError','Das Ende liegt vor dem Anfang.'); return; }
    const values={ status:f.status, start, end, rating:f.status==='done'?f.rating:null };
    const work={ title:f.work.title, by:f.work.by, year:f.work.year, cover:f.work.cover, ref:f.work.ref }, known=f.work.info;
    if(!f.work.ref){
      work.title=f.title.trim();
      if(!work.title){ showFieldError('mediaError','Bitte gib einen Titel ein.'); return; }
      // Schon bekannte Namen in ihrer bisherigen Schreibweise übernehmen, damit die Auswertung sie zusammenzählt
      const names=knownNames(f.type);
      work.by=f.by.split(',').map(n=>n.trim().replace(/\s+/g,' ')).filter(Boolean).map(n=>names.find(k=>k.toLowerCase()===n.toLowerCase())||n).join(', ');
      work.year=/^\d{4}$/.test(f.year)?String(f.year):'';
    }
    if(!f.work.ref || f.type==='book'){
      const key=MEDIA_LENGTH[f.type][0], length=Math.round(Number(f.length)), old=known||{}, before=mediaFields(f.type,f.work);
      if(known || f.genre!==before.genre || String(f.length)!==String(before.length)) values.info={ ...old, [key]:length>0?length:null, genres:f.genre?[f.genre]:[] };
    } else if(known) values.info=known;
    if(!isSafeMediaWork(Object.fromEntries(Object.entries({...work,info:values.info}).filter(([,v])=>v!==undefined)))){ showFieldError('mediaError','Ungültige Medienangaben.'); return; }
    // Undefined optional fields are not JSON fields. Keep persisted work data unchanged otherwise.
    Object.keys(work).forEach(k=>{ if(work[k]===undefined) delete work[k]; });
    const existing=f.id && state.media.find(m=>m.id===f.id);
    if(existing) Object.assign(existing, work, values);
    const savedId=existing ? existing.id : genId('m');
    if(!existing) state.media.push({ id:savedId, type:f.type, ...work, ...values });
    if(f.link) setMediaLink(f.link.date, f.link.habitId, savedId);
    scheduleSave();
    closeMediaSheet();
    render();
    showToast('Gespeichert.');
  }
  function deleteMedia(){
    state.media=state.media.filter(m=>m.id!==mediaForm.id);
    scheduleSave();
    closeMediaSheet();
    render();
    showToast('Gelöscht.');
  }

  /* ---------- Gesundheit und Aktivität ----------
     Sport kommt aus Garmin: Die Supabase-Funktion garmin-sync holt ihn beim Öffnen der App, höchstens einmal pro Stunde.
     Schritte, Schlaf und Puls schreibt die Withings-App in Apple Health. Ein Kurzbefehl auf dem iPhone schickt sie an health-import.
     Sie stehen in der Tabelle health_data, nicht in state, damit das Speichern der Habits sie nie überschreibt.
     state.garmin: {habit, from, done:{Aktivitäts-ID:1}} steuert das automatische Abhaken. */
  const SYNC_EVERY_MS = 36e5;
  const SOURCES={
    garmin:{ name:'Garmin', what:'Joggen, Radfahren und anderer Sport', icon:'ph-person-simple-run', fn:'garmin-sync' },
    apple:{ name:'Apple Health', what:'Schlaf, Schritte und Puls von Withings', icon:'ph-heartbeat', fn:'health-import' }
  };
  function emptyHealth(){ return { loaded:false, loading:false, busy:{}, sources:{}, activities:[], days:{}, problem:{} }; }
  let health=emptyHealth(), openSource=null;
  /* view: sport oder body, detail: geöffneter Messwert, selected: angetippte Spalte {id, i}. */
  const hv={ view:null, sport:'all', detail:null, period:'month', anchor:new Date(), selected:null, all:false, effects:'diff', open:null };

  const fmtKm=m=>{ const km=m/1000; return km>=100?fmtInt(km):fmtPlain(km); };
  const fmtClock=sec=>{ const min=Math.round(sec/60); return Math.floor(min/60)+':'+String(min%60).padStart(2,'0'); };
  const dayValue=(kind,key)=>d=>{ const x=(health.days[d]||{})[kind]; return x?x[key]:null; };
  /* Messwerte aus Apple Health. more: höherer Wert ist eher gut (1) oder schlecht (-1), scale: Unterschied, ab dem ein Balken die volle Breite haben darf, night: gehört zur Nacht auf den Tag. */
  const BODY={
    sleep:{ name:'Schlaf', unit:'Std.', of:dayValue('sleep','seconds'), fmt:fmtClock, diff:v=>signed(v/60)+' Min.', more:1, scale:900, night:true, words:['länger','kürzer'] },
    night:{ name:'Puls nachts', unit:'bpm', of:dayValue('sleep','pulse'), fmt:fmtInt, mean:fmtPlain, diff:v=>fmtDecimal(v)+' bpm', more:-1, scale:2, night:true, words:['höher','niedriger'] },
    pulse:{ name:'Puls am Tag', unit:'bpm', of:dayValue('day','pulse'), fmt:fmtInt, mean:fmtPlain, diff:v=>fmtDecimal(v)+' bpm', more:-1, scale:2, words:['höher','niedriger'] },
    steps:{ name:'Schritte', unit:'', of:dayValue('day','steps'), fmt:fmtInt, diff:v=>signed(v), more:1, scale:1000, words:['mehr','weniger'] }
  };
  const signed=v=>{ const n=Math.round(v); return (n>0?'+':n<0?'−':'')+fmtInt(Math.abs(n)); };
  const SPORTS={ run:'Joggen', ride:'Radfahren', other:'Weitere' };
  /* Garmin-Kennung: [Name, Symbol]. Unbekannte Sportarten behalten den Namen aus Garmin. */
  const SPORT_TYPES={
    walking:['Spaziergang','ph-person-simple-walk'], hiking:['Wandern','ph-mountains'], strength_training:['Kraft','ph-barbell'], yoga:['Yoga','ph-person-simple-tai-chi'],
    pilates:['Pilates','ph-person-simple-tai-chi'], lap_swimming:['Schwimmen','ph-person-simple-swim'], open_water_swimming:['Schwimmen','ph-person-simple-swim'],
    indoor_cardio:['Cardio','ph-heartbeat'], hiit:['Intervalltraining','ph-timer'], elliptical:['Crosstrainer','ph-heartbeat'], indoor_rowing:['Rudern','ph-boat']
  };
  const sportName=a=>a.sport==='other'?(Object.hasOwn(SPORT_TYPES,a.type)?SPORT_TYPES[a.type][0]:a.name||'Aktivität'):SPORTS[a.sport];
  const sportIcon=a=>a.sport==='run'?'ph-person-simple-run':a.sport==='ride'?'ph-person-simple-bike':(Object.hasOwn(SPORT_TYPES,a.type)?SPORT_TYPES[a.type][1]:'ph-heartbeat');
  const isTraining=a=>a.type!=='walking';
  const MIN_DAYS_FOR_USUAL=14;

  const isConnected=k=>!!(health.sources[k]&&health.sources[k].connected_at);
  async function loadHealth(){
    if(health.loading) return;
    const mine=health, userId=currentUser.id;
    mine.loading=true; delete mine.problem.load;
    try{
      const { data, error } = await sb.from('health_connections').select('source,synced_at,key_error,connected_at,note').eq('user_id',userId);
      if(error) throw error;
      if(!safeHealthConnections(data)) throw new Error('INVALID_HEALTH_CONNECTIONS');
      const before=mine.sources;
      mine.sources=Object.fromEntries(data.map(c=>[c.source,c]));
      // Der Kurzbefehl schickt Werte, ohne dass die App davon erfährt.
      if(data.some(c=>!mine.loaded || c.synced_at!==(before[c.source]||{}).synced_at)) await readHealth(mine, userId);
      mine.loaded=true;
    }catch(e){ console.error('Gesundheitsdaten nicht geladen'); mine.problem.load=1; mine.loaded=false; }
    mine.loading=false;
    if(health!==mine) return;
    if(activeTab==='gesundheit') renderHealth();
    renderSourceSheet();
    const c=mine.sources.garmin;
    if(mine.loaded && isConnected('garmin') && !c.key_error && (!c.synced_at || Date.now()-Date.parse(c.synced_at)>SYNC_EVERY_MS)) syncGarmin(false);
  }

  /* Weitere Werte stehen nur in Garmins Originaldaten: Sekunden je Pulszone, Bestzeiten in Sekunden, Sätze beim Krafttraining. */
  const ACTIVITY_FIELDS='z1:raw->hrTimeInZone_1,z2:raw->hrTimeInZone_2,z3:raw->hrTimeInZone_3,z4:raw->hrTimeInZone_4,z5:raw->hrTimeInZone_5,vo2:raw->vO2MaxValue,best1:raw->fastestSplit_1000,best5:raw->fastestSplit_5000,best10:raw->fastestSplit_10000,best40:raw->fastestSplit_40000,sets:raw->totalSets';
  /* Die Datenbank liefert höchstens 1000 Zeilen auf einmal. */
  async function readHealth(target, userId){
    const rows=[];
    for(let from=0;;from+=1000){
      const { data, error } = await sb.from('health_data').select('kind,id,day,data,'+ACTIVITY_FIELDS).eq('user_id',userId).order('kind').order('id').range(from,from+999);
      if(error) throw error;
      if(!Array.isArray(data)) throw new Error('INVALID_HEALTH_ROWS');
      rows.push(...data);
      if(data.length<1000) break;
    }
    if(!validateHealthRows(rows)) throw new Error('INVALID_HEALTH_ROWS');
    const activities=rows.filter(r=>r.kind==='activity').map(({id,day,data,z1,z2,z3,z4,z5,vo2,best1,best5,best10,best40,sets})=>({...data, id, day, zones:[z1,z2,z3,z4,z5].map(z=>z||0), vo2, best1, best5, best10, best40, sets})).sort((a,b)=>(b.day+b.start).localeCompare(a.day+a.start));
    const days=Object.create(null);
    rows.forEach(r=>{ if(r.kind!=='activity') (days[r.day]=days[r.day]||Object.create(null))[r.kind]=r.data; });
    target.activities=activities; target.days=days;
  }

  async function syncGarmin(byHand){
    if(health.busy.garmin) return;
    const mine=health, userId=currentUser.id, c=mine.sources.garmin;
    mine.busy.garmin=true; delete mine.problem.garmin;
    if(activeTab==='gesundheit') renderHealth();
    renderSourceSheet();
    let imported=false;
    try{
      const { data, error } = await sb.functions.invoke('garmin-sync',{ body:{ action:'sync', today:fmtDate(new Date()) } });
      if(error) throw error;
      if(data.error==='key') c.key_error=true;
      else if(data.error) mine.problem.garmin=data.error;
      else { c.synced_at=new Date().toISOString(); c.key_error=false; }
      await readHealth(mine, userId); imported=true;
    }catch(e){ console.error('Garmin-Abruf fehlgeschlagen'); mine.problem.garmin='source'; }
    mine.busy.garmin=false;
    if(health!==mine) return;
    if(imported&&!mine.problem.garmin&&!c.key_error) tickSportHabit();
    if(byHand && !mine.problem.garmin && !c.key_error) showToast('Garmin ist aktuell.');
    if(activeTab==='gesundheit') renderHealth();
    renderSourceSheet();
  }

  /* Hakt nach einem neuen Lauf oder einer Radfahrt den gewählten Habit ab. Jede Aktivität zählt nur einmal,
     damit ein von Hand entfernter Haken nicht zurückkommt, und Tage vor dem Verbinden bleiben, wie sie sind. */
  function tickSportHabit(){
    const g=state.garmin, h=g&&g.habit&&habitById(g.habit);
    if(!h || h.options.length!==1||!isDay(g.from)||!isRecord(g.done)||!health.loaded||health.problem.load||health.problem.garmin) return;
    let changed=false, ticked=false;
    health.activities.forEach(a=>{
      if(!isSafeId(a.id)||!isDay(a.day)||!['run','ride'].includes(a.sport)||a.day<g.from||(Object.hasOwn(g.done,a.id)&&g.done[a.id])) return;
      g.done[a.id]=1; changed=true;
      const day=state.entries[a.day]=state.entries[a.day]||{};
      if(!Object.hasOwn(day,h.id)||day[h.id]==null){ day[h.id]=h.options[0].id; ticked=true; }
    });
    if(!changed) return;
    scheduleSave();
    if(ticked){ showToast(h.name+' aus Garmin eingetragen.'); if(activeTab!=='gesundheit') render(); }
  }
  function setGarminHabit(id){
    if(id && !state.habits.some(h=>h.id===id&&h.options.length===1)) return;
    state.garmin={ done:{}, ...state.garmin, habit:id||null, from:fmtDate(new Date()) };
    scheduleSave();
    tickSportHabit();
  }

  function sourceProblem(k){
    const c=health.sources[k], p=health.problem[k];
    if(k==='apple') return c&&c.note&&c.note.startsWith('Fehler: ')?'Beim letzten Senden aus Apple Health ging etwas schief: '+c.note.slice(8):'';
    if(c&&c.connected_at&&c.key_error) return 'Garmin nimmt den Schlüssel nicht mehr an, vermutlich ist er abgelaufen. Trage einen neuen ein.';
    if(p==='limit') return 'Garmin lässt gerade keine weiteren Abrufe zu. Versuche es später noch einmal.';
    return p?'Garmin war nicht erreichbar. Versuche es später noch einmal.':'';
  }
  const SHORTCUT_NAME='Habit Score';
  const SHORTCUT_FIELDS=[['Schritte','Schritte','Wert'],['Schritte Start','Schritte','Startdatum'],['Schlaf','Schlaf','Wert'],['Schlaf Start','Schlaf','Startdatum'],['Schlaf Ende','Schlaf','Enddatum'],['Puls','Herzfrequenz','Wert'],['Puls Start','Herzfrequenz','Startdatum']];
  let appleUrl='';
  const SOURCE_FORMS={
    garmin:'<ol class="steps"><li>Öffne <a href="https://connect.garmin.com/app/settings/personalApiToken" target="_blank" rel="noopener">deine Garmin-Einstellungen</a> und melde dich an.</li><li>Erstelle einen Schlüssel. Je länger er gilt, desto seltener musst du ihn erneuern, möglich ist bis zu ein Jahr.</li><li>Kopiere ihn und füge ihn hier ein. Garmin zeigt ihn nur einmal.</li></ol>'+
      '<label class="field">Garmin-Schlüssel<input id="garminKey" type="password" autocomplete="off" placeholder="Schlüssel einfügen"></label><p id="sourceError" class="autherror"></p>'+
      '<button type="button" class="btn btn-primary btn-block" id="sourceSave" data-action="garmin-connect">Verbinden</button>'+
      '<p class="hint">Der Schlüssel kann nur lesen. Er liegt in deiner Datenbank, die App selbst kann ihn nicht wieder anzeigen.</p>',
    apple:'<p class="hint" style="margin-top:0">Einmal einrichten, das dauert etwa eine Viertelstunde. Die Namen können je nach iOS-Version leicht abweichen.</p>'+
      '<h3 class="guide">1. Withings mit Apple Health verbinden</h3><ol class="steps"><li>Öffne in der Withings-App dein Profil, dann das Zahnrad und „Gesundheitsdaten nach Apple Health exportieren“.</li><li>Schalte Schritte, Schlaf und Herzfrequenz ein.</li></ol>'+
      '<h3 class="guide">2. Werte suchen</h3><ol class="steps"><li>Lege in der App „Kurzbefehle“ einen neuen Kurzbefehl an und nenne ihn <b>'+SHORTCUT_NAME+'</b>.</li><li>Füge die Aktion „Health-Messungen suchen“ hinzu und wähle als Typ <b>Schritte</b>.</li><li>Setze zwei Filter: „Startdatum“ ist in den letzten <b>7 Tagen</b> und „Quelle“ ist <b>Withings</b>. Gruppierung und Limit bleiben aus.</li><li>Füge dieselbe Aktion noch zweimal hinzu, einmal für <b>Schlaf</b> und einmal für <b>Herzfrequenz</b>, mit denselben Filtern.</li></ol>'+
      '<h3 class="guide">3. Werte senden</h3><ol class="steps"><li>Füge die Aktion „Inhalte von URL abrufen“ hinzu und setze diese Adresse ein. Behalte sie für dich.<div class="copy" id="appleUrl">Adresse wird geladen …</div><button type="button" class="textbtn" style="padding:0" data-action="apple-copy">Adresse kopieren</button></li><li>Klappe die Aktion auf: Methode <b>POST</b>, Haupttext anfordern <b>JSON</b>.</li><li>Lege sieben Felder vom Typ <b>Text</b> an. Tippe in den Wert, dann auf „Variable auswählen“ und auf das Ergebnis der passenden Suche. Tippe die Variable danach noch einmal an und wähle, was sie liefern soll:<table class="fields"><tr><th>Feld</th><th>Suche</th><th>liefert</th></tr>'+SHORTCUT_FIELDS.map(f=>'<tr><td>'+f.join('</td><td>')+'</td></tr>').join('')+'</table></li></ol>'+
      '<h3 class="guide">4. Ausprobieren</h3><ol class="steps"><li>Starte den Kurzbefehl und erlaube den Zugriff auf Health und das Senden.</li><li>Komm hierher zurück. Hier steht dann, was angekommen ist.</li></ol><div class="hint" id="appleNote"></div><a class="btn btn-primary btn-block" href="shortcuts://run-shortcut?name='+encodeURIComponent(SHORTCUT_NAME)+'">Kurzbefehl starten</a>'+
      '<h3 class="guide">5. Automatisch senden</h3><ol class="steps"><li>Tippe in „Kurzbefehle“ auf „Automation“ und lege eine neue an: App, <b>Withings</b>, „Wird geschlossen“, „Sofort ausführen“.</li><li>Wähle den Kurzbefehl '+SHORTCUT_NAME+'.</li></ol><p class="hint">Withings überträgt neue Werte erst, wenn du die App öffnest. Danach schickt das iPhone sie von selbst hierher.</p>'
  };
  const sourceError=t=>{ const el=document.getElementById('sourceError'); if(el) el.textContent=t; else if(t) showToast(t,'danger'); };

  async function connectGarmin(){
    const key=document.getElementById('garminKey').value.trim(), btn=document.getElementById('sourceSave');
    if(!key){ sourceError('Bitte füge den Schlüssel ein.'); return; }
    sourceError(''); btn.disabled=true; btn.textContent='Wird geprüft …';
    const { data, error } = await sb.functions.invoke('garmin-sync',{ body:{ action:'connect', key } });
    btn.disabled=false; btn.textContent='Verbinden';
    if(error || !data.ok){
      const e=error?'':data.error;
      sourceError(e==='key'?'Garmin kennt diesen Schlüssel nicht. Bitte kopiere ihn noch einmal vollständig.':e==='limit'?'Garmin lässt gerade keine weiteren Abrufe zu. Versuche es später noch einmal.':'Garmin war nicht erreichbar'+(data&&data.status?' (Fehler '+data.status+')':'')+'. Versuche es später noch einmal.');
      return;
    }
    health.sources.garmin={ synced_at:null, connected_at:new Date().toISOString(), ...health.sources.garmin, key_error:false };
    if(!state.garmin){ const h=state.habits.find(x=>/sport/i.test(x.name)&&x.options.length===1); setGarminHabit(h&&h.id); }
    closeSourceSheet();
    syncGarmin(true);
  }
  async function loadAppleUrl(){
    if(!appleUrl){
      const { data, error } = await sb.functions.invoke('health-import',{ body:{ action:'start' } });
      if(!error && data?.ok) appleUrl=safeAppleImportUrl(data.url,SUPABASE_URL)||'';
    }
    const el=document.getElementById('appleUrl');
    if(el) el.textContent=appleUrl||'Die Adresse konnte nicht geladen werden. Schließe dieses Fenster und öffne es noch einmal.';
  }
  function copyAppleUrl(){
    if(!appleUrl) return;
    navigator.clipboard.writeText(appleUrl).then(()=>showToast('Adresse kopiert.'),()=>showToast('Kopieren ging nicht. Bitte markiere die Adresse.','danger'));
  }

  async function disconnectSource(){
    const k=openSource, { data, error } = await sb.functions.invoke(SOURCES[k].fn,{ body:{ action:'disconnect' } });
    if(error || !data.ok){ showToast('Trennen fehlgeschlagen. Bitte erneut versuchen.', 'danger'); return; }
    delete health.sources[k]; delete health.problem[k];
    if(k==='garmin') health.activities=[]; else { health.days={}; appleUrl=''; }
    closeSourceSheet(); renderHealth();
    showToast(SOURCES[k].name+' getrennt.');
  }
  function openSourceSheet(k){ if(!Object.hasOwn(SOURCES,k)) return; openSource=k; document.getElementById('sourceCard').replaceChildren(); document.getElementById('sourceOverlay').classList.add('open'); renderSourceSheet(); }
  function closeSourceSheet(){ openSource=null; document.getElementById('sourceOverlay').classList.remove('open'); }
  function renderSourceSheet(showForm){
    const k=openSource, card=document.getElementById('sourceCard');
    if(!k) return;
    const c=health.sources[k], g=state.garmin||{}, name=SOURCES[k].name, problem=sourceProblem(k), note=document.getElementById('appleNote');
    if(note) note.textContent=problem||(c&&c.note?c.note+'.':'');
    const head='<div class="sheethead"><h2>'+name+'</h2><button class="iconbtn" data-action="source-close" aria-label="Schließen"><i class="ph ph-x"></i></button></div>'+(problem?'<p class="hint">'+escapeHtml(problem)+'</p>':'');
    // Eingaben behalten. Auch die Anleitung bleibt offen, wenn die ersten Werte ankommen: Der letzte Schritt fehlt dann noch.
    if(!showForm && (note || document.getElementById('garminKey'))) return;
    if(showForm || !isConnected(k) || (k==='garmin'&&c.key_error)){
      renderMarkup(card, head+SOURCE_FORMS[k]);
      card.scrollTop=0;
      if(k==='apple'){ loadAppleUrl(); renderSourceSheet(); }
      return;
    }
    const busy=health.busy[k], habits=state.habits.filter(h=>h.options.length===1);
    renderMarkup(card, head+'<div class="rows">'+
      (k==='garmin'?'<button class="row" data-action="garmin-sync"'+(busy?' disabled':'')+'><i class="ph ph-arrows-clockwise"></i><span class="grow">'+(busy?'Wird abgerufen …':'Jetzt abrufen')+'<small>'+syncedText(k)+'</small></span></button>'+
        '<button class="row" data-action="source-form"><i class="ph ph-key"></i><span class="grow">Neuen Schlüssel eintragen</span><i class="ph ph-caret-right end"></i></button>'
      :'<a class="row" href="shortcuts://run-shortcut?name='+encodeURIComponent(SHORTCUT_NAME)+'"><i class="ph ph-arrows-clockwise"></i><span class="grow">Jetzt senden<small>'+syncedText(k)+(problem||!c.note?'':'<br>'+escapeHtml(c.note))+'</small></span></a>'+
        '<button class="row" data-action="source-form"><i class="ph ph-list-numbers"></i><span class="grow">Anleitung zum Kurzbefehl</span><i class="ph ph-caret-right end"></i></button>')+
      '<button class="row danger" data-action="source-disconnect"><i class="ph ph-plugs"></i><span class="grow">'+name+' trennen<small>Löscht Zugang und Messwerte aus der App</small></span></button></div>'+
      (k==='garmin'?'<label class="field">Nach Joggen oder Radfahren abhaken<select data-action="garmin-habit"><option value="">Nichts abhaken</option>'+habits.map(h=>'<option value="'+escapeHtml(h.id)+'"'+(h.id===g.habit?' selected':'')+'>'+escapeHtml(h.name)+'</option>').join('')+'</select></label>':''));
  }
  function syncedText(k){
    const at=health.sources[k].synced_at;
    if(health.busy[k]) return at?'Wird abgerufen …':'Der erste Abruf läuft und kann ein paar Minuten dauern';
    if(!at) return 'Noch nicht abgerufen';
    const d=new Date(at);
    return 'Stand '+(fmtDate(d)===fmtDate(new Date())?'heute':shortLabel(fmtDate(d)))+', '+d.toLocaleTimeString('de-DE',{hour:'2-digit',minute:'2-digit'})+' Uhr';
  }

  const sumOf=(list,key)=>list.reduce((s,a)=>s+(a[key]||0),0);
  const medianOf=v=>{ const s=[...v].sort((a,b)=>a-b), n=s.length; return !n?null:n%2?s[(n-1)/2]:(s[n/2-1]+s[n/2])/2; };
  const deviation=v=>{ const m=meanOf(v); return Math.sqrt(v.reduce((s,x)=>s+(x-m)**2,0)/v.length); };
  const fmtHours=sec=>{ const min=Math.round(sec/60); return min<600?fmtMinutes(min):fmtInt(min/60)+' Std.'; };
  const fmtTime=sec=>{ const s=Math.round(sec), h=Math.floor(s/3600), m=Math.floor(s%3600/60), r=String(s%60).padStart(2,'0'); return h?h+':'+String(m).padStart(2,'0')+':'+r:m+':'+r; };
  const healthDay=d=>parseDate(d).toLocaleDateString('de-DE',{weekday:'short',day:'numeric',month:'short'});
  const longDay=d=>parseDate(d).toLocaleDateString('de-DE',{day:'numeric',month:'long',...(d.slice(0,4)===fmtDate(new Date()).slice(0,4)?{}:{year:'numeric'})});
  const monthText=d=>parseDate(d).toLocaleDateString('de-DE',{month:'long'});
  const times=(n,one,many)=>n+' '+(n===1?one:many);

  function renderHealth(){
    const box=document.getElementById('healthBody'), detail=hv.view==='body'&&hv.detail;
    document.getElementById('healthTitle').textContent=detail?BODY[detail].name:'Gesundheit und Aktivität';
    document.getElementById('healthBack').hidden=!detail;
    if(!health.loaded){ renderMarkup(box, '<p class="emptytext">'+(health.problem.load?'Die Daten konnten nicht geladen werden. Bitte prüfe deine Verbindung.':'Daten werden geladen …')+'</p>'); return; }
    const keys=Object.keys(SOURCES);
    if(!keys.some(isConnected)){ renderMarkup(box, sourceRows(keys,'Woher kommen die Daten?')); return; }
    if(!hv.view) hv.view=isConnected('garmin')?'sport':'body';
    const key=hv.view==='sport'?'garmin':'apple', focused=document.activeElement&&box.contains(document.activeElement)?{...document.activeElement.dataset}:null;
    const top=keys.filter(sourceProblem).map(k=>'<button type="button" class="healthnote" data-source="'+k+'">'+escapeHtml(sourceProblem(k))+' <b>Ansehen</b></button>').join('');
    if(detail) renderMarkup(box, top+bodyDetail(detail));
    else {
      const has=key==='garmin'?health.activities.length:Object.keys(health.days).length;
      renderMarkup(box, '<div class="segmented wide" role="group" aria-label="Ansicht">'+[['sport','Aktivität'],['body','Gesundheit']].map(([k,t])=>'<button type="button" data-view="'+k+'" aria-pressed="'+(k===hv.view)+'">'+t+'</button>').join('')+'</div>'+top+
        (has?(key==='garmin'?sportView():bodyView()):isConnected(key)&&!health.busy[key]?'<p class="emptytext">Es sind noch keine Daten angekommen.</p>':'')+sourceRows([key],'Quelle'));
    }
    if(focused){ const el=[...box.querySelectorAll('button')].find(b=>Object.keys(focused).length&&Object.entries(focused).every(([k,v])=>b.dataset[k]===v)); if(el) el.focus({preventScroll:true}); }
  }

  function sourceRows(keys, title){
    return '<section class="panel healthlist"><div class="panelhead"><h2>'+title+'</h2></div>'+keys.map(k=>'<button type="button" class="row" data-source="'+k+'"><i class="ph '+SOURCES[k].icon+'"></i><span class="grow">'+SOURCES[k].name+(isConnected(k)?'':' verbinden')+'<small>'+(isConnected(k)?(health.sources[k].key_error?'Zugang abgelaufen':syncedText(k)):SOURCES[k].what)+'</small></span><i class="ph ph-caret-right end"></i></button>').join('')+'</section>';
  }

  /* ---- Bausteine für Diagramme ---- */
  const chartWidth=()=>Math.max(200,document.getElementById('screen-gesundheit').clientWidth-32);
  const legend=items=>items.map(([color,text,dot])=>'<span><i'+(dot===undefined?'':' class="'+dot+'"')+' style="background:'+color+'"></i>'+text+'</span>').join('');
  const lineOf=(points,color)=>'<path d="M'+points.map(p=>p[0].toFixed(1)+' '+p[1].toFixed(1)).join('L')+'" fill="none" stroke="'+color+'" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>';
  const dotOf=(p,color,r=4.5)=>'<circle cx="'+p[0].toFixed(1)+'" cy="'+p[1].toFixed(1)+'" r="'+r+'" fill="'+color+'" stroke="var(--panel)" stroke-width="2"/>';
  function barOf(x, w, y, bottom, color){
    const h=Math.max(1.5,bottom-y), r=Math.min(4,w/2,h);
    return '<path d="M'+x.toFixed(1)+' '+bottom+'v'+(r-h).toFixed(1)+'q0 '+-r+' '+r+' '+-r+'h'+(w-2*r).toFixed(1)+'q'+r+' 0 '+r+' '+r+'v'+(h-r).toFixed(1)+'z" fill="'+color+'"/>';
  }

  /* Diagramm mit Achse. slots: Spalten, marks: Hilfslinien, ticks: [Spalte, Text], draw liefert den Inhalt.
     tip(i) beschreibt eine Spalte. Ein Tipp auf das Diagramm zeigt sie an Stelle der Legende. */
  function plot(id, o){
    const W=chartWidth(), H=o.height||110, right=o.right||26, w=W-right, sx=w/o.slots, x=i=>i*sx, y=v=>8+(o.hi-v)/(o.hi-o.lo)*H;
    const sel=hv.selected&&hv.selected.id===id&&hv.selected.i<o.slots?hv.selected.i:null, span=sel===null?null:o.span?o.span(sel):[sel,sel];
    let body='';
    if(o.weekends) weekendSpans(o.weekends,o.slots).forEach(([i,n])=>{ body+='<rect class="weekend" x="'+x(i).toFixed(1)+'" width="'+(n*sx).toFixed(1)+'" y="0" height="'+(H+12)+'" rx="4"/>'; });
    if(o.band) body+='<rect x="0" width="'+w+'" y="'+Math.max(4,y(o.band[1])).toFixed(1)+'" height="'+(Math.min(H+8,y(o.band[0]))-Math.max(4,y(o.band[1]))).toFixed(1)+'" rx="4" fill="var(--score-0)" fill-opacity=".7"/>';
    if(span) body+='<rect x="'+x(span[0]).toFixed(1)+'" width="'+((span[1]-span[0]+1)*sx).toFixed(1)+'" y="0" height="'+(H+12)+'" rx="3" fill="var(--select)" fill-opacity=".8"/>';
    o.marks.forEach(m=>{ body+='<line x1="0" x2="'+w+'" y1="'+y(m).toFixed(1)+'" y2="'+y(m).toFixed(1)+'" stroke="var(--panel-2)"/><text x="'+W+'" y="'+(y(m)+4).toFixed(1)+'" text-anchor="end">'+(o.mark||fmtInt)(m)+'</text>'; });
    body+=o.draw({x,y,sx,w,bottom:H+8});
    (o.ticks||[]).forEach(([i,t])=>{ const half=t.length*3.5; body+='<text x="'+Math.min(W-half,Math.max(half,x(i+.5))).toFixed(1)+'" y="'+(H+26)+'" text-anchor="middle">'+t+'</text>'; });
    const key=span?'<span style="color:var(--ink)">'+o.tip(sel)+'</span>':o.legend||'<span>'+(o.unit||'')+'</span>';
    return '<div class="rbkey" aria-live="polite">'+key+'</div><svg role="img" aria-label="'+escapeHtml(o.aria)+'" height="'+(H+30)+'" viewBox="0 0 '+W+' '+(H+30)+'" data-chart="'+id+'" data-slots="'+o.slots+'" data-last="'+(o.last===undefined?o.slots-1:o.last)+'" data-share="'+(w/W)+'">'+body+'</svg>';
  }
  const chartPanel=(title, content, text)=>'<section class="panel rbchart"><h3>'+title+'</h3>'+(text?'<p class="say">'+text+'</p>':'')+content+'</section>';
  const leadPanel=(title, value, unit, text)=>'<section class="panel healthlead"><h2>'+title+'</h2>'+(value===null?'':'<b>'+value+(unit?'<span>'+unit+'</span>':'')+'</b>')+'<p>'+text+'</p></section>';
  /* Abkürzungen wie „Min.“ bringen am Satzende ihren Punkt schon mit. */
  const sentence=t=>t.endsWith('.')?t:t+'.';
  const healthStatRow=items=>'<div class="healthstats">'+items.map(([n,v,s])=>'<div><small>'+n+'</small><b>'+v+'</b><small>'+s+'</small></div>').join('')+'</div>';
  const listPanel=(title, rows, more)=>'<section class="panel healthlist"><div class="panelhead"><h2>'+title+'</h2></div>'+rows.map(([icon,name,sub,value])=>'<div class="row"><i class="ph '+icon+'"></i><span class="grow">'+name+'<small>'+sub+'</small></span>'+(value?'<span class="value">'+value+'</span>':'')+'</div>').join('')+(more||'')+'</section>';
  function marksFor(max, n=4){ const step=[1,2,5,10,20,25,50,100,200,250,500,1000,2000,2500,5000,10000,20000,50000].find(s=>max/s<=n)||Math.ceil(max/n); return Array.from({length:Math.floor(max/step)},(_,i)=>(i+1)*step); }
  /* Runde Grenzen um eine Wertespanne, für Linien, die nicht bei null beginnen. */
  function rangeFor(values){
    const lo=Math.min(...values), hi=Math.max(...values), step=[1,2,5,10,20,25,50,100].find(s=>(hi-lo)/s<=3)||10**Math.ceil(Math.log10(Math.max(100,(hi-lo)/3))), from=Math.floor(lo/step)*step, to=Math.max(from+step,Math.ceil(hi/step)*step);
    return { lo:from, hi:to, marks:Array.from({length:Math.round((to-from)/step)+1},(_,i)=>from+i*step) };
  }

  /* ---- Aktivität ---- */
  /* Die letzten 12 Wochen (Montag bis Sonntag) oder 12 Monate, zuletzt der laufende Zeitraum. */
  function sportSpans(unit){
    const now=new Date(), monday=addDays(now,-((now.getDay()+6)%7));
    return Array.from({length:12},(_,i)=>{
      const a=unit==='week'?addDays(monday,(i-11)*7):new Date(now.getFullYear(),now.getMonth()+i-11,1);
      const b=unit==='week'?addDays(a,6):new Date(a.getFullYear(),a.getMonth()+1,0);
      return { from:fmtDate(a), to:fmtDate(b), short:unit==='week'?a.getDate()+'.'+(a.getMonth()+1)+'.':a.toLocaleDateString('de-DE',{month:'short'}).replace('.',''), name:unit==='week'?'Woche ab '+shortLabel(fmtDate(a)):a.toLocaleDateString('de-DE',{month:'long',year:'numeric'}) };
    });
  }
  const inSpan=(list,s)=>list.filter(a=>a.day>=s.from&&a.day<=s.to);
  const spanTicks=spans=>spans.map((s,i)=>[i,s.short]).filter(([i])=>spans[0].name.startsWith('Woche')?i%3===0:i%2===0);

  function sportView(){
    const sports=Object.keys(SPORTS).filter(s=>health.activities.some(a=>a.sport===s));
    if(hv.sport!=='all'&&!sports.includes(hv.sport)) hv.sport='all';
    const chips=sports.length<2?'':'<div class="healthchips" role="group" aria-label="Sportart">'+['all',...sports].map(s=>'<button type="button" data-sport="'+s+'" aria-pressed="'+(s===hv.sport)+'">'+(s==='all'?'Alle':SPORTS[s])+'</button>').join('')+'</div>';
    const sport=sports.length<2?sports[0]:hv.sport, list=health.activities.filter(a=>sport==='all'||a.sport===sport);
    const weeks=sportSpans('week'), often=weeks.filter(s=>inSpan(list,s).length).length>=6, spans=often?weeks:sportSpans('month');
    const lead=sportLead(sport,list,often,weeks);
    const parts=sport==='all'?[hoursPerMonth(sports),daysPerWeek(list,weeks),happinessAfterTraining()]:
      sport==='other'?[amountChart(sport,list,spans,often),otherTypes(list)]:
      [amountChart(sport,list,spans,often),sportTrend(sport,list),zoneChart(list,spans,often),sportRecords(sport,list)];
    return chips+lead+parts.join('')+activityList(list);
  }

  function sportLead(sport, list, often, weeks){
    const byKm=sport==='run'||sport==='ride', unit=byKm?'km':'Min.', of=l=>byKm?sumOf(l,'meters'):sumOf(l,'seconds')/60, fmt=v=>byKm?fmtKm(v):fmtInt(v);
    const last=list[0], since='Zuletzt am '+longDay(last.day)+'.';
    if(often){
      const now=inSpan(list,weeks[11]), before=weeks.slice(7,11).reduce((s,w)=>s+of(inSpan(list,w)),0)/4;
      const what=byKm?SPORTS[sport]:'Sport';
      return leadPanel('Diese Woche',fmt(of(now)),unit+' '+what,(now.length?times(now.length,'Einheit','Einheiten')+' bis '+new Date().toLocaleDateString('de-DE',{weekday:'long'}):'Noch keine Einheit')+'. In den 4 Wochen davor waren es im Schnitt '+fmt(before)+' '+unit+' pro Woche.');
    }
    const year=list.filter(a=>a.day>=sportSpans('month')[0].from), climb=sumOf(year,'climb');
    if(!year.length) return leadPanel('Letzte 12 Monate',null,'','Keine Einheiten. '+since);
    if(byKm) return leadPanel('Letzte 12 Monate',fmt(of(year)),unit+' '+SPORTS[sport],(times(year.length,'Einheit','Einheiten')+', '+fmtHours(sumOf(year,'seconds'))+(climb?', '+fmtInt(climb)+' Höhenmeter':'')).replace(/\.?$/,'. ')+since);
    return leadPanel('Letzte 12 Monate',String(year.length),year.length===1?'Einheit':'Einheiten',sentence('Zusammen '+fmtHours(sumOf(year,'seconds')))+' '+since);
  }

  function amountChart(sport, list, spans, often){
    const byKm=sport!=='other', values=spans.map(s=>{ const l=inSpan(list,s); return byKm?sumOf(l,'meters')/1000:sumOf(l,'seconds')/60; }), max=Math.max(...values);
    if(!max) return '';
    const unit=byKm?'km':'Min.', fmt=v=>byKm?fmtPlain(v):fmtInt(v), avg=values.map((_,i)=>i<3||i===11?null:meanOf(values.slice(i-3,i+1)));
    return chartPanel((byKm?'Kilometer':'Minuten')+(often?' pro Woche':' pro Monat'),plot('amount',{
      slots:12, lo:0, hi:max*1.05, marks:marksFor(max), ticks:spanTicks(spans), right:32, aria:SPORTS[sport]+': '+spans.map((s,i)=>s.name+' '+fmt(values[i])+' '+unit).join(', '),
      legend:legend([...(often&&byKm?[['var(--ink)','Schnitt aus 4 Wochen']]:[]),['var(--score-1)',often?'diese Woche':'dieser Monat','box']]),
      tip:i=>'<b>'+spans[i].name+'</b> '+fmt(values[i])+' '+unit+', '+inSpan(list,spans[i]).length+' Mal',
      draw:({x,y,sx,bottom})=>values.map((v,i)=>v?barOf(x(i)+sx*.17,sx*.66,y(v),bottom,i===11?'var(--score-1)':'var(--score-2)'):'').join('')+(often&&byKm?lineOf(avg.map((v,i)=>v===null?null:[x(i+.5),y(v)]).filter(Boolean),'var(--ink)'):'')
    }));
  }

  /* Je Sportart ein kleines Diagramm mit derselben Skala. */
  function hoursPerMonth(sports){
    const spans=sportSpans('month'), W=chartWidth(), w=W-40, sx=w/12;
    const rows=sports.map(s=>{ const l=health.activities.filter(a=>a.sport===s&&a.day>=spans[0].from); return { name:SPORTS[s], count:l.length, total:sumOf(l,'seconds'), values:spans.map(p=>sumOf(inSpan(l,p),'seconds')/3600) }; }).filter(r=>r.count);
    if(!rows.length) return '';
    const max=Math.max(...rows.flatMap(r=>r.values)), mark=max>=1?niceTick(max):null, sel=hv.selected&&hv.selected.id==='hours'?hv.selected.i:null;
    let body=sel===null?'':'<rect x="'+(sel*sx).toFixed(1)+'" width="'+sx.toFixed(1)+'" y="0" height="'+(rows.length*82)+'" rx="3" fill="var(--select)" fill-opacity=".8"/>';
    rows.forEach((r,j)=>{
      const top=j*82+22, bottom=top+54, y=v=>bottom-v/max*46;
      body+='<text class="strong" x="0" y="'+(top-7)+'">'+r.name+'<tspan>, '+fmtHours(r.total)+', '+r.count+' Mal</tspan></text><line x1="0" x2="'+w+'" y1="'+bottom+'" y2="'+bottom+'" stroke="var(--panel-2)"/>';
      if(mark) body+='<line x1="0" x2="'+w+'" y1="'+y(mark).toFixed(1)+'" y2="'+y(mark).toFixed(1)+'" stroke="var(--panel-2)"/><text x="'+W+'" y="'+(y(mark)+4).toFixed(1)+'" text-anchor="end">'+mark+' Std.</text>';
      r.values.forEach((v,i)=>{ if(v) body+=barOf(i*sx+sx*.17,sx*.66,y(v),bottom,'var(--score-2)'); });
    });
    const H=rows.length*82+16;
    spanTicks(spans).forEach(([i,t])=>{ body+='<text x="'+((i+.5)*sx).toFixed(1)+'" y="'+(H-2)+'" text-anchor="middle">'+t+'</text>'; });
    const info=sel===null?'<span>letzte 12 Monate</span>':'<span style="color:var(--ink)"><b>'+spans[sel].name+'</b> '+(rows.filter(r=>r.values[sel]).map(r=>r.name+' '+fmtHours(r.values[sel]*3600)).join(', ')||'kein Sport')+'</span>';
    return chartPanel('Stunden pro Monat','<div class="rbkey" aria-live="polite">'+info+'</div><svg role="img" aria-label="Stunden pro Monat je Sportart" height="'+H+'" viewBox="0 0 '+W+' '+H+'" data-chart="hours" data-slots="12" data-last="11" data-share="'+(w/W)+'">'+body+'</svg>');
  }

  function daysPerWeek(list, weeks){
    const values=weeks.map(s=>new Set(inSpan(list,s).map(a=>a.day)).size), max=Math.max(...values);
    if(!max) return '';
    return chartPanel('Sporttage pro Woche',plot('days',{ slots:12, lo:0, hi:Math.max(3,max), height:80, marks:marksFor(Math.max(3,max),3), ticks:spanTicks(weeks), unit:'letzte 12 Wochen', aria:'Sporttage pro Woche: '+values.join(', '),
      tip:i=>'<b>'+weeks[i].name+'</b> '+times(values[i],'Tag','Tage'),
      draw:({x,y,sx,bottom})=>values.map((v,i)=>v?barOf(x(i)+sx*.17,sx*.66,y(v),bottom,i===11?'var(--score-1)':'var(--score-2)'):'').join('') }));
  }

  const paceOf=a=>a.meters>0&&a.seconds?a.seconds/(a.meters/1000):null, speedOf=a=>a.meters>0&&a.seconds?a.meters/a.seconds*3.6:null;
  const fmtPace=s=>fmtTime(s);
  /* Kleine Diagramme untereinander: viele Einheiten als Punkte mit Mittel je Monat, wenige als verbundene Punkte. */
  function sportTrend(sport, list){
    const months=sportSpans('month'), items=list.filter(a=>a.day>=months[0].from&&paceOf(a)).reverse();
    if(items.length<3) return '';
    const many=items.length>=20, run=sport==='run';
    const start=parseDate(months.find(m=>items[0].day<=m.to).from), end=addDays(new Date(),1), at=d=>(parseDate(d)-start+DAY_MS/2)/(end-start);
    const rows=[
      run?['Tempo',', oben ist schneller',paceOf,fmtPace,'/km',true]:['Tempo','',speedOf,fmtPlain,'km/h'],
      ...(run?[]:[['Höhenmeter','',a=>a.climb,fmtInt,'m']]),
      ['Puls','',a=>a.heartRate,fmtInt,'bpm'],
      ...(run?[['VO2max','',a=>a.vo2,fmtInt,'']]:[])
    ].filter(r=>items.filter(a=>r[2](a)).length>=3);
    const W=chartWidth(), w=W-58, H=rows.length*82+16;
    const used=months.filter(m=>m.to>=items[0].day);
    let body='';
    const compare=[];
    rows.forEach(([name,hint,of,fmt,unit,flip],j)=>{
      const top=j*82+20, pts=items.filter(a=>of(a)).map(a=>[at(a.day)*w,of(a),a]), sorted=pts.map(p=>p[1]).sort((a,b)=>a-b);
      // Einzelne Ausreißer, etwa ein Lauf mit langer Pause, sollen die Skala nicht zusammendrücken.
      const cut=many?Math.floor(sorted.length*.04):0, lo=sorted[cut], hi=sorted[sorted.length-1-cut], pad=(hi-lo)*.1||1;
      const y=v=>{ const q=Math.min(1,Math.max(0,(v-lo+pad)/(hi-lo+2*pad))); return top+5+(flip?q:1-q)*46; };
      body+='<text class="strong" x="0" y="'+(top-5)+'">'+name+'<tspan>'+hint+'</tspan></text><line x1="0" x2="'+w+'" y1="'+(top+58)+'" y2="'+(top+58)+'" stroke="var(--panel-2)"/>';
      let value;
      if(many){
        const mid=used.map(m=>{ const v=pts.filter(p=>p[2].day>=m.from&&p[2].day<=m.to); return v.length?{ x:meanOf(v.map(p=>p[0])), v:medianOf(v.map(p=>p[1])), n:v.length, from:m.from }:null; }).filter(Boolean);
        body+=pts.map(p=>'<circle cx="'+p[0].toFixed(1)+'" cy="'+y(p[1]).toFixed(1)+'" r="2.5" fill="var(--score-1)"/>').join('')+lineOf(mid.map(m=>[m.x,y(m.v)]),'var(--score-3)');
        const last=mid[mid.length-1], solid=mid.filter(m=>m.n>=3), a=solid[0], b=solid[solid.length-1];
        body+=dotOf([last.x,y(last.v)],'var(--score-3)');
        value=last.v;
        if(a&&b&&a!==b) compare.push({ name, diff:b.v-a.v, from:a.from, to:b.from });
      }else{
        const p=pts.map(q=>[q[0],y(q[1])]);
        body+=lineOf(p,'var(--score-1)')+p.map((q,i)=>dotOf(q,i===p.length-1?'var(--score-3)':'var(--score-2)')).join('');
        value=pts[pts.length-1][1];
      }
      body+='<text class="strong" x="'+W+'" y="'+(top+32)+'" text-anchor="end" style="font-size:15px">'+fmt(value)+'</text>'+(unit?'<text x="'+W+'" y="'+(top+47)+'" text-anchor="end">'+unit+'</text>':'');
    });
    const step=Math.ceil(used.length/5);
    used.forEach((m,i)=>{ const x=at(m.from.slice(0,8)+'15')*w; if(i%step===0&&x<w) body+='<text x="'+Math.max(10,x).toFixed(1)+'" y="'+(H-2)+'" text-anchor="middle">'+m.short+'</text>'; });
    let text=many?'':'Das Tempo hängt stark von den Höhenmetern ab, deshalb stehen beide zusammen.';
    const pace=compare.find(c=>c.name==='Tempo'), pulse=compare.find(c=>c.name==='Puls');
    if(run&&pace&&pulse){
      const s=Math.round(pace.diff), p=Math.round(pulse.diff);
      text='Im '+monthText(pace.to)+' warst du im Vergleich zum '+monthText(pace.from)+' '+(Math.abs(s)<5?'etwa gleich schnell':Math.abs(s)+' Sek. pro km '+(s<0?'schneller':'langsamer'))+', dein Puls war '+(Math.abs(p)<2?'etwa gleich':Math.abs(p)+' Schläge '+(p<0?'niedriger':'höher'))+'.';
    }
    return chartPanel(many?'Werde ich fitter?':'Einheit für Einheit','<svg role="img" aria-label="Verlauf von '+rows.map(r=>r[0]).join(', ')+'" height="'+H+'" viewBox="0 0 '+W+' '+H+'" style="cursor:default">'+body+'</svg>'+(many?'<div class="rbkey">'+legend([['var(--score-1)','eine Einheit','dot'],['var(--score-3)','Mittel im Monat']])+'</div>':''),text);
  }

  function zoneChart(list, spans, often){
    // Garmins fünf Pulszonen, zusammengefasst zu locker (1 und 2), mittel (3) und hart (4 und 5).
    const values=spans.map(s=>inSpan(list,s).reduce((t,a)=>{ const z=a.zones; return [t[0]+z[0]+z[1],t[1]+z[2],t[2]+z[3]+z[4]]; },[0,0,0]));
    const max=Math.max(...values.map(v=>v[0]+v[1]+v[2])), names=['locker','mittel','hart'], hours=max>=3*3600, unit=hours?3600:60;
    if(!max) return '';
    return chartPanel('Locker oder hart?',plot('zones',{ slots:12, lo:0, hi:max/unit*1.05, height:96, marks:marksFor(max/unit,2), ticks:spanTicks(spans), right:32, legend:legend(names.map((n,i)=>['var(--score-'+(i+1)+')',n,'box'])),
      aria:'Zeit nach Pulsbereich', tip:i=>'<b>'+spans[i].name+'</b> '+names.map((n,j)=>n+' '+fmtMinutes(Math.round(values[i][j]/60))).join(', '),
      draw:({x,y,sx,bottom})=>values.map((v,i)=>{ let base=bottom; return v.map((s,j)=>{ const h=bottom-y(s/unit); if(h<.5) return ''; base-=h; return '<rect x="'+(x(i)+sx*.17).toFixed(1)+'" width="'+(sx*.66).toFixed(1)+'" y="'+base.toFixed(1)+'" height="'+Math.max(1,h-(j<2?2:0)).toFixed(1)+'" rx="2" fill="var(--score-'+(j+1)+')"/>'; }).join(''); }).join('') }),
      (hours?'Stunden':'Minuten')+(often?' pro Woche':' pro Monat')+' nach Pulszonen von Garmin');
  }

  function sportRecords(sport, list){
    const best=(of,low)=>list.filter(of).sort((a,b)=>low?of(a)-of(b):of(b)-of(a))[0];
    const defs=sport==='run'?[['ph-timer','Schnellster Kilometer',a=>a.best1,fmtTime,1],['ph-timer','Schnellste 5 km',a=>a.best5,fmtTime,1],['ph-timer','Schnellste 10 km',a=>a.best10,fmtTime,1],['ph-path','Längster Lauf',a=>a.meters,v=>fmtKm(v)+' km']]:
      [['ph-path','Längste Fahrt',a=>a.meters,v=>fmtKm(v)+' km'],['ph-mountains','Meiste Höhenmeter',a=>a.climb,v=>fmtInt(v)+' m'],['ph-timer','Schnellste 40 km',a=>a.best40,fmtTime,1]];
    const rows=defs.map(([icon,name,of,fmt,low])=>{ const a=best(of,low); return a&&[icon,name,longDay(a.day),fmt(of(a))]; }).filter(Boolean);
    return rows.length?listPanel('Bestwerte seit '+parseDate(list[list.length-1].day).toLocaleDateString('de-DE',{month:'long',year:'numeric'}),rows):'';
  }

  function otherTypes(list){
    const groups=new Map();
    list.forEach(a=>{ const n=sportName(a); groups.set(n,[...(groups.get(n)||[]),a]); });
    return [...groups].sort((a,b)=>b[1].length-a[1].length).slice(0,4).map(([name,l])=>{
      const avg=key=>meanOf(l.map(a=>a[key]||null)), km=avg('meters'), sets=avg('sets'), pulse=avg('heartRate');
      return '<section class="panel rbchart"><h3>'+escapeHtml(name)+'</h3><p class="say">'+times(l.length,'Einheit','Einheiten')+', zuletzt am '+longDay(l[0].day)+'</p>'+
        healthStatRow([['Dauer',fmtMinutes(Math.round((avg('seconds')||0)/60)),'im Schnitt'],...(km?[['Strecke',fmtKm(km)+' km','im Schnitt']]:sets?[['Sätze',fmtInt(sets),'im Schnitt']]:[]),...(pulse?[['Puls',fmtInt(pulse),'im Schnitt']]:[])])+'</section>';
    }).join('');
  }

  function activityList(list){
    const rows=(hv.all?list:list.slice(0,5)).map(a=>{
      const speed=a.sport==='run'&&paceOf(a)?fmtPace(paceOf(a))+'\u00a0/km':a.sport==='ride'&&speedOf(a)?fmtPlain(speedOf(a))+'\u00a0km/h':'';
      return [sportIcon(a), escapeHtml(sportName(a)), [healthDay(a.day), a.seconds?fmtMinutes(Math.round(a.seconds/60)):'', speed, a.heartRate?'Puls\u00a0'+Math.round(a.heartRate):''].filter(Boolean).join(', '), a.meters?fmtKm(a.meters)+' km':a.sets?times(a.sets,'Satz','Sätze'):''];
    });
    return listPanel('Einheiten',rows,list.length>5&&!hv.all?'<button type="button" class="textbtn" data-all="1" style="padding:0">Alle '+list.length+' anzeigen</button>':'');
  }

  const happyDays=()=>Object.keys(state.happiness||{}).map(d=>[d,happinessScore(d)]).filter(x=>x[1]!==null&&x[1]!==undefined);
  function happinessPanel(title, text, groups){
    const g=groups.map(([label,v])=>({label, sub:v.length+' T.', value:v.length>=MIN_DAYS_PER_BAR?meanOf(v):null}));
    if(g.filter(x=>x.value!==null).length<2) return '';
    return '<section class="panel mspanel"><h2>'+title+'</h2><p>'+text+'</p>'+valueBars(chartWidth(),g,76,8,fmtPlain,()=>'var(--happy-2)',title+': '+g.map(x=>x.label+' '+(x.value===null?'zu wenig Daten':fmtPlain(x.value))).join(', '))+'</section>';
  }
  function happinessAfterTraining(){
    const first=health.activities[health.activities.length-1].day, trained=new Set(health.activities.filter(isTraining).map(a=>a.day)), days=happyDays().filter(([d])=>d>=first);
    return happinessPanel('Happiness und Training','Schnitt über alle Tage, Zahlen ab '+MIN_DAYS_PER_BAR+' Tagen',[['mit Training',days.filter(([d])=>trained.has(d)).map(x=>x[1])],['ohne',days.filter(([d])=>!trained.has(d)).map(x=>x[1])]]);
  }

  /* ---- Gesundheit ---- */
  /* Tage mit Wert. Der laufende Tag zählt bei Schritten und Tagespuls noch nicht, weil er unvollständig ist. */
  function bodyDays(k){ const today=fmtDate(new Date()); return Object.keys(health.days).filter(d=>BODY[k].of(d)!=null&&(BODY[k].night?d<=today:d<today)).sort(); }
  /* Üblicher Bereich: Schnitt der 60 Tage vor einem Tag, plus und minus anderthalb Standardabweichungen. */
  function usualRange(k, before){
    const from=fmtDate(addDays(parseDate(before),-60)), v=bodyDays(k).filter(d=>d<before&&d>=from).map(BODY[k].of);
    if(v.length<MIN_DAYS_FOR_USUAL) return null;
    const m=meanOf(v), s=deviation(v)*1.5;
    return [Math.max(0,m-s),m+s];
  }
  function bodyLatest(k){
    const days=bodyDays(k), day=days[days.length-1];
    if(!day) return null;
    const value=BODY[k].of(day), usual=usualRange(k,day), today=fmtDate(new Date()), yesterday=fmtDate(addDays(new Date(),-1));
    return { day, days, value, usual, side:!usual?0:value>usual[1]?1:value<usual[0]?-1:0, fresh:day>=(BODY[k].night?today:yesterday), when:BODY[k].night?(day===today?'letzte Nacht':'Nacht auf '+shortLabel(day)):day===yesterday?'gestern':'am '+shortLabel(day) };
  }
  const usualText=(k,u)=>BODY[k].fmt(u[0])+' bis '+BODY[k].fmt(u[1]);

  function bodyView(){
    const all=Object.keys(BODY).map(k=>[k,bodyLatest(k)]).filter(x=>x[1]), judged=all.filter(([,l])=>l.usual&&l.fresh), odd=judged.filter(([,l])=>l.side);
    if(!all.length) return '<p class="emptytext">Es sind noch keine Daten angekommen.</p>';
    const names={sleep:'Schlaf',night:'Nachtpuls',pulse:'Tagespuls',steps:'Schritte'}, join=l=>l.length<2?l.join(''):l.slice(0,-1).join(', ')+' und '+l[l.length-1];
    const missing=Math.max(1,MIN_DAYS_FOR_USUAL+1-Math.max(...all.map(([,l])=>l.days.length)));
    const oddText={sleep:s=>'Du hast '+(s>0?'länger':'kürzer')+' geschlafen als üblich.',night:s=>'Dein Nachtpuls ist '+(s>0?'höher':'niedriger')+' als üblich.',pulse:s=>'Dein Tagespuls war gestern '+(s>0?'höher':'niedriger')+' als üblich.',steps:s=>'Du bist gestern '+(s>0?'mehr':'weniger')+' gegangen als üblich.'};
    const normal=judged.filter(([,l])=>!l.side).map(([k])=>names[k]);
    const text=judged.length?(odd.length?'<strong>'+odd.map(([k,l])=>oddText[k](l.side)).join(' ')+'</strong> ':'')+(normal.length?join(normal)+(normal.length>1||normal[0]==='Schritte'?' liegen':' liegt')+' im üblichen Bereich.':''):
      all.some(([,l])=>l.usual)?'Für heute sind noch keine neuen Werte angekommen.':'Noch etwa '+times(missing,'Tag','Tage')+' mit Werten, dann siehst du hier, ob etwas vom Üblichen abweicht.';
    const cards=all.map(([k,l])=>{
      const b=BODY[k], w=132, h=60, from=addDays(parseDate(l.day),-29), pts=l.days.filter(d=>d>=fmtDate(from)), vals=pts.map(b.of), lo=Math.min(...vals,...(l.usual||[])), hi=Math.max(...vals,...(l.usual||[])), span=hi-lo||1;
      const x=d=>6+Math.round((parseDate(d)-from)/DAY_MS)/29*(w-12), y=v=>6+(hi-v)/span*(h-12), last=[x(l.day),y(l.value)];
      return '<button type="button" class="panel healthcard" data-detail="'+k+'"><span class="grow"><span class="name">'+b.name+' <i class="ph ph-caret-right"></i></span><b>'+b.fmt(l.value)+(b.unit?'<span>'+b.unit+'</span>':'')+'</b><small>'+l.when+'</small>'+
        (l.side?'<small class="odd'+(l.side*b.more<0?' bad':'')+'"><i class="ph ph-arrow-'+(l.side>0?'up':'down')+'"></i> '+b.words[l.side>0?0:1]+' als üblich</small>':'')+(l.usual?'<small>üblich '+usualText(k,l.usual)+'</small>':'')+'</span>'+
        '<svg aria-hidden="true" width="'+w+'" height="'+h+'" viewBox="0 0 '+w+' '+h+'">'+(l.usual?'<rect x="0" width="'+w+'" y="'+y(l.usual[1]).toFixed(1)+'" height="'+(y(l.usual[0])-y(l.usual[1])).toFixed(1)+'" rx="4" fill="var(--panel-2)"/>':'')+(pts.length>1?lineOf(pts.map(d=>[x(d),y(b.of(d))]),'var(--score-2)'):'')+dotOf(last,l.side*b.more<0?'var(--score-neg-2)':'var(--score-3)')+'</svg></button>';
    }).join('');
    return '<section class="panel healthlead"><h2>Heute</h2><p>'+text+'</p></section><p class="healthkey rbkey">'+legend([...(all.some(([,l])=>l.usual)?[['var(--panel-2)','üblicher Bereich','box']]:[]),['var(--score-2)','letzte 30 Tage']])+'</p>'+cards;
  }

  function bodyDetail(k){
    const b=BODY[k], period=hv.period, range=periodRange(period,hv.anchor), today=fmtDate(new Date()), all=getRangeDates(range[0],range[1]);
    const data={ start:range[0], length:all.length, dates:all.filter(d=>d<=today) }, full=bodyDays(k), days=full.filter(d=>d>=range[0]&&d<=range[1]), unit=chartUnit(data.length);
    const head='<div class="segmented wide" role="group" aria-label="Zeitraum">'+[['week','Woche'],['month','Monat'],['year','Jahr']].map(([p,t])=>'<button type="button" data-period="'+p+'" aria-pressed="'+(p===period)+'">'+t+'</button>').join('')+'</div>'+
      '<div class="rbperiod"><div><h2>'+periodName(period,hv.anchor,range)+'</h2></div><div style="display:flex"><button type="button" class="iconbtn" data-step="-1" aria-label="Zeitraum davor"><i class="ph ph-caret-left"></i></button><button type="button" class="iconbtn" data-step="1" aria-label="Zeitraum danach"'+(range[1]>=today?' disabled':'')+'><i class="ph ph-caret-right"></i></button></div></div>';
    if(!days.length) return head+'<p class="emptytext">Keine Werte in diesem Zeitraum.</p>'+effectsPanel(k);
    const mean=meanOf(days.map(b.of)), before=stepAnchor(period,hv.anchor,-1), prev=periodRange(period,before), old=full.filter(d=>d>=prev[0]&&d<=prev[1]).map(b.of), latest=bodyLatest(k);
    const versus=period==='week'?'in der Woche davor':period==='month'?'im '+before.toLocaleDateString('de-DE',{month:'long'}):String(before.getFullYear());
    const change=days.length>=3&&old.length>=3?mean-meanOf(old):null, small=change!==null&&Math.abs(change)<(k==='sleep'?60:k==='steps'?50:.5);
    const text=[change===null?'':small?'Etwa wie '+versus+'.':b.diff(Math.abs(change)).replace('+','')+(k==='steps'?' Schritte':'')+' '+(k==='sleep'||k==='steps'?(change>0?'mehr':'weniger'):(change>0?'höher':'niedriger'))+' als '+versus+'.',
      range[1]>=today?sentence(latest.when[0].toUpperCase()+latest.when.slice(1)+' '+b.fmt(latest.value)+(b.unit?' '+b.unit:'')+(latest.usual?', üblich sind '+usualText(k,latest.usual):'')):'',
      change===null?times(days.length,b.night?'Nacht':'Tag',b.night?'Nächte':'Tage')+' mit Werten.':''].filter(Boolean).join(' ');
    const lead=leadPanel(b.night?'Im Schnitt pro Nacht':'Im Schnitt pro Tag',b.fmt(mean),b.unit||'Schritte',text);
    const c={ k, b, data, days, full, unit, range, mean, period, band:unit==='day'?usualRange(k,days[days.length-1]):null };
    return head+lead+{ sleep:sleepParts, night:nightParts, pulse:pulseParts, steps:stepParts }[k](c).join('')+effectsPanel(k);
  }

  /* Gemeinsame Zeitachse der Detailseiten: Tage bei Woche und Monat, Wochen beim Jahr. */
  function timeAxis(c, values){
    const buckets=bucketize(c.data,values,c.unit), find=i=>buckets.find(b=>i>=b.from&&i<=b.to), name=i=>c.unit==='day'?healthDay(c.data.dates[i]):'Woche ab '+shortLabel(c.data.dates[i]);
    return { buckets, name, find, opts:{ slots:c.data.length, last:c.data.dates.length-1, ticks:axisTicks(c.data,c.period), weekends:c.unit==='day'?c.data.start:null, span:i=>{ const b=find(i); return [b.from,b.to]; } } };
  }
  const slotBar=(b,{x,sx})=>{ const n=(b.to-b.from+1)*sx, w=Math.min(28,n*.76); return [x(b.from)+(n-w)/2,w]; };
  const valuesOf=(c,of)=>c.data.dates.map(d=>c.days.includes(d)||of!==c.b.of?of(d)??null:null);
  const bandKey=c=>c.band?[['var(--score-0)','üblicher Bereich','box']]:[];
  const perUnit=c=>c.unit==='day'?(c.b.night?'pro Nacht':'pro Tag'):'im Schnitt je Woche';

  function barPart(c, title, o={}){
    const today=fmtDate(new Date()), open=c.k==='steps'&&c.unit==='day'?c.b.of(today):null, scale=c.k==='sleep'?3600:1;
    const values=valuesOf(c,c.b.of), i0=c.data.dates.indexOf(today);
    if(open!=null&&i0>=0) values[i0]=open;
    const a=timeAxis(c,values), vals=a.buckets.map(b=>b.value).filter(v=>v!==null), max=Math.max(...vals)/scale, marks=c.k==='sleep'?[3,6,9,12].filter(m=>m<=max+.5):marksFor(max);
    return chartPanel(title,plot(c.k+'main',{ ...a.opts, lo:0, hi:Math.max(max*1.04,marks[marks.length-1]||1), marks, right:o.right||26, mark:o.mark, band:c.band&&c.k==='sleep'?c.band.map(v=>v/scale):null, unit:(c.k==='sleep'?'Stunden ':'')+perUnit(c),
      legend:legend([...(c.k==='sleep'?bandKey(c):[['var(--ink)','Schnitt']]),...(open!=null&&i0>=0?[['var(--score-1)','heute bisher','box']]:[])])||null, aria:c.b.name+' '+perUnit(c),
      tip:i=>{ const b=a.find(i); return '<b>'+a.name(b.from)+'</b> '+(b.value===null?'kein Wert':c.b.fmt(b.value)+' '+(c.b.unit||'Schritte')); },
      draw:g=>a.buckets.map(b=>b.value===null?'':barOf(...slotBar(b,g),g.y(b.value/scale),g.bottom,open!=null&&b.from===i0?'var(--score-1)':'var(--score-2)')).join('')+(c.k==='steps'?lineOf([[0,g.y(c.mean)],[g.w,g.y(c.mean)]],'var(--ink)'):'') }));
  }
  function weekdayPart(c, minRange){
    if(c.period==='week') return '';
    const groups=['Mo','Di','Mi','Do','Fr','Sa','So'].map((label,i)=>{ const v=c.days.filter(d=>(parseDate(d).getDay()+6)%7===i).map(c.b.of); return { label, value:v.length>=MIN_DAYS_PER_BAR?meanOf(v):null }; });
    const some=groups.filter(g=>g.value!==null);
    if(some.length<4) return '';
    const top=Math.max(...some.map(g=>g.value)), fmt=v=>c.k==='steps'?fmtPlain(v/1000)+'k':c.b.fmt(v);
    return '<section class="panel mspanel"><h2>Nach Wochentag</h2><p>'+(c.k==='sleep'?'Stunden, Tag des Aufwachens':'Schnitt pro Tag')+(some.length<7?', Zahlen ab '+MIN_DAYS_PER_BAR+' Tagen':'')+'</p>'+valueBars(chartWidth(),groups,64,minRange,fmt,v=>v===top?'var(--score-3)':'var(--score-2)','Nach Wochentag: '+groups.map(g=>g.label+' '+(g.value===null?'zu wenig Daten':fmt(g.value))).join(', '),true)+'</section>';
  }
  /* Schnitt je Stunde. Kommen die Werte nur einmal am Tag, gäbe es nichts zu sehen. */
  function hourPart(c, key, title, sum){
    const lists=c.days.map(d=>((health.days[d]||{}).day||{})[key]).filter(l=>Array.isArray(l)&&l.filter(v=>v!=null&&v>0).length>=5);
    if(lists.length<3) return '';
    const v=Array.from({length:24},(_,h)=>sum?lists.reduce((s,l)=>s+(l[h]||0),0)/lists.length:meanOf(lists.map(l=>l[h]??null)));
    const known=v.map((x,h)=>[x,h]).filter(x=>x[0]!==null), top=known.reduce((a,x)=>x[0]>a[0]?x:a), low=known.reduce((a,x)=>x[0]<a[0]?x:a), r=sum?{ lo:0, hi:top[0]*1.05||1, marks:marksFor(top[0],2) }:rangeFor(known.map(x=>x[0]));
    return chartPanel(title,plot(c.k+key,{ ...r, slots:24, height:86, right:sum?38:26, ticks:[0,6,12,18].map(h=>[h,h+' Uhr']), aria:title, unit:'Schnitt je Stunde aus '+lists.length+' Tagen',
      tip:h=>'<b>'+h+' bis '+(h+1)+' Uhr</b> '+(v[h]===null?'kein Wert':fmtInt(v[h])+' '+(sum?'Schritte':'bpm')),
      draw:({x,y,sx,bottom})=>sum?v.map((n,h)=>n?barOf(x(h)+sx*.14,sx*.72,y(n),bottom,'var(--score-2)'):'').join(''):lineOf(known.map(([n,h])=>[x(h+.5),y(n)]),'var(--score-2)') }),
      sum?'Die meisten Schritte machst du zwischen '+top[1]+' und '+(top[1]+1)+' Uhr.':'Am höchsten gegen '+top[1]+' Uhr, am ruhigsten gegen '+low[1]+' Uhr.');
  }

  function sleepParts(c){ return [barPart(c,'Dauer'), bedtimePart(c), weekdayPart(c,8*3600), phasePart(c), happinessBySleep()]; }
  /* Stunden seit Mitternacht vor dem Aufwachtag. 23 Uhr am Vorabend ist -1. */
  const clockOf=(d,stamp)=>stamp?(Date.parse(stamp+':00Z')-Date.parse(d+'T00:00:00Z'))/36e5:null;
  const fmtClockTime=h=>{ const m=Math.round(((h+48)%24)*60)%1440; return Math.floor(m/60)+':'+String(m%60).padStart(2,'0'); };
  function bedtimePart(c){
    const of=key=>d=>clockOf(d,((health.days[d]||{}).sleep||{})[key]), nights=c.days.filter(d=>of('start')(d)!==null);
    if(!nights.length) return '';
    const s=timeAxis(c,valuesOf(c,of('start'))), e=timeAxis(c,valuesOf(c,of('end'))), starts=nights.map(of('start')), ends=nights.map(of('end')), free=d=>[0,6].includes(parseDate(d).getDay());
    const lo=Math.floor(Math.min(...s.buckets.map(b=>b.value).filter(v=>v!==null))), hi=Math.ceil(Math.max(...e.buckets.map(b=>b.value).filter(v=>v!==null))), spread=v=>v.length<3?'im Mittel':'± '+Math.round(deviation(v)*60)+' Min.';
    if(!Number.isFinite(lo)||!Number.isFinite(hi)||hi<=lo||hi-lo>48||ends.some(v=>!Number.isFinite(v)))return '';
    const off=nights.filter(free).map(of('start')), work=nights.filter(d=>!free(d)).map(of('start')), late=off.length>=2&&work.length>=3?Math.round((meanOf(off)-meanOf(work))*60):null;
    // Früh liegt oben: Die Achse läuft vom Einschlafen nach unten zum Aufwachen.
    return chartPanel('Schlafenszeit',healthStatRow([['Eingeschlafen',fmtClockTime(meanOf(starts)),spread(starts)],['Aufgewacht',fmtClockTime(meanOf(ends)),spread(ends)],...(late===null?[]:[['Vor freien Tagen',(late<0?'−':'+')+Math.abs(late)+' Min.',late<0?'früher':'später']])])+
      plot('bedtime',{ ...s.opts, lo:-hi, hi:-lo, height:130, right:46, marks:Array.from({length:hi-lo+1},(_,i)=>lo+i).filter(h=>(h+48)%2===1).map(h=>-h), mark:v=>((-v+24)%24)+' Uhr', unit:c.unit==='day'?'vom Einschlafen bis zum Aufwachen':'im Schnitt je Woche', aria:'Schlafenszeit',
        tip:i=>{ const a=s.find(i), b=e.find(i); return '<b>'+s.name(a.from)+'</b> '+(a.value===null?'kein Wert':fmtClockTime(a.value)+' bis '+fmtClockTime(b.value)+' Uhr'); },
        draw:g=>s.buckets.map((b,i)=>{ if(b.value===null) return ''; const [x,w]=slotBar(b,g), y=g.y(-b.value); return '<rect x="'+x.toFixed(1)+'" width="'+w.toFixed(1)+'" y="'+y.toFixed(1)+'" height="'+(g.y(-e.buckets[i].value)-y).toFixed(1)+'" rx="'+Math.min(4,w/2).toFixed(1)+'" fill="var(--score-2)"/>'; }).join('') }));
  }
  function phasePart(c){
    const share=days=>{ const t=['light','deep','rem'].map(p=>days.reduce((s,d)=>s+(health.days[d].sleep[p]||0),0)), sum=t[0]+t[1]+t[2]; return sum?t.map(v=>v/sum*100):null; };
    const known=c.days.filter(d=>{ const s=health.days[d].sleep; return s.deep||s.rem; });
    if(!known.length) return '';
    const last=known[known.length-1], rows=[[c.range[1]>=fmtDate(new Date())&&last===fmtDate(new Date())?'Letzte Nacht':'Nacht auf '+shortLabel(last),share([last])],...(known.length>1?[['Schnitt aus '+known.length+' Nächten',share(known)]]:[])], W=chartWidth();
    const body=rows.map(([name,v],j)=>{ let x=0; const top=j*56+14; return '<text class="strong" x="0" y="'+top+'">'+name+'</text>'+v.map((p,i)=>{ const w=p/100*W, r='<rect x="'+x.toFixed(1)+'" width="'+Math.max(0,w-2).toFixed(1)+'" y="'+(top+8)+'" height="22" rx="4" fill="var(--score-'+(i+1)+')"/>'+(w>38?'<text class="inbar" x="'+(x+8).toFixed(1)+'" y="'+(top+23)+'" style="fill:'+(i===2?'var(--on-accent)':'var(--ink)')+'">'+Math.round(p)+' %</text>':''); x+=w; return r; }).join(''); }).join('');
    return chartPanel('Schlafphasen','<div class="rbkey">'+legend([['var(--score-1)','leicht','box'],['var(--score-2)','tief','box'],['var(--score-3)','REM','box']])+'</div><svg role="img" aria-label="'+rows.map(([n,v])=>n+': leicht '+Math.round(v[0])+' %, tief '+Math.round(v[1])+' %, REM '+Math.round(v[2])+' %').join('. ')+'" height="'+(rows.length*56-8)+'" viewBox="0 0 '+W+' '+(rows.length*56-8)+'" style="cursor:default">'+body+'</svg>','Phasen sind geschätzt. Aussagekräftiger als eine einzelne Nacht ist der Schnitt.');
  }
  function happinessBySleep(){
    const nights=happyDays().map(([d,v])=>[BODY.sleep.of(d),v]).filter(x=>x[0]).map(([s,v])=>[s/3600,v]);
    return happinessPanel('Happiness nach Schlaf','Stunden Schlaf in der Nacht davor, alle Tage, Zahlen ab '+MIN_DAYS_PER_BAR+' Tagen',[['unter 6',0,6],['6 bis 7',6,7],['7 bis 8',7,8],['ab 8',8,99]].map(([l,a,b])=>[l,nights.filter(x=>x[0]>=a&&x[0]<b).map(x=>x[1])]));
  }

  function linePart(c, title){
    const a=timeAxis(c,valuesOf(c,c.b.of)), pts=a.buckets.filter(b=>b.value!==null), r=rangeFor([...pts.map(b=>b.value),...(c.band||[])]), odd=c.band&&pts.some(b=>b.value>c.band[1]);
    return chartPanel(title,plot(c.k+'main',{ ...a.opts, ...r, band:c.band, unit:'bpm '+perUnit(c), aria:c.b.name+' '+perUnit(c), legend:legend([...bandKey(c),...(odd?[['var(--score-neg-2)','höher als üblich','dot']]:[])])||null,
      tip:i=>{ const b=a.find(i); return '<b>'+a.name(b.from)+'</b> '+(b.value===null?'kein Wert':fmtPlain(b.value)+' bpm'); },
      draw:({x,y})=>{ const p=pts.map(b=>[x((b.from+b.to+1)/2),y(b.value),b.value]); return (p.length>1?lineOf(p,'var(--score-2)'):'')+p.filter(q=>p.length<8||(c.band&&q[2]>c.band[1])).map(q=>dotOf(q,c.band&&q[2]>c.band[1]?'var(--score-neg-2)':'var(--score-3)')).join(''); } }));
  }
  function nightParts(c){
    const odd=c.band?c.days.filter(d=>c.b.of(d)>c.band[1]).reverse().slice(0,5):[], mid=c.band?(c.band[0]+c.band[1])/2:0;
    const months=sportSpans('month'), m=months.map(s=>{ const v=c.full.filter(d=>d>=s.from&&d<=s.to).map(c.b.of); return v.length>=5?meanOf(v):null; }), known=m.map((v,i)=>[i,v]).filter(x=>x[1]!==null);
    return [linePart(c,'Verlauf'),
      odd.length?listPanel('Auffällige Nächte',odd.map(d=>['ph-moon',healthDay(d),fmtPlain(c.b.of(d)-mid)+' über deinem Schnitt',fmtInt(c.b.of(d))+' bpm'])):'',
      known.length<3?'':chartPanel('Letzte 12 Monate',plot('nightyear',{ ...rangeFor(known.map(x=>x[1])), slots:12, height:80, ticks:spanTicks(months), unit:'Schnitt pro Monat', aria:'Nachtpuls pro Monat', tip:i=>'<b>'+months[i].name+'</b> '+(m[i]===null?'zu wenig Werte':fmtPlain(m[i])+' bpm'),
        draw:({x,y})=>{ const p=known.map(([i,v])=>[x(i+.5),y(v)]); return lineOf(p,'var(--score-2)')+dotOf(p[p.length-1],'var(--score-3)'); } }),'Ein sinkender Nachtpuls passt oft zu besserer Ausdauer.')];
  }
  function pulseParts(c){
    const day=d=>(health.days[d]||{}).day||{}, spans=c.unit==='day'&&c.days.some(d=>day(d).high);
    if(!spans) return [linePart(c,'Verlauf'),hourPart(c,'pulseHours','Dein typischer Tag')];
    const a=timeAxis(c,valuesOf(c,c.b.of)), known=c.days.filter(d=>day(d).high), r=rangeFor(known.flatMap(d=>[day(d).low,day(d).high]));
    return [chartPanel('Spanne pro Tag',plot('pulsemain',{ ...a.opts, ...r, aria:'Puls pro Tag, niedrigster bis höchster Wert', right:30, legend:legend([['var(--score-1)','niedrigster bis höchster Wert','box'],['var(--score-3)','Schnitt','dot']]),
      tip:i=>{ const d=c.data.dates[i], v=day(d); return '<b>'+healthDay(d)+'</b> '+(!c.days.includes(d)?'kein Wert':(v.high?fmtInt(v.low)+' bis '+fmtInt(v.high)+', ':'')+'Schnitt '+fmtInt(v.pulse)+' bpm'); },
      draw:g=>a.buckets.map(b=>{ const v=day(c.data.dates[b.from]); if(b.value===null) return ''; const [x,w]=slotBar(b,g); return (v.high?'<rect x="'+x.toFixed(1)+'" width="'+w.toFixed(1)+'" y="'+g.y(v.high).toFixed(1)+'" height="'+Math.max(2,g.y(v.low)-g.y(v.high)).toFixed(1)+'" rx="'+Math.min(4,w/2).toFixed(1)+'" fill="var(--score-1)"/>':'')+'<circle cx="'+(x+w/2).toFixed(1)+'" cy="'+g.y(b.value).toFixed(1)+'" r="2.6" fill="var(--score-3)"/>'; }).join('') })),
      hourPart(c,'pulseHours','Dein typischer Tag')];
  }
  function stepParts(c){
    const best=c.days.reduce((a,d)=>c.b.of(d)>c.b.of(a)?d:a), many=c.days.filter(d=>c.b.of(d)>=10000).length, runs=new Set(health.activities.filter(a=>a.sport==='run').map(a=>a.day)), w=c.days.filter(d=>runs.has(d)).map(c.b.of), wo=c.days.filter(d=>!runs.has(d)).map(c.b.of);
    return [barPart(c,'Verlauf',{ right:30, mark:v=>v>=1000?fmtPlain(v/1000)+'k':v }), hourPart(c,'stepHours','Zu welcher Uhrzeit?',true), weekdayPart(c,10000),
      listPanel('In diesem Zeitraum',[['ph-trophy','Bester Tag',longDay(best),fmtInt(c.b.of(best))],['ph-flag','Tage ab 10.000 Schritten','von '+times(c.days.length,'Tag','Tagen'),String(many)],['ph-sigma','Zusammen','',fmtInt(c.days.reduce((s,d)=>s+c.b.of(d),0))],...(w.length>=3&&wo.length>=3?[['ph-person-simple-run','An Tagen mit Lauf','im Vergleich zu anderen Tagen',signed(meanOf(w)-meanOf(wo))]]:[])])];
  }

  /* Vergleicht einen Messwert nach Tagen mit und ohne etwas, wie „Habits und Happiness“ in Muster.
     Schlaf und Nachtpuls hängen vom Tag davor ab, Schritte und Tagespuls vom selben Tag. Es zählen alle Tage, nicht nur der Zeitraum. */
  function bodyEffects(k){
    const b=BODY[k], first=health.activities.length?health.activities[health.activities.length-1].day:null, trained=new Set(health.activities.filter(isTraining).map(a=>a.day));
    const days=bodyDays(k).map(d=>({ d, v:b.of(d), ref:b.night?fmtDate(addDays(parseDate(d),-1)):d }));
    const row=(key,name,list,test)=>{
      const w=list.filter(test).map(x=>x.v), wo=list.filter(x=>!test(x)).map(x=>x.v), enough=w.length>=MIN_DAYS_PER_HABIT&&wo.length>=MIN_DAYS_PER_HABIT;
      return { key, name, count:w.length, withoutCount:wo.length, withMean:meanOf(w), withoutMean:meanOf(wo), diff:enough?meanOf(w)-meanOf(wo):null };
    };
    const rows=[];
    if(first) rows.push(row('training','Training',days.filter(x=>x.ref>=first),x=>trained.has(x.ref)));
    if(k!=='sleep') rows.push(row('short','Schlaf unter 7 Std.',days.filter(x=>BODY.sleep.of(x.d)),x=>BODY.sleep.of(x.d)<7*3600));
    if(k!=='steps') rows.push(row('steps','Ab 10.000 Schritten',days.filter(x=>BODY.steps.of(x.ref)!=null),x=>BODY.steps.of(x.ref)>=10000));
    const logged=days.filter(x=>hasEntries(x.ref));
    state.habits.forEach(h=>h.options.forEach(o=>rows.push(row(JSON.stringify([h.id,o.id]),h.options.length===1?h.name:o.label.toLowerCase().includes(h.name.toLowerCase())?o.label:h.name+': '+o.label,logged,x=>state.entries[x.ref][h.id]===o.id))));
    return rows;
  }
  function effectsPanel(k){
    const b=BODY[k], all=bodyEffects(k), rows=all.filter(r=>r.diff!==null).sort((x,y)=>y.diff-x.diff), thin=all.length-rows.length, title='Zusammenhänge';
    const rule='mindestens '+MIN_DAYS_PER_HABIT+' Tage mit und '+MIN_DAYS_PER_HABIT+' ohne';
    if(!rows.length) return '<section class="panel mspanel"><h2>'+title+'</h2><p>Hier erscheinen deine Habits, Training und mehr, sobald es '+rule+' gibt.</p></section>';
    const means=hv.effects==='means', max=Math.max(b.scale,...rows.map(r=>Math.abs(r.diff))), mean=b.mean||b.fmt, vals=rows.flatMap(r=>[r.withMean,r.withoutMean]), lo=Math.min(...vals), span=Math.max(...vals)-lo||1, at=v=>(v-lo)/span*100;
    const word=(n,dative)=>n+(n===1?' Tag':dative?' Tagen':' Tage');
    return '<section class="panel mspanel healtheffects"><div class="mshead"><h2>'+title+'</h2><div class="segmented" role="group" aria-label="Darstellung">'+[['diff','Unterschied'],['means','Schnitt']].map(([v,t])=>'<button type="button" data-effects="'+v+'" aria-pressed="'+(hv.effects===v)+'">'+t+'</button>').join('')+'</div></div><p>'+(means?'<span class="msdot with"></span>mit &nbsp; <span class="msdot without"></span>ohne &nbsp; ':'')+b.name+(b.night?' in der Nacht nach Tagen':' an Tagen')+' mit dem jeweiligen Punkt, verglichen mit Tagen ohne. Es zählen alle bisherigen Tage.</p>'+
      rows.map(r=>{
        const good=r.diff*b.more>=0, none=/^±?0([ ,]|$)/.test(b.diff(r.diff)), open=hv.open===r.key, x=at(r.withMean), z=at(r.withoutMean);
        return '<button type="button" class="msrow" data-effect="'+escapeHtml(r.key)+'" aria-expanded="'+open+'"><span class="name">'+escapeHtml(r.name)+'<small>'+word(r.count)+'</small></span>'+
          (means?'<span class="dots"><i style="left:0;right:0"></i><i style="left:'+Math.min(x,z).toFixed(1)+'%;width:'+Math.abs(x-z).toFixed(1)+'%;background:'+(good?'var(--score-1)':'var(--score-neg-1)')+'"></i><i class="msdot without" style="left:'+z.toFixed(1)+'%"></i><i class="msdot with" style="left:'+x.toFixed(1)+'%"></i></span><span class="diff">'+mean(r.withMean)+'</span>':
          '<span class="diffbar"><i style="'+(r.diff<0?'right':'left')+':50%;width:'+Math.max(1,Math.abs(r.diff)/max*50).toFixed(1)+'%;background:'+(good?'var(--score-2)':'var(--score-neg-2)')+'"></i></span><span class="diff '+(none?'':good?'pos':'neg')+'">'+b.diff(r.diff)+'</span>')+
          (open?'<small class="detail">Mit '+mean(r.withMean)+' an '+word(r.count,1)+', ohne '+mean(r.withoutMean)+' an '+word(r.withoutCount,1)+'</small>':'')+'</button>';
      }).join('')+'<p>'+(thin?'Für '+times(thin,'weiteren Vergleich','weitere Vergleiche')+' fehlen noch Tage, nötig sind '+rule+'. ':'')+'Das zeigt, was zusammen auftritt, nicht was die Ursache ist. Bei vielen Vergleichen ist manches Zufall.</p></section>';
  }

  document.getElementById('screen-gesundheit').addEventListener('click', e=>{
    const svg=e.target.closest('svg[data-chart]');
    if(svg){
      const r=svg.getBoundingClientRect(), {chart,slots,last,share}=svg.dataset, i=Math.max(0,Math.min(Number(last),Math.floor((e.clientX-r.left)/(r.width*share)*slots)));
      hv.selected=hv.selected&&hv.selected.id===chart&&hv.selected.i===i?null:{id:chart,i};
      renderHealth();
      return;
    }
    const btn=e.target.closest('button');
    if(!btn) return;
    const {view,sport,detail,source,period,step,all,effects,effect}=btn.dataset, back=btn.id==='healthBack';
    if(source){ openSourceSheet(source); return; }
    if(effects) hv.effects=effects;
    else if(effect) hv.open=hv.open===effect?null:effect;
    else if(all) hv.all=true;
    else {
      if(view) hv.view=view;
      else if(sport) hv.sport=sport;
      else if(detail){ hv.detail=detail; hv.listTop=window.scrollY; hv.anchor=new Date(); }
      else if(back) hv.detail=null;
      else if(period){ hv.period=period; hv.anchor=new Date(); }
      else if(step) hv.anchor=stepAnchor(hv.period,hv.anchor,Number(step));
      else return;
      hv.selected=null; hv.all=false; hv.open=null;
    }
    renderHealth();
    if(detail) window.scrollTo(0,0); else if(back) window.scrollTo(0,hv.listTop||0);
  });

  /* ---------- export ---------- */
  function downloadFile(filename, content, mime){
    const blob=new Blob([content],{type:mime});
    const url=URL.createObjectURL(blob);
    const a=document.createElement('a');
    a.href=url; a.download=filename;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }
  function exportCSV(){
    const rows=[['Datum','Habit','Kategorie','Option','Punkte','Happiness','Titel']];
    const dates=[...new Set([...Object.keys(state.entries).filter(hasEntries),...Object.keys(state.happiness||{})])].sort();
    dates.forEach(d=>{
      const happy=happinessScore(d), before=rows.length;
      Object.entries(state.entries[d]||{}).forEach(([habitId,optId])=>{
        const h=habitById(habitId), opt=h&&h.options.find(o=>o.id===optId);
        if(opt) rows.push([d,h.name,habitCategory(h),opt.label,pointsOn(opt,d),happy===null?'':happy,(linkedWork(d,habitId)||{}).title||'']);
      });
      if(rows.length===before && happy!==null) rows.push([d,'','','','',happy,'']);
    });
    const csv=rows.map(r=>r.map(v=>'"'+String(v).replace(/"/g,'""')+'"').join(',')).join('\n');
    downloadFile('habit-tracker_'+fmtDate(new Date())+'.csv', '\ufeff'+csv, 'text/csv;charset=utf-8');
    showToast('Tabelle exportiert.');
  }
  function exportMediaCSV(){
    const status={ want:'Gemerkt', running:'Angefangen', done:'Beendet' };
    const rows=[['Art','Titel','Von','Jahr','Status','Angefangen','Beendet','Bewertung','Genre','Seiten','Minuten','Durchschnitt anderer'],
      ...state.media.map(m=>[MEDIA_TYPES[m.type][0],m.title,m.by||'',m.year||'',status[m.status],m.start||'',m.end||'',m.rating||'',((m.info||{}).genres||[]).join(' / '),(m.info||{}).pages||'',(m.info||{}).minutes||'',(m.info||{}).average||''])];
    const csv=rows.map(r=>r.map(v=>'"'+String(v).replace(/"/g,'""')+'"').join(',')).join('\n');
    downloadFile('habit-tracker_medien_'+fmtDate(new Date())+'.csv', '\ufeff'+csv, 'text/csv;charset=utf-8');
    showToast('Tabelle exportiert.');
  }
  function exportJSON(){
    downloadFile('habit-tracker_backup_'+fmtDate(new Date())+'.json', JSON.stringify({...state, health:{activities:health.activities, days:health.days}},null,2), 'application/json');
    showToast('Backup gespeichert.');
  }

  /* ---------- Swipe-Navigation zwischen Tagen ---------- */
  (function(){
    let touchStartX=0, touchStartY=0;
    const screenEl = document.getElementById('screen-heute');
    screenEl.addEventListener('touchstart', function(e){
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
    }, {passive:true});
    screenEl.addEventListener('touchend', function(e){
      const dx = e.changedTouches[0].clientX - touchStartX;
      const dy = e.changedTouches[0].clientY - touchStartY;
      if(Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5){
        if(dx < 0) nextDay(); else prevDay();
      }
    }, {passive:true});
  })();


  /* Fixed action dispatch: data values never become executable source. */
  const clickActions=Object.freeze({
    "static-1": el=>handleSignIn(),
    "static-2": el=>showForgotForm(),
    "static-3": el=>handleForgotPassword(),
    "static-4": el=>showLoginForm(),
    "static-5": el=>handleUpdatePassword(),
    "static-6": el=>showApp(),
    "static-7": el=>handleLogout(),
    "static-9": el=>goToday(),
    "static-10": el=>openAccountOverlay(),
    "static-11": el=>openHabitManager(),
    "static-12": el=>openMediaSheet(null,fmtDate(currentDate)),
    "static-13": el=>setTab('medien'),
    "static-14": el=>setTab('heute'),
    "static-15": el=>setTab('rueckblick'),
    "static-16": el=>setTab('muster'),
    "static-17": el=>setTab('gesundheit'),
    "static-18": el=>closeAccountOverlay(),
    "static-19": el=>openChangePasswordOverlay(),
    "static-20": el=>exportCSV(),
    "static-21": el=>exportMediaCSV(),
    "static-22": el=>exportJSON(),
    "static-23": el=>armConfirm(el,'Wirklich alles l\u00f6schen? Nochmal tippen.',resetAllData),
    "static-24": el=>closeChangePasswordOverlay(),
    "static-25": el=>handleChangePassword(),
    "static-26": el=>closeOverlay(),
    "static-27": el=>openHabitForm(null),
    "static-28": el=>closeHabitForm(),
    "static-29": el=>addOptionRow('',1,null),
    "static-30": el=>armConfirm(el,'Wirklich löschen?',deleteHabit),
    "static-31": el=>saveHabit(),
    "static-32": el=>closeMediaSheet(),
    "static-33": el=>closePointsChange(),
    "static-34": el=>applyPointsChange(false),
    "static-35": el=>applyPointsChange(true),
    "habit-edit": el=>openHabitForm(el.dataset.habitId),
    "habit-up": el=>moveHabit(el.dataset.habitId,-1),
    "habit-down": el=>moveHabit(el.dataset.habitId,1),
    "option-remove": el=>el.parentElement.remove(),
    "media-edit": el=>openMediaSheet(el.dataset.mediaId,el.dataset.mediaDate),
    "media-finish": el=>openMediaSheet(el.dataset.mediaId,el.dataset.mediaDate,true),
    "media-add": el=>openMediaSheet(null,el.dataset.mediaDate),
    "media-unlink": el=>finishLink(null),
    "media-close": el=>closeMediaSheet(),
    "media-delete": el=>armConfirm(el,'Wirklich löschen?',deleteMedia),
    "media-save": el=>saveMedia(),
    "garmin-connect": el=>connectGarmin(),
    "apple-copy": el=>copyAppleUrl(),
    "source-close": el=>closeSourceSheet(),
    "garmin-sync": el=>syncGarmin(true),
    "source-form": el=>renderSourceSheet(true),
    "source-disconnect": el=>armConfirm(el,'Wirklich trennen? Nochmal tippen.',disconnectSource)
  });
  document.addEventListener('click',e=>{
    const el=e.target.closest('[data-action]');
    if(!el || el.disabled || !Object.hasOwn(clickActions,el.dataset.action)) return;
    clickActions[el.dataset.action](el);
  });
  const changeActions=Object.freeze({
    "static-8": el=>jumpToDate(el.value),
    "garmin-habit": el=>setGarminHabit(el.value)
  });
  document.addEventListener('change',e=>{
    const el=e.target.closest('[data-action]');
    if(!el || el.disabled || !Object.hasOwn(changeActions,el.dataset.action)) return;
    changeActions[el.dataset.action](el);
  });

  /* ---------- init ---------- */
  initAuth();
