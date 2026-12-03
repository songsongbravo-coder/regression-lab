// Deferred application shell and case workbench. app.js applies appearance before first paint.
const $=s=>document.querySelector(s);const $$=s=>[...document.querySelectorAll(s)];
let state={projects:[],jobs:[]},selected=null,activeJob=null,preview=[];
const moduleSelections=new Map();const stoppingJobs=new Set();
let uploadBusy=false,pendingFile=null,projectSaving=false;const uploadMessages=new Map();
let view='overview',ov=null,ovKey='',modsExpanded=false,freeChat=false;
const labels={queued:'排队中',running:'运行中',passed:'通过',failed:'失败',interrupted:'已中断',cancelled:'已取消',stopping:'正在停止',stopped:'已停止'};
const badgeClass={queued:'queue',running:'run',passed:'pass',failed:'fail',interrupted:'stop',cancelled:'queue',stopping:'stop',stopped:'stop'};
const triggerLabels={manual:'手动',schedule:'定时',explore:'手动','after-cases':'用例后探索'};
// The page CSP forbids inline style attributes: sizes travel as data-w / data-h / data-c and are applied here.
function paint(root=document){for(const el of root.querySelectorAll('[data-w],[data-h],[data-c]')){if(el.dataset.w!==undefined)el.style.width=el.dataset.w;if(el.dataset.h!==undefined)el.style.height=el.dataset.h;if(el.dataset.c!==undefined)el.style.background=el.dataset.c;}}
const bar=(w,c)=>'<i data-w="'+w+'" data-c="'+c+'"></i>';
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pad=n=>String(n).padStart(2,'0');
const fmtTime=t=>{if(!t)return '';const d=new Date(t);return pad(d.getMonth()+1)+'-'+pad(d.getDate())+' '+pad(d.getHours())+':'+pad(d.getMinutes());};
const fmtDur=ms=>{if(!(ms>=0))return '';const s=Math.round(ms/1000);if(s<60)return s+' 秒';const m=Math.floor(s/60);if(m<60)return m+' 分 '+pad(s%60)+' 秒';return Math.floor(m/60)+' 小时 '+pad(m%60)+' 分';};
const ago=t=>{const s=(Date.now()-Date.parse(t))/1000;if(s<60)return '刚刚';if(s<3600)return Math.floor(s/60)+' 分钟前';if(s<86400)return Math.floor(s/3600)+' 小时前';return Math.floor(s/86400)+' 天前';};
const icon={globe:'<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="8" cy="8" r="6.3"/><path d="M1.8 8h12.4M8 1.7c1.8 1.9 2.6 3.9 2.6 6.3S9.8 12.4 8 14.3C6.2 12.4 5.4 10.4 5.4 8S6.2 3.6 8 1.7z"/></svg>',lock:'<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="3" y="7" width="10" height="7" rx="1.6"/><path d="M5.3 7V5.2a2.7 2.7 0 015.4 0V7"/></svg>',clock:'<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="8" cy="8" r="6.3"/><path d="M8 4.5V8l2.4 1.6"/></svg>',file:'<svg class="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M4 1.8h5.2L12.5 5v9.2H4z"/><path d="M9 1.8V5.3h3.4"/></svg>',spark:'<svg class="ico brand-ico" viewBox="0 0 16 16" fill="currentColor"><path d="M8 1.5l1.5 4.2 4.3 1.5-4.3 1.6L8 13.2 6.5 8.8 2.2 7.2l4.3-1.5z"/></svg>'};
let toastTimer;function toast(text){$('#toast').textContent=text;$('#toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('#toast').hidden=true,6000);}
function emptyState(text,label,action,symbol='file'){return '<div class="ui-empty"><span class="ui-state-icon" aria-hidden="true">'+icon[symbol]+'</span><p>'+esc(text)+'</p>'+(action.startsWith('#')?'<a class="btn primary" href="'+esc(action)+'">'+esc(label)+'</a>':'<button type="button" class="btn primary" '+action+'>'+esc(label)+'</button>')+'</div>';}
function loadingState(){return '<div class="ui-loading" role="status">加载中…</div>';}
function errorState(text,retry){return '<div class="ui-error" role="alert"><span>暂时无法读取：'+esc(text)+'</span><button type="button" class="btn sm" '+retry+'>重试</button></div>';}
async function api(url,options={}){const r=await fetch(url,{...options,headers:{...(options.body&&!(options.body instanceof File)?{'Content-Type':'application/json'}:{}),...options.headers}});const b=await r.json();if(!r.ok){if(r.status===401&&!$('#auth').open)$('#auth').showModal();throw Error(b.error||'请求失败');}return b;}
const project=()=>state.projects.find(p=>p.id===selected);
const projectJobs=()=>state.jobs.filter(j=>j.projectId===selected);
// Execution records: an exploration that followed a run is part of that run's record, not a row of its own.
const recordJobs=()=>projectJobs().filter(j=>!(j.kind==='explore'&&(j.parentJobId||j.trigger==='map')));
const exploring=j=>!!j.explore&&['queued','running','stopping'].includes(j.explore.status);
const isActive=j=>['queued','running','stopping'].includes(j.status);

// ---------- routing: #/p/<id>/<view>, #/new ----------
const views=['overview','cases','explore','chat','runs'];
const projectMenus=['library','regression','records'];
function menuProject(key){
 const projects=state.projects.filter(p=>!p.demo),query=new URLSearchParams(location.hash.split('?')[1]||'');
 let saved;try{saved=localStorage.getItem('rl-project-'+key);}catch{}
 const id=query.has('project')?query.get('project'):saved??projects[0]?.id??'';
 return id===''&&key!=='projects'?'':projects.some(p=>p.id===id)?id:projects[0]?.id||'';
}
function rememberMenuProject(key,id){try{localStorage.setItem('rl-project-'+key,id);}catch{}}
function renderProjectNavigation(){
 const r=route(),key=r.workspace,details=r.id&&!['chat','conversations'].includes(r.view),active=projectMenus.includes(key)||key==='projects'||details;
 $('#new-project').hidden=r.view==='chat';
 $('#ch-new').hidden=active;$('#ch-sessions').hidden=active;
 $('#ch-sessions').previousElementSibling.hidden=active;
 if(!active)return false;
 $('#projects').hidden=false;
 const projects=state.projects.filter(p=>!p.demo),id=details?r.id:menuProject(key);if(key!=='system')rememberMenuProject(key==='projects'||details?'projects':key,id);
 $('#project-count').textContent=projects.length;
 const entries=key==='projects'||key==='system'||details?projects:[{id:'',name:'全部项目',caseCount:projects.reduce((n,p)=>n+(p.caseCount||0),0)},...projects];
 $('#projects').innerHTML=entries.map(p=>'<a class="nav-item'+(id===p.id?' active':'')+'" href="#/'+(key==='projects'||key==='system'||details?'projects':key)+'?project='+encodeURIComponent(p.id)+'"'+(id===p.id?' aria-current="page"':'')+'>'+shellIcon('folder')+'<span class="nm" title="'+esc(p.name)+'">'+esc(p.name)+'</span><span class="folder-count">'+esc(p.caseCount??'—')+'</span></a>').join('');
 delete $('#projects').dataset.h;
 return true;
}
function route(){const h=location.hash.split('?')[0].replace(/^#\/?/,'').split('/');if(h[0]==='projects'&&!h[1])return {id:menuProject('projects')||null,view:menuProject('projects')?'overview':'platform',workspace:menuProject('projects')?'projects':'system'};if(['system','regression','library','records'].includes(h[0]))return {id:null,view:'platform',workspace:h[0]};if(h[0]==='chat')return {id:null,view:'chat',free:true};if(['p','projects'].includes(h[0])&&h[1]){if((h[2]==='report'||h[2]==='run')&&h[3])return {id:decodeURIComponent(h[1]),view:h[2],job:decodeURIComponent(h[3])};return {id:decodeURIComponent(h[1]),view:views.includes(h[2])?h[2]:'overview'};}return {id:null,view:'platform',workspace:'system'};}
let reportJob=null;
function go(id,v){const target=id?'#/p/'+encodeURIComponent(id)+'/'+(v||'overview'):'#/new';if(location.hash!==target)location.hash=target;else applyRoute();}
async function applyRoute(){
 const openReader=document.getElementById('case-reader');if(openReader?.open)openReader.close();
 if(!location.hash||location.hash==='#/'){location.replace('#/chat');return;}
 const hash=location.hash;
 const legacyGlobalSettings=hash.split('?')[0]==='#/settings';
 if(legacyGlobalSettings)history.replaceState(null,'','#/chat');
 const r=route();
 const legacySettings=/^#\/(?:p|projects)\/[^/]+\/settings$/.test(hash);
 const legacyNew=hash==='#/new';
 if(legacySettings&&r.id)history.replaceState(null,'','#/p/'+encodeURIComponent(r.id)+'/overview');
 if(legacyNew)history.replaceState(null,'','#/system');
 if(r.workspace==='projects'){const query=new URLSearchParams(hash.split('?')[1]||'');query.set('project',r.id||'');history.replaceState(null,'','#/projects?'+query);}
 setMobileNavigation(false);
 if(r.id&&!state.projects.some(p=>p.id===r.id)){if(state.projects.length)return go(state.projects[0].id);return go(null);}
 const changed=r.id!==selected;
 view=r.view;reportJob=r.job||null;freeChat=!!r.free;
 if(changed)await choose(r.id,false);else{render();showView();}
 if(legacySettings&&project()&&!project().demo)openProjectDialog(project());
 if(legacyNew)openProjectDialog();
 if(legacyGlobalSettings)openGlobalSettings();
}
window.addEventListener('hashchange',()=>applyRoute().catch(e=>toast(e.message)));
function showView(){
 document.body.classList.toggle('polish-shell',view==='platform'||view!=='chat'&&!freeChat);
 const p=project();const v=view==='platform'?view:freeChat?'chat':p?view:'platform';
 $$('.view').forEach(el=>el.hidden=el.dataset.view!==v);
 if(v==='overview')loadOverview();
 if(v==='cases'&&typeof loadWorkbench==='function')loadWorkbench().catch(e=>toast(e.message));
 if(v==='explore'&&typeof loadExplore==='function')loadExplore().catch(e=>toast(e.message));
 if(v==='report'&&typeof loadReport==='function')loadReport(reportJob).catch(e=>toast(e.message));
 if(v==='run'&&typeof loadRunLive==='function')loadRunLive(reportJob);
 if(v==='chat'&&typeof loadChat==='function')loadChat().catch(e=>toast(e.message));
 if(v==='platform'&&typeof loadPlatformWorkspace==='function')loadPlatformWorkspace();
}

// ---------- shell ----------
const shellPaths={chat:'<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/>',library:'<rect x="5" y="3.5" width="14" height="17" rx="2.5"/><path d="M9 8.5h6M9 12h6M9 15.5h3.5"/>',regression:'<path d="M20 11A8 8 0 0 0 6 6L4 8m0-4v4h4M4 13a8 8 0 0 0 14 5l2-2m0 4v-4h-4"/>',records:'<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',folder:'<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',settings:'<circle cx="12" cy="12" r="3"/><path d="m9 3-1 3-3 1-2 3 2 2-1 3 3 2 2-1 3 2 3-2 2 1 3-3-1-3 2-2-2-3-3-1-1-3z"/>'};
const shellIcon=name=>'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+shellPaths[name]+'</svg>';
shellPaths.projects=shellPaths.folder;
shellPaths.compose='<path d="M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5"/><path d="m17.5 3.5-8.9 8.9L7.5 16l3.6-1.1L20 6a1.77 1.77 0 0 0-2.5-2.5z"/>';
shellPaths.settings='<path d="m9.5 3-.6 2.2-2 .9-2-.6-2.4 4.2 1.6 1.6v2.4l-1.6 1.6 2.4 4.2 2-.6 2 .9.6 2.2h5l.6-2.2 2-.9 2 .6 2.4-4.2-1.6-1.6v-2.4l1.6-1.6-2.4-4.2-2 .6-2-.9-.6-2.2z"/><circle cx="12" cy="12" r="3"/>';
$('#platform-nav').innerHTML=[['chat','对话'],['projects','项目'],['library','用例库'],['regression','回归'],['records','测试记录']].map(([key,label])=>'<a class="rail-item" href="#/'+key+'"><span class="rail-icon">'+shellIcon(key)+'</span><span>'+label+'</span></a>').join('');
$('[data-icon=settings]').innerHTML=shellIcon('settings');
$('#ch-new').innerHTML=shellIcon('compose')+'<span>新聊天</span>';
function projectDot(p){const jobs=state.jobs.filter(j=>j.projectId===p.id);if(jobs.some(j=>j.status==='running'||j.status==='stopping'))return 'run';const last=jobs.find(j=>!isActive(j)&&j.status!=='cancelled');if(!last)return 'idle';return last.status==='failed'?'fail':'';}
function renderShell(){
 const p=project();
 document.body.classList.add('unified-shell');
 document.body.classList.toggle('chat-shell',view==='chat');
 if(typeof chLoadHistory==='function'){chRenderList();if(!projectMenus.includes(route().workspace))chLoadHistory();}
 const running=state.jobs.filter(j=>j.status==='running'||j.status==='stopping').length,queued=state.jobs.filter(j=>j.status==='queued').length;
 $('#queue-pill').hidden=!running&&!queued;$('#queue-pill').innerHTML='<span class="dot '+(running?'run':'idle')+'"></span>执行队列 <b>'+running+' 运行中</b>'+(queued?' · '+queued+' 排队':'');
 const viewNames={overview:'',cases:' / 测试用例',explore:' / AI 自动探索',chat:' / AI 助手',runs:' / 运行记录',settings:' / 项目设置',report:' / 运行记录 / '+(typeof reportTitle==='function'?reportTitle():'报告')};
 $('#crumb').textContent=freeChat?'AI 助手':p?p.name+(viewNames[view]||''):'项目';
 renderHead();renderTabs();
 $$('#platform-nav a[href]').forEach(a=>{
  const target=a.hash.split('?')[0],key=target.slice(2);
  if(projectMenus.includes(key)){
   const href=target+(p&&!p.demo?'?project='+encodeURIComponent(p.id):'');
   if(a.getAttribute('href')!==href)a.setAttribute('href',href);
  }
  const active=target==='#/chat'?['chat','conversations'].includes(view):target==='#/projects'?!!p&&!['chat','conversations'].includes(view)||route().workspace==='projects':target===location.hash.split('?')[0];
  a.classList.toggle('active',active);
  if(active)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');
 });
}
function captchaLabel(l){if(!l?.enabled)return '';const m=l.captchaMode;if(m==='fixed')return '固定验证码';if(m==='none')return '无验证码';if(m==='model')return '模型识别验证码';return '本地识别验证码';}
function renderHead(){
 const p=project();const h=$('#heading'),sub=$('#subheading'),acts=$('#head-actions');
 if(view==='platform'){const key=route().workspace,names={system:'项目',regression:'回归',library:'用例库',records:'测试记录'};$('.page-head').hidden=false;h.textContent=names[key];sub.textContent=projectMenus.includes(key)?state.projects.find(p=>p.id===menuProject(key))?.name||'全部项目':'全部被测系统';acts.innerHTML='';$('#crumb').textContent=h.textContent;return;}
 if(freeChat){$('.page-head').hidden=false;h.innerHTML='AI 助手';sub.innerHTML='<span>'+icon.spark+'选一个已保存的项目，或者直接在对话里告诉 AI 要测试的地址</span>';acts.innerHTML='';return;}
 $('.page-head').hidden=(view==='report'||view==='run')&&!!p;
 if(!p){h.textContent='项目';sub.textContent='';acts.innerHTML='';return;}
 h.innerHTML=esc(p.name)+(p.demo?' <span class="chip">示例项目</span>':'');
 const parts=['<span>'+icon.globe+'<span class="url">'+esc(p.baseURL)+'</span></span>'];
 if(view==='cases')parts.splice(0,1,'<span>'+icon.file+(p.filename?esc(p.filename)+' · ':'')+p.caseCount+' 条 · '+p.modules.length+' 个模块</span>');
 else if(view==='explore'){const s=p.exploreSettings||{};parts.push('<span>'+icon.spark+'AI 自动探索：'+(s.writes===false?'只读':'允许新建'+(s.cleanup===false?'':'并清理'))+' · 最多 '+(s.maxPages||30)+' 页 · 每页 '+(s.maxScenariosPerPage??3)+' 个新场景</span>');}
 else{if(p.login?.enabled)parts.push('<span>'+icon.lock+'自动登录 · '+captchaLabel(p.login)+'</span>');if(p.scheduleEnabled)parts.push('<span>'+icon.clock+'定时：'+esc(p.cron)+'（'+esc(p.timezone)+'）'+(p.runMode==='explore'?' · AI 自动探索':'')+'</span>');}
 sub.innerHTML=parts.join('');
 const running=projectJobs().some(j=>j.status==='running'&&j.kind!=='explore');
 if(view==='explore')acts.innerHTML='<button class="btn ghost red" type="button" id="ex-reset">清空探索记录</button><button class="btn primary lg" type="button" data-head="explore">✦ 开始探索</button>';
 else if(view==='chat'){parts.push('<span>'+icon.spark+'用一句话描述要测什么，AI 操作浏览器并记录候选用例</span>');sub.innerHTML=parts.join('');acts.innerHTML='';return;}
 else acts.innerHTML=(p.demo?'':'<button class="btn" type="button" data-head="project-settings">项目设置</button><button class="btn" type="button" data-head="upload">'+(p.caseCount?'重新上传用例':'上传用例')+'</button>')+'<button class="btn primary lg" type="button" data-head="run"'+(running?' disabled':'')+'>开始执行</button>';
 if(typeof bindExploreReset==='function')bindExploreReset();
}
function renderTabs(){
 const p=project();const tabs=$('#tabs');tabs.hidden=['chat','conversations','platform'].includes(view)||!p||view==='report'||view==='run';if(tabs.hidden)return;
 const jobs=recordJobs();const scen=typeof ex!=='undefined'&&ex.projectId===p.id&&ex.data?ex.data.scenarios.filter(s=>s.status==='active').length:'';
 tabs.innerHTML=[['overview','概览',''],['cases','测试用例',p.caseCount||''],['runs','执行记录',jobs.length||'']].map(([v,l,n])=>'<a href="#/p/'+encodeURIComponent(p.id)+'/'+v+'" class="'+(view===v?'active':'')+'">'+l+(n!==''?' <span class="n">'+n+'</span>':'')+'</a>').join('');
}
$('#head-actions').addEventListener('click',e=>{
 const b=e.target.closest('[data-head]');if(!b)return;const a=b.dataset.head;
 if(a==='upload')pickFile();
 else if(a==='run')openRunDialog('cases');
 else if(a==='explore')openRunDialog('explore');
 else if(a==='project-settings')openProjectDialog(project());
});
const mobileNavToggle=$('#nav-toggle');
function setMobileNavigation(open){
 document.body.classList.toggle('nav-open',open);
 mobileNavToggle.setAttribute('aria-expanded',String(open));
 mobileNavToggle.setAttribute('aria-label',open?'关闭导航':'打开导航');
}
const sidebarCollapseBtn=$('#sidebar-collapse');
function setSidebarCollapsed(collapsed){
 document.body.classList.toggle('sidebar-collapsed',collapsed);
 if(sidebarCollapseBtn){
  sidebarCollapseBtn.setAttribute('aria-expanded',String(!collapsed));
  sidebarCollapseBtn.setAttribute('aria-label',collapsed?'展开侧栏':'收起侧栏');
 }
}
sidebarCollapseBtn?.addEventListener('click',()=>setSidebarCollapsed(!document.body.classList.contains('sidebar-collapsed')));
document.addEventListener('keydown',e=>{
 if((e.metaKey||e.ctrlKey)&&!e.shiftKey&&!e.altKey&&e.key.toLowerCase()==='b'){
  if(matchMedia('(max-width:800px)').matches)return;
  e.preventDefault();
  setSidebarCollapsed(!document.body.classList.contains('sidebar-collapsed'));
 }
});
mobileNavToggle.onclick=()=>setMobileNavigation(!document.body.classList.contains('nav-open'));
$('#platform-nav').addEventListener('click',e=>{
 if(e.target.closest('a')&&document.body.classList.contains('nav-open'))setMobileNavigation(false);
});
document.addEventListener('click',e=>{if(document.body.classList.contains('nav-open')&&!e.target.closest('#sidebar,.rail,#nav-toggle'))setMobileNavigation(false);});
document.addEventListener('keydown',e=>{
 if(e.key!=='Escape'||e.defaultPrevented||!document.body.classList.contains('nav-open')||$('dialog[open]'))return;
 setMobileNavigation(false);
 mobileNavToggle.focus();
});
matchMedia('(max-width:800px)').addEventListener('change',e=>{if(!e.matches)setMobileNavigation(false);});

// ---------- render ----------
function render(){
 renderShell();
 const p=project();
 $('#case-count').textContent=p?(p.caseCount?p.caseCount+' 条用例 · '+p.modules.length+' 个模块':'还没有上传用例'):'等待上传';
 const note=uploadMessages.get(selected)||(p?.importError?'导入失败：'+p.importError:'')||(pendingFile&&!p?'已选择 '+pendingFile.name+'。请填写项目名称和系统地址，保存项目后自动导入。':p?.demo?'这是示例项目；上传自己的用例将进入新建项目，示例保持不变。':p?.importNote||(p?'选择 .xlsx 文件导入，单个文件不超过 16MB。':'可以先选择 .xlsx 文件，再填写项目名称和系统地址。单个文件不超过 16MB。'));
 $('#import-note').textContent=(p?.filename&&!uploadMessages.has(selected)&&!p.importError?p.filename+' · ':'')+note;
 $('#import-note').classList.toggle('error',uploadMessages.has(selected)?uploadMessages.get(selected).startsWith('导入失败'):!!p?.importError);
 $('#upload').disabled=uploadBusy||projectSaving;$('#select-file').disabled=$('#upload').disabled;$('#select-file').textContent=uploadBusy?'正在导入…':p?.demo?'上传我的用例':pendingFile&&!p?'重新选择':p?.caseCount?'重新上传':'选择文件';
 renderScope();renderRuns();renderLive();
 if(view==='overview'&&p)renderOverview();
 if(typeof renderRunVersions==='function'&&typeof wb!=='undefined')renderRunVersions();
}

// ---------- run card ----------
let runDialogMode='cases',runSubmitting=false,runScopeRequest=null,exploreWithoutCases=false;
let scanJob='',scanNote='';
let modulesKey='';
const canRunInModule=c=>c.script?.status!=='excluded'&&(c.source!=='ai'||c.status==='confirmed');
const activeExploreJob=()=>projectJobs().find(j=>j.kind==='explore'&&isActive(j))||null;
const hasExploreHistory=p=>!!(p&&!p.demo&&typeof ex!=='undefined'&&ex.projectId===p.id&&ex.data&&((ex.data.pages||[]).length||(ex.data.scenarios||[]).length));
function renderScope(){
 if(!$('#run-dialog').open)return;
 const p=project(),exploring=runDialogMode==='explore';
 const data=runScopeRequest?.data||(wb.projectId===selected?wb.data:null);
 const all=exploring?exploreMenus():data?data.modules.map(m=>m.name):p?.modules||[];
 const key=runDialogMode+':'+selected,chosen=moduleSelections.get(key)??all;
 const counts=new Map();
 if(!exploring){
  for(const c of data?.cases||[]){
   if(!canRunInModule(c))continue;
   counts.set(c.module,(counts.get(c.module)||0)+1);
  }
 }
 const versions=new Map((data?.modules||[]).map(m=>[m.name,m.versions?.find(v=>v.id===m.selected)?.number]));
 const loading=!!runScopeRequest?.loading;
 const next=JSON.stringify([key,all,[...counts],[...versions],!!data,loading]);
 if(modulesKey!==next){
  modulesKey=next;
  $('#modules').innerHTML=all.length?all.map(m=>'<label><input type="checkbox" name="module" value="'+esc(m)+'" '+(chosen.includes(m)?'checked':'')+'><span class="nm">'+esc(m)+'</span>'+(!exploring&&data?'<span class="muted" aria-hidden="true">'+(counts.get(m)||0)+' 条'+(versions.get(m)!=null?' · v'+esc(versions.get(m)):'')+'</span>':'')+'</label>').join('')
   :exploring?(p&&!p.demo?'<div class="scan-menus"><p class="hint">还没有功能地图，不知道系统里有哪些菜单。可以直接测整个系统，也可以先扫描菜单再选要测的模块。</p><button class="btn sm" type="button" id="scan-menus"'+(scanJob?' disabled':'')+'>'+(scanJob?'正在扫描菜单…':'扫描菜单（约 1 分钟，不调用模型）')+'</button><p class="hint" id="scan-menus-state">'+esc(scanNote)+'</p></div>':'<p class="hint">探索当前系统，发现的新场景会进入用例库待确认。</p>'):loading?'<p class="hint">正在读取模块…</p>':'<p class="hint">请先上传用例，或在 AI 助手中保存用例。</p>';
 }
 const search=$('#run-scope-search');
 search.hidden=exploring||all.length<=6;
 const query=search.hidden?'':search.value.trim().toLocaleLowerCase();
 const boxes=$$('#modules input[name=module]');
 for(const box of boxes)box.closest('label').hidden=!!query&&!box.value.toLocaleLowerCase().includes(query);
 const visible=boxes.filter(box=>!box.closest('label').hidden);
 $('#run-scope-empty').hidden=!query||visible.length>0;
 const checked=boxes.filter(box=>box.checked);
 const count=checked.length;
 const cases=data?checked.reduce((total,box)=>total+(counts.get(box.value)||0),0):!count?0:count===all.length?p?.caseCount:null;
 const selectAll=$('#select-all');
 selectAll.hidden=!visible.length;
 selectAll.textContent=(visible.every(box=>box.checked)?'取消全选':'全选')+(query?'筛选结果':'');
 selectAll.disabled=runSubmitting;
 const runningExplore=exploring?activeExploreJob():null;
 const exploringNow=!!runningExplore;
 const activeBox=$('#run-explore-active');
 activeBox.hidden=!runningExplore;
 if(runningExplore){
  const isMap=runningExplore.trigger==='map',queued=runningExplore.status==='queued',stopping=runningExplore.status==='stopping'||stoppingJobs.has(runningExplore.id);
  $('#run-explore-active-badge').textContent=stopping?'正在停止':queued?'排队中':isMap?'扫描中':'探索中';
  $('#run-explore-active-text').textContent=isMap?'正在扫描系统菜单，完成后可选择探索范围':queued?'当前项目已有探索任务排队中':'当前项目正在执行 AI 探索';
  $('#run-explore-live').hidden=isMap;
  const stopBtn=$('#run-explore-stop');
  stopBtn.disabled=stopping;
  stopBtn.textContent=stopping?'正在停止…':queued?'取消排队':isMap?'停止扫描':'停止探索';
 }
 const rescanBtn=$('#rescan-menus');
 rescanBtn.hidden=!exploring||!p||!!p.demo||!all.length;
 rescanBtn.disabled=!!scanJob||exploringNow||runSubmitting;
 rescanBtn.textContent=scanJob?'扫描中…':'重新扫描菜单';
 const scanNoteEl=$('#run-scan-note');
 scanNoteEl.hidden=!(exploring&&all.length>0&&scanNote);
 if(!scanNoteEl.hidden)scanNoteEl.textContent=scanNote;
 const canReset=exploring&&hasExploreHistory(p)&&!exploringNow;
 $('#run-explore-reset-option').hidden=!canReset;
 const resetChecked=canReset&&$('#run-explore-reset').checked;
 const summary=exploring?exploringNow?'已有探索任务在排队或执行':all.length?'已选 '+count+' 个菜单':'范围：整个系统'
  :loading?'正在计算执行范围…':count&&cases===0?'所选模块没有可执行用例':'已选 '+count+' 个模块'+(cases==null?'':' · '+cases+' 条用例');
 const selection=$('#run-selection');
 if(selection.textContent!==summary)selection.textContent=summary;
 $('#run').disabled=runSubmitting||loading||!p||(exploring?(p.demo||!!all.length&&!count||exploringNow):!count||cases===0);
 $('#run').firstElementChild.textContent=runSubmitting?'正在加入队列…':exploring?(resetChecked?'重新探索':'开始探索'):'开始执行';
}
function setRunDialogMode(mode,empty=false){
 runDialogMode=mode;
 exploreWithoutCases=empty;
 const exploring=mode==='explore';
 $('#run-dialog-title').textContent=empty?'仅 AI 探索':exploring?'开始探索':'开始执行';
 $('#scope-title').textContent=exploring?empty?'探索范围':'选择菜单':'选择模块';
 $('#run-explore-option').hidden=exploring||!!project()?.demo;
 $('#run-explore-only-hint').hidden=!empty;
 const p=project();
 if(exploring&&p&&!p.demo&&typeof loadExplore==='function'&&(typeof ex==='undefined'||ex.projectId!==p.id))loadExplore().catch(()=>{});
 // One dialog for both: run the cases, or test with AI only (pick menus; no cases needed).
 for(const b of $$('#run-kind [data-run-kind]')){const on=b.dataset.runKind===mode;b.classList.toggle('on',on);b.setAttribute('aria-checked',String(on));}
 $('#run-kind').hidden=!!project()?.demo;
}
function dialogError(id,message=''){
 const error=$('#'+id);
 error.textContent=message;
 error.hidden=!message;
}
document.addEventListener('click',e=>{const b=e.target.closest('#run-kind [data-run-kind]');if(!b||b.dataset.runKind===runDialogMode||runSubmitting)return;
 // Switching reloads the scope list (modules for cases, menus for AI testing).
 $('#run-dialog').close();openRunDialog(b.dataset.runKind);});
// "扫描菜单": a quick job that only walks the menus; when it ends the dialog lists them for picking.
document.addEventListener('click',async e=>{if(!e.target.closest('#scan-menus,#rescan-menus')||scanJob)return;const p=project();if(!p)return;
 try{const j=await api('/api/projects/'+encodeURIComponent(p.id)+'/explore/map',{method:'POST',body:'{}'});scanJob=j.id;scanNote='正在登录并扫描菜单…';modulesKey='';await refresh().catch(()=>{});renderScope();
  for(;;){await new Promise(r=>setTimeout(r,2000));await refresh().catch(()=>{});const cur=state.jobs.find(x=>x.id===scanJob);if(!cur||!['queued','running','stopping'].includes(cur.status)){scanNote=cur&&cur.status!=='passed'&&cur.error?'扫描没有完成：'+cur.error:'';break;}}
 }catch(err){scanNote='扫描没有完成：'+err.message;}
 scanJob='';await loadExplore().catch(()=>{});modulesKey='';renderScope();if(!exploreMenus().length&&!scanNote)scanNote='没有扫描到菜单，可以直接测整个系统。';renderScope();});
function openRunDialog(mode){
 const p=project(),dialog=$('#run-dialog');
 if(!p||dialog.open)return;
 setRunDialogMode(mode);
 modulesKey='';
 runScopeRequest=null;
 $('#run-scope-search').value='';
 const exploring=mode==='explore';
 $('#run-project-name').textContent=p.name+' · '+p.baseURL;
 $('#run-explore-after').checked=false;
 $('#run-explore-reset').checked=false;
 dialogError('run-dialog-error');
 if(exploring&&!p.demo&&typeof loadExplore==='function')loadExplore().catch(()=>{});
 if(!exploring&&!p.demo){
  const scope={loading:true,data:null};
  runScopeRequest=scope;
  api('/api/projects/'+encodeURIComponent(p.id)+'/scripts').then(data=>{if(Array.isArray(data.modules)&&Array.isArray(data.cases))scope.data=data;}).catch(error=>{
   if(runScopeRequest===scope&&dialog.open&&!p.modules.length)dialogError('run-dialog-error',error.message);
  }).finally(()=>{
   scope.loading=false;
   if(runScopeRequest===scope&&dialog.open&&selected===p.id){
    if(scope.data&&!scope.data.cases.some(canRunInModule))setRunDialogMode('explore',true);
    renderScope();renderRunVersions();
   }
  });
 }
 dialog.showModal();
 renderScope();
 renderRunVersions();
}
$('#run-explore-reset')?.addEventListener('change',()=>renderScope());
$('#run-explore-live')?.addEventListener('click',()=>{$('#run-dialog').close();go(selected,'explore');});
$('#run-explore-stop')?.addEventListener('click',async()=>{
 const j=activeExploreJob();if(!j)return;
 try{
  if(j.status==='queued'){await api('/api/jobs/'+encodeURIComponent(j.id)+'/cancel',{method:'POST',body:'{}'});scanJob='';scanNote='';await refresh();renderScope();toast('已取消排队中的探索任务');}
  else{await stopJob(j.id);renderScope();}
 }catch(error){dialogError('run-dialog-error',error.message);}
});
$('#modules').onchange=()=>{
 moduleSelections.set(runDialogMode+':'+selected,$$('[name=module]:checked').map(e=>e.value));
 renderScope();
 renderRunVersions();
};
$('#run-scope-search').oninput=renderScope;
$('#select-all').onclick=()=>{
 const boxes=$$('#modules label:not([hidden]) input[name=module]');
 const all=boxes.every(box=>box.checked);
 boxes.forEach(box=>box.checked=!all);
 $('#modules').onchange();
};
$('#run-form').onsubmit=async event=>{
 event.preventDefault();
 const p=project(),exploring=runDialogMode==='explore';
 if(!p||runSubmitting||$('#run').disabled)return;
 const boxes=$$('[name=module]');
 const checked=boxes.filter(box=>box.checked).map(box=>box.value);
 const modules=checked.length===boxes.length?[]:checked;
 const resetExplore=exploring&&!$('#run-explore-reset-option').hidden&&$('#run-explore-reset').checked;
 const body=exploring?{modules}:{modules,exploreAfterCases:!p.demo&&$('#run-explore-after').checked};
 runSubmitting=true;
 dialogError('run-dialog-error');
 renderScope();
 try{
  if(resetExplore){
   await api('/api/projects/'+encodeURIComponent(p.id)+'/explore/reset',{method:'POST',body:'{}'});
   if(typeof ex!=='undefined'&&ex.projectId===p.id){ex.data=null;ex.projectId=null;}
  }
  const endpoint='/api/projects/'+encodeURIComponent(p.id)+(exploring?'/explore/run':'/run');
  const job=await api(endpoint,{method:'POST',body:JSON.stringify(body)});
  activeJob=job.id;
  $('#run-dialog').close();
  if(exploring)go(p.id,'explore');
  else go(p.id,'runs');
  toast((resetExplore?'已清空探索记忆并加入队列':'已加入执行队列')+(job.number?' · 执行 #'+job.number:''));
  await refresh().catch(()=>{});
  if(exploring&&typeof loadExplore==='function')loadExplore().catch(()=>{});
 }catch(error){dialogError('run-dialog-error',error.message);}
 finally{runSubmitting=false;renderScope();}
};

// ---------- overview ----------
async function loadOverview(force=false){
 const p=project();if(!p||p.demo&&!p.caseCount&&false)return;
 const key=JSON.stringify([p.id,projectJobs().map(j=>j.id+j.status)]);if(!force&&key===ovKey)return renderOverview();
 // The key is claimed before the request so polling does not start a second one while this is in flight.
 ovKey=key;try{const data=await api('/api/projects/'+p.id+'/overview');if(selected!==p.id)return;ov={...data,projectId:p.id};renderOverview();}catch(e){ovKey='';toast(e.message);}
 if(typeof loadWorkbench==='function'&&p.caseCount&&!p.demo)loadWorkbench().catch(()=>{});
}
function resultCell(j){const base=runResult(j);const e=j.explore;if(!e)return base;
 const s=e.summary;const part=['queued','running','stopping'].includes(e.status)?'<span class="badge run">'+(e.status==='queued'?'探索排队中':e.status==='stopping'?'探索停止中':'探索中')+'</span>'
  :s?'探索 '+s.pages+' 页 · '+(s.problems?'<b class="down">'+s.problems+'</b> 个问题':'无问题')+' · '+s.scenarios+' 场景':'<span class="muted">探索'+(labels[e.status]||'')+'</span>';
 return base+'<span class="s">'+part+'</span>';
}
function runResult(j){
 const s=j.summary;
 if(j.kind==='explore'&&s)return s.pages+' 页 · '+(s.problems?'<b class="down">'+s.problems+'</b> 个问题':'无问题')+' · '+s.scenarios+' 场景';
 if(j.status==='running'||j.status==='stopping')return '<div class="progress run-prog">'+bar((j.progress?Math.round(j.progress.completed/Math.max(1,j.progress.total)*100):3)+'%','var(--run)')+'</div><span class="s">'+(j.progress?j.progress.completed+' / '+j.progress.total:'准备中')+'</span>';
 if(j.status==='queued')return '<span class="muted">—</span>';
 if(!s)return '<span class="muted">'+esc(j.error||'—')+'</span>';
 const parts=['<b class="up">'+s.passed+'</b> 通过'];if(s.failed)parts.push('<b class="down">'+s.failed+'</b> 失败');if(s.unverifiable!==undefined){if(s.unverifiable)parts.push('<b class="amber">'+s.unverifiable+'</b> 无法验证');if(s.review)parts.push('<b class="amber">'+s.review+'</b> 待确认');if(s.outdated)parts.push(s.outdated+' 用例需更新');}
 else if(s.blocked)parts.push('<b class="amber">'+s.blocked+'</b> 未得出结论');if(s.unexecuted)parts.push(s.unexecuted+' 未执行');
 return parts.join(' · ');
}
function timeCell(j){
 let sub='';if(j.status==='queued'){const q=state.jobs.filter(x=>x.status==='queued').reverse();sub='排队第 '+(q.findIndex(x=>x.id===j.id)+1)+' 位';}
 else if(j.status==='running'||j.status==='stopping')sub='已运行 '+fmtDur(Date.now()-Date.parse(j.startedAt||j.createdAt));
 else if(j.startedAt&&j.finishedAt)sub='用时 '+fmtDur(Date.parse(j.finishedAt)-Date.parse(j.startedAt));
 return '<span class="num">'+fmtTime(j.createdAt)+'</span><span class="s">'+sub+'</span>';
}
function scopeCell(j){return (j.kind==='explore'?'<span class="kind">✦ AI 探索</span>':'')+esc((j.caseIds?.length?j.caseIds.length+' 条用例'+(j.replan?'（重新测试）':''):(j.modules.join('、')||(j.kind==='explore'?'全部菜单':'全部模块'))));}
function opsCell(j){
 const a=[];
 a.push('<button class="btn sm" type="button" data-job="'+esc(j.id)+'">详情</button>');
 // Buttons keep their places while a run goes from queued to running to finished: 报告 is greyed out (not removed)
 // while the run is active, so 停止 never slides under the cursor where 报告 was.
 const active=['queued','running','stopping'].includes(j.status);
 if(j.reportURL&&!active)a.push('<a class="btn sm" href="#/p/'+encodeURIComponent(j.projectId)+'/report/'+encodeURIComponent(j.id)+'">报告</a>');
 else if(active)a.push('<button class="btn sm" type="button" disabled title="执行结束后可以查看报告">报告</button>');
 if(j.status==='running'&&state.canStopJobs)a.push('<button class="btn sm danger" type="button" data-stop="'+esc(j.id)+'"'+(stoppingJobs.has(j.id)?' disabled':'')+'>停止</button>');
 if(j.status==='stopping')a.push('<button class="btn sm danger" type="button" disabled>停止中…</button>');
 if(j.status==='queued')a.push('<button class="btn sm" type="button" data-cancel="'+esc(j.id)+'">取消</button>');
 if(!active&&!exploring(j))a.push('<button class="btn sm ghost" type="button" data-del-job="'+esc(j.id)+'" title="删除这条记录和它的日志、截图、报告">删除</button>');
 if(!active&&exploring(j)&&j.explore.status!=='stopping'&&state.canStopJobs)a.push('<button class="btn sm danger" type="button" data-stop="'+esc(j.id)+'"'+(stoppingJobs.has(j.id)?' disabled':'')+'>'+(j.explore.status==='queued'?'取消探索':'停止探索')+'</button>');
 return '<div class="ops">'+a.join('')+'</div>';
}
function runRow(j){return '<tr><td>'+timeCell(j)+'</td><td>'+(triggerLabels[j.trigger]||'手动')+'</td><td>'+scopeCell(j)+'</td><td><span class="badge '+badgeClass[j.status]+'">'+labels[j.status]+'</span></td><td class="res">'+resultCell(j)+'</td><td class="opc">'+opsCell(j)+'</td></tr>';}
function runsTable(jobs){return '<table class="runs-table"><thead><tr><th>执行时间</th><th>触发</th><th>执行范围</th><th>状态</th><th>结果</th><th class="r">操作</th></tr></thead><tbody>'+jobs.map(runRow).join('')+'</tbody></table>';}
function renderOverview(){
 const p=project();if(!p)return;const jobs=projectJobs();const d=ov?.projectId===p.id?ov:null;
 // live banner
 const live=jobs.find(j=>j.status==='running'||j.status==='stopping');const banner=$('#live-banner');
 if(live&&live.kind!=='explore'){const pr=live.progress||{total:0,completed:0};const s=pr.counts||{};const tot=Math.max(1,pr.total);const w=n=>(n/tot*100).toFixed(1)+'%';
  banner.hidden=false;banner.innerHTML='<div><h4><span class="badge run">'+labels[live.status]+'</span>执行 #'+(live.number||'')+' · '+(triggerLabels[live.trigger]||'手动')+'执行 · '+esc(live.modules.join('、')||'全部模块')+' · 已运行 '+fmtDur(Date.now()-Date.parse(live.startedAt||live.createdAt))+'</h4><div class="step">'+(pr.current?'当前：<b>'+esc(pr.current)+'</b>'+(pr.step?' · '+esc(pr.step):''):'正在准备浏览器与登录')+'</div><div class="progress lg">'+bar(w(s.passed||0),'var(--pass)')+''+bar(w(s.failed||0),'var(--fail)')+''+bar(w(s.blocked||0),'var(--block)')+''+bar(w(Math.max(0,pr.completed-(s.passed||0)-(s.failed||0)-(s.blocked||0))+(pr.current?1:0)),'var(--run)')+'</div><div class="legend"><span><i class="dot ok"></i>通过 '+(s.passed||0)+'</span><span><i class="dot fail"></i>失败 '+(s.failed||0)+'</span><span><i class="dot warn"></i>未得出结论 '+(s.blocked||0)+'</span><span class="muted">已完成 '+pr.completed+' / '+pr.total+' 条</span></div></div><div class="acts">'+(state.canStopJobs&&live.status==='running'?'<button class="btn danger" type="button" data-stop="'+esc(live.id)+'">■ 停止执行</button>':'')+'<button class="btn dark" type="button" data-job="'+esc(live.id)+'">查看实时详情 →</button></div>';}
 else if(live){banner.hidden=false;banner.innerHTML='<div><h4><span class="badge run">'+labels[live.status]+'</span><span class="kind">✦ AI 探索</span>执行 #'+(live.number||'')+' · '+esc(live.modules.join('、')||'全部菜单')+' · 已运行 '+fmtDur(Date.now()-Date.parse(live.startedAt||live.createdAt))+'</h4><div class="step">'+esc(live.progress?.step||'正在登录并扫描菜单')+'</div></div><div class="acts">'+(state.canStopJobs&&live.status==='running'?'<button class="btn danger" type="button" data-stop="'+esc(live.id)+'">■ 停止探索</button>':'')+'<button class="btn dark" type="button" data-job="'+esc(live.id)+'">查看实时详情 →</button></div>';}
 else banner.hidden=true;
 // KPIs
 const rate=d?.passRate;const delta=d?.passRateDelta;const rv=d?.review||{};const need=(rv.pending||0)+(rv.grounding||0);
 const next=d?.nextRun?new Date(d.nextRun):null;const nextLabel=next?(next.toDateString()===new Date().toDateString()?'今天 ':next.toDateString()===new Date(Date.now()+864e5).toDateString()?'明天 ':(next.getMonth()+1)+'-'+next.getDate()+' ')+pad(next.getHours())+':'+pad(next.getMinutes()):'未启用';
 $('#kpis').innerHTML=
  kpi('最近通过率',rate===undefined?'—':rate.toFixed(1)+'<small>%</small>',delta===undefined?(d?.lastFull?'执行 #'+d.lastFull.number+' · 完整回归':'还没有完整回归'):'<span class="'+(delta>=0?'up':'down')+'">'+(delta>=0?'▲ ':'▼ ')+Math.abs(delta).toFixed(1)+'%</span> 较上一次完整回归')
  +kpi('用例总数',p.caseCount+'<small>条</small>',p.modules.length+' 个模块 · 已确认脚本 '+(rv.confirmed||0)+' 条')
  +kpi('需要处理','<span'+(need?' class="amber"':'')+'>'+need+'</span><small>条</small>','脚本待确认 '+(rv.pending||0)+' · 定位待确认 '+(rv.grounding||0))
  +kpi('下次定时执行','<span class="sm-v">'+nextLabel+'</span>',p.scheduleEnabled?'Cron '+esc(p.cron)+' · '+(p.runMode==='explore'?'AI 自动探索':'全部模块'):'在项目设置里开启',true)
  +kpi('平均单轮用时',d?.avgMinutes===undefined?'—':d.avgMinutes.toFixed(1)+'<small>分钟</small>','近 7 天 · 全量回归 '+(d?.weekFullRuns||0)+' 次',false,true);
 // runs
 const recent=recordJobs().slice(0,7);
 $('#overview-runs').innerHTML=recent.length?runsTable(recent):'<div class="empty-box"><b>还没有执行记录</b>点击「开始执行」并选择模块。</div>';
 $('#all-runs').textContent=jobs.length>7?'全部 '+jobs.length+' 次 →':'运行记录 →';
 // chart
 const bars=d?.recent||[];const max=Math.max(1,...bars.map(b=>b.total));
 const chart=$('#chart');
 chart.innerHTML=bars.length?bars.map(b=>{const h=Math.max(4,b.total/max*136);const t=Math.max(1,b.passed+b.failed+b.blocked+b.interrupted+b.unexecuted);
  return '<div class="bar-col" title="执行 #'+b.number+' · '+fmtTime(b.at)+'\n通过 '+b.passed+' · 失败 '+b.failed+' · 未得出结论 '+b.blocked+(b.unexecuted?' · 未执行 '+b.unexecuted:'')+'"><div class="bar" data-h="'+h+'px"><i data-h="'+((b.passed/t*100))+'%" data-c="var(--pass-bar)"></i><i data-h="'+((b.failed/t*100))+'%" data-c="var(--fail)"></i><i data-h="'+((b.blocked/t*100))+'%" data-c="var(--block)"></i><i data-h="'+(((b.unexecuted+b.interrupted)/t*100))+'%" data-c="var(--track-strong)"></i></div></div>';}).join(''):'<div class="empty-box chart-empty">执行几次后，这里显示每次的结果对比</div>';
 let xl=chart.nextElementSibling;if(!xl||!xl.classList.contains('chart-x')){xl=document.createElement('div');xl.className='chart-x';chart.after(xl);}
 // Dates repeat when several runs share a day; the run number tells them apart.
 xl.innerHTML=bars.map((b,i)=>{const day=fmtTime(b.at).slice(0,5);const dup=bars.some((o,k)=>k!==i&&fmtTime(o.at).slice(0,5)===day);return '<span title="'+fmtTime(b.at)+'">'+(dup?'#'+b.number:day)+'</span>';}).join('');
 paint($('[data-view=overview]'));
 // modules
 const allMods=(d?.modules||p.modules.map(m=>({name:m,cases:0}))).map(m=>({...m,score:m.last?(m.last.failed+m.last.blocked)/Math.max(1,m.last.total):-1}));
 // Modules that ran come first, worst first; with many modules only the first 8 show until expanded.
 allMods.sort((a,b)=>(b.last?1:0)-(a.last?1:0)||b.score-a.score);
 const mods=modsExpanded?allMods:allMods.slice(0,8);
 const exp=d?.explore;
 $('#mods').innerHTML=(mods.length||exp?'<div class="mods-grid">'+mods.map(m=>{const l=m.last;const t=l?.total||0;const pct=t?Math.round(l.passed/t*100):null;
  const sub=[m.cases+' 条'];if(m.version)sub.push('版本 v'+m.version);if(m.pending)sub.push(m.pending+' 待确认');if(m.grounding)sub.push('定位待确认 '+m.grounding);if(l?.blocked)sub.push(l.blocked+' 未得出结论');
  return '<div class="mod"><div><b title="'+esc(m.name)+'">'+esc(m.name)+'</b><small>'+sub.join(' · ')+'</small></div><div class="progress">'+(t?bar(l.passed/t*100+'%','var(--pass)')+bar(l.failed/t*100+'%','var(--fail)')+bar(l.blocked/t*100+'%','var(--block)'):'')+'</div><div class="pct'+(pct===null?' muted':'')+'">'+(pct===null?'未执行':pct+'%')+'</div></div>';}).join('')
  +(exp?'<div class="mod"><div><b>✦ AI 自动探索</b><small>'+exp.pages+' 页 · '+exp.scenarios+' 场景 · '+(exp.problems?exp.problems+' 个问题':'无问题')+'</small></div><div class="progress">'+bar(((exp.pages?((exp.pages-Math.min(exp.pages,exp.problems))/exp.pages*100):0))+'%','var(--pass)')+''+bar(((exp.pages?Math.min(exp.pages,exp.problems)/exp.pages*100:0))+'%','var(--fail)')+'</div><div class="pct">'+(exp.pages?Math.round((exp.pages-Math.min(exp.pages,exp.problems))/exp.pages*100)+'%':'—')+'</div></div>':'')+'</div>'+(allMods.length>8?'<button type="button" class="mods-more" data-mods>'+(modsExpanded?'收起':'查看全部 '+allMods.length+' 个模块')+'</button>':'')+'':'<div class="empty-box">上传用例后显示每个模块的健康度</div>');
}
function kpi(k,v,d,small=false,xl=false){return '<div class="card kpi'+(xl?' xl-only':'')+'"><div class="k">'+k+'</div><div class="v'+(small?' sm':'')+'">'+v+'</div><div class="d">'+d+'</div></div>';}

// ---------- runs view & live detail ----------
function renderRuns(){
 const jobs=recordJobs();$('#job-count').textContent=jobs.length+' 次执行';$('#clear-jobs').hidden=!projectJobs().some(j=>!isActive(j));
 $('#jobs').className=jobs.length?'':'empty-box';$('#jobs').innerHTML=jobs.length?runsTable(jobs):'<b>还没有执行记录</b>运行后，在这里查看结果、日志与证据截图。';paint($('#jobs'));
}
function renderLive(){}
document.addEventListener('click',async e=>{
 const button=e.target.closest('[data-job],[data-cancel],[data-stop],[data-goto],[data-del-job]');if(!button||button.closest('#head-actions'))return;
 try{
  if(button.dataset.delJob){await deleteJob(button.dataset.delJob);return;}
  if(button.dataset.goto){go(selected,button.dataset.goto);return;}
  if(button.dataset.stop){await stopJob(button.dataset.stop);return;}
  if(button.dataset.cancel){await api('/api/jobs/'+button.dataset.cancel+'/cancel',{method:'POST',body:'{}'});await refresh();return;}
  const j=state.jobs.find(x=>x.id===button.dataset.job);if(j?.kind==='explore'&&isActive(j)){go(selected,'explore');return;}
  location.hash='#/p/'+encodeURIComponent(selected)+'/run/'+encodeURIComponent(button.dataset.job);
 }catch(err){toast(err.message);}
});
async function deleteJob(id,number){
 const j=state.jobs.find(x=>x.id===id);const n=j?.number??number;
 if(!confirm('删除'+(n?'第 '+n+' 次':'这次')+'执行的记录？日志、截图和报告会一起删除'+(j?.exploreJobId?'（包括跑完用例后的探索）':'')+'，无法恢复。'))return false;
 await api('/api/jobs/'+encodeURIComponent(id),{method:'DELETE'});await refresh();toast('已删除这条执行记录');return true;
}
$('#clear-jobs').addEventListener('click',async()=>{
 const p=project();if(!p)return;const done=projectJobs().filter(j=>!isActive(j)).length;
 if(!confirm('删除「'+p.name+'」所有已结束的执行记录（'+done+' 条）？日志、截图和报告会一起删除，正在执行的不受影响，无法恢复。'))return;
 try{const r=await api('/api/projects/'+encodeURIComponent(p.id)+'/jobs',{method:'DELETE'});await refresh();toast('已删除 '+r.deleted+' 条执行记录'+(r.kept?'，正在执行的 '+r.kept+' 条保留':''));}catch(e){toast(e.message);}
});
async function stopJob(id){
 if(stoppingJobs.has(id))return;
 // Stopping cannot be undone: the remaining cases are not run.
 const j=state.jobs.find(x=>x.id===id);const onlyExplore=j&&!['queued','running','stopping'].includes(j.status)&&exploring(j);
 if(!confirm(onlyExplore?'停止第 '+(j.number||'')+' 次执行的探索？已经发现的结果会保留。':'停止'+(j?.number?'第 '+j.number+' 次':'这次')+'执行？已经跑完的用例会保留结果，剩下的用例不再执行。'))return;stoppingJobs.add(id);render();
 try{await api('/api/jobs/'+id+'/stop',{method:'POST',body:'{}'});await refresh();toast('停止请求已发送，正在整理已有结果和证据。');}
 catch(e){toast(e.message);}finally{stoppingJobs.delete(id);await refresh().catch(()=>{});}
}
$('#mods').addEventListener('click',e=>{if(e.target.closest('[data-mods]')){modsExpanded=!modsExpanded;renderOverview();}});

// ---------- state refresh ----------
async function refresh(){
 state=await api('/api/state');
 if(selected&&!project()){selected=null;}
 render();if(view==='run'&&typeof runLiveTick==='function'&&!rl.timer)runLiveTick();
 if(freeChat&&typeof chProjectsChanged==='function')chProjectsChanged();
 const p=project();if(!p)return;
 if(view==='overview')loadOverview();
 if(typeof loadExplore==='function'){const key=JSON.stringify([p.id,state.jobs.filter(j=>j.projectId===p.id&&j.kind==='explore').map(j=>j.id+j.status)]);if(key!==ex.lastJobs){ex.lastJobs=key;loadExplore().catch(e=>toast(e.message));}}
 if(typeof loadWorkbench==='function'){const key=JSON.stringify([p.id,p.caseCount,state.jobs.filter(j=>j.projectId===p.id).map(j=>j.id+j.status)]);if(key!==wb.lastJobs){wb.lastJobs=key;loadWorkbench(true).catch(e=>toast(e.message));}}
}
async function choose(id,navigate=true){
 pendingFile=null;uploadMessages.delete(null);selected=id;localStorage.setItem('regression-project',id||'');activeJob=null;preview=[];ov=null;ovKey='';modulesKey='';
 if(navigate){go(id,id?view:null);return;}
 const p=project();
 render();showView();
 if(p?.demo&&p.caseCount){
  try{const b=await api('/api/projects/'+p.id+'/cases');if(selected===id){preview=b.cases;renderDemoPreview();}}catch{}
 }
 if(typeof loadWorkbench==='function'){if(typeof wb!=='undefined')wb.lastJobs='';await loadWorkbench(true).catch(()=>{});}
}
$('#new-project').onclick=()=>openProjectDialog();
$('#project-chat-new').onclick=()=>chNavigate(null,selected).catch(e=>toast(e.message));

// demo projects keep the plain preview table under the cases view
function renderDemoPreview(){
 const p=project();const box=$('#case-preview');
 if(!p?.demo||!preview.length){box.innerHTML=p&&!p.caseCount?emptyState('项目里还没有用例，上传用例后开始测试。','上传用例','data-empty-upload'):'';return;}
 box.innerHTML='<div class="card"><div class="card-h"><h3>示例用例</h3><span class="sub">'+preview.length+' 条 · 示例项目使用预置计划，不调用模型</span></div><div class="preview-box flat">'+previewTable(preview)+'</div></div>';
}
function previewTable(cases){return '<table class="preview"><thead><tr><th>编号</th><th>模块</th><th>用例标题</th><th class="r">校验项</th></tr></thead><tbody>'+cases.map(c=>'<tr><td>'+esc(c.id)+'</td><td>'+esc(c.module)+'</td><td><details><summary>'+esc(c.title)+'</summary><p>'+esc(c.instructions)+'</p><ul>'+c.expectations.map(x=>'<li class="chip">'+esc(x.id+' · '+x.text)+'</li>').join('')+'</ul></details></td><td class="num r">'+c.expectations.length+'</td></tr>').join('')+'</tbody></table>';}

// ---------- upload ----------
function pickFile(){
 if(uploadBusy||projectSaving)return;
 $('#upload').click();
}
$('#select-file').onclick=pickFile;
async function importFile(file,projectId){
 uploadBusy=true;uploadMessages.set(projectId,'正在解析 '+file.name+'…');render();
 try{const b=await api('/api/projects/'+projectId+'/cases',{method:'POST',body:file,headers:{'Content-Type':'application/octet-stream','X-Filename':encodeURIComponent(file.name)}});if(selected===projectId)preview=b.cases;moduleSelections.delete('cases:'+projectId);uploadMessages.set(projectId,'已导入 '+b.cases.length+' 条用例 · '+file.name);await refresh();toast('已导入 '+b.cases.length+' 条用例');if(typeof loadWorkbench==='function'){wb.lastJobs='';await loadWorkbench(true).catch(()=>{});}}
 catch(e){const reason=/timeout|timed out/i.test(e.message)?'AI 识别表格超时。请在「模型接入」调高规划模型请求超时，或换用响应更快的模型后重新上传。':e.message;uploadMessages.set(projectId,'导入失败：'+reason);toast(reason);}
 finally{uploadBusy=false;render();}
}
$('#upload').onchange=async e=>{
 const file=e.target.files[0];e.target.value='';if(!file||uploadBusy||projectSaving)return;
 if(!/\.xlsx$/i.test(file.name)||file.size>16*1024*1024){const message=file.size>16*1024*1024?'文件超过16MB':'请选择 .xlsx 格式的 Excel 文件';uploadMessages.set(selected,'导入失败：'+message);toast(message);render();return;}
 uploadMessages.delete(selected);
 if(!project()||project().demo){openProjectDialog(null,file);return;}
 await importFile(file,selected);
};
for(const zone of ['#upload-zone']){const el=$(zone);el.addEventListener('dragover',e=>{e.preventDefault();el.classList.add('drag');});el.addEventListener('dragleave',()=>el.classList.remove('drag'));el.addEventListener('drop',e=>{e.preventDefault();el.classList.remove('drag');const f=e.dataTransfer.files[0];if(f){const dt=new DataTransfer();dt.items.add(f);$('#upload').files=dt.files;$('#upload').dispatchEvent(new Event('change'));}});}

// ---------- project settings dialog ----------
let editProjectId=null;
const projectDialog=$('#project-dialog'),projectForm=$('#project-form');
const projectField=name=>projectForm.elements.namedItem(name);
function openProjectDialog(p=null,file=null){
 if(projectDialog.open)return;
 editProjectId=p?.id??null;
 pendingFile=file;
 projectForm.reset();
 projectForm.elements.name.value=p?.name??'';
 projectForm.elements.baseURL.value=p?.baseURL??'';
 for(const key of ['extensionPath','sourceDir','cron','timezone'])projectField(key).value=p?.[key]??(key==='timezone'?'Asia/Shanghai':'');
 projectField('scheduleEnabled').checked=!!p?.scheduleEnabled;
 $('#schedule-summary').textContent=p?.scheduleEnabled?'已启用':'未启用';
 $('#more-src-summary').textContent=[p?.extensionPath&&'插件',p?.sourceDir&&'源码'].filter(Boolean).join('、')||'未填写';
 projectForm.querySelectorAll('details').forEach(details=>details.open=false);
 displayLoginSettings(p?.login);
 $('#project-dialog-title').textContent=p?'项目设置':'新建测试项目';
 $('#delete-project').hidden=!p;
 $('#project-file-note').hidden=!file;
 $('#project-file-note').textContent=file?'保存后导入 '+file.name:'';
 dialogError('project-dialog-error');
 projectDialog.showModal();
}
$('#delete-project').addEventListener('click',async()=>{
 const p=state.projects.find(x=>x.id===editProjectId);if(!p||projectSaving)return;
 const runs=state.jobs.filter(j=>j.projectId===p.id).length;
 if(!confirm('删除项目「'+p.name+'」？\n\n会一并删除它的 '+(p.caseCount||0)+' 条用例、'+runs+' 条执行记录和报告、AI 助手对话、功能地图和登录配置，无法恢复。'))return;
 const b=$('#delete-project');b.disabled=true;b.textContent='正在删除…';projectSaving=true;
 try{await api('/api/projects/'+encodeURIComponent(p.id),{method:'DELETE'});projectSaving=false;projectDialog.close();state.projects=state.projects.filter(x=>x.id!==p.id);state.jobs=state.jobs.filter(j=>j.projectId!==p.id);if(selected===p.id)selected=null;location.hash='#/projects';await refresh();toast('项目「'+p.name+'」已删除');}
 catch(error){dialogError('project-dialog-error',error.message);}
 finally{projectSaving=false;b.disabled=false;b.textContent='删除项目';}
});
projectDialog.addEventListener('close',()=>{
 pendingFile=null;
 editProjectId=null;
 projectField('loginPassword').value='';
 projectField('loginFixedCode').value='';
});
projectForm.onsubmit=async event=>{
 event.preventDefault();
 if(projectSaving)return;
 const {name,baseURL}=projectForm.elements;
 const data={name:name.value.trim(),baseURL:baseURL.value.trim()};
 dialogError('project-dialog-error');
 if(!data.name){dialogError('project-dialog-error','请输入项目名称');name.focus();return;}
 if(!/^https?:\/\//i.test(data.baseURL)){dialogError('project-dialog-error','请输入以 http:// 或 https:// 开头的系统地址');baseURL.focus();return;}
 const configuration={};
 for(const key of ['extensionPath','sourceDir','cron','timezone'])configuration[key]=projectField(key).value.trim();
 configuration.scheduleEnabled=projectField('scheduleEnabled').checked;
 try{configuration.login=loginDraft();}catch(error){dialogError('project-dialog-error',error.message);return;}
 const id=editProjectId,file=pendingFile,save=$('#save-project');
 const payload=id?{...data,configuration}:{...data,...configuration};
 projectSaving=true;
 save.disabled=true;
 save.textContent='正在保存…';
 try{
  const p=await api('/api/projects'+(id?'/'+encodeURIComponent(id):''),{method:id?'PATCH':'POST',body:JSON.stringify(payload)});
  const index=state.projects.findIndex(item=>item.id===p.id);
  if(index===-1)state.projects.push(p);else state.projects[index]=p;
  projectDialog.close();
  if(!id)go(p.id,file?'cases':'overview');
  else render();
  toast(id?'项目已保存':'项目已创建');
  if(file)await importFile(file,p.id);
  else await refresh().catch(()=>{});
 }catch(error){dialogError('project-dialog-error',error.message);}
 finally{projectSaving=false;save.disabled=false;save.textContent='保存项目';}
};
for(const [dialog,busy] of [[projectDialog,()=>projectSaving],[$('#run-dialog'),()=>runSubmitting]]){
 dialog.addEventListener('click',event=>{if(event.target.closest('[data-modal-close]')&&!busy())dialog.close();});
 dialog.addEventListener('cancel',event=>{if(busy())event.preventDefault();});
}
document.addEventListener('click',event=>{
 const create=event.target.closest('a[href="#/new"]');
 if(create){event.preventDefault();openProjectDialog();}
});

// ---------- login settings ----------
const charsetLabels={digits:'数字',letters:'字母',alnum:'数字和字母',any:'不限字符'};
function updateLoginFields(){
 const enabled=projectField('loginEnabled').checked;const mode=projectForm.querySelector('[name=captchaMode]:checked')?.value||'fixed';const arithmetic=mode!=='fixed'&&mode!=='none'&&projectForm.querySelector('[name=loginCaptchaType]:checked')?.value==='arithmetic';
 $('#login-fields').hidden=!enabled;$('#fixed-code-field').hidden=mode!=='fixed';$('#captcha-type-field').hidden=mode==='fixed'||mode==='none';$('#captcha-model-note').hidden=mode!=='model'||arithmetic;$('#captcha-local-fields').hidden=mode!=='local'||arithmetic;$('#captcha-text-rules').hidden=arithmetic;$('#captcha-local-hint').hidden=mode!=='local'||arithmetic;$('#captcha-arithmetic-fields').hidden=!arithmetic;$('#captcha-arithmetic-note').hidden=!arithmetic;$('#local-ocr-status').hidden=mode!=='local';
 const length=projectField('loginCaptchaLength').value.trim();const digitsLabel=projectField('loginCaptchaDigits').value==='2'?'两位数':'一位数';
 const local=arithmetic?'本地识别 · 算术题 · '+digitsLabel:'本地识别 · '+charsetLabels[projectField('loginCaptchaCharset').value]+(/^\d{1,2}$/.test(length)&&+length>=1&&+length<=12?' · '+Number(length)+' 位':'');
 $('#login-summary').textContent=enabled?(mode==='none'?'无验证码':mode==='model'?(arithmetic?'模型识别 · 算术题 · '+digitsLabel:'模型识别验证码'):mode==='local'?local:'固定验证码'):'未启用';
 if(enabled&&mode==='local')checkLocalOcr();
}
let localOcrCheck;
function showLocalOcrStatus(st,text){const status=$('#local-ocr-status'),label=status.querySelector('span');status.dataset.state=st;label.replaceChildren();text.split('npm run setup:ocr').forEach((part,i)=>{if(i){const code=document.createElement('code');code.textContent='npm run setup:ocr';label.append(code);}label.append(part);});}
async function checkLocalOcr(){
 // The server runs the recognizer self-test; re-check a failure at most every 10 seconds.
 if(localOcrCheck&&(localOcrCheck.installed!==false||Date.now()-localOcrCheck.at<10000))return;
 localOcrCheck={at:Date.now()};showLocalOcrStatus('checking','正在检查本地识别环境…');
 try{const s=await api('/api/local-ocr');localOcrCheck.installed=s.installed;showLocalOcrStatus(s.installed?'ready':'missing',s.installed?'识别环境已就绪 · '+s.version+'。结果不符合字符范围或位数时自动刷新重识别，最多 3 次，不提交不合格的值。':s.message);}
 catch(e){localOcrCheck.installed=false;showLocalOcrStatus('missing','无法检查本地识别环境：'+e.message);}
}
function displayLoginSettings(value={}){
 value=value||{};const form=projectForm;
 projectField('loginEnabled').checked=!!value.enabled;projectField('loginUsername').value=value.username||'';projectField('loginURL').value=value.url||'';
 form.querySelectorAll('[name=captchaMode]').forEach(r=>r.checked=r.value===(value.captchaMode||'fixed'));
 projectField('loginCaptchaCharset').value=value.captchaCharset||'alnum';form.querySelectorAll('[name=loginCaptchaType]').forEach(r=>r.checked=r.value===(value.captchaType||'text'));
 projectField('loginCaptchaDigits').value=String(value.captchaDigits||1);projectField('loginCaptchaLength').value=value.captchaLength??'';
 projectField('loginPassword').value='';projectField('loginFixedCode').value='';
 projectField('loginPassword').placeholder=value.hasPassword?'已保存，留空保留原密码':'填写测试密码';projectField('loginFixedCode').placeholder=value.hasFixedCode?'已保存，留空保留原验证码':'填写固定验证码';
 $('#login-password-note').textContent=value.hasPassword?'密码已保存，不回显':'';$('#login-code-note').textContent=value.hasFixedCode?'验证码已保存，不回显':'';
 for(const key of ['usernameSelector','passwordSelector','captchaInputSelector','captchaImageSelector','submitSelector','successSelector'])projectField('login'+key[0].toUpperCase()+key.slice(1)).value=value[key]||'';
 updateLoginFields();
}
function loginDraft(){
 const form=projectForm;
 const result={enabled:projectField('loginEnabled').checked,username:projectField('loginUsername').value.trim(),url:projectField('loginURL').value.trim(),password:projectField('loginPassword').value,fixedCode:projectField('loginFixedCode').value,captchaMode:form.querySelector('[name=captchaMode]:checked')?.value||'fixed',captchaCharset:projectField('loginCaptchaCharset').value,captchaType:form.querySelector('[name=loginCaptchaType]:checked')?.value||'text',captchaDigits:Number(projectField('loginCaptchaDigits').value),clearPassword:projectField('loginClearPassword').checked,clearFixedCode:projectField('loginClearFixedCode').checked};
 for(const key of ['usernameSelector','passwordSelector','captchaInputSelector','captchaImageSelector','submitSelector','successSelector'])result[key]=projectField('login'+key[0].toUpperCase()+key.slice(1)).value.trim();
 const length=projectField('loginCaptchaLength').value.trim(),count=Number(length);
 if(/^\d{1,2}$/.test(length)&&count>=1&&count<=12)result.captchaLength=count;
 else if(length&&result.captchaMode==='local'&&result.captchaType!=='arithmetic'){projectField('loginCaptchaLength').focus();throw Error('验证码位数请填写 1 到 12 的整数；留空表示不校验位数');}
 return result;
}
projectField('loginEnabled').addEventListener('change',updateLoginFields);
$$('[name=captchaMode],[name=loginCaptchaType]').forEach(el=>el.addEventListener('change',updateLoginFields));
projectField('loginCaptchaCharset').addEventListener('change',updateLoginFields);projectField('loginCaptchaDigits').addEventListener('change',updateLoginFields);projectField('loginCaptchaLength').addEventListener('input',updateLoginFields);

// ---------- global settings ----------
let modelBusy=false,modelDirty=false;
const globalSettings=$('#global-settings-dialog');
const globalSettingsTrigger=$('#global-settings-trigger');
const modelForm=$('#model-settings-form');
const modelSave=$('#save-model-settings');
const modelField=name=>modelForm.elements.namedItem(name);
function modelDraft(){
 const result={};for(const role of ['planner','vision'])result[role]={baseURL:modelField(role+'BaseURL').value.trim(),model:modelField(role+'Model').value.trim(),apiKey:modelField(role+'Key').value,clearApiKey:modelField(role+'ClearKey').checked,family:role==='vision'?modelField('visionFamily').value.trim():'',timeoutMs:Number(modelField(role+'Timeout').value)*1000};
 return result;
}
function roleState(role,v){const el=$('#'+role+'-state');const ok=!!(v?.baseURL&&v?.model);el.className='badge '+(ok?(v.test&&!v.test.ok?'fail':'pass'):'block');el.textContent=ok?(v.test&&!v.test.ok?'连接失败':'已就绪'):'待配置';}
function displayModelSettings(settings){
 modelForm.reset();modelDirty=false;for(const role of ['planner','vision'])resetModelList(role);
 for(const role of ['planner','vision']){const v=settings[role];modelField(role+'BaseURL').value=v.baseURL||'';modelField(role+'Model').value=v.model||'';modelField(role+'Timeout').value=(v.timeoutMs||60000)/1000;modelField(role+'Key').placeholder=v.hasApiKey?'••••••••••••  已保存，留空沿用':'输入 API Key';$('#'+role+'-key-note').textContent=v.hasApiKey?'密钥已保存，不回显':'尚未配置密钥';if(role==='vision')modelField('visionFamily').value=v.family||'';const status=$('#'+role+'-test-result');status.className='model-test-result';status.textContent=v.test?(v.test.ok?'✓ ':'')+v.test.message+(v.test.at?' · '+fmtTime(v.test.at):''):(role==='planner'?'测试文本与 JSON 响应':'使用不含业务数据的测试图片');if(v.test)status.classList.add(v.test.ok?'success':'error');roleState(role,v);}
}
let modelRequest=null;
function setModelBusy(value){
 modelBusy=value;
 modelSave.disabled=value||modelForm.hidden;
 modelForm.querySelectorAll('input,button').forEach(el=>el.disabled=value&&!el.hasAttribute('data-close-models'));
 if(!value)modelForm.querySelectorAll('[data-get-models]').forEach(el=>el.textContent='获取模型');
}
function beginModelRequest(){closeModelList();const request=new AbortController();modelRequest=request;setModelBusy(true);return request;}
function finishModelRequest(request){if(modelRequest===request){modelRequest=null;setModelBusy(false);}}
async function loadPreferenceModels(){
 const status=$('#model-settings-load'),retry=$('#retry-model-settings');
 modelForm.hidden=true;
 status.hidden=false;
 status.textContent='正在加载模型配置…';
 retry.hidden=true;
 const request=beginModelRequest();
 try{
  const settings=await api('/api/model-settings',{signal:request.signal});
  if(request.signal.aborted)return;
  displayModelSettings(settings);
  $('#model-settings-message').textContent='';
  modelForm.hidden=false;
  status.hidden=true;
 }catch(error){
  if(!request.signal.aborted){status.textContent=error.message;retry.hidden=false;}
 }finally{finishModelRequest(request);}
}
function openGlobalSettings(){
 if(globalSettings.open)return;
 setMobileNavigation(false);
 globalSettings.showModal();
 globalSettings.querySelector('.project-modal-body').scrollTop=0;
 void loadPreferenceModels();
}
function closeGlobalSettings(){
 modelRequest?.abort();
 modelRequest=null;
 closeModelList();
 modelForm.reset();
 modelForm.hidden=true;
 setModelBusy(false);
 globalSettings.close();
 const returnFocus=globalSettingsTrigger.getClientRects().length?globalSettingsTrigger:$('#nav-toggle');
 returnFocus.focus();
}
globalSettingsTrigger.onclick=openGlobalSettings;
$('#global-settings-close').onclick=closeGlobalSettings;
$('#global-settings-done').onclick=closeGlobalSettings;
$('#retry-model-settings').onclick=loadPreferenceModels;
globalSettings.addEventListener('cancel',event=>{
 event.preventDefault();
 if(activeModelList){
  const role=activeModelList;
  closeModelList();
  modelField(role+'Model').focus();
 }else closeGlobalSettings();
});
modelForm.oninput=e=>{const changedRole=e.target.name?.match(/^(planner|vision)(BaseURL|Key|ClearKey)$/)?.[1];if(changedRole)resetModelList(changedRole);modelDirty=true;$('#model-settings-message').className='model-settings-message';$('#model-settings-message').textContent='有未保存的模型配置';for(const role of ['planner','vision']){$('#'+role+'-test-result').textContent='配置已修改，请重新测试';$('#'+role+'-test-result').className='model-test-result';}};
modelForm.onsubmit=async e=>{
 e.preventDefault();if(modelBusy||!modelForm.reportValidity())return;const message=$('#model-settings-message');const draft=modelDraft();const request=beginModelRequest();
 try{const settings=await api('/api/model-settings',{method:'PUT',body:JSON.stringify(draft),signal:request.signal});if(request.signal.aborted)return;displayModelSettings(settings);message.className='model-settings-message success';message.textContent='模型配置已保存，新任务立即使用；可点击测试连接进行验证。';await refresh();if(!request.signal.aborted)toast('模型配置已保存');}
 catch(e){if(!request.signal.aborted){message.className='model-settings-message error';message.textContent=e.message;}}finally{finishModelRequest(request);}
};
modelForm.querySelectorAll('[data-test-model]').forEach(button=>{button.onclick=async()=>{
 if(modelBusy||!modelForm.reportValidity())return;const role=button.dataset.testModel;const result=$('#'+role+'-test-result');const draft=modelDraft();result.className='model-test-result';result.textContent='正在连接并验证…';const request=beginModelRequest();
 try{const b=await api('/api/model-settings/test',{method:'POST',body:JSON.stringify({role,settings:draft}),signal:request.signal});if(request.signal.aborted)return;result.textContent=(b.ok?'✓ ':'')+b.message+(modelDirty?'（当前修改尚未保存）':'');result.classList.add(b.ok?'success':'error');}
 catch(e){if(!request.signal.aborted){result.classList.add('error');result.textContent=e.message;}}finally{finishModelRequest(request);}
};});
const modelLists={planner:[],vision:[]};let activeModelList=null,modelOptionIndex=-1;
function closeModelList(){
 for(const role of ['planner','vision']){$('#'+role+'-model-list').hidden=true;modelField(role+'Model').setAttribute('aria-expanded','false');modelField(role+'Model').removeAttribute('aria-activedescendant');$('[data-toggle-models='+role+']').setAttribute('aria-expanded','false');}
 activeModelList=null;modelOptionIndex=-1;
}
function resetModelList(role){if(activeModelList===role)closeModelList();modelLists[role]=[];$('#'+role+'-model-options').replaceChildren();const status=$('#'+role+'-model-list-status');status.textContent='';status.className='help model-list-status';}
function selectModel(role,name){const field=modelField(role+'Model');field.value=name;field.dispatchEvent(new Event('input',{bubbles:true}));closeModelList();field.focus();}
function renderModelOptions(role,query=''){
 const names=modelLists[role].filter(name=>name.toLowerCase().includes(query.trim().toLowerCase()));const list=$('#'+role+'-model-options');const current=modelField(role+'Model').value;modelOptionIndex=-1;modelField(role+'Model').removeAttribute('aria-activedescendant');
 list.replaceChildren(...names.map((name,index)=>{const option=document.createElement('button');option.type='button';option.className='model-option';option.id=role+'-option-'+index;option.setAttribute('role','option');option.setAttribute('aria-selected',String(name===current));option.tabIndex=-1;const text=document.createElement('span');text.textContent=name;const check=document.createElement('span');check.textContent=name===current?'✓':'';check.setAttribute('aria-hidden','true');option.append(text,check);option.onclick=()=>selectModel(role,name);return option;}));
 if(!names.length){const empty=document.createElement('p');empty.className='model-empty';empty.textContent='没有匹配的模型，可直接手动填写。';list.append(empty);}
 $('#'+role+'-model-count').textContent=query?'中转站共 '+modelLists[role].length+' 个模型 · 匹配 '+names.length+' 个':'中转站共 '+modelLists[role].length+' 个模型';
}
function openModelList(role,query=''){
 if(!modelLists[role].length||modelBusy)return;closeModelList();activeModelList=role;renderModelOptions(role,query);const panel=$('#'+role+'-model-list');panel.hidden=false;modelField(role+'Model').setAttribute('aria-expanded','true');$('[data-toggle-models='+role+']').setAttribute('aria-expanded','true');
 panel.scrollIntoView({block:'nearest'});
}
for(const role of ['planner','vision']){
 const field=modelField(role+'Model');
 field.addEventListener('input',()=>{if(modelLists[role].length)openModelList(role,field.value);});
 field.addEventListener('keydown',e=>{
  if(!['ArrowDown','ArrowUp','Enter'].includes(e.key))return;
  if(e.key==='Enter'){if(activeModelList!==role)return;e.preventDefault();const options=$('#'+role+'-model-options').querySelectorAll('[role=option]');if(options[modelOptionIndex])options[modelOptionIndex].click();return;}
  if(!modelLists[role].length)return;e.preventDefault();if(activeModelList!==role)openModelList(role);const options=[...$('#'+role+'-model-options').querySelectorAll('[role=option]')];if(!options.length)return;modelOptionIndex=modelOptionIndex<0?(e.key==='ArrowDown'?0:options.length-1):(modelOptionIndex+(e.key==='ArrowDown'?1:-1)+options.length)%options.length;options.forEach((el,i)=>el.classList.toggle('active',i===modelOptionIndex));const active=options[modelOptionIndex];field.setAttribute('aria-activedescendant',active.id);active.scrollIntoView({block:'nearest'});
 });
 $('[data-toggle-models='+role+']').onclick=()=>{if(activeModelList===role)closeModelList();else if(modelLists[role].length){openModelList(role);field.focus();}else $('[data-get-models='+role+']').click();};
 $('[data-close-models='+role+']').onclick=()=>{closeModelList();field.focus();};
}
document.addEventListener('pointerdown',e=>{if(activeModelList&&!e.target.closest('.model-name-field')?.contains($('#'+activeModelList+'-model-list')))closeModelList();});
document.addEventListener('focusin',e=>{if(activeModelList&&!e.target.closest('.model-name-field')?.contains($('#'+activeModelList+'-model-list')))closeModelList();});
$('#model-settings').addEventListener('keydown',e=>{if(e.key==='Escape'&&activeModelList){e.preventDefault();e.stopPropagation();const role=activeModelList;closeModelList();modelField(role+'Model').focus();}},true);
modelForm.querySelectorAll('[data-get-models]').forEach(button=>{button.onclick=async()=>{
 if(modelBusy)return;const role=button.dataset.getModels;const status=$('#'+role+'-model-list-status');const input=modelField(role+'BaseURL');
 if(!input.value.trim()){status.className='help model-list-status error';status.textContent='请先填写中转站 Base URL 和 API Key（无密钥接口可留空）。';input.focus();return;}if(!input.reportValidity())return;
 const draft=modelDraft()[role];resetModelList(role);status.textContent='正在获取模型列表…';const request=beginModelRequest();button.textContent='获取中…';
 try{const b=await api('/api/model-settings/models',{method:'POST',body:JSON.stringify({role,settings:draft}),signal:request.signal});if(request.signal.aborted)return;modelLists[role]=b.models;finishModelRequest(request);if(!b.models.length){status.textContent='中转站未返回可用模型，可以手动填写模型名称。';return;}status.textContent='已获取 '+b.models.length+' 个模型';openModelList(role);modelField(role+'Model').focus();}
 catch(e){if(!request.signal.aborted){status.className='help model-list-status error';status.textContent=e.message;}}
 finally{finishModelRequest(request);}
};});

// ---------- auth & start ----------
$('#auth-form').onsubmit=async e=>{e.preventDefault();try{await api('/session',{method:'POST',body:JSON.stringify({token:$('#token').value})});$('#auth').close();$('#token').value='';await refresh();await applyRoute();if(globalSettings.open&&modelForm.hidden&&!modelBusy)void loadPreferenceModels();}catch(e){toast(e.message);}};
// View handlers in the other deferred scripts are available once the document is ready.
document.addEventListener('DOMContentLoaded',()=>{
 refresh().then(applyRoute).catch(e=>toast(e.message));
 setInterval(()=>{if(document.visibilityState==='visible')refresh().catch(()=>{});},2500);
},{once:true});

// Case & script workbench: review each case's script, run or re-plan single cases, freeze versions per module.
// Loaded after app.js; uses its $, $$, api, esc, toast, refresh, project(), selected and view.
const wb={data:null,projectId:null,selected:new Set(),open:new Set(),busy:false,lastJobs:'',limit:100,loading:null};
const wbScriptLabels={pending:'待确认',confirmed:'已确认',excluded:'已排除',grounding:'定位待确认'};
const wbResultLabels={passed:'通过',repaired:'通过',failed:'失败',blocked:'未得出结论',interrupted:'中断'};
const wbResultClass={passed:'pass',repaired:'pass',failed:'fail',blocked:'block',interrupted:'stop'};
const wbSourceLabels={version:'版本脚本',workspace:'最新脚本',planned:'新规划',fixture:'示例计划',ai:'AI 执行'};
// AI-led projects (every real project): a case that neither passed nor failed says what it is.
const wbOutcomeLabels={unverifiable:'无法验证',review:'待确认',outdated:'用例需更新'};
const wbAI=()=>!!wb.data?.aiLed;
const wbActions={click:'点击',fill:'填写',select:'选择',press:'按键',goto:'打开',upload:'上传',captcha:'验证码',assertText:'检查文字',assertVisible:'检查可见',assertValue:'检查值',assertURL:'检查网址',aiAct:'视觉操作',aiAssert:'视觉检查'};
const wbTime=t=>t?fmtTime(t):'';
const exploreBadge=c=>c.origin==='explore'?'<span class="badge block case-explore">探索补充</span>':'';

async function loadWorkbench(force=false){
 const p=project();const panel=$('#workbench');
 if(!p||p.demo||!p.caseCount){panel.hidden=true;$('#case-preview').hidden=false;wb.data=null;wb.projectId=null;if(typeof renderDemoPreview==='function')renderDemoPreview();renderRunVersions();wbApplySource();return;}
 if(wb.projectId!==p.id){wb.selected.clear();wb.open.clear();wb.limit=100;}
 if(!force&&wb.projectId===p.id&&wb.data){renderWorkbench();return;}
 const id=p.id;panel.hidden=false;$('#case-preview').hidden=true;$('#wb-table').innerHTML=loadingState();const req=api('/api/projects/'+id+'/scripts');wb.loading=req;let data;
 try{data=await req;}catch(error){if(selected===id&&wb.loading===req)$('#wb-table').innerHTML=errorState(error.message,'data-wb-retry');return;}if(selected!==id||wb.loading!==req)return;
 wb.data=data;wb.projectId=id;panel.hidden=false;$('#case-preview').hidden=true;$('#case-preview').innerHTML='';renderWorkbench();
 if(typeof render==='function'){modulesKey='';renderScope();}
}
function wbStateOf(c){
 const s=c.script;const r=s?.lastResult?.status;
 if(wbAI())return {result:r?(r==='blocked'&&wbOutcomeLabels[s.lastResult.outcome]||wbResultLabels[r]||r):'未执行',resultClass:r?(wbResultClass[r]||'queue'):'queue',script:s?.status==='excluded'?'已排除':c.path?'记住了路径':'AI 现场测',scriptClass:s?.status==='excluded'?'excluded':c.path?'confirmed':''};
 return {result:r?(wbResultLabels[r]||r):'未执行',resultClass:r?(wbResultClass[r]||'queue'):'queue',script:s?.stale?'用例已变更':s?.status==='excluded'?'已排除':s?.steps?wbScriptLabels[s.status]:'无脚本',scriptClass:s?.stale?'stale':s?.status==='excluded'?'excluded':s?.steps?s.status:''};
}
function wbMatches(c){
 const module=$('#wb-module').value,status=$('#wb-status').value,q=$('#wb-search').value.trim().toLowerCase();
 if(module&&c.module!==module)return false;
 if(q&&!(c.id+' '+c.title).toLowerCase().includes(q))return false;
 if(!status)return true;const s=c.script,r=s?.lastResult?.status;
 if(wbAI()){if(status==='excluded')return s?.status==='excluded';if(status==='path')return !!c.path;if(status==='nopath')return !c.path&&s?.status!=='excluded';}
 if(status==='none')return !r;if(status==='stale')return !!s?.stale;
 if(['failed','blocked','passed'].includes(status))return status==='passed'?['passed','repaired'].includes(r):r===status;
 return s?.status===status&&!s?.stale&&(status==='excluded'||!!s?.steps);
}
function renderWorkbench(){
 const d=wb.data;if(!d)return;
 const moduleSelect=$('#wb-module'),current=moduleSelect.value;
 moduleSelect.innerHTML='<option value="">全部模块</option>'+d.modules.map(m=>'<option value="'+esc(m.name)+'">'+esc(m.name)+'</option>').join('');
 moduleSelect.value=d.modules.some(m=>m.name===current)?current:'';
 for(const id of [...wb.selected])if(!d.cases.some(c=>c.id===id))wb.selected.delete(id);
 const rows=d.cases.filter(wbMatches);const shown=rows.slice(0,wb.limit);
 if(wbAI()){const st=$('#wb-status');const want='<option value="">全部状态</option><option value="passed">最近通过</option><option value="failed">最近不符合</option><option value="blocked">未得出结论</option><option value="none">未执行</option><option value="path">记住了路径</option><option value="nopath">AI 现场测</option><option value="excluded">已排除</option>';if(st.dataset.mode!=='ai'){const v=st.value;st.innerHTML=want;st.dataset.mode='ai';st.value=[...st.options].some(o=>o.value===v)?v:'';}}
 const counts={pending:0,grounding:0,confirmed:0,failed:0};for(const c of d.cases){if(c.script?.steps&&c.script.status in counts&&!c.script.stale)counts[c.script.status]++;if(['failed','blocked'].includes(c.script?.lastResult?.status))counts.failed++;}
 const status=$('#wb-status').value;
 const chip=(cls,label,n,value)=>'<button type="button" class="chip '+cls+(status===value?' on':'')+'" data-status="'+value+'">'+label+' <b>'+n+'</b></button>';
 const ai=wbAI(),n=f=>d.cases.filter(f).length,last=c=>c.script?.lastResult?.status;
 $('#wb-summary').innerHTML=ai?chip('','共',d.cases.length,'')+chip('c-confirmed','最近通过',n(c=>['passed','repaired'].includes(last(c))),'passed')+chip('c-failed','最近不符合',n(c=>last(c)==='failed'),'failed')+chip('c-pending','未得出结论',n(c=>last(c)==='blocked'),'blocked')+chip('','未执行',n(c=>!last(c)),'none')+chip('','记住了路径',n(c=>!!c.path),'path')+(rows.length!==d.cases.length?'<span class="showing">筛选出 '+rows.length+' 条</span>':''):chip('','共',d.cases.length,'')+chip('c-pending','脚本待确认',counts.pending,'pending')+chip('c-grounding','定位待确认',counts.grounding,'grounding')+chip('c-confirmed','已确认',counts.confirmed,'confirmed')+chip('c-failed','最近失败或未得出结论',counts.failed,'failed')+(rows.length!==d.cases.length?'<span class="showing">筛选出 '+rows.length+' 条</span>':'');
 const allChecked=shown.length&&shown.every(c=>wb.selected.has(c.id));const someChecked=shown.some(c=>wb.selected.has(c.id));
 $('#wb-table').innerHTML=rows.length?'<table><thead><tr><th class="ck"><input type="checkbox" id="wb-all" aria-label="选择当前列表全部用例" '+(allChecked?'checked':'')+'></th><th>用例</th><th>最近结果</th><th>'+(wbAI()?'执行方式':'脚本')+'</th><th class="r">操作</th></tr></thead><tbody>'+shown.map(wbRow).join('')+'</tbody></table>':'<div class="empty-box"><b>没有符合筛选条件的用例</b>换一个模块或状态试试</div>';
 const all=$('#wb-all');if(all)all.indeterminate=!allChecked&&someChecked;
 $('#wb-more').hidden=rows.length<=shown.length;$('#wb-more').innerHTML='已显示 '+shown.length+' / '+rows.length+' 条<button type="button" class="btn sm" data-more>再显示 '+Math.min(200,rows.length-shown.length)+' 条</button>';
 // AI-led projects have no scripts to confirm or version; "重新测试" drops the remembered path.
 $('[data-bulk=confirm]').hidden=wbAI();$('[data-bulk=replan]').textContent=wbAI()?'重新测试（不用上次路径）':'重新规划并执行';$('#wb-version-list').closest('details').hidden=wbAI();
 $('#wb-bulk').hidden=!wb.selected.size;$('#wb-selected').textContent='已选 '+wb.selected.size+' 条';
 renderVersions();renderRunVersions();wbApplySource();
}
function wbRow(c){
 const st=wbStateOf(c),s=c.script,r=s?.lastResult,open=wb.open.has(c.id);
 const resSub=r?(r.status==='blocked'&&r.error?esc(r.error.replace(/^Error: /,'').replace(/^BLOCKED: /,'').slice(0,40)):esc(wbTime(r.at))+(r.source&&!wbAI()?' · '+esc(wbSourceLabels[r.source]||r.source):''))+(r.reportURL&&r.status!=='blocked'?' · <a href="'+esc(r.reportURL)+'" target="_blank" rel="noopener">报告 ↗</a>':''):'';
 const id=esc(c.id);const ops=[];
 if(wbAI()){ops.push('<button type="button" class="btn sm" data-op="toggle" data-id="'+id+'">查看详情</button>');
  if(s?.status==='excluded')ops.push('<button type="button" class="btn sm" data-op="include" data-id="'+id+'">恢复</button>');
  else{if(c.path)ops.push('<button type="button" class="btn sm" data-op="replan" data-id="'+id+'" title="不照上次的路径走，由 AI 重新测">重新测试</button>');ops.push('<button type="button" class="btn sm" data-op="run" data-id="'+id+'">执行</button>');if(open)ops.push('<button type="button" class="btn sm" data-op="exclude" data-id="'+id+'">排除</button>');}
 }else{
 ops.push('<button type="button" class="btn sm" data-op="toggle" data-id="'+id+'">查看详情</button>');
 if(s?.status==='excluded')ops.push('<button type="button" class="btn sm" data-op="include" data-id="'+id+'">恢复</button>');
 else{
  if(s?.steps)ops.push('<button type="button" class="btn sm" data-op="replan" data-id="'+id+'">重新规划</button>');
  ops.push('<button type="button" class="btn sm" data-op="run" data-id="'+id+'">执行</button>');
  if(s?.status==='grounding')ops.push('<button type="button" class="btn sm primary" data-op="accept-grounding" data-id="'+id+'">采用新定位</button>');
  else if(s?.steps&&s.status==='pending'&&!s.stale)ops.push('<button type="button" class="btn sm'+(open?' primary':'')+'" data-op="confirm" data-id="'+id+'">确认</button>');
  if(open||!s?.steps)ops.push('<button type="button" class="btn sm" data-op="exclude" data-id="'+id+'">排除</button>');
 }
 }
 return '<tr class="wb-row'+(wb.selected.has(c.id)?' selected':'')+(s?.status==='excluded'?' excluded':'')+(open?' open':'')+'"><td class="ck"><input type="checkbox" data-select="'+id+'" aria-label="选择 '+id+'" '+(wb.selected.has(c.id)?'checked':'')+'></td>'
  +'<td class="case"><div class="case-t" title="'+esc(c.title)+'"><code>'+id+'</code><span>'+esc(c.title)+'</span>'+exploreBadge(c)+'</div><span class="s">'+esc(c.module)+' · '+c.expectations.length+' 项预期</span></td>'
  +'<td class="res"><span class="badge '+st.resultClass+'">'+esc(st.result)+'</span>'+(resSub?'<span class="s">'+resSub+'</span>':'')+'</td>'
  +'<td class="scr"><span class="sb '+st.scriptClass+'">'+esc(st.script)+'</span>'+(wbAI()?(c.path?'<span class="s">'+c.path.steps.length+' 步 · '+esc(wbTime(c.path.at))+'</span>':''):s?.steps?'<span class="s">'+s.steps.length+' 步'+(s.updatedAt?' · '+esc(wbTime(s.updatedAt)):'')+'</span>':'')+'</td>'
  +'<td class="opc"><div class="ops">'+ops.join('')+'</div></td></tr>'+(open?'<tr class="wb-detail"><td class="ck"></td><td colspan="4">'+wbDetail(c)+'</td></tr>':'');
}
function wbDetail(c){
 const s=c.script;const r=s?.lastResult;
 if(wbAI()){const doLabel={click:'点击',fill:'填写',select:'选择',press:'按键',hover:'悬停',goto:'打开',wait:'等待',scroll:'滚动',check:'核对',upload:'上传'};
  return '<div class="detail"><div><h4>用例原文</h4><p class="pre">'+esc(c.instructions)+'</p>'+(c.preconditions?'<h4 class="mt">前置条件</h4><p class="pre">'+esc(c.preconditions)+'</p>':'')+'<h4 class="mt">预期</h4><ul class="expect">'+c.expectations.map(e=>'<li><b>'+esc(e.id)+'</b>'+esc(e.text)+'</li>').join('')+'</ul></div>'
   +'<div><h4>上次跑通的路径'+(c.path?'（'+c.path.steps.length+' 步）':'')+'</h4>'+(c.path?'<p class="muted">下次执行先照这条路径走，不调用模型；页面变了走不通时，由 AI 接着现场测。</p><ol class="steps">'+c.path.steps.map(x=>'<li><span class="act">'+esc(doLabel[x.do]||x.do)+'</span><span>'+esc(x.why)+'</span></li>').join('')+'</ol>':'<p class="muted">还没有跑出过结论，执行时由 AI 读用例现场测。</p>')
   +(r?.error?'<div class="note '+(r.status==='failed'?'err':'warn')+' mt"><b>最近结论</b> '+esc(r.error)+'</div>':'')+'</div></div>';}
 return '<div class="detail"><div><h4>用例原文</h4><p class="pre">'+esc(c.instructions)+'</p>'+(c.preconditions?'<h4 class="mt">前置条件</h4><p class="pre">'+esc(c.preconditions)+'</p>':'')+'<h4 class="mt">预期</h4><ul class="expect">'+c.expectations.map(e=>'<li><b>'+esc(e.id)+'</b>'+esc(e.text)+'</li>').join('')+'</ul></div>'
  +'<div><h4>脚本'+(s?.steps?'（'+s.steps.length+' 步）':'')+'</h4>'
  +(s?.steps?'<ol class="steps">'+s.steps.map((step,i)=>{const g=s.grounded?.find(x=>x.index===i);return '<li><span class="act">'+esc(wbActions[step.action]||step.action)+'</span><span>'+esc(step.description)+(step.expectationId?'<em>'+esc(step.expectationId)+'</em>':'')+(step.target?'<code>'+esc(step.target)+'</code>':'')+(step.value!==undefined&&step.action!=='fill'?'<code>'+esc(step.value)+'</code>':'')+(step.prompt?' <span class="muted">'+esc(step.prompt)+'</span>':'')+'</span>'+(g?'<span class="gr">回归时定位找不到，已改用 <code>'+esc(g.chosen)+'</code>（'+esc(g.problem)+'），采用后写回脚本和当前版本</span>':'')+'</li>';}).join('')+'</ol>':'<p class="muted">还没有脚本。点击“执行”或“重新规划”生成。</p>')
  +(s?.data?.length?'<p class="muted mt8">执行时生成测试数据：'+s.data.map(x=>esc(x.name+(x.format?'.'+x.format:''))).join('、')+'</p>':'')
  +(s?.stale?'<div class="note warn mt">用例内容已变更，这份脚本不会再回放，请重新规划。</div>':'')
  +(r?.error?'<div class="note err mt"><b>最近错误</b> '+esc(r.error.replace(/^Error: /,''))+'</div>':'')+'</div></div>';
}
function renderVersions(){
 const d=wb.data;const filtered=!!$('#wb-module').value;const visible=filtered?d.modules.filter(m=>m.name===$('#wb-module').value):d.modules;
 // With many modules, only those with versions or confirmed scripts are listed; the rest are one filter away.
 const active=m=>m.versions.length||d.cases.some(c=>c.module===m.name&&c.script?.status==='confirmed'&&!c.script.stale);
 const list=filtered?visible:visible.length>6?visible.filter(active):visible;
 $('#wb-version-list').innerHTML=list.map(m=>{
  const cases=d.cases.filter(c=>c.module===m.name),confirmed=cases.filter(c=>c.script?.status==='confirmed'&&!c.script.stale).length;
  const cur=m.versions.find(v=>v.id===m.selected);
  const options='<option value="">不用版本（用最新脚本）</option>'+m.versions.slice().reverse().map(v=>'<option value="'+esc(v.id)+'" '+(m.selected===v.id?'selected':'')+'>v'+v.number+' · '+v.count+' 条'+(v.note?' · '+esc(v.note):'')+'</option>').join('');
  return '<div class="ver"><div class="ver-h"><b title="'+esc(m.name)+'">'+esc(m.name)+'</b>'+(cur?'<span class="badge pass plain">回放 v'+cur.number+'</span>':'')+'<span class="muted">'+cases.length+' 条 · 已确认 '+confirmed+'</span></div>'
   +(m.versions.length?'<label class="sel"><span>执行版本</span><select data-version-select="'+esc(m.name)+'" aria-label="'+esc(m.name)+' 的执行版本">'+options+'</select></label>':'')
   +(m.versions.length?'<div class="hist">'+m.versions.slice().reverse().slice(0,4).map(v=>'<div><span>v'+v.number+'</span><span>'+esc(wbTime(v.createdAt))+'</span><span class="nt">'+esc(v.note||'无备注')+'</span>'+(m.selected===v.id?'<span class="cur">使用中</span>':'<button type="button" data-version-delete="'+esc(v.id)+'" data-module="'+esc(m.name)+'">删除</button>')+'</div>').join('')+'</div>':'<p class="muted empty">还没有版本，回归时用最新脚本。</p>')
   +'<form class="ver-save" data-version-save="'+esc(m.name)+'"><input class="input" name="note" maxlength="200" placeholder="新版本备注，如：'+esc(new Date().getMonth()+1+'-'+new Date().getDate())+' 基线" aria-label="新版本备注"><button type="submit" class="btn sm" '+(confirmed?'':'disabled title="先确认脚本再保存版本"')+'>保存为新版本</button></form></div>';
 }).join('')+(visible.length>list.length?'<p class="ver-more">'+(list.length?'另有 ':'')+(visible.length-list.length)+' 个模块还没有确认的脚本或版本。确认脚本后在这里保存版本；也可以用上方「模块」筛选单个模块。</p>':'');
}
function renderWbExplore(){
 const box=$('#wb-explore-summary');if(!box)return;
 const e=typeof ex!=='undefined'&&ex.projectId===selected?ex.data:null;const last=e?.lastRun;
 box.innerHTML='<p class="t2 sm-text">平台扫描菜单、逐页测试，按测试点逐次补齐覆盖，和这里的导入用例分开管理。</p>'
  +(last?'<div class="xs-stats"><div class="xs-stat"><b>'+last.pages+'</b><span>页面</span></div><div class="xs-stat"><b>'+e.scenarios.filter(s=>s.status==='active').length+'</b><span>已测场景</span></div><div class="xs-stat"><b class="'+(last.problems?'down':'')+'">'+last.problems+'</b><span>问题</span></div></div>':'<p class="muted sm-text my">还没有探索过。</p>')
  +'<a class="btn full" href="#/p/'+encodeURIComponent(selected)+'/explore">打开 AI 自动探索 →</a>';
}
function renderRunVersions(){
 const el=$('#run-versions');if(!el)return;const d=runScopeRequest?.data||(wb.projectId===selected?wb.data:null);
 if(!d||runDialogMode==='explore'){el.hidden=true;return;}
 const chosen=$$('[name=module]:checked').map(x=>x.value);
 const inScope=d.modules.filter(m=>chosen.includes(m.name));
 const versioned=inScope.filter(m=>m.versions.some(v=>v.id===m.selected)).map(m=>{const v=m.versions.find(v=>v.id===m.selected);return esc(m.name)+'：v'+v.number+(v.note?'「'+esc(v.note)+'」':'')+'直接回放';});
 if(d.aiLed){const cs=d.cases.filter(c=>chosen.includes(c.module)&&c.script?.status!=='excluded');const withPath=cs.filter(c=>c.path).length;
  el.hidden=!cs.length;el.innerHTML='<b>执行方式</b>'+(withPath?withPath+' 条用例照上次跑通的路径走（不调用模型，更快）；':'')+(cs.length-withPath?(cs.length-withPath)+' 条由 AI 读用例现场测。':'')+(withPath?'<br>路径走不通时，由 AI 接着现场测。':'');return;}
 const others=inScope.length-versioned.length;
 el.hidden=!inScope.length;el.innerHTML='<b>脚本来源</b>'+versioned.join('<br>')+(others?(versioned.length?'<br>其余 ':'')+others+' 个模块：已有脚本直接回放，缺少的现场规划':'');
}

async function wbCall(route,body,method='POST'){
 if(wb.busy)return;wb.busy=true;
 try{const p=project();const result=await api('/api/projects/'+p.id+route,{method,body:JSON.stringify(body)});if(result?.cases&&result?.modules){wb.data=result;renderWorkbench();modulesKey='';renderScope();}return result;}
 finally{wb.busy=false;}
}
async function wbRun(caseIds,replan){
 const job=await wbCall('/run',{caseIds,replan});if(!job)return;activeJob=job.id;await refresh();
 toast((replan?(wbAI()?'已加入队列：重新测试（不用上次路径） ':'已加入队列：重新规划并执行 '):'已加入队列：执行 ')+caseIds.length+' 条用例');
}
async function wbReview(caseIds,action){
 await wbCall('/scripts/review',{caseIds,action});
 toast({confirm:'已确认 ',exclude:'已排除 ',include:'已恢复 ',reset:'已清空 '}[action]+caseIds.length+' 条');
}
$('#wb-table').addEventListener('click',async e=>{
 const op=e.target.closest('[data-op]');if(!op)return;const id=op.dataset.id;
 try{
  if(op.dataset.op==='toggle'||op.dataset.op==='more'){await wbRead(id);return;}
  if(op.dataset.op==='run'||op.dataset.op==='replan'){await wbRun([id],op.dataset.op==='replan');return;}
  if(op.dataset.op==='accept-grounding'){await wbCall('/scripts/accept-grounding',{caseId:id});toast('已采用新定位，并写回当前版本');return;}
  await wbReview([id],op.dataset.op);
 }catch(error){toast(error.message);}
});
$('#wb-table').addEventListener('change',e=>{
 if(e.target.id==='wb-all'){for(const c of wb.data.cases.filter(wbMatches).slice(0,wb.limit))e.target.checked?wb.selected.add(c.id):wb.selected.delete(c.id);renderWorkbench();return;}
 const id=e.target.dataset.select;if(!id)return;e.target.checked?wb.selected.add(id):wb.selected.delete(id);renderWorkbench();
});
$('#wb-more').addEventListener('click',e=>{if(e.target.closest('[data-more]')){wb.limit+=200;renderWorkbench();}});
$('#wb-summary').addEventListener('click',e=>{const b=e.target.closest('[data-status]');if(!b)return;$('#wb-status').value=$('#wb-status').value===b.dataset.status?'':b.dataset.status;wb.limit=100;renderWorkbench();});
$('#wb-bulk').addEventListener('click',async e=>{
 const action=e.target.closest('[data-bulk]')?.dataset.bulk;if(!action)return;const ids=[...wb.selected];
 if(action==='clear'){wb.selected.clear();renderWorkbench();return;}
 try{if(action==='run'||action==='replan')await wbRun(ids,action==='replan');else await wbReview(ids,action);wb.selected.clear();renderWorkbench();}catch(error){toast(error.message);}
});
for(const id of ['#wb-module','#wb-status'])$(id).addEventListener('change',()=>{wb.limit=100;renderWorkbench();});
let wbSearchTimer;$('#wb-search').addEventListener('input',()=>{clearTimeout(wbSearchTimer);wbSearchTimer=setTimeout(()=>{wb.limit=100;renderWorkbench();},120);});
$('#wb-version-list').addEventListener('change',async e=>{
 const module=e.target.dataset.versionSelect;if(!module)return;
 try{await wbCall('/versions/select',{module,versionId:e.target.value||null});toast(e.target.value?'回归将回放所选版本':'回归将使用最新脚本');}catch(error){toast(error.message);await loadWorkbench(true);}
});
$('#wb-version-list').addEventListener('submit',async e=>{
 e.preventDefault();const module=e.target.dataset.versionSave;if(!module)return;
 try{await wbCall('/versions',{module,note:e.target.elements.note.value});toast('已保存「'+module+'」的新版本，并设为执行版本');}catch(error){toast(error.message);}
});
$('#wb-version-list').addEventListener('click',async e=>{
 const button=e.target.closest('[data-version-delete]');if(!button)return;
 if(!confirm('删除这个版本？删除后无法恢复，工作区里的脚本不受影响。'))return;
 try{await wbCall('/versions/'+encodeURIComponent(button.dataset.versionDelete)+'?module='+encodeURIComponent(button.dataset.module),{},'DELETE');toast('版本已删除');}catch(error){toast(error.message);}
});

// Definition and execution evidence are separate documents: never join steps by their current index.
const reader={id:null,tab:'definition',job:null,result:null,error:'',request:0};
let librarySource='import';
const caseReader=document.createElement('dialog');caseReader.id='case-reader';caseReader.className='case-reader';caseReader.setAttribute('aria-label','自动化测试详情');document.body.append(caseReader);
function wbSafeReport(job,file){
 if(!job||!file)return '';const parts=String(file).replaceAll('\\','/').split('/');
 if(parts.some(p=>p==='..'||p==='.')||String(file).startsWith('/')||/^[a-z]+:/i.test(file))return '';
 return '/reports/'+encodeURIComponent(job)+'/'+parts.map(encodeURIComponent).join('/');
}
function wbReadStep(step,i,test,executed=false,job){
 const assertion=/^assert|^aiAssert$/.test(step.action)||!!step.expectationId;
 const expected=(test.expectations||[]).find(e=>e.id===step.expectationId)?.text;
 const status=executed?(wbResultLabels[step.status]||({skipped:'跳过',unexecuted:'未执行'}[step.status])||'未记录结果'):'';
 const shot=executed?wbSafeReport(job,step.screenshot):'';
 const technical=[step.target&&'定位：'+(typeof step.target==='string'?step.target:JSON.stringify(step.target)),step.value!==undefined&&step.action!=='fill'&&'参数：'+step.value,step.grounding&&'定位修正：'+JSON.stringify(step.grounding)].filter(Boolean);
 return '<li class="reader-step '+(assertion?'is-assert':'')+'"><div class="reader-step-top"><span class="reader-number">'+(i+1)+'</span><span class="reader-kind">'+(assertion?'断言':'操作')+'</span><b>'+esc(step.description||wbActions[step.action]||step.action)+'</b>'+(executed?'<span class="badge '+(wbResultClass[step.status]||'queue')+'">'+esc(status)+'</span>':'')+'</div>'
  +(expected?'<div class="reader-expect"><span>预期结果</span>'+esc(expected)+'</div>':'')
  +(executed&&step.inputValue!==undefined?'<p class="reader-input">实际输入：'+esc(step.inputValue)+'</p>':'')
  +(step.error?'<div class="reader-error"><b>失败说明</b><p>'+esc(step.error)+'</p></div>':'')
  +(executed?'<div class="reader-step-foot"><span class="muted">'+(step.durationMs!==undefined?fmtDur(step.durationMs):'耗时未记录')+'</span>'+(shot?'<a data-evidence href="'+esc(shot)+'" target="_blank" rel="noopener">查看截图</a>':'<span class="muted">未采集截图</span>')+'</div>'+(shot?'<details class="reader-shot"><summary>展开步骤截图</summary><a href="'+esc(shot)+'" target="_blank" rel="noopener"><img src="'+esc(shot)+'" alt="第 '+(i+1)+' 步执行截图" loading="lazy"></a></details>':''):'')
  +(technical.length?'<details class="reader-tech"><summary>技术细节</summary><pre>'+esc(technical.join('\n'))+'</pre></details>':'')+'</li>';
}
function wbRenderReader(){
 const c=wb.data?.cases.find(c=>c.id===reader.id);if(!c)return;
 const script=c.script,st=wbStateOf(c),r=reader.result;
 let body='';
 const ai=wbAI(),doLabel={click:'点击',fill:'填写',select:'选择',press:'按键',hover:'悬停',goto:'打开',wait:'等待',scroll:'滚动',check:'核对',upload:'上传'};
 if(reader.tab==='definition'&&ai)body=(c.preconditions?'<div class="reader-pre"><b>前置条件</b><p>'+esc(c.preconditions)+'</p></div>':'')+(c.path?'<div class="reader-section-head"><h3>上次跑通的路径</h3><span class="muted">'+c.path.steps.length+' 步 · '+esc(wbTime(c.path.at))+'</span></div><p class="muted">下次执行先照这条路径走，不调用模型；页面变了走不通时，由 AI 接着现场测。</p><ol class="reader-steps">'+c.path.steps.map((x,i)=>'<li class="reader-step'+(x.do==='check'?' is-assert':'')+'"><div class="reader-step-top"><span class="reader-number">'+(i+1)+'</span><span class="reader-kind">'+esc(doLabel[x.do]||x.do)+'</span><b>'+esc(x.why)+'</b></div></li>').join('')+'</ol>':'<div class="empty-box"><b>还没有跑出过结论</b>执行时由 AI 读用例现场测；跑出结论后，这里显示它走过的路径。</div>');
 else if(reader.tab==='definition')body=(script?.stale?'<div class="note warn">用例已更新，当前脚本需要重新规划。</div>':'')+(c.preconditions?'<div class="reader-pre"><b>前置条件</b><p>'+esc(c.preconditions)+'</p></div>':'')+(script?.steps?.length?'<div class="reader-section-head"><h3>自动化步骤</h3><span class="muted">'+script.steps.length+' 步 · '+script.steps.filter(s=>/^assert|^aiAssert$/.test(s.action)||s.expectationId).length+' 项断言</span></div><ol class="reader-steps">'+script.steps.map((s,i)=>wbReadStep(s,i,c)).join('')+'</ol>':'<div class="empty-box"><b>尚未生成自动化步骤</b>执行用例后可查看生成的操作与断言。</div>')+(script?.data?.length?'<div class="reader-pre"><b>测试数据</b><p>'+script.data.map(d=>esc(d.name+(d.format?' · '+d.format:''))).join('、')+'</p></div>':'');
 else if(reader.tab==='original')body='<div class="reader-original"><h3>上传的功能用例</h3><p class="muted">'+esc(project()?.filename||'导入文件')+(c.origin?' · '+(exploreBadge(c)||esc(c.origin)):'')+'</p>'+(c.preconditions?'<h4>前置条件</h4><p>'+esc(c.preconditions)+'</p>':'')+'<h4>测试步骤</h4><p>'+esc(c.instructions)+'</p><h4>预期结果</h4><ul>'+(c.expectations||[]).map(e=>'<li>'+esc(e.text)+'</li>').join('')+'</ul></div>';
 else if(reader.error)body='<div class="empty-box"><b>无法读取执行证据</b>'+esc(reader.error)+'<button type="button" class="btn sm" data-reader-retry>重试</button></div>';
 else if(reader.job===undefined)body='<div class="empty-box">正在读取执行报告…</div>';
 else if(!r)body='<div class="empty-box"><b>暂无可用的逐步执行记录</b>'+(script?.lastResult?.error?esc(script.lastResult.error):'执行记录中未提供此用例的报告。')+'</div>';
 else{const attempt=r.attempts?.at(-1);body='<div class="reader-run-meta"><span class="badge '+(wbResultClass[r.status]||'queue')+'">'+esc(r.status==='blocked'&&wbOutcomeLabels[r.outcome]||wbResultLabels[r.status]||r.status)+'</span><b>执行 #'+esc(reader.job?.number||'')+'</b><span class="muted">'+esc(fmtTime(reader.job?.createdAt))+'</span><a class="link" href="#/p/'+encodeURIComponent(selected)+'/report/'+encodeURIComponent(reader.job.id)+'" data-reader-report>完整报告</a></div>'+(r.error?'<div class="reader-error"><b>'+(r.status==='blocked'&&wbOutcomeLabels[r.outcome]?'说明':['blocked','interrupted'].includes(r.status)?'无法完成执行':'失败说明')+'</b><p>'+esc(r.error)+'</p></div>':'')+'<ol class="reader-steps">'+(attempt?.steps||[]).map((s,i)=>wbReadStep(s,i,r.test,true,reader.job.id)).join('')+'</ol>'+(!attempt?.steps?.length?'<div class="empty-box">本次没有执行步骤</div>':'');}
 caseReader.innerHTML='<header class="reader-header"><div><span class="muted">'+esc(c.module)+' · '+esc(c.id)+'</span><h2>'+esc(c.title)+'</h2></div><button type="button" class="reader-close" data-reader-close aria-label="关闭用例详情">×</button></header><nav class="reader-tabs" aria-label="用例详情视图">'+[['definition','操作与断言'],['execution','最近执行'],['original','原始用例']].map(([v,l])=>'<button type="button" data-reader-tab="'+v+'" aria-pressed="'+(reader.tab===v)+'" class="'+(reader.tab===v?'active':'')+'">'+l+'</button>').join('')+'</nav><div class="reader-body">'+body+'</div><footer class="reader-footer"><span class="sb '+st.scriptClass+'">'+esc(st.script)+'</span>'+(!ai&&script?.status==='pending'&&!script.stale?'<button type="button" class="btn" data-reader-review>确认脚本</button>':'')+'<button type="button" class="btn primary" data-reader-run>执行此用例</button></footer>';
 caseReader.querySelector('.reader-header h2').insertAdjacentHTML('afterend',exploreBadge(c));
}
async function wbRead(id){
 reader.id=id;reader.tab='definition';reader.result=null;reader.job=null;reader.error='';reader.request++;wbRenderReader();if(!caseReader.open)caseReader.showModal();
}
async function wbReadEvidence(){
 const c=wb.data?.cases.find(c=>c.id===reader.id),jobId=c?.script?.lastResult?.jobId;if(!jobId){reader.job=null;wbRenderReader();return;}
 const request=++reader.request;reader.job=undefined;reader.result=null;reader.error='';wbRenderReader();
 try{const d=await api('/api/jobs/'+encodeURIComponent(jobId)+'/detail');if(request!==reader.request)return;reader.job=d.job;reader.result=d.job?.projectId===selected?d.report?.results?.find(x=>x.test.id===reader.id)||null:null;}
 catch(e){if(request!==reader.request)return;reader.error=e.message==='任务不存在'?'这次执行的记录已经删除。':e.message;reader.job=null;}wbRenderReader();
}
caseReader.addEventListener('click',async e=>{
 const t=e.target.closest('button,[data-reader-report]');if(!t)return;
 try{if(t.hasAttribute('data-reader-close')||t.hasAttribute('data-reader-report')){reader.request++;caseReader.close();return;}
  if(t.dataset.readerTab){reader.tab=t.dataset.readerTab;if(reader.tab==='execution'&&!reader.result)await wbReadEvidence();else wbRenderReader();return;}
  if(t.hasAttribute('data-reader-retry'))await wbReadEvidence();
  if(t.hasAttribute('data-reader-run')){t.disabled=true;await wbRun([reader.id],false);caseReader.close();}
  if(t.hasAttribute('data-reader-review')){t.disabled=true;await wbReview([reader.id],'confirm');wbRenderReader();}
 }catch(err){toast(err.message);t.disabled=false;}
});
caseReader.addEventListener('close',()=>reader.request++);
function wbApplySource(){
 const ai=librarySource==='ai';$('#wb-ai').hidden=!ai;$('#upload-zone').hidden=ai;$('#workbench').hidden=ai||!wb.data;$('#case-preview').hidden=ai||!!wb.data;
 $$('[data-library-source]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.librarySource===librarySource)));
 $('#library-count').textContent=ai?'已保存的 AI 用例':project()?.caseCount?project().caseCount+' 条上传用例':'';
 if(ai&&aiLibraryProject!==selected)wbLoadAI();
}
let aiLibraryRequest=0,aiLibraryProject=null;
async function wbLoadAI(){
 const p=project(),id=selected,request=++aiLibraryRequest;aiLibraryProject=id;const box=$('#wb-ai');box.innerHTML='<div class="empty-box">正在读取助手记录…</div>';
 if(!p||p.demo){box.innerHTML='<div class="empty-box"><b>暂无 AI 助手用例</b>尚未保存任何助手用例。</div>';return;}
 try{const assets=await workspaceAPI('/api/projects/'+encodeURIComponent(id)+'/cases/assets');if(selected!==id||request!==aiLibraryRequest)return;
  const cases=(assets.cases||assets.items||[]).filter(c=>c.source==='ai');
  box.innerHTML='<div class="library-notice"><b>已保存的 AI 用例</b><a class="btn sm" href="#/p/'+encodeURIComponent(id)+'/chat">打开 AI 助手</a></div>'+(cases.length?cases.map(c=>'<div class="ai-library-item"><div class="ai-library-body"><b>'+esc(c.title)+'</b><p>内容：'+esc(c.status==='confirmed'?'已确认':c.status==='excluded'?'已排除':'待确认')+'</p>'+workspaceStatus(c)+(c.readiness?.reason?'<p>'+esc(c.readiness.reason)+'</p>':'')+'<button class="btn sm" data-workspace-case="'+esc(c.id)+'" data-project="'+esc(id)+'">查看详情</button> '+(c.status==='pending'?'<button class="btn sm" data-ai-confirm="'+esc(c.id)+'" data-project="'+esc(id)+'">确认内容</button>':'')+'</div></div>').join(''):'<div class="empty-box"><b>尚未保存 AI 用例</b><a href="#/p/'+encodeURIComponent(id)+'/chat">打开 AI 助手保存候选用例</a></div>');
  box.querySelectorAll('.ai-library-body>b').forEach((title,i)=>title.insertAdjacentHTML('afterend',exploreBadge(cases[i])));
  $('#library-count').textContent=cases.length+' 条已保存 AI 用例';
 }catch(e){if(selected===id&&request===aiLibraryRequest)box.innerHTML='<div class="note err">读取失败：'+esc(e.message)+'</div>';}
}
$$('[data-library-source]').forEach(b=>b.onclick=()=>{librarySource=b.dataset.librarySource;wb.selected.clear();$('#wb-bulk').hidden=true;if(librarySource==='ai')aiLibraryProject=null;wbApplySource();});
document.addEventListener('click',e=>{const a=e.target.closest('[data-ai-session]');if(a)sessionStorage.setItem('rl-open-session',JSON.stringify({project:selected,session:a.dataset.aiSession}));});

// Platform-level views consume the asset contract; legacy project workflows remain separate.
const workspace={key:'',data:null,error:'',loading:false,request:0,page:1,project:'',source:'',q:'',module:'',status:'',type:'',from:'',to:'',assetView:'',picked:new Set(),scopes:new Map(),submitting:false,requestId:null,targets:[]};
const workspaceNames={none:'待生成自动化',pending:'待审核',confirmed:'已确认',stale:'内容已变更',excluded:'已排除',grounding:'定位待确认'};
const workspaceDialog=document.createElement('dialog');workspaceDialog.className='workspace-dialog';workspaceDialog.setAttribute('aria-label','测试工作区详情');document.body.append(workspaceDialog);
let workspaceDetailRequest=0;
workspaceDialog.addEventListener('close',()=>{workspaceDetailRequest++;workspaceDialog.classList.remove('workspace-case-drawer');});
window.addEventListener('hashchange',()=>{if(route().workspace!=='library')document.body.classList.remove('library-shell');});
async function workspaceAPI(url,options={}){
 const response=await fetch(url,{...options,headers:{'Content-Type':'application/json',...options.headers}});
 if(response.status===404)throw Error('接口尚未就绪，请等待用例资产服务接入。');
 const data=await response.json();if(!response.ok){if(response.status===401&&!$('#auth').open)$('#auth').showModal();throw Error((data.error||'请求失败')+(data.details?.length?'：'+data.details.map(d=>[d.projectId,d.caseId,d.reason].filter(Boolean).join(' · ')).join('；'):''));}if(!data.items){if(Array.isArray(data.records))data.items=data.records;if(Array.isArray(data.systems))data.items=data.systems;}return data;
}
function workspaceQuery(){const q=new URLSearchParams({page:String(workspace.page),size:'50'});for(const field of ['project','status',...(workspace.key==='library'?['source','q','module']:['type','from','to'])])if(workspace[field])q.set(field,field==='source'&&workspace[field]==='explore'?'ai':workspace[field]);if(workspace.key==='library'&&workspace.assetView)q.set('view',workspace.assetView);return q;}
function workspaceProjectItems(items){
 if(workspace.project&&items.some(item=>typeof item.projectId!=='string'||!item.projectId))throw Error('响应缺少 projectId，无法按项目筛选。');
 return workspace.project?items.filter(item=>item.projectId===workspace.project):items;
}
async function workspaceLibraryData(){
 const query=workspaceQuery(),page=workspace.page,explore=workspace.source==='explore';
 if(explore){query.set('page','1');query.set('size','200');}
 const data=await workspaceAPI('/api/cases?'+query);data.items=data.items||data.cases;
 if(!explore||!Array.isArray(data.items))return data;
 const all=[...data.items];
 for(let offset=200;offset<data.total;offset+=200){query.set('page',String(offset/200+1));const next=await workspaceAPI('/api/cases?'+query);all.push(...(next.items||next.cases||[]));}
 const matches=all.filter(c=>c.origin==='explore');
 return {...data,items:matches.slice((page-1)*50,page*50),total:matches.length};
}
async function loadPlatformWorkspace(reset=false){
 const key=route().workspace;if(view!=='platform'||!key)return;
 document.body.classList.toggle('library-shell',key==='library');
 document.body.classList.add('polish-shell');
 const projectId=projectMenus.includes(key)?menuProject(key):'';
 if(projectMenus.includes(key)){
  const query=new URLSearchParams(location.hash.split('?')[1]||'');
  if(query.get('project')!==projectId){query.set('project',projectId);history.replaceState(null,'','#/'+key+'?'+query);}
 }
 const selectionChanged=key!==workspace.key||reset||workspace.project!==projectId;
 if(selectionChanged){Object.assign(workspace,{key,page:1,project:projectId,source:key==='library'?'import':'',q:'',module:'',status:'',type:'',from:'',to:'',assetView:'',data:null,error:''});workspace.picked.clear();workspace.scopes.clear();}
 if(projectMenus.includes(key)){rememberMenuProject(key,projectId);renderProjectNavigation();$('#subheading').textContent=state.projects.find(p=>p.id===projectId)?.name||'全部项目';}
 const request=++workspace.request;workspace.loading=true;workspace.error='';renderPlatformWorkspace();
 try{
  if(key==='system'){const data=await api('/api/state');if(request!==workspace.request||view!=='platform')return;state=data;workspace.data={items:data.projects};}
  else{const path=key==='regression'?'/api/regression':'/api/records?'+workspaceQuery();const data=key==='library'?await workspaceLibraryData():await workspaceAPI(path);if(request!==workspace.request||view!=='platform')return;if(!Array.isArray(data.items))throw Error('接口尚未就绪：响应缺少 items，请核对接口版本。');data.items=workspaceProjectItems(data.items);if(key==='records')data.items.sort((a,b)=>Date.parse(b.at||b.createdAt)-Date.parse(a.at||a.createdAt));workspace.data=data;}
 }catch(error){if(request!==workspace.request)return;workspace.data=null;workspace.error=error.message;toast(error.message);}
 if(request!==workspace.request)return;
 if(key==='regression'&&selectionChanged&&projectId&&workspace.data?.items.some(p=>p.projectId===projectId&&p.counts?.eligible>0&&!p.running))workspace.picked.add(projectId);
 if(key==='regression'&&workspace.data)for(const id of workspace.picked)if(!workspace.data.items.some(p=>p.projectId===id&&p.counts?.eligible>0&&!p.running))workspace.picked.delete(id);
 if(key==='regression'&&workspace.data)for(const [id,suite] of workspace.scopes)if(!workspace.data.items.some(p=>p.projectId===id&&p.suites?.some(s=>s.id===suite)))workspace.scopes.delete(id);
 if(request!==workspace.request)return;if(key==='regression')regressionHistoryLoading=true;workspace.loading=false;renderPlatformWorkspace();
 if(key==='regression')loadRegressionHistory(request);
}
let regressionHistory=[],regressionHistoryError='',regressionHistoryLoading=false;
async function loadRegressionHistory(request){
 regressionHistoryLoading=true;regressionHistoryError='';renderPlatformWorkspace();
 try{const data=await workspaceAPI('/api/records?type=regression&page=1&size=50'+(workspace.project?'&project='+encodeURIComponent(workspace.project):''));if(!Array.isArray(data.items))throw Error('接口尚未就绪：缺少运行记录');if(request!==workspace.request)return;regressionHistory=data.items.filter(r=>!workspace.project||r.projectId===workspace.project).map(r=>({...state.jobs.find(j=>j.id===r.id),...r})).sort((a,b)=>Date.parse(b.at||b.createdAt)-Date.parse(a.at||a.createdAt));regressionHistoryError='';}
 catch(error){if(request!==workspace.request)return;regressionHistory=[];regressionHistoryError=error.message;}
 if(request!==workspace.request)return;regressionHistoryLoading=false;renderPlatformWorkspace();
}
function regressionHistoryHTML(){
 return '<section class="regression-history"><h2>回归运行记录</h2>'+(regressionHistoryLoading?loadingState():regressionHistoryError?errorState(regressionHistoryError,'data-history-retry'):regressionHistory.length?'<div class="workspace-table"><table><thead><tr><th>时间</th><th>范围</th><th>通过 / 失败 / 未得出结论</th><th></th></tr></thead><tbody>'+regressionHistory.map(r=>{const s=r.summary||{};return '<tr><td>'+esc(fmtTime(r.at||r.createdAt))+'</td><td><b>'+esc(r.title||r.projectName)+'</b><small>'+esc(r.scopeLabel||r.projectName||'项目回归')+'</small></td><td>'+esc(s.passed??'—')+' / '+esc(s.failed??'—')+' / '+esc(s.blocked??'—')+'</td><td><a class="btn sm" href="#/p/'+encodeURIComponent(r.projectId)+'/report/'+encodeURIComponent(r.id)+'">运行详情</a></td></tr>';}).join('')+'</tbody></table></div>':emptyState('还没有回归运行记录，选择上方项目后发起回归。','选择回归项目','data-regression-pick','clock'))+'</section>';
}
function workspaceFilter(){
 const library=workspace.key==='library';
 const projects=workspace.data?.filters?.projects||state.projects.filter(p=>!p.demo);
 const selector='<label class="sel">系统<select name="project"><option value="">全部系统</option>'+projects.map(p=>'<option value="'+esc(p.id)+'"'+(workspace.project===p.id?' selected':'')+'>'+esc(p.name)+'</option>').join('')+'</select></label>';
 const search='<label class="sel search"><input name="q" type="search" aria-label="搜索用例" placeholder="搜索用例名称" value="'+esc(workspace.q)+'"></label>';
 return '<form class="workspace-filter" id="workspace-filter">'+(library?search:selector)+workspaceExtraFilters()+'<button class="btn sm" type="submit">筛选</button></form>';
}
function workspaceStatus(c){if(c.readiness?.eligible===true)return '<span class="badge pass">可回归</span>';const s=c.script;return '<span class="badge block">'+esc(c.status==='excluded'?'已排除':s?.stale?'内容已变更':workspaceNames[s?.status||'none']||'待审核')+'</span>';}
function workspaceSteps(c){return Array.isArray(c.steps)?c.steps.filter(s=>s&&['operation','assertion'].includes(s.kind)&&typeof s.text==='string'):[];}
function workspaceStepCount(c){const steps=workspaceSteps(c);return steps.length?steps.length+' 步 · '+steps.filter(s=>s.kind==='assertion').length+' 个断言':'';}
function workspaceStepShot(s,i,d){
 if(d.staleShots?.includes(s.id))return '<p class="reader-input muted">步骤已修改，旧截图不显示</p>';
 const shot=d.stepShots?.[s.id];if(!shot)return '';
 return '<a class="case-step-shot" href="'+esc(shot)+'" target="_blank" rel="noopener" aria-label="查看第 '+(i+1)+' 步截图"><img src="'+esc(shot)+'" alt="第 '+(i+1)+' 步截图" loading="lazy"></a>';
}
function workspaceCaseContent(c,d){
 const steps=workspaceSteps(c),legacy=Array.isArray(d.script?.steps)?d.script.steps:[];
 const source=steps.length?c.stepsSource:legacy.length?'script':null;
 return '<div class="reader-section-head"><h3>操作与断言</h3></div>'+(source?'<p class="case-step-source">'+(source==='script'?'来自已确认的脚本':'从用例内容拆分')+'</p>':'')+((steps.length||legacy.length)?'<ol class="reader-steps">'+(steps.length?steps:legacy).map((s,i)=>'<li class="reader-step '+(s.kind==='assertion'?'is-assert':'')+'"><div class="reader-step-top"><span class="reader-number">'+(i+1)+'</span><span class="reader-kind">'+(s.kind==='assertion'?'断言':'操作')+'</span><b>'+esc(s.text)+'</b></div>'+workspaceStepShot(s,i,d)+'</li>').join('')+'</ol>':'<div class="case-legacy">'+(c.instructions?'<h4>测试步骤</h4><p>'+esc(c.instructions)+'</p>':'')+(c.observation?'<h4>观察结果</h4><p>'+esc(c.observation)+'</p>':'')+((c.expectations||[]).length?'<h4>预期结果</h4><ul>'+c.expectations.map(e=>'<li>'+esc(typeof e==='string'?e:e.text)+'</li>').join('')+'</ul>':'')+(!c.instructions&&!c.observation&&!c.expectations?.length?'<p class="muted">暂无步骤内容</p>':'')+'</div>');
}
function workspaceExtraFilters(){
 const select=(name,label,options)=>'<label class="sel">'+label+'<select name="'+name+'"><option value="">全部</option>'+options.map(([value,text])=>'<option value="'+esc(value)+'"'+(workspace[name]===value?' selected':'')+'>'+esc(text)+'</option>').join('')+'</select></label>';
 return select('status','状态',workspace.key==='library'?[['pending','待确认'],['confirmed','已确认'],['excluded','已排除']]:[['passed','通过'],['failed','失败'],['running','运行中'],['queued','排队中'],['blocked','未得出结论'],['idle','已结束'],['error','出错']])+(workspace.key==='library'?select('module','模块',(workspace.data?.filters?.modules||[]).map(m=>[m,m])):select('type','类型',[['regression','回归测试'],['explore','AI 探索'],['assistant','系统测试']])+['from','to'].map(name=>'<label class="sel">'+(name==='from'?'开始日期':'结束日期')+'<input type="date" name="'+name+'" value="'+esc(workspace[name])+'"></label>').join(''));
}
function workspaceScopes(p){
 return '<label class="sel">范围<select data-workspace-scope="'+esc(p.projectId)+'" aria-label="'+esc(p.name)+'回归范围"><option value="">全部可回归用例</option>'+(p.suites||[]).map(s=>'<option value="'+esc(s.id)+'"'+(workspace.scopes.get(p.projectId)===s.id?' selected':'')+'>'+esc(s.name)+' · '+s.caseCount+' 条</option>').join('')+'</select></label> <button class="btn sm" data-workspace-suites="'+esc(p.projectId)+'">用例集</button>';
}
function workspaceLastResult(p){
 const last=p.lastRun;if(!last)return '';
 const counts=['passed','failed','blocked'].every(key=>Number.isInteger(last[key]))?'<small>'+last.passed+' 通过 · '+last.failed+' 失败 · '+last.blocked+' 未得出结论</small>':'';
 return counts+(last.jobId?'<a class="link" href="#/p/'+encodeURIComponent(p.projectId)+'/report/'+encodeURIComponent(last.jobId)+'">执行报告</a>':'');
}
function regressionRow(p){
 const counts=p.counts||{};
 const can=counts.eligible>0&&!p.running;
 const empty=counts.total===0;
 const reason=p.running?'已有回归任务在排队或执行':!Number.isInteger(counts.eligible)?'暂时无法读取回归就绪状态'
  :empty?'没有用例，可在项目中发起探索':!counts.eligible?counts.stale?'请先确认用例':'暂无已确认的回归用例':'';
 const projectHref='#/p/'+encodeURIComponent(p.projectId)+'/';
 const why='regression-reason-'+esc(p.projectId);
 return '<tr><td><input type="checkbox" data-workspace-project="'+esc(p.projectId)+'" aria-label="选择'+esc(p.name)+'"'
  +(workspace.picked.has(p.projectId)?' checked':'')+(!can?' disabled aria-describedby="'+why+'"':'')+'></td>'
  +'<td><b>'+esc(p.name)+'</b><small class="workspace-url">'+esc(p.baseURL)+'</small></td>'
  +'<td><b>'+esc(counts.eligible??'—')+'</b>'+(counts.eligible>0&&Number.isInteger(counts.replayable)?'<small>'+counts.replayable+' 条照上次路径 · '+counts.requiresPlanning+' 条 AI 现场测</small>':'')
  +(reason?'<small id="'+why+'">'+esc(reason)+'</small>':'')+'</td>'
  +'<td>'+esc(counts.pending??0)+(counts.stale?'<small>'+esc(counts.stale)+' 条用例已变更</small>':'')+'</td>'
  +'<td>'+(p.running?'<span class="badge run">执行中</span>':p.lastRun?'<span class="badge '+(badgeClass[p.lastRun.status]||'queue')+'">'+esc(labels[p.lastRun.status]||p.lastRun.status)+'</span><small>'+esc(fmtTime(p.lastRun.at))+'</small>':'<span class="muted">尚未执行</span>')
  +workspaceLastResult(p)+'</td><td><div class="workspace-row-actions">'+workspaceScopes(p)+'<a class="link" href="'+projectHref+(empty?'overview':'cases')+'">'+(empty?'前往项目':'用例与审核')+'</a></div></td></tr>';
}
function workspaceRecordAction(r){
 const projectHref='#/p/'+encodeURIComponent(r.projectId)+'/';
 if(r.type==='assistant')return '<a class="link" href="'+(r.projectId==='_free'?'#/chat':projectHref+'chat')+'" data-workspace-session="'+esc(r.id)+'" data-project="'+esc(r.projectId)+'">查看对话</a>';
 if(r.kind==='explore'&&r.hasReport===false)return '<a class="link" href="'+projectHref+'explore">'+(isActive(r)?'查看进度':'查看探索')+'</a>'+workspaceDeleteRecord(r);
 return '<a class="link" href="'+projectHref+'report/'+encodeURIComponent(r.id)+'">执行报告</a>'+workspaceDeleteRecord(r);
}
function workspaceDeleteRecord(r){return r.type!=='assistant'&&!isActive(r)&&!(r.explore&&isActive(r.explore))?' <button type="button" class="link danger" data-workspace-del-job="'+esc(r.id)+'" data-number="'+esc(r.title)+'">删除</button>':'';}
const demoSeed={busy:false,error:'',project:null};
async function loadDemoSeed(){
 if(demoSeed.busy)return;
 demoSeed.busy=true;demoSeed.error='';renderPlatformWorkspace();
 try{demoSeed.project=await api('/api/demo/seed',{method:'POST',body:'{}'});await refresh();await loadPlatformWorkspace();toast('演示数据已就绪，正在跑一遍回归');}
 catch(error){demoSeed.error=error.message;}
 finally{demoSeed.busy=false;renderPlatformWorkspace();}
}
function demoSeedHTML(){
 const p=demoSeed.project;
 return '<div class="demo-seed-entry">'+(!state.projects.length?'<button type="button" class="btn" data-demo-seed'+(demoSeed.busy?' disabled aria-busy="true"':'')+'>'+(demoSeed.busy?'正在加载演示数据…':'运行示例项目')+'</button>':'')+(demoSeed.error?'<p role="alert">'+esc(demoSeed.error)+'，请重试。</p>':'')+(p?'<p role="status">演示数据已就绪，正在跑一遍回归 <a class="link" href="#/p/'+encodeURIComponent(p.id)+'/overview">进入项目</a>'+(p.jobId?' · <a class="link" href="#/p/'+encodeURIComponent(p.id)+'/run/'+encodeURIComponent(p.jobId)+'">查看回归运行</a>':'')+'</p>':'')+'</div>';
}
function renderPlatformWorkspace(){
 const box=$('#platform-workspace');if(!box||view!=='platform')return;const key=workspace.key,items=workspace.data?.items||[];
 if(workspace.loading){if(box.querySelector('table,.project-list')&&!box.querySelector('.ui-empty')){box.setAttribute('aria-busy','true');if(!box.querySelector('[role=status]'))box.insertAdjacentHTML('afterbegin',loadingState());box.querySelectorAll('button,input,select').forEach(el=>{el.disabled=true;if(el.tagName==='BUTTON')el.textContent='加载中…';});}else box.innerHTML=loadingState();return;}
 box.removeAttribute('aria-busy');
 if(workspace.error){box.innerHTML=errorState(workspace.error,'data-workspace-retry');return;}
 let html='';
 if(key==='system'){
  html='<div class="workspace-heading"><h2>被测系统</h2><a class="btn primary" href="#/chat">打开 AI 助手</a><a class="btn" href="#/new">新建系统</a></div><div class="workspace-table"><table><thead><tr><th>系统</th><th>测试地址</th><th>功能用例</th><th>操作</th></tr></thead><tbody>'+items.filter(p=>!p.demo).map(p=>'<tr><td><b>'+esc(p.name)+'</b></td><td class="workspace-url">'+esc(p.baseURL)+'</td><td>'+esc(p.caseCount||0)+'</td><td><a class="btn sm" href="#/p/'+encodeURIComponent(p.id)+'/chat">AI 测试</a> <a class="btn sm" href="#/p/'+encodeURIComponent(p.id)+'/cases">用例与自动化审核</a> <a class="link" href="#/p/'+encodeURIComponent(p.id)+'/settings">设置</a></td></tr>').join('')+'</tbody></table></div>';
 }else if(key==='regression'){
  html='<div class="workspace-heading"><h2>系统回归</h2><span class="muted">已选 '+workspace.picked.size+' 个系统</span><button class="btn primary" data-workspace-run'+(!workspace.picked.size?' disabled':'')+'>发起回归</button></div><p class="muted regression-scope-hint">回归范围：上传的用例（排除的除外）和已确认的 AI 用例。跑出过结论的用例照上次路径走，其余由 AI 现场测。</p><div class="workspace-table"><table><thead><tr><th></th><th>被测系统 / 地址</th><th>可回归</th><th>待确认</th><th>最近结果</th><th></th></tr></thead><tbody>'+items.map(regressionRow).join('')+'</tbody></table></div>';
 }else if(key==='library'){
  html='<nav class="workspace-tabs" aria-label="用例来源">'+[['import','Excel 导入'],['ai','AI 助手用例'],['explore','探索补充']].map(([id,name])=>'<button type="button" data-workspace-source="'+id+'" aria-pressed="'+(workspace.source===id)+'">'+name+'</button>').join('')+'</nav>'+workspaceFilter()+'<div class="workspace-table"><table><thead><tr><th>用例</th><th>系统 / 模块</th><th>来源</th><th>自动化状态</th><th>关联</th><th></th></tr></thead><tbody>'+items.map(c=>'<tr><td><b>'+esc(c.title)+'</b><small>'+esc(c.id)+'</small></td><td>'+esc(c.projectName)+'<small>'+esc(c.module)+'</small></td><td>'+esc(c.source==='ai'?'AI 助手':'Excel 导入')+'</td><td>'+workspaceStatus(c)+(c.readiness?.reason?'<small>'+esc(c.readiness.reason)+'</small>':'')+'</td><td>'+esc(c.relatedCount??0)+'</td><td><button class="btn sm" data-workspace-case="'+esc(c.id)+'" data-project="'+esc(c.projectId)+'">查看详情</button></td></tr>').join('')+'</tbody></table></div>';
 }else{
  html=workspaceFilter()+'<div class="workspace-table"><table><thead><tr><th>测试</th><th>系统</th><th>类型</th><th>状态</th><th>时间</th><th></th></tr></thead><tbody>'+items.map(r=>'<tr><td><b>'+esc(r.title)+'</b><small>'+esc(r.id)+'</small></td><td>'+esc(r.projectName||'未绑定项目')+'</td><td>'+esc(r.type==='assistant'?'系统测试':r.type==='explore'?'AI 探索':r.kind==='explore'?'补充探索':'回归测试')+'</td><td><span class="badge '+(badgeClass[r.status]||'queue')+'">'+esc(labels[r.status]||({idle:'已结束',waiting:'待确认',error:'出错'}[r.status])||r.status)+'</span></td><td>'+esc(fmtTime(r.at))+'</td><td>'+workspaceRecordAction(r)+'</td></tr>').join('')+'</tbody></table></div>';
 }
 if(!items.length)html+=key==='library'?emptyState('没有找到符合条件的用例，清除筛选再看看。','清除筛选','data-workspace-clear'):key==='regression'?emptyState('暂无可回归的项目，先在项目里上传用例。','前往用例库','#/library'):emptyState('暂无符合条件的记录，先用 AI 助手开始一次测试。','打开 AI 助手','#/chat');
 if(['library','records'].includes(key)){const total=workspace.data.total;if(Number.isInteger(total))html+='<div class="workspace-pagination"><span>'+total+' 条 · 第 '+workspace.page+' 页</span><button class="btn sm" data-workspace-page="-1"'+(workspace.page<=1?' disabled':'')+'>上一页</button><button class="btn sm" data-workspace-page="1"'+(workspace.page*50>=total?' disabled':'')+'>下一页</button></div>';}
 if(key==='system'){
  const rows=items.filter(p=>!p.demo);html='<div class="workspace-heading"><h2>全部项目</h2><a class="btn" href="#/new">新建项目</a></div><div class="project-list">'+rows.map(p=>{const last=state.jobs.find(j=>j.projectId===p.id&&j.kind!=='explore'),s=last?.summary,total=s?(s.passed||0)+(s.failed||0)+(s.blocked||0)+(s.unexecuted||0):0;return '<article class="project-row"><div><a class="project-name" href="#/p/'+encodeURIComponent(p.id)+'/overview">'+esc(p.name)+'</a><p class="workspace-url">'+esc(p.baseURL)+'</p></div><div><small>用例数</small><b>'+esc(p.caseCount||0)+'</b></div><div><small>最近结果</small><span>'+esc(last?labels[last.status]||last.status:'尚未执行')+'</span></div><div><small>最近通过率</small><b>'+(total?((s.passed||0)/total*100).toFixed(1)+'%':'—')+'</b></div><div class="ops"><a class="btn sm" href="#/p/'+encodeURIComponent(p.id)+'/overview">项目详情</a><a class="link" href="#/p/'+encodeURIComponent(p.id)+'/chat">AI 测试</a></div></article>';}).join('')+'</div>'+(!rows.length?emptyState('还没有项目，新建一个项目来管理测试用例。','新建项目','#/new','globe'):'');
 }
 if(key==='system')html+=demoSeedHTML();
 if(key==='regression')html+=regressionHistoryHTML();
 box.innerHTML=html;
 if(key==='library'){
  const assetFilter=document.createElement('label');assetFilter.className='sel';assetFilter.innerHTML='资产视图<select name="assetView"><option value="">全部资产</option><option value="functional">功能用例</option><option value="automation">自动化用例</option></select>';assetFilter.querySelector('select').value=workspace.assetView;box.querySelector('#workspace-filter').prepend(assetFilter);
  box.querySelectorAll('tbody tr').forEach((row,i)=>{row.firstElementChild.insertAdjacentHTML('beforeend',exploreBadge(items[i]));const count=workspaceStepCount(items[i]);if(count)row.firstElementChild.insertAdjacentHTML('beforeend','<small class="case-step-count">'+count+'</small>');});
 }
}
function workspaceSafeEvidence(url){try{const u=new URL(url,location.origin);return u.origin===location.origin&&/^\/(reports\/|api\/(chat\/|projects\/))/.test(u.pathname)?u.pathname+u.search:'';}catch{return '';}}
function workspaceEditSteps(c,d,projectId,id,section,request){
 const original=section.innerHTML;
 const initial=workspaceSteps(c);
 let steps=(initial.length?initial:d.script?.steps||[]).map(s=>({id:s.id,kind:s.kind,text:s.text}));
 const used=new Set(steps.map(s=>s.id));
 const nextId=kind=>{const prefix=kind==='operation'?'op-':'exp-';let n=1;while(used.has(prefix+n))n++;used.add(prefix+n);return prefix+n;};
 if(!steps.length){
  steps=String(c.instructions||'').split('\n').filter(s=>s.trim()).map(text=>({id:nextId('operation'),kind:'operation',text}));
  for(const e of c.expectations||[])steps.push({id:nextId('assertion'),kind:'assertion',text:typeof e==='string'?e:e.text});
 }
 const render=()=>{
  section.innerHTML='<div class="reader-section-head"><h3>编辑步骤</h3></div><ol class="step-editor-list">'+steps.map((s,i)=>'<li class="step-editor-row"><div class="step-editor-tools"><span class="reader-number">'+(i+1)+'</span><select aria-label="第 '+(i+1)+' 步类型" data-step-kind="'+i+'"><option value="operation"'+(s.kind==='operation'?' selected':'')+'>操作</option><option value="assertion"'+(s.kind==='assertion'?' selected':'')+'>断言</option></select><div class="step-editor-move"><button type="button" class="btn sm" title="上移" aria-label="上移第 '+(i+1)+' 步" data-step-up="'+i+'"'+(!i?' disabled':'')+'>&uarr;</button><button type="button" class="btn sm" title="下移" aria-label="下移第 '+(i+1)+' 步" data-step-down="'+i+'"'+(i===steps.length-1?' disabled':'')+'>&darr;</button><button type="button" class="btn sm" title="删除" aria-label="删除第 '+(i+1)+' 步" data-step-delete="'+i+'">&times;</button></div></div><textarea rows="2" aria-label="第 '+(i+1)+' 步内容" data-step-text="'+i+'">'+esc(s.text)+'</textarea></li>').join('')+'</ol><div class="step-editor-add"><button type="button" class="btn sm" data-step-add="operation"'+(steps.length>=60?' disabled':'')+'>添加操作</button><button type="button" class="btn sm" data-step-add="assertion"'+(steps.length>=60?' disabled':'')+'>添加断言</button></div><p class="step-editor-error" role="alert"></p><div class="step-editor-actions"><button type="button" class="btn" data-step-cancel>取消</button><button type="button" class="btn primary" data-step-save>保存</button></div>';
 };
 section.oninput=e=>{if(e.target.hasAttribute('data-step-text'))steps[Number(e.target.dataset.stepText)].text=e.target.value;};
 section.onchange=e=>{if(e.target.hasAttribute('data-step-kind'))steps[Number(e.target.dataset.stepKind)].kind=e.target.value;};
 section.onclick=async e=>{
  const t=e.target.closest('button');if(!t)return;
  if(t.hasAttribute('data-step-cancel')){section.innerHTML=original;section.oninput=section.onchange=section.onclick=null;section.querySelector('[data-edit-steps]').onclick=()=>workspaceEditSteps(c,d,projectId,id,section,request);return;}
  if(t.hasAttribute('data-step-add')){if(steps.length<60){const kind=t.dataset.stepAdd;steps.push({id:nextId(kind),kind,text:''});render();section.querySelectorAll('textarea')[steps.length-1]?.focus();}return;}
  if(t.hasAttribute('data-step-delete')){steps.splice(Number(t.dataset.stepDelete),1);render();return;}
  if(t.hasAttribute('data-step-up')||t.hasAttribute('data-step-down')){const i=Number(t.dataset.stepUp??t.dataset.stepDown),j=i+(t.hasAttribute('data-step-up')?-1:1);if(j>=0&&j<steps.length){[steps[i],steps[j]]=[steps[j],steps[i]];render();}return;}
  if(!t.hasAttribute('data-step-save'))return;
  const error=section.querySelector('[role=alert]'),payload=steps.map(s=>({...s,text:s.text.trim()}));
  const message=payload.length<1||payload.length>60?'步骤数量须为 1–60 条':payload.some(s=>!s.text)?'步骤内容不能为空，请填写所有步骤':payload.some(s=>s.text.length>1000)?'每条步骤内容不能超过 1000 字':!payload.some(s=>s.kind==='operation')||!payload.some(s=>s.kind==='assertion')?'步骤里至少要有一个操作和一个断言':'';
  error.textContent=message;if(message)return;
  section.querySelectorAll('button,select,textarea').forEach(el=>el.disabled=true);t.textContent='正在保存…';
  try{
   await workspaceAPI('/api/projects/'+encodeURIComponent(projectId)+'/cases/assets/'+encodeURIComponent(id),{method:'PATCH',body:JSON.stringify({steps:payload})});
  }catch(err){toast(err.message);if(request===workspaceDetailRequest){error.textContent=err.message;t.textContent='保存';renderEnabled();}return;}
  if(request!==workspaceDetailRequest)return;
  await Promise.all([workspaceReadCase(projectId,id),loadPlatformWorkspace()]);toast('步骤已保存');
  function renderEnabled(){section.querySelectorAll('button,select,textarea').forEach(el=>el.disabled=false);section.querySelector('[data-step-up="0"]').disabled=true;section.querySelector('[data-step-down="'+(steps.length-1)+'"]').disabled=true;if(steps.length>=60)section.querySelectorAll('[data-step-add]').forEach(el=>el.disabled=true);}
 };
 render();
}
async function workspaceReadCase(projectId,id){
 workspaceDialog.classList.add('workspace-case-drawer');
 const request=++workspaceDetailRequest;workspaceDialog.innerHTML='<div class="workspace-dialog-head"><h2>用例详情</h2><button class="btn sm" data-workspace-close>关闭</button></div><div class="empty-box">正在读取…</div>';workspaceDialog.showModal();
 try{const d=await workspaceAPI('/api/projects/'+encodeURIComponent(projectId)+'/cases/assets/'+encodeURIComponent(id));if(request!==workspaceDetailRequest)return;
  const c=d.case;if(!c)throw Error('用例详情格式不完整');
  workspaceDialog.innerHTML='<div class="workspace-dialog-head"><div><span class="muted">'+esc(c.id)+' · '+esc(c.module)+'</span><h2>'+esc(c.title)+'</h2></div><button class="btn sm" data-workspace-close>关闭</button></div><div class="workspace-dialog-body"><h3>操作与断言</h3>'+(d.script?.steps?.length?'<ol class="reader-steps">'+d.script.steps.map((s,i)=>'<li class="reader-step"><div class="reader-step-top"><span class="reader-number">'+(i+1)+'</span><span class="reader-kind">'+(s.kind==='assertion'?'断言':'操作')+'</span><b>'+esc(s.text)+'</b></div>'+(s.expectation?'<div class="reader-expect"><span>预期结果</span>'+esc(s.expectation)+'</div>':'')+(s.input!==undefined?'<p class="reader-input">输入：'+esc(s.input)+'</p>':'')+'<details class="reader-tech"><summary>技术细节</summary><pre>'+esc(JSON.stringify(s.technical||{},null,2))+'</pre></details></li>').join('')+'</ol>':'<div class="empty-box">待生成自动化步骤</div>')+'<details class="workspace-original"><summary>原始测试内容</summary><p>'+esc(c.preconditions)+'</p><p>'+esc(c.instructions)+'</p><ul>'+(c.expectations||[]).map(e=>'<li>'+esc(e.text)+'</li>').join('')+'</ul></details><h3>关联用例</h3>'+((d.related||[]).map(r=>'<p>'+esc(r.title)+' · '+esc(r.id)+'</p>').join('')||'<p class="muted">暂无关联</p>')+'<h3>来源测试记录</h3>'+((d.sourceEvidence||[]).map(e=>{const image=workspaceSafeEvidence(e.shotURL);return '<p>'+esc(e.text)+'</p>'+(image?'<details class="reader-shot"><summary>来源截图</summary><img src="'+esc(image)+'" alt="来源测试截图" loading="lazy"></details>':'');}).join('')||'<p class="muted">暂无来源证据</p>')+'<h3>自动化执行记录</h3>'+((d.executions||[]).map(e=>'<p><a class="link" data-workspace-report href="#/p/'+encodeURIComponent(projectId)+'/report/'+encodeURIComponent(e.jobId)+'">'+esc(fmtTime(e.at))+' · '+esc(labels[e.status]||e.status)+'</a></p>').join('')||'<p class="muted">尚未执行自动化</p>')+'</div><div class="dialog-foot"><a class="btn" data-workspace-report href="#/p/'+encodeURIComponent(projectId)+'/cases">生成与审核自动化</a></div>';
  const head=workspaceDialog.querySelector('.workspace-dialog-head>div');head.insertAdjacentHTML('beforeend','<p class="case-origin">来源：'+(c.origin==='explore'?exploreBadge(c):c.source==='ai'?'AI 助手用例':'上传用例')+'</p>');
  const body=workspaceDialog.querySelector('.workspace-dialog-body'),original=body.querySelector('.workspace-original');
  while(body.firstChild!==original)body.firstChild.remove();
  body.insertAdjacentHTML('afterbegin','<div class="reader-pre"><b>前置条件</b><p>'+esc(c.preconditions||'未设置')+'</p></div>'+workspaceCaseContent(c,d));
  const section=document.createElement('section');section.className='case-step-section';const start=body.querySelector('.reader-section-head');
  body.insertBefore(section,start);while(section.nextSibling&&section.nextSibling!==original)section.append(section.nextSibling);
  section.querySelector('.reader-section-head').insertAdjacentHTML('beforeend','<button type="button" class="btn sm" data-edit-steps>编辑步骤</button>');
  section.querySelector('[data-edit-steps]').onclick=()=>workspaceEditSteps(c,d,projectId,id,section,request);
 }catch(error){toast(error.message);if(request===workspaceDetailRequest)workspaceDialog.innerHTML='<div class="workspace-dialog-head"><h2>无法读取详情</h2><button class="btn sm" data-workspace-close>关闭</button></div><div class="empty-box">'+esc(error.message)+'</div>';}
}
function workspaceConfirmRun(){
 const targets=(workspace.data?.items||[]).filter(p=>workspace.picked.has(p.projectId)&&p.counts?.eligible>0&&!p.running);if(!targets.length)return;
 workspace.targets=targets.map(p=>({projectId:p.projectId,scope:workspace.scopes.get(p.projectId)?{kind:'suite',suiteId:workspace.scopes.get(p.projectId)}:{kind:'all-confirmed'}}));
 workspace.requestId=crypto.randomUUID();workspaceDialog.innerHTML='<div class="workspace-dialog-head"><h2>确认多系统回归</h2><button class="btn sm" data-workspace-close>关闭</button></div><div class="workspace-dialog-body">'+targets.map(p=>'<div class="workspace-target"><b>'+esc(p.name)+'</b><p class="workspace-url">'+esc(p.baseURL)+'</p><span>'+p.counts.eligible+' 条可回归用例</span></div>').join('')+'<div id="workspace-run-error" role="alert"></div></div><div class="dialog-foot"><button class="btn primary" data-workspace-submit>确认执行 '+targets.length+' 个系统</button></div>';workspaceDialog.showModal();
 workspaceDialog.querySelectorAll('.workspace-target').forEach((el,i)=>{const p=targets[i],suite=p.suites?.find(s=>s.id===workspace.scopes.get(p.projectId));if(suite)el.querySelector('span').textContent='用例集：'+suite.name+' · '+suite.caseCount+' 个成员（服务端校验执行范围）';});
}
async function workspaceSuites(projectId){
 const base='/api/projects/'+encodeURIComponent(projectId),request=++workspaceDetailRequest;
 workspaceDialog.innerHTML='<div class="workspace-dialog-head"><h2>用例集</h2><button class="btn sm" data-workspace-close>关闭</button></div><div class="workspace-dialog-body" id="suite-body">正在读取…</div>';workspaceDialog.showModal();
 try{
  const [list,assets]=await Promise.all([workspaceAPI(base+'/suites'),workspaceAPI(base+'/cases/assets')]);if(request!==workspaceDetailRequest)return;
  const suites=list.suites||[],cases=assets.cases||assets.items||[];const body=$('#suite-body');
  body.innerHTML='<label class="sel">用例集<select id="suite-select" aria-label="选择用例集"><option value="">新建用例集</option>'+suites.map(s=>'<option value="'+esc(s.id)+'">'+esc(s.name)+'</option>').join('')+'</select></label><form id="suite-form"><label class="sel">名称<input name="name" required maxlength="200" aria-label="用例集名称"></label><fieldset class="suite-members"><legend>成员</legend>'+cases.map(c=>'<label><input type="checkbox" name="caseId" value="'+esc(c.id)+'"> <span>'+esc(c.id)+' · '+esc(c.title)+'</span> '+workspaceStatus(c)+'</label>').join('')+'</fieldset><p id="suite-error" role="alert"></p><div class="ops"><button class="btn primary" type="submit">保存用例集</button><button class="btn danger" type="button" id="suite-delete" disabled>删除用例集</button></div></form>';
  const form=$('#suite-form'),select=$('#suite-select'),del=$('#suite-delete');
  select.onchange=()=>{const s=suites.find(s=>s.id===select.value);form.elements.name.value=s?.name||'';form.querySelectorAll('[name=caseId]').forEach(c=>c.checked=!!s?.caseIds.includes(c.value));del.disabled=!s;$('#suite-error').textContent='';};
  let saving=false;
  const save=async method=>{if(saving)return;saving=true;const id=select.value,button=method==='DELETE'?del:form.querySelector('[type=submit]'),label=button.textContent;form.querySelectorAll('button,input').forEach(b=>b.disabled=true);select.disabled=true;button.textContent=method==='DELETE'?'正在删除…':'正在保存…';
   try{await workspaceAPI(base+'/suites'+(id?'/'+encodeURIComponent(id):''),{method,body:method==='DELETE'?undefined:JSON.stringify({name:form.elements.name.value.trim(),caseIds:[...form.querySelectorAll('[name=caseId]:checked')].map(c=>c.value)})});workspaceDialog.close();await loadPlatformWorkspace();toast(method==='DELETE'?'用例集已删除':'用例集已保存');}
   catch(error){toast(error.message);if(request===workspaceDetailRequest)$('#suite-error').textContent=error.message;}
   finally{saving=false;button.textContent=label;form.querySelectorAll('button,input').forEach(b=>b.disabled=false);select.disabled=false;del.disabled=!id;}
  };
  form.onsubmit=e=>{e.preventDefault();if(!form.elements.name.value.trim())return;save(select.value?'PUT':'POST');};del.onclick=()=>{if(confirm('删除这个用例集？用例内容不受影响。'))save('DELETE');};
 }catch(error){toast(error.message);if(request===workspaceDetailRequest)$('#suite-body').textContent=error.message;}
}
document.addEventListener('change',e=>{if(e.target.dataset.workspaceScope){workspace.scopes.set(e.target.dataset.workspaceScope,e.target.value);return;}const id=e.target.dataset.workspaceProject;if(id&&!e.target.disabled){e.target.checked?workspace.picked.add(id):workspace.picked.delete(id);renderPlatformWorkspace();}});
document.addEventListener('submit',e=>{
 if(e.target.id!=='workspace-filter')return;
 e.preventDefault();
 const data=new FormData(e.target);
 for(const field of ['q','module','status','type','from','to','assetView'])workspace[field]=String(data.get(field)||'');
 workspace.page=1;
 if(data.has('project')&&data.get('project')!==workspace.project){
  workspace.project=String(data.get('project'));
  location.hash='#/'+workspace.key+'?project='+encodeURIComponent(workspace.project);
  return;
 }
 loadPlatformWorkspace();
});
document.addEventListener('click',async e=>{
 const t=e.target.closest('button,a');if(!t)return;
 if(t.hasAttribute('data-demo-seed')){await loadDemoSeed();return;}
 if(t.dataset.workspaceDelJob){if(!confirm('删除「'+t.dataset.number+'」这条记录？日志、截图和报告会一起删除，无法恢复。'))return;t.disabled=true;try{await api('/api/jobs/'+encodeURIComponent(t.dataset.workspaceDelJob),{method:'DELETE'});toast('已删除这条执行记录');await refresh();await loadPlatformWorkspace();}catch(error){toast(error.message);t.disabled=false;}return;}
 if(t.hasAttribute('data-empty-upload')){pickFile();return;}
 if(t.hasAttribute('data-chat-retry')){chLoadHistory(true);if(view==='chat')loadChat();return;}
 if(t.hasAttribute('data-chat-new')){chNavigate().catch(error=>toast(error.message));return;}
 if(t.hasAttribute('data-regression-pick')){const pick=$('#platform-workspace [data-workspace-project]:not(:disabled)');if(pick){pick.focus();pick.scrollIntoView({block:'center'});}else location.hash='#/library';return;}
 if(t.hasAttribute('data-wb-retry')){loadWorkbench(true);return;}
 if(t.hasAttribute('data-history-retry')){loadRegressionHistory(workspace.request);return;}
 if(t.hasAttribute('data-workspace-clear')){for(const field of ['source','q','module','status','assetView'])workspace[field]='';workspace.page=1;loadPlatformWorkspace();return;}
 if(t.dataset.aiConfirm){t.disabled=true;try{await workspaceAPI('/api/projects/'+encodeURIComponent(t.dataset.project)+'/cases/assets/review',{method:'POST',body:JSON.stringify({caseIds:[t.dataset.aiConfirm],action:'confirm'})});await wbLoadAI();}catch(error){toast(error.message);t.disabled=false;}return;}
 if(t.dataset.workspaceSuites){workspaceSuites(t.dataset.workspaceSuites);return;}
 if(t.hasAttribute('data-workspace-retry'))loadPlatformWorkspace();
 if(t.hasAttribute('data-workspace-close'))workspaceDialog.close();
 if(t.hasAttribute('data-workspace-report'))workspaceDialog.close();
 if(t.hasAttribute('data-workspace-asset')){workspace.assetView=t.dataset.workspaceAsset;workspace.page=1;loadPlatformWorkspace();}
 if(t.hasAttribute('data-workspace-source')){workspace.source=t.dataset.workspaceSource;workspace.page=1;loadPlatformWorkspace();}
 if(t.dataset.workspacePage){workspace.page+=Number(t.dataset.workspacePage);loadPlatformWorkspace();}
 if(t.dataset.workspaceCase)workspaceReadCase(t.dataset.project,t.dataset.workspaceCase);
 if(t.dataset.workspaceSession&&t.dataset.project!=='_free')sessionStorage.setItem('rl-open-session',JSON.stringify({project:t.dataset.project,session:t.dataset.workspaceSession}));
 if(t.dataset.workspaceSession&&t.dataset.project==='_free'){e.preventDefault();toast('请在全局 AI 助手的对话列表中选择该记录');location.hash='#/chat';}
 if(t.hasAttribute('data-workspace-run'))workspaceConfirmRun();
 if(t.hasAttribute('data-workspace-submit')&&!workspace.submitting){workspace.submitting=true;t.disabled=true;const label=t.textContent;t.textContent='正在加入队列…';
  try{if(!workspace.targets.length)throw Error('没有可执行系统，请重新选择');await workspaceAPI('/api/regression/runs',{method:'POST',body:JSON.stringify({requestId:workspace.requestId,targets:workspace.targets})});workspaceDialog.close();workspace.picked.clear();toast('回归批次已加入执行队列');await loadPlatformWorkspace();}
  catch(error){const box=$('#workspace-run-error');if(box)box.textContent=error.message;toast(error.message);}finally{workspace.submitting=false;t.disabled=false;t.textContent=label;}
 }
});
