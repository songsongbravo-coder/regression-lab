// AI 助手 (#/p/<project>/chat, or #/chat without a project): conversational testing. The user writes what to test; the agent drives a browser on the
// system under test. The page shows every step with its screenshot, pauses on approval cards for actions that may change
// data, and lists the candidate cases the agent recorded. Polls the session every 1.5 s while it is working.
const ch={projectId:'',sessions:[],cur:null,skills:[],picked:new Set(),timer:null,shown:'',follow:true,count:0,busy:false,mode:'chat',files:{plans:[],scripts:[]},filesKey:'',running:false,openThinks:new Set(),free:false,pick:'',approval:localStorage.getItem('rl-chat-approval')==='auto'?'auto':'ask',model:'',off:[],models:null,groups:null,liveOpen:localStorage.getItem('rl-live-think')==='1',thinkAll:localStorage.getItem('rl-think-all')==='1'};
const chModes=[['chat','自由对话','让 AI 操作浏览器探索、验证，记录候选用例'],['planner','生成测试计划','Playwright planner：探索页面，写出测试计划（specs/*.md）'],['generator','生成测试脚本','Playwright generator：按计划在浏览器里走一遍，写出 .spec.ts 脚本'],['healer','修复失败脚本','Playwright healer：运行脚本，调试并修复失败的定位和断言']];
const chModeIdeas={chat:null,planner:['为首页和主要菜单写一份测试计划','为「新增」表单写测试计划：必填校验和正常新增'],generator:['按 specs 里的测试计划生成全部测试脚本','把候选用例「'+'…'+'」生成 Playwright 脚本'],healer:['运行全部脚本，修复失败的','只修复上次失败的脚本']};
const chLast={passed:['通过','pass'],failed:['失败','fail'],flaky:['不稳定','block'],skipped:['跳过','queue']};
const chStatus={idle:['空闲','queue'],running:['执行中','run'],waiting:['等你补充','block'],stopping:['正在停止','stop'],error:['出错','fail']};
const chPendingAsk=()=>ch.cur?.entries.some(e=>e.kind==='ask'&&e.status==='pending');
const chToolIcon={ok:'✓',error:'✕',blocked:'⛔',denied:'✋'};
const chIdeas=['看一下首页有哪些功能，列出可以测试的点','测试登录后的主要菜单都能正常打开','测试新增一条数据：必填项留空时的提示，以及正常新增后列表里能看到'];
const chWorking=s=>s&&['running','waiting','stopping'].includes(s.status);
// The free page talks to /api/chat (every conversation); a project page to the project's own routes.
const chBase=()=>ch.free?'/api/chat':'/api/projects/'+encodeURIComponent(selected)+'/chat';
const chFree=()=>ch.free?ch.cur?.projectId==='_free'||!ch.cur&&!ch.pick:false;
const chProjName=id=>id==='_free'?'未绑定项目':state.projects.find(p=>p.id===id)?.name||'已删除的项目';
const chSess=()=>chBase()+'/'+encodeURIComponent(ch.cur.id);
const chShotURL=name=>chSess()+'/shot/'+encodeURIComponent(name);
// Scripts live with the project, or with the conversation when it has none.
const chScripts=()=>ch.free?(ch.cur?chSess()+'/scripts':''):chBase()+'/scripts';
const chFileName=e=>(e.caption.replace(/[\\/:*?"<>|\s]+/g,'_').slice(0,60)||'截图')+'.png';
const chText=t=>esc(t).replace(/\n/g,'<br>');
// Markdown for AI replies: headings, tables, lists, quotes, code blocks, bold/italic/code/links.
// Every piece of text is escaped first; only these tags are produced, and links must be http(s).
function chInline(t){
 const codes=[];t=esc(t).replace(/`([^`\n]+)`/g,(_,c)=>{codes.push(c);return '\u0000'+(codes.length-1)+'\u0000';});
 t=t.replace(/\*\*([^*\n]+?)\*\*/g,'<b>$1</b>').replace(/(^|[^*])\*([^*\n]+?)\*(?!\*)/g,'$1<i>$2</i>').replace(/~~([^~\n]+)~~/g,'<s>$1</s>')
  .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g,(_,l,u)=>'<a href="'+u+'" target="_blank" rel="noopener noreferrer">'+l+'</a>');
 return t.replace(/\u0000(\d+)\u0000/g,(_,i)=>'<code>'+codes[+i]+'</code>');
}
const chCells=l=>l.trim().replace(/^\||\|$/g,'').split(/(?<!\\)\|/).map(c=>c.trim().replace(/\\\|/g,'|'));
function chMd(src){
 const lines=String(src).replace(/\r/g,'').split('\n');const out=[];let i=0;
 const isRule=l=>/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
 const isList=l=>/^\s*([-*+]|\d+[.)])\s+/.test(l);
 while(i<lines.length){
  const l=lines[i];
  if(!l.trim()){i++;continue;}
  let m;
  if((m=/^\s*```(.*)$/.exec(l))){const body=[];i++;while(i<lines.length&&!/^\s*```/.test(lines[i]))body.push(lines[i++]);i++;out.push('<pre><code>'+esc(body.join('\n'))+'</code></pre>');continue;}
  if((m=/^(#{1,6})\s+(.*)$/.exec(l))){const n=Math.min(6,m[1].length+2);out.push('<h'+n+'>'+chInline(m[2].replace(/\s*#+\s*$/,''))+'</h'+n+'>');i++;continue;}
  if(/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)){out.push('<hr>');i++;continue;}
  if(l.includes('|')&&i+1<lines.length&&isRule(lines[i+1])){
   const head=chCells(l);const align=chCells(lines[i+1]).map(c=>/^:-+:$/.test(c)?'center':/-:$/.test(c)?'right':'');i+=2;const rows=[];
   while(i<lines.length&&lines[i].includes('|')&&lines[i].trim())rows.push(chCells(lines[i++]));
   const code=c=>/^\**([1-5]\d\d)\**$/.exec(c||'')?.[1];
   const td=(tag,c,k)=>{const st=tag==='td'&&code(c);const cls=[align[k]?'a-'+align[k]:'',String(c||'').replace(/`[^`]*`/g,'').length>24?'w':''].filter(Boolean).join(' ');return '<'+tag+(cls?' class="'+cls+'"':'')+'>'+(st?'<span class="ch-st s'+st[0]+'">'+st+'</span>':chInline(c||''))+'</'+tag+'>';};
   out.push('<div class="ch-tbl"><table><thead><tr>'+head.map((c,k)=>td('th',c,k)).join('')+'</tr></thead><tbody>'+rows.map(r=>'<tr>'+head.map((_,k)=>td('td',r[k],k)).join('')+'</tr>').join('')+'</tbody></table></div>');continue;}
  if(/^\s*>/.test(l)){const body=[];while(i<lines.length&&/^\s*>/.test(lines[i]))body.push(lines[i++].replace(/^\s*>\s?/,''));out.push('<blockquote>'+chMd(body.join('\n'))+'</blockquote>');continue;}
  if(isList(l)){
   // One level of nesting: items indented by 2+ spaces under a parent go into a sub-list.
   const ordered=/^\s*\d/.test(l);const items=[];
   while(i<lines.length&&(isList(lines[i])||(/^\s{2,}\S/.test(lines[i])&&items.length))){
    const x=lines[i];const ind=/^\s*/.exec(x)[0].length;const text=x.replace(/^\s*([-*+]|\d+[.)])\s+/,'');
    if(ind>=2&&items.length){const last=items[items.length-1];if(isList(x))last.sub.push({ordered:/^\s*\d/.test(x),text});else last.text+=' '+x.trim();}
    else{const box=/^\[([ xX])\]\s+(.*)$/.exec(text);items.push({text:box?box[2]:text,check:box?box[1]!==' ':null,sub:[]});}
    i++;}
   const tag=ordered?'ol':'ul';
   out.push('<'+tag+'>'+items.map(it=>'<li'+(it.check!==null?' class="ck'+(it.check?' on':'')+'"':'')+'>'+chInline(it.text)+(it.sub.length?'<'+(it.sub[0].ordered?'ol':'ul')+'>'+it.sub.map(x=>'<li>'+chInline(x.text)+'</li>').join('')+'</'+(it.sub[0].ordered?'ol':'ul')+'>':'')+'</li>').join('')+'</'+tag+'>');continue;}
  const para=[];while(i<lines.length&&lines[i].trim()&&!/^\s*(```|#{1,6}\s|>)/.test(lines[i])&&!isList(lines[i])&&!(lines[i].includes('|')&&i+1<lines.length&&isRule(lines[i+1])))para.push(lines[i++]);
  out.push('<p>'+para.map(chInline).join('<br>')+'</p>');
 }
 return out.join('');
}

let chHistory=[],chHistoryLoading=false,chHistoryAt=0,chNext=null,chHistoryError='';
async function chLoadHistory(force=false){
 if(chHistoryLoading||!force&&Date.now()-chHistoryAt<2500)return;
 chHistoryLoading=true;
 try{chHistory=(await api('/api/chat')).sessions||[];chHistoryAt=Date.now();chHistoryError='';}
 catch(e){chHistoryError=e.message;}
 finally{chHistoryLoading=false;chRenderList();}
}
async function chNavigate(id=null,projectId=null){
 setMobileNavigation(false);
 const target=projectId?'#/p/'+encodeURIComponent(projectId)+'/chat':'#/chat';
 chNext=id||'new';
 if(location.hash===target)await loadChat();else location.hash=target;
}
$('#ch-new').onclick=()=>chNavigate().catch(e=>toast(e.message));
const chHistoryMenu=$('#ch-history-menu');
let chMenuSession=null,chMenuTrigger=null,projectsExpanded=true;
const chPinned=new Set();
try{
 const ids=JSON.parse(localStorage.getItem('rl-chat-pins')||'[]');
 if(Array.isArray(ids))for(const id of ids)if(typeof id==='string')chPinned.add(id);
}catch{}
function closeHistoryMenu(){
 if(chHistoryMenu.matches(':popover-open'))chHistoryMenu.hidePopover();
 clearHistoryMenu();
}
function clearHistoryMenu(){
 chMenuTrigger?.setAttribute('aria-expanded','false');
 chMenuTrigger=null;
 chMenuSession=null;
}
chHistoryMenu.addEventListener('toggle',event=>{
 if(event.newState==='closed'&&!chHistoryMenu.matches(':popover-open'))clearHistoryMenu();
});
function showHistoryMenu(trigger,session){
 if(chMenuTrigger===trigger&&chHistoryMenu.matches(':popover-open')){closeHistoryMenu();trigger.focus();return;}
 chMenuTrigger?.setAttribute('aria-expanded','false');
 chMenuTrigger=trigger;
 chMenuSession=session;
 trigger.setAttribute('aria-expanded','true');
 if(!chHistoryMenu.matches(':popover-open'))chHistoryMenu.showPopover();
 const button=trigger.getBoundingClientRect();
 const menu=chHistoryMenu.getBoundingClientRect();
 chHistoryMenu.style.left=Math.max(8,Math.min(innerWidth-menu.width-8,button.right-menu.width))+'px';
 chHistoryMenu.style.top=(button.bottom+menu.height+12<=innerHeight?button.bottom+4:Math.max(8,button.top-menu.height-4))+'px';
 chHistoryMenu.querySelector('button').focus();
}
chHistoryMenu.addEventListener('keydown',event=>{
 if(event.key!=='Escape')return;
 event.preventDefault();
 const trigger=chMenuTrigger;
 closeHistoryMenu();
 trigger?.focus();
});
chHistoryMenu.addEventListener('click',async event=>{
 const action=event.target.closest('[data-history-action]')?.dataset.historyAction;
 const session=chMenuSession;
 if(!action||!session)return;
 const trigger=chMenuTrigger;
 closeHistoryMenu();
 trigger?.focus();
 try{
  if(action==='copy'){await navigator.clipboard.writeText(session.title);toast('对话标题已复制');return;}
  const recorded=await api('/api/chat/'+encodeURIComponent(session.id)+'/record',{method:'POST',body:'{}'});
  if(ch.cur?.id===session.id&&recorded.record){ch.cur.record=recorded.record;chRender();}
  toast('已保存到测试记录');
 }catch(error){toast(error.message);}
});
$('#project-group-toggle').onclick=()=>{
 projectsExpanded=!projectsExpanded;
 chRenderList();
};
$('#sidebar').addEventListener('click',event=>{
 const action=event.target.closest('[data-chat-pin],[data-chat-more]');
 if(action){
  const id=action.dataset.chatPin||action.dataset.chatMore;
  const session=chHistory.find(s=>s.id===id);
  if(!session)return;
  if(action.dataset.chatMore){showHistoryMenu(action,session);return;}
  closeHistoryMenu();
  if(chPinned.has(id))chPinned.delete(id);else chPinned.add(id);
  try{localStorage.setItem('rl-chat-pins',JSON.stringify([...chPinned]));}catch{}
  chRenderList();
  $('[data-chat-pin="'+CSS.escape(id)+'"]')?.focus();
  return;
 }
 const button=event.target.closest('[data-open],[data-project-fold],[data-project-new]');
 if(!button)return;
 closeHistoryMenu();
 if(button.dataset.open){chNavigate(button.dataset.open).catch(e=>toast(e.message));return;}
 if(button.dataset.projectNew){chNavigate(null,button.dataset.projectNew).catch(e=>toast(e.message));return;}
 const id=button.dataset.projectFold;
 ch.folds??={};
 ch.folds[id]=!(ch.folds[id]??(selected===id&&view!=='chat'));
 chRenderList();
 $('[data-project-fold="'+CSS.escape(id)+'"]')?.focus();
});
window.addEventListener('resize',closeHistoryMenu);
window.addEventListener('hashchange',closeHistoryMenu);
$('#sidebar .nav-scroll').addEventListener('scroll',closeHistoryMenu);
function chSkeleton(){
 $('#ch').innerHTML='<div class="ch">'
  +'<section class="card ch-main"><div class="card-h ch-top" id="ch-top"></div><div class="ch-feed" id="ch-feed"></div>'
  +'<form class="ch-compose" id="ch-form"><div class="ch-modes" id="ch-modes" role="radiogroup" aria-label="AI 助手模式"></div><div class="ch-skills" id="ch-skills"></div>'
  +'<div class="ch-box" id="ch-box"><div class="ch-atts" id="ch-atts"></div><textarea id="ch-input" rows="2" maxlength="4000" placeholder="描述要测试什么，例如：测试新增任务时名称必填的提示"></textarea>'
  +'<div class="ch-bar"><div id="ch-project-scope"></div><button class="ch-ibtn" type="button" id="ch-attach" title="上传文件（也可以拖进对话框）" aria-label="上传文件">＋</button><input type="file" id="ch-file-input" multiple hidden>'
  +'<div class="ch-pop-wrap"><button class="ch-pill" type="button" id="ch-appr-btn" data-menu="appr" aria-haspopup="true" aria-expanded="false"></button><div class="ch-pop" id="ch-appr-pop" hidden></div></div>'
  +'<span class="ch-bar-gap"></span>'
  +'<div class="ch-pop-wrap"><button class="ch-pill" type="button" id="ch-model-btn" data-menu="model" aria-haspopup="true" aria-expanded="false"></button><div class="ch-pop right" id="ch-model-pop" hidden></div></div>'
  +'<span class="ch-mic" title="麦克风" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-4 0h8"/></svg></span>'
  +'<button class="btn primary" type="submit" id="ch-send" aria-label="发送" title="发送" disabled><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M12 19V5m-7 7 7-7 7 7"/></svg></button></div></div>'
  +'<p class="ch-hint muted" id="ch-hint"></p></form></section>'
  +'<details class="ch-artifacts"><summary aria-label="展开或收起会话面板">会话面板 <span aria-hidden="true">›</span></summary><div id="ch-context"></div><details class="ch-artifact-tools"><summary>浏览器与测试产物</summary><aside class="ch-side"><div class="card ch-shot"><div class="card-h"><h3>浏览器</h3><span class="sub" id="ch-url"></span></div><div class="ch-img" id="ch-img"></div></div>'
  +'<div class="card ch-files"><div class="card-h"><h3>Playwright 脚本</h3><span class="sub" id="ch-fcount"></span><div class="right"><button class="btn sm" type="button" id="ch-run-all" hidden>▶ 全部运行</button><a class="btn sm" id="ch-export" hidden>导出</a></div></div><div id="ch-flist"></div></div>'
  +'<div class="card ch-cases"><div class="card-h"><h3>候选用例</h3><span class="sub" id="ch-ccount"></span><div class="right"><button class="btn sm" type="button" id="ch-copy" hidden>复制全部</button></div></div><div id="ch-clist"></div></div></aside></details></details></div>';
 if(matchMedia('(max-width: 1100px)').matches)$('.ch-artifacts').open=false;
 const input=$('#ch-input');
 input.addEventListener('input',chUpdateSend);
 input.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();$('#ch-form').requestSubmit();}});
 $('#ch-form').addEventListener('submit',e=>{e.preventDefault();chSend(input.value);});
 $('#ch').addEventListener('click',chClick);
 $('#ch-feed').addEventListener('toggle',e=>{const d=e.target.closest?.('[data-think]');if(!d)return;if(d.open)ch.openThinks.add(d.dataset.think);else ch.openThinks.delete(d.dataset.think);},true);
 $('#ch-feed').addEventListener('scroll',()=>{const f=$('#ch-feed');ch.follow=f.scrollHeight-f.scrollTop-f.clientHeight<80;});
 $('#ch-attach').onclick=()=>$('#ch-file-input').click();
 $('#ch-file-input').onchange=e=>{chUpload([...e.target.files]);e.target.value='';};
 const box=$('.ch-main');
 box.addEventListener('dragover',e=>{if(![...e.dataTransfer.types].includes('Files'))return;e.preventDefault();box.classList.add('drop');});
 box.addEventListener('dragleave',e=>{if(!box.contains(e.relatedTarget))box.classList.remove('drop');});
 box.addEventListener('drop',e=>{e.preventDefault();box.classList.remove('drop');chUpload([...e.dataTransfer.files]);});
 // composedPath: the button's text is re-rendered on open, so the original target may already be detached.
 document.addEventListener('click',e=>{if(ch.menu&&!e.composedPath().some(n=>n.classList?.contains('ch-pop-wrap')))chMenu('');});
 document.addEventListener('keydown',e=>{if(e.key==='Escape')chMenu('');});
 $('#ch-filter')?.addEventListener('change',()=>chRenderList());
 chRenderModes();
 // Keep the existing mode controls inside the composer's utility row.
 $('.ch-bar').insertBefore($('#ch-modes'),$('.ch-bar-gap'));
 $('#ch-box').insertBefore($('#ch-project-scope'),$('.ch-bar'));
 $('.ch-artifact-tools').open=true;
 const side=$('.ch-side'),tabs=document.createElement('nav');tabs.className='artifact-tabs';tabs.setAttribute('aria-label','测试产物');
 const panels=[$('.ch-shot'),$('.ch-files'),$('.ch-cases')];
 tabs.innerHTML=['浏览器','测试文件','候选用例'].map((t,i)=>'<button type="button" data-artifact="'+i+'" aria-pressed="'+(i===0)+'">'+t+'</button>').join('');side.prepend(tabs);
 tabs.addEventListener('click',e=>{const b=e.target.closest('[data-artifact]');if(!b)return;panels.forEach((p,i)=>p.hidden=i!==Number(b.dataset.artifact));tabs.querySelectorAll('button').forEach(t=>t.setAttribute('aria-pressed',String(t===b)));});
 panels.forEach((p,i)=>p.hidden=i!==0);
 const hint=$('.ch-hint');if(hint)hint.hidden=true;
}
async function loadChat(){
 const free=typeof freeChat!=='undefined'&&freeChat;const p=free?null:project();if(!free&&!p)return;
 if(p?.demo){$('#ch').innerHTML='<div class="card empty-box"><b>示例项目不支持 AI 助手</b>请新建一个实际项目后使用。</div>';ch.projectId='';return;}
 let wanted;try{wanted=JSON.parse(sessionStorage.getItem('rl-open-session')||'null');}catch{}sessionStorage.removeItem('rl-open-session');
 const key=free?'#free':p.id;
 if(ch.projectId!==key){ch.projectId=key;ch.free=free;ch.cur=null;ch.shown='';ch.count=0;ch.files={plans:[],scripts:[]};ch.filesKey='';chSkeleton();
  ch.listLoading=true;ch.listError='';chRenderList();
  // Show history and open the session as soon as the list arrives; skills, tools and files can follow (slow under load).
  const rest=Promise.all([api(chBase()+'/skills'),api(chBase()+'/tools'),chLoadFiles()]);rest.catch(()=>{});
  try{const list=await api(chBase());if(ch.projectId!==key)return;ch.sessions=list.sessions;ch.picked=new Set();ch.listLoading=false;chRenderList();
  const next=chNext||wanted?.session||(free?localStorage.getItem('rl-last-session'):null);chNext=null;
  if(next==='new')await chNew();else if(ch.sessions.some(s=>s.id===next))await chOpen(next);else if(ch.sessions[0])await chOpen(ch.sessions[0].id);else chRender();
  const [sk,tl]=await rest;if(ch.projectId!==key)return;ch.skills=sk.skills;ch.groups=tl.groups;chRender();}catch(error){if(ch.projectId!==key)return;ch.listLoading=false;ch.listError=error.message;ch.projectId='';chRenderList();}}
 else if(chNext){const next=chNext;chNext=null;if(next==='new')await chNew();else await chOpen(next);}
 else if(wanted?.session&&(free||wanted.project===p?.id)&&ch.sessions.some(s=>s.id===wanted.session))await chOpen(wanted.session);else{chRender();chPoll();}
}
// One of the toolbar menus (approval, tools, model) is open at a time.
function chMenu(name){ch.menu=ch.menu===name?'':name;for(const k of ['appr','tools','model']){const pop=$('#ch-'+k+'-pop');if(pop)pop.hidden=ch.menu!==k;$('#ch-'+k+'-btn')?.setAttribute('aria-expanded',String(ch.menu===k));}
 if(ch.menu==='model'&&!ch.models)chLoadModels();if(ch.menu)chRenderBar();}
async function chLoadModels(){ch.models={loading:true,models:[]};chRenderBar();try{ch.models=await api(chBase()+'/models');}catch(e){ch.models={models:[],error:e.message};}chRenderBar();}
// Settings live on the conversation once it exists; before that they are the page's defaults for the next new one.
async function chSettings(patch){
 Object.assign(ch,patch.approval?{approval:patch.approval}:{},patch.model!==undefined?{model:patch.model||''}:{},patch.off?{off:patch.off}:{});
 if(patch.approval)localStorage.setItem('rl-chat-approval',patch.approval);
 if(ch.cur){ch.cur=await api(chSess()+'/settings',{method:'PUT',body:JSON.stringify(patch)});ch.count=0;}chRender();
}
function chNewBody(){return JSON.stringify({skills:[...ch.picked],mode:ch.mode,approval:ch.approval,model:ch.model||null,off:ch.off,...(ch.free&&ch.pick?{projectId:ch.pick}:{})});}
async function chUpload(files){
 if(!files.length)return;if(chWorking(ch.cur)){toast('AI 正在执行，结束后再上传');return;}
 try{if(!ch.cur){ch.cur=await api(chBase(),{method:'POST',body:chNewBody()});await chRefreshList();}
  for(const f of files){if(f.size>20*1024*1024){toast(f.name+' 超过 20MB');continue;}
   const r=await fetch(chSess()+'/files',{method:'POST',body:f,headers:{'Content-Type':'application/octet-stream','X-Filename':encodeURIComponent(f.name)}});const b=await r.json();if(!r.ok)throw Error(b.error||'上传失败');ch.cur=b;}
  chRender();toast(files.length>1?'已上传 '+files.length+' 个文件':'已上传 '+files[0].name);}
 catch(e){toast(e.message);}
}
async function chRefreshList(){ch.sessions=(await api(chBase())).sessions;await chLoadHistory(true);chRenderList();}
async function chOpen(id){ch.cur=await api(chBase()+'/'+encodeURIComponent(id));ch.picked=new Set(ch.cur.skills);ch.mode=ch.cur.mode||'chat';ch.shown='';ch.count=0;ch.follow=true;ch.filesKey='';
 localStorage.setItem('rl-last-session',ch.cur.id);ch.folds??={};ch.folds[ch.cur.projectId]=true;ch.approval=ch.cur.approval||'ask';ch.model=ch.cur.model||'';ch.off=[];ch.pick=ch.cur.projectId==='_free'?'':ch.cur.projectId;await chLoadFiles().catch(()=>{});chRender();chPoll();}
// 「＋ 新对话」 only clears the page; the conversation is created with the first message or upload.
async function chNew(){localStorage.setItem('rl-last-session','new');clearTimeout(ch.timer);ch.cur=null;ch.pick='';ch.shown='';ch.count=0;ch.filesKey='';ch.files={plans:[],scripts:[]};if(!ch.free)await chLoadFiles().catch(()=>{});chRender();$('#ch-input').focus();}
async function chSend(text){
 if(chPendingAsk()){toast('请先回答上面的问题');return;}
 text=text.trim();if(!text||ch.busy||chWorking(ch.cur))return;ch.busy=true;$('#ch-send').disabled=true;
 try{if(!ch.cur)ch.cur=await api(chBase(),{method:'POST',body:chNewBody()});
  ch.cur=await api(chSess()+'/messages',{method:'POST',body:JSON.stringify({text,skills:[...ch.picked],mode:ch.mode})});
  $('#ch-input').value='';ch.follow=true;await chRefreshList();chRender();chPoll();}
 catch(e){toast(e.message);}finally{ch.busy=false;chRenderTop();}
}
function chPoll(){
 clearTimeout(ch.timer);ch.timer=null;if(view!=='chat'||!ch.cur||!chWorking(ch.cur))return;
 const id=ch.cur.id;ch.timer=setTimeout(async()=>{try{const s=await api(chBase()+'/'+encodeURIComponent(id));if(ch.cur?.id!==id)return;const was=ch.cur.status;const files=ch.cur.entries.filter(e=>e.kind==='file'||e.name==='test_run').length;ch.cur=s;if(s.entries.filter(e=>e.kind==='file'||e.name==='test_run').length!==files||was!==s.status)chLoadFiles().then(chRenderFiles).catch(()=>{});chRender();if(was!==s.status)chRefreshList().catch(()=>{});}catch(e){toast(e.message);}chPoll();},ch.cur?.status==="running"?700:1500);
}
async function chClick(e){
 const t=e.target.closest('[data-history],[data-think-all],[data-mode],[data-view-file],[data-run-file],[data-del-file],#ch-run-all,[data-copy-shot],[data-open],[data-approve],[data-deny],[data-stop-chat],[data-idea],[data-shot],[data-skill],#ch-copy,[data-menu],[data-appr],[data-model],[data-tool],[data-rm-file],[data-target],[data-save-project],[data-captcha],[data-captcha-cancel],[data-open-project],[data-record],[data-save-cases],[data-save-dismiss],[data-save-all]');if(!t)return;
 try{
  if(t.matches('select[data-save-project]'))return;
  if(t.dataset.history){ch.history=t.dataset.history;chRenderList();return;}
  if(t.dataset.thinkAll!==undefined){ch.thinkAll=t.checked;localStorage.setItem('rl-think-all',ch.thinkAll?'1':'0');ch.openThinks.clear();chRenderFeed(true);return;}
  if(t.dataset.mode){if(chWorking(ch.cur))return;ch.mode=t.dataset.mode;chRenderModes();chRenderBar();chRenderFeed(true);$('#ch-input').focus();return;}
  if(t.dataset.viewFile){await chViewFile(t.dataset.viewFile);return;}
  if(t.dataset.runFile||t.id==='ch-run-all'){await chRunFiles(t.dataset.runFile?[t.dataset.runFile]:[]);return;}
  if(t.dataset.delFile){if(!confirm('删除 '+t.dataset.delFile+'？'))return;ch.files=await api(chScripts()+'/file?path='+encodeURIComponent(t.dataset.delFile),{method:'DELETE'});chRenderFiles();return;}
  if(t.dataset.copyShot){const blob=await (await fetch(chShotURL(t.dataset.copyShot))).blob();await navigator.clipboard.write([new ClipboardItem({'image/png':blob})]);toast('图片已复制，可以直接粘贴到缺陷单或聊天里');return;}
  if(t.dataset.open){await chNavigate(t.dataset.open);return;}
  if(t.dataset.idea!==undefined){$('#ch-input').value=(chModeIdeas[ch.mode]||chIdeas)[+t.dataset.idea];chUpdateSend();$('#ch-input').focus();return;}
  if(t.dataset.shot){ch.shown=t.dataset.shot;chRenderShot();return;}
  if(t.dataset.skill){const k=t.dataset.skill;if(t.checked)ch.picked.add(k);else ch.picked.delete(k);return;}
  if(t.id==='ch-copy'){await navigator.clipboard.writeText(chCasesText());toast('已复制 '+ch.cur.candidates.length+' 条候选用例');return;}
  if(t.dataset.menu){chMenu(t.dataset.menu);return;}
  if(t.dataset.appr){chMenu('');await chSettings({approval:t.dataset.appr});return;}
  if(t.dataset.model!==undefined){chMenu('');await chSettings({model:t.dataset.model});return;}
  if(t.dataset.tool){const off=new Set(ch.off);if(t.checked)off.delete(t.dataset.tool);else off.add(t.dataset.tool);await chSettings({off:[...off]});return;}
  if(t.dataset.rmFile){ch.cur=await api(chSess()+'/files/'+encodeURIComponent(t.dataset.rmFile),{method:'DELETE'});chRender();return;}
  if(t.dataset.record){ch.cur=await api(chSess()+'/record',{method:t.dataset.record==='on'?'POST':'DELETE',body:t.dataset.record==='on'?'{}':undefined});ch.count=0;await chRefreshList();chRender();toast(t.dataset.record==='on'?'已保存到测试记录':'已从测试记录移除');return;}
  if(t.dataset.saveAll!==undefined){const card=t.closest('.ch-save');card.querySelectorAll('[data-save-pick]:not(:disabled)').forEach(b=>b.checked=t.checked);return;}
  if(t.dataset.saveDismiss!==undefined){ch.cur=await api(chSess()+'/save-offer/dismiss',{method:'POST',body:'{}'});ch.count=0;chRender();return;}
  if(t.dataset.saveCases){await chSaveCases(t.closest('.ch-save'),t.dataset.saveCases==='confirm');return;}
  if(t.dataset.saveProject!==undefined){await chSaveProject(t.closest('.ch-save'));return;}
  if(t.dataset.openProject){location.hash='#/p/'+encodeURIComponent(t.dataset.openProject)+'/settings';return;}
  if(t.dataset.captcha){const box=t.closest('.ch-captcha');const code=box.querySelector('input').value.trim();if(!code){box.querySelector('input').focus();return;}
   box.querySelectorAll('button,input').forEach(b=>b.disabled=true);ch.cur=await api(chSess()+'/captcha',{method:'POST',body:JSON.stringify({id:t.dataset.captcha,code})});ch.count=0;chRender();chPoll();return;}
  if(t.dataset.captchaCancel){ch.cur=await api(chSess()+'/captcha',{method:'POST',body:JSON.stringify({id:t.dataset.captchaCancel})});ch.count=0;chRender();chPoll();return;}
  const id=ch.cur.id;
  if(t.dataset.stopChat!==undefined){t.disabled=true;ch.cur=await api(chSess()+'/stop',{method:'POST',body:'{}'});chRender();chPoll();return;}
  const ok=t.dataset.approve!==undefined;t.closest('.ch-approve').querySelectorAll('button').forEach(b=>b.disabled=true);
  ch.cur=await api(chSess()+'/approve',{method:'POST',body:JSON.stringify({id:ok?t.dataset.approve:t.dataset.deny,approved:ok})});chRender();chPoll();
 }catch(err){toast(err.message);}
}
function chRender(){if(!$('#ch-feed'))return;if(ch.cur){localStorage.setItem('rl-last-session',ch.cur.id);if(ch.activeSession!==ch.cur.id){ch.activeSession=ch.cur.id;ch.folds??={};ch.folds[ch.cur.projectId]=true;}}chRenderList();chRenderTop();chRenderFeed();chRenderShot();chRenderFiles();chRenderCases();chRenderModes();chRenderSkills();chRenderBar();chRenderAtts();chRenderContext();}
const chTreeIcon={
 folder:'<path d="M3 6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M3 9h18"/>',
 folderOpen:'<path d="M3 18V6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v2"/><path d="M3 18l2.6-8h15.8l-2.6 8a2 2 0 0 1-1.9 1.4H5A2 2 0 0 1 3 18z"/>',
 pin:'<path d="m15 4 5 5-2.7 1.2-2.1 4.2.7 2.3-2 1-6.6-6.6 1-2 2.3.7 4.2-2.1zM10.6 14.3l-5.3 5.3"/>',
 more:'<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
 plus:'<path d="M12 5v14M5 12h14"/>'
};
const chTreeSvg=name=>'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+chTreeIcon[name]+'</svg>';
function chSessionRows(items){
 const ordered=[...items].sort((a,b)=>Number(chPinned.has(b.id))-Number(chPinned.has(a.id)));
 return '<ul class="ch-sess">'+ordered.map(s=>{
  const [status,badge]=chStatus[s.status]||chStatus.idle;
  const selected=view==='chat'&&ch.cur?.id===s.id;
  const pinned=chPinned.has(s.id);
  const id=esc(s.id),title=esc(s.title);
  const description=esc([s.title,status,ago(s.updatedAt),s.candidates?s.candidates+' 条用例':''].filter(Boolean).join(' · '));
  return '<li class="ch-history-row'+(selected?' on':'')+(pinned?' pinned':'')+'">'
   +'<button type="button" class="ch-history-title" data-open="'+id+'" title="'+description+'"'+(selected?' aria-current="true"':'')+'><span>'+title+'</span>'+(s.status!=='idle'?'<i class="ch-history-status '+badge+'" aria-label="'+status+'"></i>':'')+'</button>'
   +'<div class="ch-history-actions"><button class="ch-history-action" type="button" data-chat-pin="'+id+'" aria-pressed="'+pinned+'" aria-label="'+(pinned?'取消置顶':'置顶')+' '+title+'">'+chTreeSvg('pin')+'</button>'
   +'<button class="ch-history-action" type="button" data-chat-more="'+id+'" aria-label="更多操作 '+title+'" aria-controls="ch-history-menu" aria-expanded="false">'+chTreeSvg('more')+'</button></div></li>';
 }).join('')+'</ul>';
}
function chRenderList(){
 if(typeof renderProjectNavigation==='function'&&renderProjectNavigation()){closeHistoryMenu();return;}
 const box=$('#ch-sessions'),projects=$('#projects'),toggle=$('#project-group-toggle');
 const empty=text=>'<p class="ch-group-empty muted">'+text+'</p>';
 const visibleProjects=state.projects;
 const sessionsByProject=new Map();
 for(const session of chHistory){
  const key=session.projectId||'_free';
  if(!sessionsByProject.has(key))sessionsByProject.set(key,[]);
  sessionsByProject.get(key).push(session);
 }
 projects.hidden=view==='chat'&&!projectsExpanded;
 toggle.setAttribute('aria-expanded',String(projectsExpanded));
 $('#project-count').textContent=visibleProjects.length;
 const groups=visibleProjects.map(p=>{
  const id=esc(p.id),name=esc(p.name);
  const open=ch.folds?.[p.id]??(selected===p.id);
  const sessions=sessionsByProject.get(p.id)||[];
  return '<div class="project-folder"><div class="folder-row"><button class="nav-item ch-folder-label" type="button" data-project="'+id+'" data-project-fold="'+id+'" aria-expanded="'+open+'" aria-controls="folder-'+id+'" title="'+name+'">'
   +chTreeSvg(open?'folderOpen':'folder')+'<span class="nm">'+name+'</span></button>'
   +(p.demo?'':'<button class="ch-folder-add" type="button" data-project-new="'+id+'" aria-label="在 '+name+' 新建对话" title="新建项目对话">'+chTreeSvg('plus')+'</button>')+'</div>'
   +'<div class="ch-folder-sessions" id="folder-'+id+'"'+(open?'':' hidden')+'>'+(sessions.length?chSessionRows(sessions):empty('暂无对话'))+'</div></div>';
 }).join('');
 chSet(projects,groups||empty('暂无项目'));
 const unassigned=sessionsByProject.get('_free')||[];
 chSet(box,chHistoryError?errorState(chHistoryError,'data-chat-retry'):unassigned.length?chSessionRows(unassigned):emptyState('还没有对话','新建对话','data-chat-new'));
 if(chMenuTrigger&&!chMenuTrigger.isConnected)closeHistoryMenu();
}
function chRenderContext(){
 const s=ch.cur,box=$('#ch-context');if(!box)return;
 const panel=$('.ch-artifacts'),hasContent=!!s?.entries?.length;
 if(panel.dataset.session!==(s?.id||'')||panel.dataset.content!==String(hasContent)){panel.dataset.session=s?.id||'';panel.dataset.content=String(hasContent);panel.open=hasContent&&!matchMedia('(max-width: 1100px)').matches;}
 // Reveal newly available evidence once, while preserving subsequent manual folding.
 const evidence=JSON.stringify([s?.id,s?.shot,!!s?.candidates?.length,!!ch.files.plans?.length,!!ch.files.scripts?.length]);
 const tools=$('.ch-artifact-tools');
 if(tools.dataset.evidence!==evidence){tools.dataset.evidence=evidence;if(hasContent&&(s?.shot||s?.candidates?.length||ch.files.plans?.length||ch.files.scripts?.length)){tools.open=true;}}
 const entries=s?.entries||[],urls=[...new Set([s?.target?.url,s?.url,...entries.filter(e=>e.kind==='shot').map(e=>e.url)].filter(u=>/^https?:\/\//.test(u||'')))];
 const files=[...new Set([...(ch.files.plans||[]).map(f=>f.file),...(ch.files.scripts||[]).map(f=>f.file),...entries.filter(e=>e.kind==='file').map(e=>e.file)].filter(Boolean))];
 const empty=t=>'<p class="ch-context-empty">'+t+'</p>';
 const section=(title,body)=>'<section class="ch-context-section"><h3>'+title+'</h3>'+body+'</section>';
 chSet(box,section('改动',files.length?'<ul>'+files.map(f=>'<li><button type="button" data-view-file="'+esc(f)+'">'+esc(f)+'</button></li>').join('')+'</ul>':empty('暂无文件改动'))
  +section('输出内容',urls.map(u=>'<a class="ch-output-link" href="'+esc(u)+'" target="_blank" rel="noopener noreferrer">◎ <span>'+esc(u)+'</span></a>').join('')+files.map(f=>'<button class="ch-output-link" type="button" data-view-file="'+esc(f)+'">▤ <span>'+esc(f)+'</span></button>').join('')||empty('暂无测试地址或生成文件'))
  +section('来源',s?.files?.length?s.files.map(f=>'<a class="ch-output-link" href="'+chSess()+'/files/'+encodeURIComponent(f.name)+'" download>▤ <span>'+esc(f.name)+'</span></a>').join(''):empty('暂无附件')));
}
// The free page's project picker and list tags follow the saved projects (refreshed every few seconds by the shell).
let chProjKey='';
function chProjectsChanged(){const k=state.projects.map(p=>p.id+p.name).join();if(k===chProjKey)return;chProjKey=k;if($('#ch-top')){chRenderTop();chRenderList();}}
const chHost=u=>{try{return new URL(u).host;}catch{return u;}};
function chRenderTop(){
 const s=ch.cur;const top=$('#ch-top');if(!top)return;const [l,c]=chStatus[s?.status||'idle'];
 // Free page: pick a project before the first message, or show the conversation's address.
 let scope=ch.free?'':'<span class="ch-scope"><span class="ch-ptag">'+shellIcon('folder')+esc(project()?.name||'')+'</span></span>';
 if(ch.free){
  if(!s){const opts=state.projects.filter(p=>!p.demo);scope='<label class="ch-scope"><span class="muted">项目</span><select id="ch-pick" aria-label="选择项目">'+'<option value="">不选项目（在对话里给地址）</option>'+opts.map(p=>'<option value="'+esc(p.id)+'"'+(ch.pick===p.id?' selected':'')+'>'+esc(p.name)+'</option>').join('')+'</select></label>';}
  else if(s.projectId==='_free')scope='<span class="ch-scope"><span class="ch-ptag free">未绑定项目</span>'+(s.target?'<span class="ch-turl" title="'+esc(s.target.url)+'">'+esc(chHost(s.target.url))+'</span>':'')+(s.target?.login?'<span class="ch-tlog muted">· 账号 '+esc(s.target.login.username)+'</span>':'')
   +(s.savedProjectId&&state.projects.some(p=>p.id===s.savedProjectId)?'<button class="btn sm ghost" type="button" data-open-project="'+esc(s.savedProjectId)+'">打开项目 ›</button>':s.target?'<button class="btn sm ghost" type="button" data-save-project'+(chWorking(s)?' disabled':'')+'>保存为项目</button>':'')+'</span>';
  else scope='<span class="ch-scope"><span class="ch-ptag">'+esc(chProjName(s.projectId))+'</span></span>';}
 chSet($('#ch-project-scope'),scope);
 top.innerHTML='<h3>'+esc(s?s.title:'新对话')+'</h3>'+(s?'<span class="badge '+c+'">'+l+'</span>':'')
  +'<div class="right">'+(s?.entries?.some(e=>e.kind==='think')?'<label class="ch-thinkall muted"><input type="checkbox" data-think-all'+(ch.thinkAll?' checked':'')+'>展开思考</label>':'')+(s?'<span class="ch-meter muted" title="本会话累计">'+s.steps+' 步 · '+(s.tokens>=1000?(s.tokens/1000).toFixed(1)+'k':s.tokens)+' token</span>':'')
  +(s&&s.entries.length&&!chWorking(s)?'<button class="btn sm ghost" type="button" data-record="'+(s.record?'off':'on')+'" title="'+(s.record?'从测试记录里移除这次对话':'把这次对话列进「测试记录」')+'">'+(s.record?'✓ 已在测试记录':'保存到测试记录')+'</button>':'')
  +(chWorking(s)?'<button class="btn sm danger" type="button" data-stop-chat'+(s.status==='stopping'?' disabled':'')+'>'+(s.status==='stopping'?'停止中…':'■ 停止')+'</button>':'')+'</div>';
 $('#ch-pick')?.addEventListener('change',e=>{ch.pick=e.target.value;ch.filesKey='';chRender();});
 const lock=(chWorking(s)&&!chPendingAsk())||ch.busy;chUpdateSend();$('#ch-input').disabled=lock;$('#ch-attach').disabled=chWorking(s)||ch.busy;
 const freeNoURL=chFree()&&!s?.target;
 $('#ch-input').placeholder=lock?(s?.status==='waiting'?(s.entries.some(e=>e.kind==='captcha'&&e.status==='pending')?'等你在上方输入验证码…':'等你在上方确认操作…'):'AI 正在操作浏览器，可以随时停止')
  :freeNoURL?'告诉 AI 要测试的地址和内容，例如：测试 https://example.com 的登录页':'描述要测试什么，例如：测试新增任务时名称必填的提示';
 $('#ch-hint').textContent='Enter 发送 · Shift+Enter 换行 · '+(ch.approval==='auto'?'自动批准：保存、提交、删除等操作直接执行，禁止操作照样拦截':'保存、提交、删除、发送等操作会先暂停等你同意');
}
function chUpdateSend(){
 $('#ch-send').disabled=(chWorking(ch.cur)&&!chPendingAsk())||ch.busy||(!$('#ch-input').value.trim()&&!ch.cur?.files?.length);
}
// Toolbar under the input: approval mode, tool groups, model.
function chRenderBar(){
 const ab=$('#ch-appr-btn');if(!ab)return;const lock=chWorking(ch.cur);const auto=ch.approval==='auto';
 ab.className='ch-pill'+(auto?' warn':'');ab.innerHTML=(auto?'自动批准':'请求批准')+'<span class="ch-caret">▾</span>';
 chSet($('#ch-appr-pop'),'<div class="ch-pop-h">AI 要做可能修改数据的操作时</div>'
  +[['ask','✋','请求批准','保存、提交、删除、发送、上传和调用系统 AI 功能前，先停下来等你同意'],['auto','⚡','自动批准','这些操作直接执行，对话里会记下每一次；退出登录、切换租户、清空、权限等禁止操作仍然拦截']]
   .map(([k,i,l,d])=>'<button type="button" class="ch-opt'+(ch.approval===k?' on':'')+'" data-appr="'+k+'"><span class="ch-oi">'+i+'</span><span><b>'+l+'</b><small>'+d+'</small></span>'+(ch.approval===k?'<span class="ch-ok">✓</span>':'')+'</button>').join(''));
 const mb=$('#ch-model-btn');const cur=ch.model||ch.models?.current||state.model?.plannerName||'';mb.innerHTML='<span class="ch-mname">'+esc(cur||'选择模型')+'</span><span class="ch-caret">▾</span>';mb.disabled=lock;mb.title=cur;
 const m=ch.models;const recent=JSON.parse(localStorage.getItem('rl-chat-models')||'[]');
 const list=m?.models?.length?[...new Set([...recent.filter(x=>m.models.includes(x)),...m.models])]:[];
 chSet($('#ch-model-pop'),'<div class="ch-pop-h">模型<small>来自「模型接入」的中转站；从下一条消息起生效</small></div>'
  +(m?.loading?'<p class="ch-pop-empty muted">正在获取模型列表…</p>':'')
  +'<button type="button" class="ch-opt'+(!ch.model?' on':'')+'" data-model=""><span><b>默认（'+esc(m?.current||state.model?.plannerName||'规划模型')+'）</b><small>跟随「模型接入」里的规划模型</small></span>'+(!ch.model?'<span class="ch-ok">✓</span>':'')+'</button>'
  +'<div class="ch-mlist">'+list.map(x=>'<button type="button" class="ch-opt'+(ch.model===x?' on':'')+'" data-model="'+esc(x)+'"><span><b>'+esc(x)+'</b>'+(recent.includes(x)?'<small>最近用过</small>':'')+'</span>'+(ch.model===x?'<span class="ch-ok">✓</span>':'')+'</button>').join('')+'</div>'
  +(m&&!m.loading&&!list.length?'<p class="ch-pop-empty muted">'+esc(m.error||'中转站没有返回模型列表')+'</p>':''));
 if(ch.model&&!recent.includes(ch.model))localStorage.setItem('rl-chat-models',JSON.stringify([ch.model,...recent].slice(0,5)));
}
// Files attached to this conversation, above the input.
function chRenderAtts(){
 const box=$('#ch-atts');if(!box)return;const files=ch.cur?.files||[];const lock=chWorking(ch.cur);
 box.hidden=!files.length;box.innerHTML=files.map(f=>'<span class="ch-att" title="'+esc(f.name+' · '+chSize(f.size)+(f.readable?' · AI 可以读取内容':f.image?' · 图片：AI 看不到内容，可以传到页面上':' · AI 不能读取内容，可以传到页面上'))+'"><span class="ch-att-i">'+(f.image?'▣':f.readable?'≡':'▤')+'</span><a href="'+chSess()+'/files/'+encodeURIComponent(f.name)+'" download>'+esc(f.name)+'</a><span class="muted">'+chSize(f.size)+'</span>'
  +(lock?'':'<button type="button" class="ch-att-x" data-rm-file="'+esc(f.name)+'" aria-label="移除 '+esc(f.name)+'">×</button>')+'</span>').join('');
}
// Re-render only when the content changed, so a poll never swaps the element under a click.
const chSet=(el,html)=>{if(el&&el.dataset.h!==html){el.innerHTML=html;el.dataset.h=html;}};
const chSize=n=>n>=1048576?(n/1048576).toFixed(1)+' MB':Math.max(1,Math.round(n/1024))+' KB';
// 补充信息: address and login for a conversation without a project. The password goes to the server only.
function chTargetDialog(){
 const s=ch.cur;let d=$('#ch-target');
 if(!d){d=document.createElement('dialog');d.id='ch-target';d.className='ch-tdlg';document.body.append(d);d.addEventListener('click',e=>{if(e.target===d||e.target.closest('[data-close]'))d.close();});}
 const t=s.target||{};const l=t.login;
 d.innerHTML='<form method="dialog" class="ch-tform"><div class="ch-fh"><b>补充信息</b><span class="right"><button class="btn sm ghost" type="button" data-close aria-label="关闭">×</button></span></div><div class="ch-tbody">'
  +'<label class="ch-tf"><span>测试地址</span><input name="url" type="url" required placeholder="https://example.com" value="'+esc(t.url||'')+'"></label>'
  +'<label class="ch-tcheck"><input type="checkbox" name="hasLogin"'+(l?' checked':'')+'>需要登录</label>'
  +'<div class="ch-tlogin"'+(l?'':' hidden')+'><label class="ch-tf"><span>登录页地址 <small class="muted">不填就用测试地址</small></span><input name="loginUrl" type="url" placeholder="https://example.com/login" value="'+esc(l&&l.url!==t.url?l.url:'')+'"></label>'
  +'<div class="ch-trow"><label class="ch-tf"><span>账号</span><input name="username" autocomplete="off" value="'+esc(l?.username||'')+'"></label><label class="ch-tf"><span>密码</span><input name="password" type="password" autocomplete="new-password" placeholder="'+(l?'已保存，不改就留空':'')+'"></label></div>'
  +'<label class="ch-tf"><span>验证码</span><select name="captcha"><option value="auto"'+(l?.captcha!=='none'&&l?.captcha!=='manual'?' selected':'')+'>有验证码时先让视觉模型识别，识别不了再问我</option><option value="manual"'+(l?.captcha==='manual'?' selected':'')+'>每次都让我输入</option><option value="none"'+(l?.captcha==='none'?' selected':'')+'>没有验证码</option></select></label></div>'
  +'<p class="ch-tnote muted">账号密码只保存在服务器上这个对话的目录里，AI 看不到密码：它要登录时调用「登录」，由平台填写。请不要在聊天里发密码。</p>'
  +'</div><div class="ch-tfoot"><button class="btn" type="button" data-close>取消</button><button class="btn primary" type="submit">保存</button></div></form>';
 const f=d.querySelector('form');f.hasLogin.onchange=()=>{d.querySelector('.ch-tlogin').hidden=!f.hasLogin.checked;};
 f.onsubmit=async e=>{e.preventDefault();const btn=f.querySelector('[type=submit]');btn.disabled=true;
  try{const body={url:f.url.value.trim(),login:f.hasLogin.checked?{username:f.username.value.trim(),password:f.password.value||undefined,url:f.loginUrl.value.trim()||undefined,captcha:f.captcha.value}:null};
   ch.cur=await api(chSess()+'/target',{method:'PUT',body:JSON.stringify(body)});d.close();ch.count=0;ch.filesKey='';await chRefreshList();await chLoadFiles().catch(()=>{});chRender();toast('已保存补充信息');}
  catch(err){toast(err.message);}finally{btn.disabled=false;}};
 d.showModal();(t.url?f.username:f.url).focus();
}
// One request id per click: a double click or a retry after a network error never saves twice.
async function chSaveCases(card,confirm){
 const picks=[...card.querySelectorAll('[data-save-pick]:checked')].map(b=>Number(b.dataset.savePick));if(!picks.length){toast('先勾选要保存的用例');return;}
 const sel=card.querySelector('select[data-save-project]');if(sel&&!sel.value){toast('先选择要保存到哪个系统');sel.focus();return;}
 const id=card.dataset.req||(card.dataset.req=crypto.randomUUID());card.querySelectorAll('button').forEach(b=>b.disabled=true);
 try{const r=await api(chSess()+'/save-cases',{method:'POST',body:JSON.stringify({requestId:id,confirm,projectId:sel?.value||undefined,items:picks.map(i=>({candidateIndex:i}))})});
  ch.cur=r.session;ch.count=0;chRender();toast('已保存 '+r.saved.length+' 条用例到「'+r.project.name+'」'+(confirm?'，已确认':'，待确认')+(r.skipped.length?'；'+r.skipped.length+' 条之前已保存':''));}
 catch(e){toast(e.message);card.querySelectorAll('button').forEach(b=>b.disabled=false);}
}
async function chSaveProject(source){
 const picks=source?[...source.querySelectorAll('[data-save-pick]:checked:not(:disabled)')].map(b=>Number(b.dataset.savePick)):null;
 if(picks&&!picks.length){toast('先勾选要保存的用例');return;}
 const feed=$('#ch-feed');if(feed.querySelector('.ch-project-save')){feed.querySelector('[name=projectName]').focus();return;}
 const endpoint=chSess()+'/save-project';
 const card=document.createElement('form');card.className='ch-e ch-save ch-project-save';
 card.innerHTML='<h4>新建项目并保存</h4><label class="ch-tf">项目名称<input name="projectName" required minlength="1" maxlength="100" value="'+esc(chHost(ch.cur.target.url))+'"></label>'+(picks?'<p>已选择 '+picks.length+' 条候选用例</p><label><input name="confirm" type="checkbox">直接存为已确认</label>':'')+'<p class="muted">新项目不带对话里的登录信息，需要登录的系统请到项目设置里填写。</p><p class="ch-project-error" role="status"></p><div class="ch-ab"><button class="btn sm" type="button" data-cancel-project>取消</button><button class="btn sm primary" type="submit">新建并保存</button></div>';
 card.querySelector('[data-cancel-project]').onclick=()=>card.remove();
 let pending=false;
 card.onsubmit=async e=>{e.preventDefault();if(pending)return;
  const name=card.elements.projectName.value.trim(),error=card.querySelector('.ch-project-error');
  if(!name||name.length>100){error.textContent='项目名称请输入 1–100 字';card.elements.projectName.focus();return;}
  const body={name,requestId:crypto.randomUUID(),...(picks?{items:picks.map(candidateIndex=>({candidateIndex})),confirm:card.elements.confirm.checked}:{})};
  const submit=card.querySelector('[type=submit]');pending=true;error.textContent='';card.querySelectorAll('button,input').forEach(b=>b.disabled=true);submit.textContent='正在保存…';
  try{const r=await api(endpoint,{method:'POST',body:JSON.stringify(body)});ch.cur=r.session;ch.count=0;if(typeof refresh==='function')await refresh().catch(()=>{});chRender();toast('已新建项目「'+r.project.name+'」，存入 '+r.saved.length+' 条用例'+(r.skipped.length?'；跳过 '+r.skipped.length+' 条已保存用例':''));}
  catch(err){error.textContent=err.message+'。当前对话仍然保留，请检查后重试。';}
  finally{pending=false;card.querySelectorAll('button,input').forEach(b=>b.disabled=false);submit.textContent='新建并保存';}};
 feed.append(card);card.scrollIntoView({block:'nearest'});card.querySelector('input').focus();
}
// Ask values stay in the form only; clear them as soon as the request is dispatched.
async function chSubmitAsk(form,cancel=false){
 if(form.dataset.busy)return;
 const session=ch.cur.id,endpoint='/api/chat/'+encodeURIComponent(session),id=form.dataset.ask;
 const inputs=[...form.querySelectorAll('input')],values=Object.fromEntries(inputs.map(i=>[i.name,i.value]));
 form.dataset.busy='1';form.querySelectorAll('button,input').forEach(i=>i.disabled=true);
 form.querySelectorAll('[role=alert]').forEach(el=>el.textContent='');inputs.forEach(i=>{i.value='';i.removeAttribute('aria-invalid');});
 try{
  const response=await fetch(endpoint+'/ask',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(cancel?{id,cancel:true}:{id,values})});
  const data=await response.json();
  if(response.status===409){toast('这个问题已经回答过了');const latest=await api(endpoint);if(ch.cur?.id===session){ch.cur=latest;chRender();chPoll();}return;}
  if(!response.ok){
   if(response.status===400){
    const message=typeof data.error==='string'?data.error:'请补全必填项';let matched=false;
    inputs.forEach(i=>{const field=ch.cur?.entries.find(e=>e.kind==='ask'&&e.id===id)?.fields.find(f=>f.key===i.name);
     const detail=data.errors?.[i.name]||data.fieldErrors?.[i.name];
     if(detail||data.field===i.name||data.key===i.name||data.missing?.includes(i.name)||message.includes(i.name)||field&&message.includes(field.label)){
      i.setAttribute('aria-invalid','true');i.closest('label').querySelector('[role=alert]').textContent=typeof detail==='string'?detail:message;matched=true;}});
    if(!matched)form.querySelector('.ch-ask-error').textContent=message;
   }else form.querySelector('.ch-ask-error').textContent='提交失败，请重试';
   return;
  }
  if(ch.cur?.id===session){ch.cur=data;chRender();chPoll();chRefreshList().catch(()=>{});}
 }catch{form.querySelector('.ch-ask-error').textContent='网络连接失败，请重试';}
 finally{Object.keys(values).forEach(k=>values[k]='');delete form.dataset.busy;form.querySelectorAll('button,input').forEach(i=>i.disabled=false);}
}
function chAskEntry(e){
 const secret=f=>['password','code'].includes(f.type)||['password','code'].includes(f.key);
 const body=e.status==='pending'?'<form class="ch-ask-card" data-ask="'+esc(e.id)+'" autocomplete="off" novalidate>'
  +e.fields.map((f,i)=>'<label class="ch-ask-field"><span>'+esc(f.label)+'</span><input class="input" name="'+esc(f.key)+'" type="'+(secret(f)?'password':f.type==='url'?'url':'text')+'" autocomplete="'+(secret(f)?'new-password':'off')+'" aria-describedby="ask-'+esc(e.id)+'-'+i+'"><small id="ask-'+esc(e.id)+'-'+i+'" role="alert"></small></label>').join('')
  +'<p class="ch-ask-error" role="alert"></p><div class="ch-ab"><button class="btn sm" type="button" data-ask-cancel>跳过</button><button class="btn sm primary" type="submit">确定</button></div></form>'
  :'<p class="ch-ask-summary">'+(e.status==='cancelled'?'已跳过':'已提供：'+e.fields.filter(f=>Object.hasOwn(e.answer||{},f.key)).map(f=>esc(f.label)+' '+(secret(f)?'已提供':esc(e.answer[f.key]))).join('、'))+'</p>';
 return '<div class="ch-e ch-ai ch-ask"><span class="ch-av">R</span><div class="ch-say"><div class="md">'+chMd(e.question)+'</div>'+body+'</div></div>';
}
function chEntry(e){
 const time='<time>'+esc(fmtTime(e.at).slice(6))+'</time>';
 if(e.kind==='user')return '<div class="ch-e ch-user"><div class="ch-bubble">'+chText(e.text)+'</div></div>';
 if(e.kind==='assistant')return '<div class="ch-e ch-ai"><span class="ch-av">R</span><div class="ch-say md"><div class="ch-answer-label">'+(/问题|失败|异常|缺陷/.test(e.text)?'结论与发现':'测试结论')+'</div>'+chMd(e.text)+'</div></div>';
 if(e.kind==='ask')return chAskEntry(e);
 if(e.kind==='think'){const id=e.at;const open=ch.thinkAll||ch.openThinks.has(id);const first=e.text.split('\n').find(l=>l.trim())||'';
  return '<details class="ch-e ch-think-blk" data-think="'+esc(id)+'"'+(open?' open':'')+'><summary><span class="ch-ti think">◌</span><span class="ch-tl"><b>思考</b>'+(e.ms?'<span class="muted"> · '+(e.ms/1000).toFixed(1)+' 秒</span>':'')+'<span class="ch-tp muted">'+esc(first.slice(0,120))+'</span></span><span class="ch-chev" aria-hidden="true">›</span></summary><div class="ch-tt md">'+chMd(e.text)+'</div></details>';}
 if(e.kind==='note')return '<div class="ch-e ch-note">'+esc(e.text)+'</div>';
 if(e.kind==='captcha'){const src=chShotURL(e.shot);
  return '<div class="ch-e ch-captcha '+e.status+'"><img src="'+src+'" alt="验证码图片"><div class="ch-aq"><b>'+(e.status==='pending'?'请输入验证码':e.status==='done'?'已输入验证码':'没有输入验证码')+'</b><span>'+esc(e.why||'')+'</span></div>'
   +(e.status==='pending'?'<div class="ch-ab"><input class="ch-cin" maxlength="32" autocomplete="off" aria-label="验证码" placeholder="图中的字符或算式答案"><button class="btn sm" type="button" data-captcha-cancel="'+esc(e.id)+'">取消</button><button class="btn sm primary" type="button" data-captcha="'+esc(e.id)+'">提交</button></div>':'')+'</div>';}
 if(e.kind==='error')return '<div class="ch-e ch-err"><b>出错了</b>'+esc(e.text)+'</div>';
 if(e.kind==='shot'){const src=chShotURL(e.shot);return '<figure class="ch-e ch-pic"><a href="'+src+'" target="_blank" rel="noopener" title="打开原图"><img src="'+src+'" alt="'+esc(e.caption)+'" loading="lazy"></a><figcaption><b>'+esc(e.caption)+'</b>'+(e.url?'<span class="muted">'+esc(e.url)+'</span>':'')+'<span class="ch-pa"><a class="btn sm" href="'+src+'" download="'+esc(chFileName(e))+'">下载</a><button class="btn sm" type="button" data-copy-shot="'+esc(e.shot)+'">复制图片</button></span></figcaption></figure>';}
 if(e.kind==='skill')return '<div class="ch-e ch-tool"><span class="ch-ti sk">S</span><span class="ch-tl">读取 skill「'+esc(e.name)+'」</span>'+time+'</div>';
 if(e.kind==='file')return '<div class="ch-e ch-tool"><span class="ch-ti case">'+(e.action==='plan'?'≡':'⌘')+'</span><span class="ch-tl">'+(e.action==='plan'?'保存测试计划':'写入测试脚本')+' <button class="ch-link" type="button" data-view-file="'+esc(e.file)+'">'+esc(e.file)+'</button></span>'+time+'</div>';
 if(e.kind==='case'){const c=ch.cur.candidates[e.index];return c?'<div class="ch-e ch-tool"><span class="ch-ti case">+</span><span class="ch-tl">记录候选用例 <b>'+esc(c.title)+'</b>'+(c.verified?'':' <span class="muted">（未验证）</span>')+'</span>'+time+'</div>':'';}
 if(e.kind==='save-offer'){const list=e.candidates.map(i=>({i,c:ch.cur.candidates[i]})).filter(x=>x.c);if(!list.length)return '';
  if(e.status!=='pending'){const n=list.filter(x=>x.c.saved).length;return '<div class="ch-e ch-note">'+(e.status==='saved'?'已保存 '+n+' 条候选用例':'这次没有保存候选用例'+(n?'（已保存 '+n+' 条）':'')+'，需要时可以在右侧「候选用例」里保存')+'</div>';}
  const freeTarget=ch.cur.projectId==='_free';const projects=state.projects.filter(p=>!p.demo);
  return '<div class="ch-e ch-save"><div class="ch-save-h"><b>要把这次测出的用例保存到用例库吗？</b><span class="muted">保存后可以在用例库里查看、修改，确认后才进入回归。未验证的默认不勾选。</span></div>'
   +'<label class="ch-save-all"><input type="checkbox" data-save-all>全选</label><ul class="ch-save-l">'+list.map(({i,c})=>'<li><label><input type="checkbox" data-save-pick="'+i+'"'+(c.saved?' disabled':c.verified?' checked':'')+'>'
    +'<span class="badge '+(c.verified?'pass':'block')+' plain">'+(c.verified?'已验证':'未验证')+'</span><b>'+esc(c.title)+'</b>'+(c.module?'<span class="muted">'+esc(c.module)+'</span>':'')+(c.saved?'<span class="ch-saved">已保存</span>':'')+'</label></li>').join('')+'</ul>'
   +(freeTarget?'<label class="ch-save-to"><span class="muted">保存到项目</span><select data-save-project>'+(projects.length?'<option value="">请选择</option>'+projects.map(p=>'<option value="'+esc(p.id)+'">'+esc(p.name)+'</option>').join(''):'<option value="">还没有项目</option>')+'</select></label>'+(ch.cur.target?'<button class="btn sm" type="button" data-save-project>新建项目并保存</button>':''):'')
   +'<div class="ch-ab"><button class="btn sm ghost" type="button" data-save-dismiss>不保存</button><button class="btn sm" type="button" data-save-cases="pending">保存为待确认</button><button class="btn sm primary" type="button" data-save-cases="confirm">确认并保存</button></div></div>';}
 if(e.kind==='approval'){
  const st={pending:'',approved:'<span class="badge pass">已同意</span>',denied:'<span class="badge fail">已拒绝</span>',expired:'<span class="badge queue">已失效</span>'}[e.status];
  return '<div class="ch-e ch-approve '+e.status+'"><div class="ch-aq"><b>需要你确认：'+esc(e.label)+'</b><span>'+esc(e.reason)+'</span></div>'
   +(e.status==='pending'?'<div class="ch-ab"><button class="btn sm" type="button" data-deny="'+esc(e.id)+'">拒绝</button><button class="btn sm primary" type="button" data-approve="'+esc(e.id)+'">同意执行</button></div>':st)+'</div>';}
 const ic=chToolIcon[e.status]||'·';
 return '<div class="ch-e ch-tool '+e.status+'"'+(e.shot?' data-shot="'+esc(e.shot)+'" role="button" tabindex="0" title="查看这一步的截图"':'')+'><span class="ch-ti '+e.status+'">'+ic+'</span><span class="ch-tl">'+esc(e.label)
  +(e.detail&&e.status!=='ok'?'<small>'+esc(e.detail)+'</small>':'')+'</span>'+(e.shot?'<span class="ch-cam" aria-hidden="true">▣</span>':'')+'<span class="muted ch-ms">'+(e.ms/1000).toFixed(1)+'s</span>'+time+'</div>';
}
function chRenderFeed(force){
 const feed=$('#ch-feed');const s=ch.cur;if(force)ch.count=0;
 if(!s||!s.entries.length){ch.count=0;const ideas=chModeIdeas[ch.mode]||chIdeas;const m=chModes.find(x=>x[0]===ch.mode);feed.innerHTML='<div class="ch-welcome"><span class="ch-av lg">✦</span><h4>'+(ch.mode==='chat'?'告诉 AI 要测试什么':esc(m[1]))+'</h4><p class="muted">'+(ch.mode==='chat'?(chFree()?'这次不绑定项目：在消息里写上要测试的网址，AI 会打开它一步步操作并截图，验证过的测试点会记成候选用例。':'它会打开「'+esc((ch.free?state.projects.find(p=>p.id===(ch.cur?.projectId||ch.pick)):project())?.name||'')+'」，一步步操作并截图，验证过的测试点会记成候选用例。'):esc(m[2])+'。结果保存在右侧「Playwright 脚本」，可以运行和导出。')+'</p><div class="ch-ideas">'+ideas.map((t,i)=>'<button class="chip" type="button" data-idea="'+i+'">'+esc(t)+'</button>').join('')+'</div></div>';return;}
 const key=s.id+':'+JSON.stringify(s.entries)+':'+s.status+':'+JSON.stringify(s.candidates);
 if(key!==ch.count){ch.count=key;feed.innerHTML=chEntries(s.entries)+'<div id="ch-results"></div>'+(s.status==='running'?'<div id="ch-live"></div>':'');const cin=feed.querySelector('.ch-captcha.pending .ch-cin');if(cin){cin.addEventListener('keydown',ev=>{if(ev.key==='Enter'){ev.preventDefault();cin.closest('.ch-captcha').querySelector('[data-captcha]').click();}});cin.focus();}}
 chRenderResult();
 chRenderLive();
 feed.querySelectorAll('form[data-ask]').forEach(form=>{
  if(form.dataset.bound)return;form.dataset.bound='1';
  form.onsubmit=ev=>{ev.preventDefault();chSubmitAsk(form);};
  form.querySelector('[data-ask-cancel]').onclick=()=>chSubmitAsk(form,true);
  form.querySelector('input')?.focus({preventScroll:true});form.scrollIntoView({block:'nearest'});
 });
 if(ch.follow||s.status==='waiting')feed.scrollTop=feed.scrollHeight;
}
function chEntries(entries){
 const process=new Set(['tool','think','shot','skill','file','case']);let html='',batch=[],start=0;
 const flush=()=>{if(!batch.length)return;const id='execution-'+start;const n=batch.filter(e=>e.kind==='tool').length||batch.filter(e=>e.kind!=='shot'&&e.kind!=='think').length;
  const seconds=Math.round(batch.reduce((sum,e)=>sum+(Number(e.ms)||0),0)/1000);
  html+='<details class="ch-execution" data-think="'+id+'"'+(ch.openThinks.has(id)||ch.thinkAll?' open':'')+'><summary>用时 '+Math.floor(seconds/60)+' 分 '+seconds%60+' 秒 <span aria-hidden="true">›</span><small>执行了 '+n+' 步</small></summary><div class="ch-execution-body">'+batch.map(e=>chEntry(e)+(e.kind==='tool'&&e.shot?'<img class="ch-step-shot" src="'+chShotURL(e.shot)+'" alt="'+esc(e.label)+'的截图" loading="lazy">':'')).join('')+'</div></details>';batch=[];};
 entries.forEach((e,i)=>{if(process.has(e.kind)){if(!batch.length)start=i;batch.push(e);}else{flush();html+=chEntry(e);}});flush();return html;
}
// The row at the bottom while the model works: its reasoning for the current step, streamed in, folded by default.
function chRenderLive(){
 const box=$('#ch-live');const s=ch.cur;if(!box||!s||s.status!=='running')return;const lt=s.liveThink;
 const secs=lt?Math.max(0,(Date.now()-Date.parse(lt.since))/1000).toFixed(0):'';
 if(!lt?.text){if(box.dataset.state!=='wait'){box.dataset.state='wait';box.className='ch-e ch-think';box.innerHTML='<span class="ch-dots"><i></i><i></i><i></i></span>AI 正在思考和操作…';}return;}
 const last=lt.text.split('\n').filter(l=>l.trim()).at(-1)||'';
 if(box.dataset.state!=='think'){box.dataset.state='think';box.className='ch-e ch-think-blk ch-live';
  box.innerHTML='<details'+(ch.liveOpen?' open':'')+'><summary><span class="ch-dots"><i></i><i></i><i></i></span><span class="ch-tl"><b>正在思考</b><span class="muted ch-lsec"></span><span class="ch-tp muted"></span></span><span class="ch-chev" aria-hidden="true">›</span></summary><div class="ch-tt md"></div></details>';
  box.querySelector('details').addEventListener('toggle',e=>{ch.liveOpen=e.target.open;localStorage.setItem('rl-live-think',ch.liveOpen?'1':'0');if(ch.liveOpen){const tt=box.querySelector('.ch-tt');tt.scrollTop=tt.scrollHeight;}});}
 box.querySelector('.ch-lsec').textContent=' · '+secs+' 秒';box.querySelector('.ch-tp').textContent=last.slice(-120);
 const tt=box.querySelector('.ch-tt');if(tt.dataset.len!==String(lt.text.length)){const atEnd=tt.scrollHeight-tt.scrollTop-tt.clientHeight<24;tt.dataset.len=String(lt.text.length);tt.innerHTML=chMd(lt.text);if(atEnd)tt.scrollTop=tt.scrollHeight;}
}
function chRenderShot(){
 const s=ch.cur;const name=ch.shown||s?.shot;const box=$('#ch-img');
 $('#ch-url').textContent=s?.url||'';
 if(!name){delete box.dataset.src;box.innerHTML='<div class="ch-noshot muted">发送第一条消息后，这里显示浏览器当前画面</div>';return;}
 const src=chShotURL(name);
 if(box.dataset.src===src)return;box.dataset.src=src;
 box.innerHTML='<a href="'+src+'" target="_blank" rel="noopener"><img src="'+src+'" alt="浏览器截图"></a>'+(ch.shown&&ch.shown!==s.shot?'<button class="btn sm ch-back" type="button" data-shot="'+esc(s.shot||'')+'">回到最新画面</button>':'');
}
function chRenderCases(){
 const list=ch.cur?.candidates||[];$('#ch-ccount').textContent=list.length?list.filter(c=>c.verified).length+' / '+list.length+' 已验证':'';$('#ch-copy').hidden=!list.length;
 $('#ch-clist').innerHTML=list.length?'<ol class="ch-cl">'+list.map((c,i)=>'<li><details><summary><span class="badge '+(c.verified?'pass':'block')+' plain">'+(c.verified?'已验证':'未验证')+'</span><b>'+esc(c.title)+'</b>'+(c.saved?'<span class="ch-saved" title="已保存为 '+esc(c.saved.caseId)+'">已保存</span>':'')+(c.module?'<span class="muted">'+esc(c.module)+'</span>':'')+'</summary>'
  +(c.preconditions?'<p><em>前置</em>'+esc(c.preconditions)+'</p>':'')+'<p><em>步骤</em></p><ol>'+c.steps.map(x=>'<li>'+esc(x)+'</li>').join('')+'</ol><p><em>预期</em></p><ul>'+c.expected.map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul>'
  +(c.evidence?'<p class="ch-ev"><em>实际看到</em>'+esc(c.evidence)+'</p>':'')+'</details></li>').join('')+'</ol>'
  :'<p class="ch-empty-list muted">AI 验证完一个测试点后会记在这里。</p>';
}
function chRenderSkills(){
 const box=$('#ch-skills');if(!ch.skills.length){box.innerHTML='<span class="muted">技能：未安装。把 skill 文件夹（含 SKILL.md）放进 platform-data/skills 即可勾选。</span>';return;}
 if(box.dataset.k===ch.skills.map(k=>k.name).join()+[...ch.picked].join()+(chWorking(ch.cur)?1:0))return;box.dataset.k=ch.skills.map(k=>k.name).join()+[...ch.picked].join()+(chWorking(ch.cur)?1:0);
 box.innerHTML='<span class="muted">技能</span>'+ch.skills.map(k=>'<label class="chip ch-sk" title="'+esc(k.description)+'"><input type="checkbox" data-skill="'+esc(k.name)+'"'+(ch.picked.has(k.name)?' checked':'')+(chWorking(ch.cur)?' disabled':'')+'>'+esc(k.name)+'</label>').join('');
}
function chCasesText(){return ch.cur.candidates.map((c,i)=>(i+1)+'. '+c.title+(c.verified?'':'（未验证）')+(c.module?'\n模块：'+c.module:'')+(c.preconditions?'\n前置：'+c.preconditions:'')+'\n步骤：\n'+c.steps.map((x,j)=>'  '+(j+1)+') '+x).join('\n')+'\n预期：\n'+c.expected.map(x=>'  - '+x).join('\n')).join('\n\n');}

async function chLoadFiles(){if(!chScripts()){ch.files={plans:[],scripts:[]};ch.running=false;return ch.files;}const r=await api(chScripts());ch.files=r;ch.running=r.running;return r;}
function chRenderModes(){
 const box=$('#ch-modes');if(!box)return;const lock=chWorking(ch.cur);
 box.innerHTML=chModes.map(([k,l,d])=>'<button type="button" role="radio" class="ch-mode'+(ch.mode===k?' on':'')+'" aria-checked="'+(ch.mode===k)+'" data-mode="'+k+'" title="'+esc(d)+'"'+(lock?' disabled':'')+'>'+(k==='chat'?'':'<span class="pw">PW</span>')+esc(l)+'</button>').join('');
 $('#ch-skills').hidden=ch.mode!=='chat';
}
function chRenderFiles(){
 const box=$('#ch-flist');if(!box)return;const {plans=[],scripts=[]}=ch.files||{};
 chRenderResult();
 chRenderContext();
 const key=JSON.stringify([ch.projectId,plans,scripts,ch.running]);if(key===ch.filesKey&&box.hasChildNodes())return;ch.filesKey=key;
 const pass=scripts.filter(x=>x.last?.status==='passed').length;
 $('#ch-fcount').textContent=scripts.length?pass+' / '+scripts.length+' 通过':plans.length?plans.length+' 份计划':'';
 $('#ch-run-all').hidden=!scripts.length;$('#ch-run-all').disabled=ch.running;$('#ch-run-all').textContent=ch.running?'运行中…':'▶ 全部运行';
 const ex=$('#ch-export');ex.hidden=!scripts.length&&!plans.length;ex.href=chScripts()+'/export';ex.setAttribute('download','playwright-tests.zip');
 if(!plans.length&&!scripts.length){box.innerHTML='<p class="ch-empty-list muted">在下方选「生成测试计划」或「生成测试脚本」，生成的文件会出现在这里，可以运行、查看和导出。</p>';return;}
 const row=(x,kind)=>{const st=x.last&&chLast[x.last.status];
  return '<li><span class="ch-fi '+kind+'">'+(kind==='plan'?'≡':'⌘')+'</span><button class="ch-fn" type="button" data-view-file="'+esc(x.file)+'" title="'+esc(x.file)+'"><b>'+esc(x.name.replace(/\.spec\.ts$|\.md$/,''))+'</b>'
   +(kind==='test'?'<span class="muted">'+(x.tests.length?esc(x.tests.join('、')):'')+(x.last?' · '+esc(ago(x.last.at))+(x.last.ms?' · '+(x.last.ms/1000).toFixed(1)+'s':''):' · 未运行')+'</span>'+(x.last?.error?'<span class="ch-ferr">'+esc(x.last.error)+'</span>':''):'<span class="muted">测试计划 · '+esc(ago(x.updatedAt))+'</span>')+'</button>'
   +(st?'<span class="badge '+st[1]+'">'+st[0]+'</span>':'')
   +(kind==='test'?'<button class="btn sm ghost" type="button" data-run-file="'+esc(x.file)+'" title="运行"'+(ch.running?' disabled':'')+'>▶</button>':'')
   +'<button class="btn sm ghost red" type="button" data-del-file="'+esc(x.file)+'" title="删除" aria-label="删除">×</button></li>';};
 box.innerHTML=(scripts.length?'<ul class="ch-fl">'+scripts.map(x=>row(x,'test')).join('')+'</ul>':'')+(plans.length?'<div class="ch-fsub muted">测试计划</div><ul class="ch-fl">'+plans.map(x=>row(x,'plan')).join('')+'</ul>':'');
}
function chRenderResult(){
 const box=$('#ch-results');if(!box)return;
 const results=(ch.files.scripts||[]).filter(s=>['passed','failed','flaky','skipped'].includes(s.last?.status));
 if(!results.length){chSet(box,'');return;}
 const passed=results.filter(s=>s.last.status==='passed').length,failed=results.filter(s=>s.last.status==='failed');
 chSet(box,'<section class="ch-result" aria-label="脚本执行结果"><div class="ch-result-counts"><span class="up"><b>'+passed+'</b> 通过</span><span class="down"><b>'+failed.length+'</b> 失败</span></div><div class="progress">'+bar(passed/results.length*100+'%','var(--pass)')+bar(failed.length/results.length*100+'%','var(--fail)')+'</div>'+(failed.length?'<ul class="ch-result-failures">'+failed.map(s=>'<li><code>'+esc(s.file)+'</code>'+esc(s.last.error||'失败')+'</li>').join('')+'</ul>':'')+'</section>');paint(box);
}
async function chViewFile(file){
 const r=await api(chScripts()+'/file?path='+encodeURIComponent(file));let d=$('#ch-file');
 if(!d){d=document.createElement('dialog');d.id='ch-file';d.className='ch-filedlg';document.body.append(d);d.addEventListener('click',e=>{if(e.target===d||e.target.closest('[data-close]'))d.close();});}
 const isPlan=file.endsWith('.md');const s=(ch.files.scripts||[]).find(x=>x.file===file);
 d.innerHTML='<div class="ch-fh"><b>'+esc(file)+'</b>'+(s?.last?'<span class="badge '+chLast[s.last.status][1]+'">'+chLast[s.last.status][0]+'</span>':'')+'<span class="right"><button class="btn sm" type="button" data-copy-file>复制</button>'+(isPlan?'':'<button class="btn sm primary" type="button" data-run-file="'+esc(file)+'">▶ 运行</button>')+'<button class="btn sm ghost" type="button" data-close aria-label="关闭">×</button></span></div>'
  +(isPlan?'<div class="ch-fb md">'+chMd(r.text)+'</div>':'<pre class="ch-fb code"><code>'+esc(r.text)+'</code></pre>');
 d.querySelector('[data-copy-file]').onclick=async()=>{await navigator.clipboard.writeText(r.text);toast('已复制 '+file);};
 const run=d.querySelector('[data-run-file]');if(run)run.onclick=()=>{d.close();chRunFiles([file]);};
 d.showModal();
}
async function chRunFiles(files){
 if(ch.running)return;ch.running=true;ch.filesKey='';chRenderFiles();toast(files.length?'正在运行 '+files[0]:'正在运行全部脚本…');
 try{const r=await api(chScripts()+'/run',{method:'POST',body:JSON.stringify({files})});ch.files={...ch.files,scripts:r.scripts};
  const f=r.runs.filter(x=>x.status==='failed').length;toast(r.runs.length?(f?f+' 个脚本失败，可切换到「修复失败脚本」让 AI 修复':'全部通过（'+r.runs.length+' 个）'):'没有运行任何测试');}
 catch(e){toast(e.message);}finally{ch.running=false;ch.filesKey='';chRenderFiles();}
}
