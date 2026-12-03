// AI autonomous exploration: the exploration page (last run, functional map, baseline scenarios, launch, safety rules). Loaded after app.js and workbench.js.
const ex={data:null,projectId:null,lastJobs:'',busy:false,open:new Set(),page:''};
const exStatus={baseline:'通过',passed:'通过',failed:'失败',pending:'待判定',blocked:'被拦截'};
const exBadge={baseline:'queue',passed:'pass',failed:'fail',pending:'block',blocked:'stop'};
const exActions={click:'点击',fill:'填写',select:'选择',press:'按键',goto:'打开',upload:'上传',assertText:'检查文字',assertVisible:'检查可见',assertValue:'检查值',assertURL:'检查网址'};
function exploreMenus(){return ex.projectId===selected&&ex.data?ex.data.menus||[]:[];}
const exSettings=p=>p?.exploreSettings||{writes:true,cleanup:true,maxPages:30,maxScenariosPerPage:10,tokenBudget:3000000,aiQuota:10};

async function loadExplore(){
 const p=project();if(!p||p.demo){ex.data=null;ex.projectId=null;return;}
 if(ex.projectId!==p.id){ex.open.clear();ex.page='';}
 const id=p.id;const data=await api('/api/projects/'+id+'/explore');if(selected!==id)return;
 const first=ex.projectId!==id;ex.data=data;ex.projectId=id;
 renderExplore();if(first||$('#run-dialog')?.open){modulesKey='';renderScope();renderTabs();}
 if(typeof renderWbExplore==='function')renderWbExplore();
}
const fmtK=n=>n>=1000?Math.round(n/1000).toLocaleString()+'K':String(n);
function renderExplore(){
 const d=ex.data;if(!d)return;const p=project();const s=exSettings(p);
 const pages=d.pages||[];const scenarios=d.scenarios||[];
 const last=d.lastRun;const active=scenarios.filter(x=>x.status==='active');
 const running=projectJobs().find(j=>j.kind==='explore'&&isActive(j));
 if(running?running.id!==exl.job||!exl.timer:exl.job)liveTick();
 // last run strip
 const box=$('#ex-last');
 const stopAct=running?'<button class="btn danger" type="button" data-stop-explore="'+esc(running.id)+'"'+(running.status==='stopping'||stoppingJobs.has(running.id)?' disabled':'')+'>'+(running.status==='stopping'||stoppingJobs.has(running.id)?'正在停止…':running.status==='queued'?'取消排队':'停止探索')+'</button>':'';
 if(last){box.className='card last';
  box.innerHTML='<div class="lh"><b>上次探索 · '+esc(fmtTime(last.at))+'</b><span>'+(lastJobLabel(last))+'</span><span>'+(running?'<span class="badge run">探索中</span>':last.problems?'<span class="badge fail">发现 '+last.problems+' 个问题</span>':'<span class="badge pass">没有发现问题</span>')+'</span></div>'
   +'<div class="st5"><b>'+last.pages+'</b><span>页面</span></div><div class="st5"><b class="'+(last.problems?'down':'')+'">'+last.problems+'</b><span>问题</span></div><div class="st5"><b>'+active.length+'</b><span>已测场景</span></div><div class="st5"><b>'+fmtK(last.tokens)+'</b><span>token（预算 '+fmtK(s.tokenBudget)+'）</span></div><div class="st5"><b>'+exMinutes(last.durationMs)+'</b><span>用时</span></div>'
   +'<div class="la">'+(last.reportURL?'<a class="btn" href="'+esc(last.reportURL)+'" target="_blank" rel="noopener">查看探索报告 ↗</a>':'')+(running?stopAct:'<button class="btn primary" type="button" data-reexplore>重新探索</button>')+'</div>';}
 else{box.className='card last empty';box.innerHTML='<p>'+(running?'<span class="badge run">探索中</span> 正在进行第一次探索：扫描菜单、检查每个页面、边操作边记录测试点覆盖。完成后在这里显示结果。':'还没有探索过。第一次会扫描整个系统的菜单，按每个页面的入口列出测试点；之后每次接着测还没覆盖的测试点和新出现的页面。')+'</p>'+(running?'<div class="la"><button class="btn" type="button" data-job="'+esc(running.id)+'">查看进度</button>'+stopAct+'</div>':'')+'</div>';}
 // functional map, grouped by top-level menu
 const groups=new Map();for(const pg of pages){const g=pg.path.length>1?pg.path[0]:'';if(!groups.has(g))groups.set(g,[]);groups.get(g).push(pg);}
 const failedPages=new Set(scenarios.filter(x=>x.status==='active'&&x.lastStatus==='failed').map(x=>x.pageKey));
 const pendingPages=new Set(scenarios.filter(x=>x.status==='active'&&['pending','blocked'].includes(x.lastStatus)).map(x=>x.pageKey));
 $('#ex-map-count').textContent=pages.length?pages.length+' 个页面':'';
 $('#ex-map').innerHTML=pages.length?[...groups].map(([g,list])=>(g?'<div class="tg">'+esc(g)+'<span class="muted">'+list.length+' 页</span></div>':'')+list.map(pg=>{const dot=pg.missing?'idle':failedPages.has(pg.key)?'fail':pendingPages.has(pg.key)?'warn':pg.scenarios?'ok':'idle';const name=g?pg.path.slice(1).join(' / '):pg.path.join(' / ');
  return '<button type="button" class="tp'+(g?'':' flat')+(pg.missing?' miss':'')+(ex.page===pg.key?' cur':'')+'" data-page="'+esc(pg.key)+'"><i class="dot '+dot+'"></i><span title="'+esc(pg.path.join(' / '))+'">'+esc(name)+'</span><small>'+(pg.missing?'上次扫描时已找不到':pg.actions+' 入口 · '+pg.scenarios+' 场景')+'</small></button>';}).join('')).join('')
  :'<div class="empty-box">第一次探索后显示扫描到的菜单和页面</div>';
 // scenario filters
 const pageSelect=$('#ex-page');pageSelect.innerHTML='<option value="">全部页面</option>'+pages.filter(x=>x.scenarios).map(x=>'<option value="'+esc(x.key)+'">'+esc(x.path.join(' / '))+'</option>').join('');pageSelect.value=pages.some(x=>x.key===ex.page)?ex.page:'';
 const status=$('#ex-status').value;const n=st=>scenarios.filter(x=>x.status==='active'&&(x.lastStatus||'baseline')===st).length;
 const chip=(cls,label,count,value)=>count||value===status?'<button type="button" class="chip '+cls+(status===value?' on':'')+'" data-ex-status="'+value+'">'+label+' <b>'+count+'</b></button>':'';
 $('#ex-chips').innerHTML=chip('c-pass','通过',n('passed')+n('baseline'),'passed')+chip('c-failed','上次失败',n('failed'),'failed')+chip('','已排除',scenarios.filter(x=>x.status==='excluded').length,'excluded');
 $('#explore-count').textContent=active.length+' 个 · 探索时记住已测过的场景，下次不重复；需要回归的可以存成用例';
 const rows=scenarios.filter(x=>(!pageSelect.value||x.pageKey===pageSelect.value)&&(!status||(status==='excluded'?x.status==='excluded':x.status==='active'&&(x.lastStatus||'baseline')===status)))
  .sort((a,b)=>rank(a)-rank(b));
 $('#ex-list').innerHTML=scenarios.length?(rows.length?rows.map(exRow).join(''):'<div class="empty-box">没有符合筛选条件的场景</div>'):'<div class="empty-box"><b>还没有已测场景</b>探索时测过的场景会记在这里，下次探索不再重复，接着测还没覆盖的测试点。</div>';
 // safety rules
 $('#ex-rules').innerHTML=[['y','✓','新建数据带运行标记，如 <span class="mark">RL3F2A9C</span>'],['y','✓','只修改、删除带标记的数据'],['n','×','清空、批量删除、退出登录'],['n','×','切换租户、权限 / 成员 / 角色'],['n','×','系统设置、外部网站'],['q','◔','系统 AI 功能最多 '+s.aiQuota+' 次'],[s.writes?'y':'q',s.writes?'✓':'◔',s.writes?'允许新建、修改、上传':'只读：网络层拦截写请求']].map(([c,i,t])=>'<div><i class="'+c+'">'+i+'</i><span>'+t+'</span></div>').join('');
 renderTabs();
}
const rank=x=>x.status==='excluded'?5:({failed:0,pending:1,blocked:2,baseline:3,passed:4})[x.lastStatus||'baseline']??3;
function lastJobLabel(last){const j=state.jobs.find(x=>x.id===last.jobId);if(!j)return '上次运行';return (j.trigger==='schedule'?'定时':'手动')+' · '+(j.modules.join('、')||'全部菜单')+' · 执行 #'+(j.number||'');}
function exRow(x){
 const open=ex.open.has(x.id);const st=x.status==='excluded'?'excluded':x.lastStatus||'baseline';
 const badge=x.status==='excluded'?'<span class="badge queue plain">已排除</span>':'<span class="badge '+(exBadge[st]||'queue')+'">'+(exStatus[st]||'通过')+'</span>';
 const ops=['<button type="button" class="btn sm" data-ex-op="toggle" data-id="'+esc(x.id)+'" aria-expanded="'+open+'">'+(open?'收起':'查看步骤')+'</button>'];
 if(x.status==='active'&&x.lastStatus==='failed')ops.push('<button type="button" class="btn sm'+(open?' primary':'')+'" data-ex-op="rebaseline" data-id="'+esc(x.id)+'" title="删除这个场景，下次探索会重新测这个页面">重新测这个场景</button>');
 ops.push(x.status==='excluded'?'<button type="button" class="btn sm" data-ex-op="include" data-id="'+esc(x.id)+'">恢复</button>':'<button type="button" class="btn sm" data-ex-op="exclude" data-id="'+esc(x.id)+'">排除</button>');
 const page=(ex.data.pages||[]).find(p=>p.key===x.pageKey);
 const meta=[esc(page?page.path.join(' / '):x.pageTitle)];if(x.kind==='write')meta.push('写操作');meta.push(x.steps.length+' 步');if(x.lastAt)meta.push(esc(fmtTime(x.lastAt)));if(!open&&x.lastError&&x.status==='active')meta.push(esc(x.lastError.replace(/^安全规则拦截：/,'').slice(0,60)));
 return '<div class="sc'+(x.status==='excluded'?' excl':'')+'"><div class="sc-h">'+badge+'<div><b title="'+esc(x.title)+'">'+esc(x.title)+'</b><small>'+meta.join(' · ')+'</small></div><div class="ops">'+ops.join('')+'</div></div>'
  +(open?'<div class="sc-d">'+(x.lastError&&x.status==='active'?'<div class="note '+(x.lastStatus==='failed'?'err':'warn')+'"><b>上次结果'+(x.lastStatus==='failed'?' · 失败':'')+'：</b>'+markTags(esc(x.lastError))+'</div>':'')+'<ol class="steps">'+x.steps.map(st=>'<li><span class="act">'+esc(exActions[st.action]||st.action)+'</span><span>'+markTags(esc(st.description))+'</span></li>').join('')+'</ol>'+(x.checks.length?'<div class="muted">检查：'+x.checks.map(c=>markTags(esc(c))).join('；')+'</div>':'')+'</div>':'')+'</div>';
}
const markTags=s=>s.replace(/\b(RL[0-9A-Z]{6})\b/g,'<span class="mark">$1</span>').replace(/\$\{RUN_ID\}/g,'<span class="mark">运行标记</span>');
const exMinutes=ms=>!ms?'—':ms<60000?Math.round(ms/1000)+' 秒':Math.round(ms/60000)+' 分钟';

async function exCall(route,body){
 if(ex.busy)return;ex.busy=true;
 try{const r=await api('/api/projects/'+ex.projectId+'/explore'+route,{method:'POST',body:JSON.stringify(body)});if(r?.scenarios){ex.data=r;}return r;}
 finally{ex.busy=false;renderExplore();}
}
$('#ex-list').addEventListener('click',async e=>{
 const b=e.target.closest('[data-ex-op]');if(!b)return;const id=b.dataset.id;
 if(b.dataset.exOp==='toggle'){ex.open.has(id)?ex.open.delete(id):ex.open.add(id);renderExplore();return;}
 try{await exCall('/scenarios',{ids:[id],action:b.dataset.exOp});toast({exclude:'已排除，探索时不再计入',include:'已恢复',rebaseline:'已删除这个场景，下次探索会重新测试这个页面'}[b.dataset.exOp]);}catch(error){toast(error.message);}
});
$('#ex-map').addEventListener('click',e=>{const b=e.target.closest('[data-page]');if(!b)return;ex.page=ex.page===b.dataset.page?'':b.dataset.page;renderExplore();});
$('#ex-page').addEventListener('change',e=>{ex.page=e.target.value;renderExplore();});
$('#ex-status').addEventListener('change',renderExplore);
$('#ex-chips').addEventListener('click',e=>{const b=e.target.closest('[data-ex-status]');if(!b)return;$('#ex-status').value=$('#ex-status').value===b.dataset.exStatus?'':b.dataset.exStatus;renderExplore();});
function bindExploreReset(){const b=$('#ex-reset');if(!b)return;b.disabled=!ex.data||(!(ex.data.scenarios||[]).length&&!(ex.data.pages||[]).length)||ex.busy;b.onclick=async()=>{
 if(!confirm('清空功能地图、已测场景和测试点覆盖？下次探索会从头扫描整个系统。'))return;
 try{await exCall('/reset',{});toast('已清空探索记录');}catch(error){toast(error.message);}
};}
async function stopExploreTask(id,queued){
 if(!id)return;
 try{
  if(queued){await api('/api/jobs/'+encodeURIComponent(id)+'/cancel',{method:'POST',body:'{}'});await refresh();renderExplore();toast('已取消排队中的探索任务');}
  else{await stopJob(id);renderExplore();}
 }catch(error){toast(error.message);}
}
$('#exl-stop')?.addEventListener('click',()=>stopExploreTask($('#exl-stop')?.dataset.jobId,$('#exl-stop')?.dataset.queued==='1'));
$('#ex-last')?.addEventListener('click',e=>{
 const stopBtn=e.target.closest('[data-stop-explore]');
 if(stopBtn){const j=projectJobs().find(x=>x.id===stopBtn.dataset.stopExplore);stopExploreTask(stopBtn.dataset.stopExplore,j?.status==='queued');return;}
 if(e.target.closest('[data-reexplore]'))openRunDialog('explore');
});

// Live exploration panel: while an exploration job runs, poll its snapshot every 2 s and draw pages, the current
// scenario's steps, the newest screenshot and safety events. Stops polling once nothing is running or the view changes.
const exl={timer:null,job:'',shotAt:''};
const exlPhase={login:'登录',map:'扫描菜单',pages:'检查页面',cleanup:'清理数据'};
const exlPage={current:'检查中',ok:'完成',problem:'有问题',unreachable:'打不开',skipped:'跳过',missing:'已找不到',pending:'等待'};
const exlStep={pass:'✓',passed:'✓',fail:'✕',failed:'✕',run:'…',todo:'',skipped:'–',blocked:'⛔'};
const exlSafety={block:'拦截',write:'写入',net:'拦截',ai:'AI 功能',cleanup:'清理'};
function liveTick(){
 clearTimeout(exl.timer);exl.timer=null;
 const job=view==='explore'?projectJobs().find(j=>j.kind==='explore'&&isActive(j)):null;
 const box=$('#ex-live');if(!box)return;
 if(!job){box.hidden=true;exl.job='';return;}
 api('/api/jobs/'+job.id+'/live').then(r=>{if(view!=='explore'||selected!==job.projectId)return;renderExLive(r);}).catch(()=>{}).finally(()=>{if(!exl.timer)exl.timer=setTimeout(liveTick,2000);});
}
function renderExLive(r){
 const box=$('#ex-live');const l=r.live;box.hidden=false;
 if(exl.job!==r.job.id){exl.job=r.job.id;exl.shotAt='';}
 const stopBtn=$('#exl-stop');
 if(stopBtn){
  const active=r.job&&isActive(r.job);
  stopBtn.hidden=!active;
  if(active){
   const stopping=r.job.status==='stopping'||stoppingJobs.has(r.job.id);
   stopBtn.dataset.jobId=r.job.id;
   stopBtn.dataset.queued=r.job.status==='queued'?'1':'';
   stopBtn.disabled=stopping;
   stopBtn.textContent=stopping?'正在停止…':r.job.status==='queued'?'取消排队':'停止探索';
  }
 }
 $('#exl-phase').textContent=l?exlPhase[l.phase]||l.phase:'准备中';
 $('#exl-step').textContent=r.progress?.step||'正在启动浏览器';
 if(!l){$('#exl-meter').textContent='';$('#exl-plist').innerHTML='';$('#exl-scen').textContent='等待开始';$('#exl-say').textContent='';$('#exl-steps').innerHTML='';$('#exl-list').innerHTML='';$('#exl-safety').innerHTML='';$('#exl-scount').textContent='';return;}
 $('#exl-meter').innerHTML='<span>token <b>'+fmtK(l.tokens)+'</b> / '+fmtK(l.budget)+'</span><span>问题 <b class="'+(l.problems?'down':'')+'">'+l.problems+'</b></span>'+(l.writes?'<span>写入 <b>'+l.writeCount+'</b></span>':'')+'<span>拦截 <b>'+l.blockedCount+'</b></span>';
 $('#exl-pcount').textContent=l.pagesDone+' / '+l.pages.length+(l.pages.length>l.maxPages?'（上限 '+l.maxPages+'）':'');
 $('#exl-plist').innerHTML=l.pages.map(pg=>{const dot={current:'run',ok:pg.drift?'warn':'ok',problem:'fail',unreachable:'fail',missing:'idle',skipped:'idle',pending:'idle'}[pg.status]||'idle';
  return '<li class="'+(pg.status==='current'?'cur':'')+'"><i class="dot '+dot+'"></i><span title="'+esc(pg.path.join(' / '))+'">'+esc(pg.path.join(' / '))+'</span>'+(pg.isNew?'<em class="nw">新页面</em>':pg.fresh?'<em class="nw">+'+pg.fresh+' 入口</em>':'')+'<small>'+(exlPage[pg.status]||pg.status)+(pg.scenarios?' · '+pg.scenarios+' 场景':'')+(pg.problems?' · '+pg.problems+' 问题':'')+'</small></li>';}).join('');
 const c=l.cur;
 $('#exl-scen').innerHTML=c?'探索 · '+esc(c.scenario||'正在决定下一步')+(c.kind?' <span class="badge queue">'+esc(c.kind==='write'?'写操作':'只读')+'</span>':'')+' <span class="muted">第 '+c.stepNo+' / '+c.maxSteps+' 步</span>':(l.phase==='pages'?'正在读取页面':'—');
 $('#exl-say').textContent=c?.say||'';
 $('#exl-steps').innerHTML=c?c.steps.map(st=>'<li class="s-'+esc(st.s)+'"><i>'+(exlStep[st.s]??'')+'</i><span>'+esc(st.d)+(st.e?'<small>'+esc(st.e)+'</small>':'')+'</span></li>').join(''):'';
 $('#exl-list').innerHTML=l.list.length?l.list.map(x=>'<li><span class="badge '+(exBadge[x.status]||'queue')+'">'+esc(exStatus[x.status]||x.status)+'</span>'+(x.isNew?'<em class="nw">新</em>':'')+esc(x.title)+'</li>').join(''):'<li class="muted">本页还没有场景</li>';
 if(l.shot&&l.shotAt!==exl.shotAt){exl.shotAt=l.shotAt;$('#exl-img').src='/api/jobs/'+r.job.id+'/live-shot?t='+encodeURIComponent(l.shotAt);}
 $('#exl-img').hidden=!l.shot;$('#exl-url').textContent=l.url||'';
 $('#exl-scount').textContent=l.safety.length?l.safety.length+' 条':'';
 $('#exl-safety').innerHTML=l.safety.length?l.safety.map(e=>'<li class="k-'+esc(e.kind)+'"><b>'+esc(exlSafety[e.kind]||e.kind)+'</b><span>'+esc(e.text)+(e.sub?'<small>'+esc(e.sub)+'</small>':'')+'</span></li>').join(''):'<li class="muted">还没有拦截或写入</li>';
}
