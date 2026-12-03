// Live page of one case run (#/p/<project>/run/<job>): overall progress, every case's state grouped by module,
// the case in progress with its steps and newest screenshot, and the run log. Polls /api/jobs/<id>/live every 2 s
// while the job is active; once it ends the page shows the result and links to the report.
const rl={job:'',timer:null,filter:'',shotAt:'',data:null,logOpen:false,ex:null};
const rlCase={passed:['✓','p'],repaired:['✓','p'],failed:['✕','f'],blocked:['!','b'],interrupted:['■','b'],unexecuted:['–','q'],running:['','r'],queued:['','q']};
const rlStep={passed:'✓',failed:'✕',interrupted:'■',run:'',todo:''};
const rlSource={version:'版本脚本回放',workspace:'最新脚本回放',planned:'新规划',fixture:'示例计划',replayed:'照上次路径',replanned:'上次路径走不通，AI 接着测',ai:'AI 现场测'};
const rlActions={verify:'核对预期',hover:'悬停',wait:'等待',scroll:'滚动',step:'步骤',expect:'断言',manualCheck:'人工确认',click:'点击',fill:'填写',select:'选择',press:'按键',goto:'打开',upload:'上传',captcha:'验证码',assertText:'检查文字',assertVisible:'检查可见',assertValue:'检查值',assertURL:'检查网址',aiAct:'视觉操作',aiAssert:'视觉检查'};
const rlDur=ms=>ms===undefined?'—':ms<60000?(ms/1000).toFixed(1)+'s':Math.floor(ms/60000)+':'+String(Math.floor(ms/1000)%60).padStart(2,'0');
const rlClock=ms=>{const s=Math.max(0,Math.round(ms/1000));return Math.floor(s/60)+':'+String(s%60).padStart(2,'0');};

function loadRunLive(id){
 if(rl.job!==id){rl.job=id;rl.filter='';rl.shotAt='';rl.data=null;rl.logOpen=false;rl.ex=null;$('#rl').innerHTML='<div class="card empty-box">正在加载执行进度…</div>';}
 runLiveTick();
}
function runLiveTick(){
 clearTimeout(rl.timer);rl.timer=null;const id=rl.job;if(view!=='run'||!id)return;
 api('/api/jobs/'+encodeURIComponent(id)+'/live').then(async r=>{if(view!=='run'||rl.job!==id)return;rl.data=r;
  const e=r.job.explore;rl.ex=e&&['running','stopping'].includes(e.status)?await api('/api/jobs/'+encodeURIComponent(e.id)+'/live').catch(()=>null):null;if(view!=='run'||rl.job!==id)return;
  renderRunLive();
  if(isActive(r.job)||exploring(r.job))rl.timer=setTimeout(runLiveTick,2000);})
 .catch(e=>{if(view!=='run'||rl.job!==id)return;
  // A queued job has no batch yet: show the queue position and keep polling.
  const j=state.jobs.find(x=>x.id===id);if(j&&j.status==='queued'){rl.data={job:j,live:null,progress:{},log:''};renderRunLive();rl.timer=setTimeout(runLiveTick,2000);return;}
  $('#rl').innerHTML='<div class="card empty-box"><b>无法读取执行进度</b>'+esc(e.message)+'</div>';});
}
function renderRunLive(){
 const {job,live,progress,log}=rl.data;const p=project();const active=isActive(job);
 const cases=live?.cases||[];const total=cases.length||progress.total||0;
 const n=st=>cases.filter(c=>st==='passed'?['passed','repaired'].includes(c.status):c.status===st).length;
 const done=cases.filter(c=>!['running','queued','unexecuted'].includes(c.status)).length;
 const started=Date.parse(job.startedAt||job.createdAt);const elapsed=(job.finishedAt?Date.parse(job.finishedAt):Date.now())-started;
 const finishedMs=cases.filter(c=>c.ms!==undefined).map(c=>c.ms);const avg=finishedMs.length?finishedMs.reduce((a,b)=>a+b,0)/finishedMs.length:0;
 const remain=active&&avg?Math.max(0,(total-done)*avg-(live?.cur?.elapsed||0)):0;
 const scope=job.caseIds?.length?job.caseIds.length+' 条用例'+(job.replan?'（重新测试）':''):(job.modules.join('、')||'全部模块')+'（'+total+' 条）';
 const exNow=!active&&exploring(job)&&job.explore.status!=='stopping';
 const stopBtn=exNow&&state.canStopJobs?'<button class="btn danger" type="button" data-stop="'+esc(job.id)+'"'+(stoppingJobs.has(job.id)?' disabled':'')+'>'+(job.explore.status==='queued'?'取消探索':'■ 停止探索')+'</button>':active&&state.canStopJobs?'<button class="btn danger" type="button" data-stop="'+esc(job.id)+'"'+(job.status==='stopping'||stoppingJobs.has(job.id)?' disabled':'')+'>'+(job.status==='stopping'?'停止中…':'■ 停止执行')+'</button>':'';
 const head='<div class="page-head rl-head"><div><h1>执行 #'+(job.number||'')+' <span class="badge '+badgeClass[job.status]+'">'+labels[job.status]+'</span></h1><p>'
  +['<span>'+(triggerLabels[job.trigger]||'手动')+'触发</span>','<span>'+esc(scope)+'</span>','<span>开始于 '+esc(fmtTime(job.startedAt||job.createdAt))+'</span>'].join('')+'</p></div>'
  +'<div class="actions"><a class="btn" href="#/p/'+encodeURIComponent(job.projectId)+'/runs">返回运行记录</a>'+(job.reportURL&&!active?'<a class="btn primary" href="#/p/'+encodeURIComponent(job.projectId)+'/report/'+encodeURIComponent(job.id)+'">查看报告</a>':'')+stopBtn+'</div></div>';
 if(job.status==='queued'){const q=state.jobs.filter(x=>x.status==='queued').reverse();$('#rl').innerHTML=head+'<div class="card empty-box"><b>排队中 · 第 '+(q.findIndex(x=>x.id===job.id)+1)+' 位</b>前面的任务结束后自动开始，关闭页面不影响执行。</div>';return;}
 const w=x=>(total?x/total*100:0)+'%';
 const hero='<div class="card rl-hero"><div><div class="rl-big">'+done+'<small> / '+total+'</small></div><div class="muted rl-cap">已完成用例</div></div>'
  +'<div><div class="progress rl-bar">'+bar(w(n('passed')),'var(--pass)')+bar(w(n('failed')),'var(--fail)')+bar(w(n('blocked')+n('interrupted')),'var(--block)')+bar(w(n('running')),'var(--run)')+'</div>'
  +'<div class="rl-counts"><span><b class="up">'+n('passed')+'</b>通过</span><span><b class="down">'+n('failed')+'</b>失败</span>'+(cases.some(c=>c.outcome)?['unverifiable','review','outdated'].map(o=>[o,cases.filter(c=>c.outcome===o).length]).filter(([,k])=>k).map(([o,k])=>'<span><b class="amber">'+k+'</b>'+({unverifiable:'无法验证',review:'待确认',outdated:'用例需更新'})[o]+'</span>').join('')+(n('interrupted')?'<span><b class="amber">'+n('interrupted')+'</b>中断</span>':''):'<span><b class="amber">'+(n('blocked')+n('interrupted'))+'</b>未得出结论'+(n('interrupted')?' / 中断':'')+'</span>')+(active?'<span><b class="run-c">'+n('running')+'</b>执行中</span><span><b class="muted-v">'+n('queued')+'</b>待执行</span>':'')+'</div></div>'
  +'<div class="rl-eta">'+(active?'<b>'+(avg?'约 '+Math.max(1,Math.round(remain/60000))+' 分钟':'估算中')+'</b>预计剩余 · 已运行 '+rlClock(elapsed):'<b>'+fmtDur(elapsed)+'</b>'+(job.status==='passed'?'全部通过':job.status==='stopped'?'已停止':'执行结束'))+'</div></div>';
 const alert=!active&&job.error?'<div class="note '+(job.status==='passed'?'ok':'warn')+' rl-alert">'+esc(job.error)+'</div>':'';
 $('#rl').innerHTML=head+hero+alert+'<div class="rl-split">'+rlCaseList(cases,active)+'<div class="rl-main">'+(active?'':rlExploreCard(job))+rlCurrentCard(live?.cur,cases,job,active)+rlLogCard(log,active)+'</div></div>';
 paint($('#rl'));
 const lg=$('#rl-log');if(lg&&!rl.logOpen)lg.scrollTop=lg.scrollHeight;
}
function rlCaseList(cases,active){
 const bad=cases.filter(c=>['failed','blocked','interrupted'].includes(c.status)).length;
 const shown=rl.filter==='bad'?cases.filter(c=>['failed','blocked','interrupted'].includes(c.status)):cases;
 const groups=new Map();for(const c of shown){if(!groups.has(c.module))groups.set(c.module,[]);groups.get(c.module).push(c);}
 const all=new Map();for(const c of cases){const g=all.get(c.module)||{t:0,d:0};g.t++;if(!['running','queued'].includes(c.status))g.d++;all.set(c.module,g);}
 // Long runs: finished passing cases of a module collapse to one line so the current case stays in view.
 const rows=[...groups].map(([m,list])=>{const g=all.get(m);let html='<div class="rl-grp"><span>'+esc(m)+'</span><span>'+g.d+'/'+g.t+'</span></div>';
  const passed=list.filter(c=>['passed','repaired'].includes(c.status));const fold=rl.filter!=='bad'&&passed.length>4;
  let hidden=0;for(const c of list){if(fold&&['passed','repaired'].includes(c.status)&&passed.indexOf(c)>=3){hidden++;continue;}html+=rlCaseRow(c);}
  if(hidden)html+='<div class="rl-ci more"><span></span><span>＋ 另 '+hidden+' 条已通过</span><span></span></div>';return html;}).join('');
 return '<div class="card rl-cases"><div class="card-h"><h3>用例进度</h3><div class="right"><button type="button" class="chip'+(rl.filter?'':' on')+'" data-rl-filter="">全部</button>'+(bad?'<button type="button" class="chip c-failed'+(rl.filter==='bad'?' on':'')+'" data-rl-filter="bad">失败 / 未得出结论 '+bad+'</button>':'')+'</div></div>'
  +(cases.length?'<div class="rl-scroll">'+rows+'</div>':'<div class="empty-box">'+(active?'正在准备用例…':'没有用例记录')+'</div>')+'</div>';
}
function rlCaseRow(c){
 const [ico,cls]=rlCase[c.status]||['','q'];const cur=c.status==='running';
 return '<div class="rl-ci'+(cur?' cur':'')+(['failed'].includes(c.status)?' fl':'')+(c.status==='queued'?' qd':'')+'" title="'+esc(c.error||c.title)+'"><span class="ico '+cls+'">'+ico+'</span><span class="t"><span class="id">'+esc(c.id)+'</span>'+(cur?'<b>'+esc(c.title)+'</b>':esc(c.title))+'</span><span class="tm">'+(cur?'<span class="run-c" data-rl-clock>执行中</span>':c.status==='blocked'?'未得出结论':c.status==='unexecuted'?'未执行':c.status==='queued'?'—':rlDur(c.ms))+'</span></div>';
}
function rlCurrentCard(cur,cases,job,active){
 if(!cur){
  if(active)return '<div class="card"><div class="card-h"><span class="badge run">准备中</span><h3>'+esc(rl.data.progress?.step||'正在启动浏览器')+'</h3></div><div class="empty-box">浏览器启动和登录完成后，这里显示当前用例的步骤和实时截图。</div></div>';
  const last=[...cases].reverse().find(c=>['failed','blocked'].includes(c.status));
  return '<div class="card"><div class="card-h"><h3>执行已结束</h3></div><div class="card-b rl-end">'+(last?'<p>最后一条有问题的用例：<b>'+esc(last.id+' '+last.title)+'</b></p>'+(last.error?'<p class="muted">'+esc(last.error)+'</p>':''):'<p>没有失败或未得出结论的用例。</p>')+(job.reportURL?'<a class="btn primary" href="#/p/'+encodeURIComponent(job.projectId)+'/report/'+encodeURIComponent(job.id)+'">查看报告：截图、断言与 Trace</a>':'')+'</div></div>';
 }
 const c=cases.find(x=>x.id===cur.id)||{id:cur.id,title:'',module:''};
 const doneSteps=cur.steps.filter(s=>['passed','failed','interrupted'].includes(s.s)).length;const runIdx=cur.steps.findIndex(s=>s.s==='run');
 const stepNo=runIdx>=0?runIdx+1:Math.min(cur.steps.length,doneSteps+1);
 const sub=[c.module,rlSource[cur.source]||cur.phase,cur.steps.length?'第 '+stepNo+'/'+cur.steps.length+' 步':cur.phase].filter(Boolean).map(esc).join(' · ');
 const shot=cur.shot?(u=>'<a class="rl-shot-img" href="'+u+'" target="_blank" rel="noopener"><img src="'+u+'" alt="当前页面截图"></a>')('/api/jobs/'+encodeURIComponent(job.id)+'/live-shot?t='+encodeURIComponent(cur.shotAt||'')):'<div class="rl-shot-none">'+(cur.phase&&cur.phase!=='执行'?esc(cur.phase)+'中，':'')+'执行第一步后显示实时截图</div>';
 const steps=cur.steps.length?cur.steps.map((s,i)=>'<div class="rl-stp '+(s.s==='run'?'cur':s.s==='todo'?'todo':s.s==='failed'?'bad':'')+'"><span class="n">'+(s.s==='run'||s.s==='todo'?i+1:rlStep[s.s]||i+1)+'</span><div>'+(s.s==='run'?'<b>'+esc(s.d)+'</b>':esc(s.d))+'<em'+(s.s==='run'?' class="run-c"':'')+'>'+esc(rlActions[s.a]||s.a)+(s.s==='run'?' · 进行中':s.ms!==undefined&&s.s!=='todo'?' · '+rlDur(s.ms):'')+(s.x?' · 预期 '+esc(s.x):'')+'</em>'+(s.e?'<small>'+esc(s.e)+'</small>':'')+'</div></div>').join(''):'<p class="muted">'+esc(cur.phase||'准备中')+'…</p>';
 return '<div class="card"><div class="card-h"><span class="badge run">执行中</span><h3 title="'+esc(c.title)+'">'+esc(c.id+' '+c.title)+'</h3><span class="sub">'+sub+'</span><div class="right"><span class="muted rl-el">已用 '+rlClock(cur.elapsed)+'</span></div></div>'
  +'<div class="rl-cur"><div class="rl-shot"><div class="browser"><div class="bar"><i></i><i></i><i></i><div class="url">'+esc(project()?.baseURL||'')+'</div></div>'+shot+'</div><div class="muted rl-shot-cap"><span>'+(cur.shotAt?'实时截图 · '+esc(new Date(cur.shotAt).toLocaleTimeString('zh-CN',{hour12:false})):'等待截图')+'</span><span>步骤截图与 Trace 随报告保存</span></div></div>'
  +'<div class="rl-steps"><div class="section-title">执行步骤</div>'+steps+'</div></div></div>';
}
// The exploration after the cases is part of this run: its progress here, its results in the run's report.
function rlExploreCard(job){const e=job.explore;if(!e)return '';
 const report='<a class="btn" href="#/p/'+encodeURIComponent(job.projectId)+'/report/'+encodeURIComponent(job.id)+'">在报告中查看</a>';
 if(e.status==='queued')return '<div class="card"><div class="card-h"><span class="badge queue">排队中</span><h3>跑完用例后的 AI 探索</h3></div><div class="empty-box">前面的任务结束后开始探索。</div></div>';
 if(!['running','stopping'].includes(e.status)){const s=e.summary;
  return '<div class="card"><div class="card-h"><span class="badge '+(badgeClass[e.status]||'queue')+'">探索'+(labels[e.status]||'')+'</span><h3>跑完用例后的 AI 探索</h3><div class="right">'+report+'</div></div><div class="card-b">'+(s?'<p>'+s.pages+' 页 · '+s.scenarios+' 个场景 · '+(s.problems?'<b class="down">'+s.problems+'</b> 个问题':'没有发现问题')+' · token '+fmtK(s.tokens||0)+'</p>':'<p class="muted">'+esc(e.error||'探索没有留下结果')+'</p>')+'</div></div>';}
 const r=rl.ex;const l=r?.live;const c=l?.cur;
 const phase=l?(typeof exlPhase!=='undefined'&&exlPhase[l.phase])||l.phase:'准备中';
 const meter=l?'<span>token <b>'+fmtK(l.tokens)+'</b> / '+fmtK(l.budget)+'</span> · <span>页面 '+l.pagesDone+' / '+l.pages.length+'</span> · <span>问题 <b class="'+(l.problems?'down':'')+'">'+l.problems+'</b></span>':'';
 const shot=l?.shot?'<a class="rl-shot-img" href="/api/jobs/'+encodeURIComponent(e.id)+'/live-shot?t='+encodeURIComponent(l.shotAt||'')+'" target="_blank" rel="noopener"><img src="/api/jobs/'+encodeURIComponent(e.id)+'/live-shot?t='+encodeURIComponent(l.shotAt||'')+'" alt="探索中的页面截图"></a>':'<div class="rl-shot-none">'+esc(r?.progress?.step||'正在登录并打开页面')+'</div>';
 const steps=c?.steps?.length?c.steps.map((st,i)=>'<div class="rl-stp '+(st.s==='run'?'cur':st.s==='failed'||st.s==='fail'?'bad':'')+'"><span class="n">'+(typeof exlStep!=='undefined'&&exlStep[st.s]||i+1)+'</span><div>'+esc(st.d)+(st.e?'<em>'+esc(st.e)+'</em>':'')+'</div></div>').join(''):'<div class="muted">'+esc(c?.say||r?.progress?.step||'正在看页面，决定下一步')+'</div>';
 return '<div class="card"><div class="card-h"><span class="badge run">'+(e.status==='stopping'?'探索停止中':'探索中')+'</span><h3>'+esc(c?'探索：'+(c.scenario||'正在决定下一步'):phase)+'</h3><span class="sub">'+meter+'</span></div>'
  +'<div class="rl-cur"><div class="rl-shot"><div class="browser"><div class="bar"><i></i><i></i><i></i><div class="url">'+esc(project()?.baseURL||'')+'</div></div>'+shot+'</div>'+(c?.say?'<div class="muted rl-shot-cap"><span>'+esc(c.say)+'</span></div>':'')+'</div>'
  +'<div class="rl-steps"><div class="section-title">探索步骤</div>'+steps+'</div></div></div>';
}
function rlLogCard(raw,active){
 const lines=String(raw||'').trim().split('\n').filter(Boolean).slice(rl.logOpen?-400:-60).map(rlLogLine).filter(Boolean);
 return '<div class="card"><div class="card-h"><h3>运行日志</h3><span class="sub">'+(active?'实时':'')+'</span><div class="right"><button type="button" class="btn sm ghost" data-rl-log>'+(rl.logOpen?'收起':'展开全部')+'</button><button type="button" class="btn sm ghost" data-rl-copy>复制</button></div></div>'
  +'<div class="rl-log'+(rl.logOpen?' open':'')+'" id="rl-log">'+(lines.length?lines.join(''):'<div class="ts">等待日志…</div>')+'</div></div>';
}
// Worker log lines are JSON events; they are shown as short Chinese lines with a time stamp and a tag.
const rlEvents={'case-start':['in','开始'],'case-finished':['','结束'],'login-start':['in','登录'],'login-success':['ok','登录'],'session-reused':['in','会话'],planning:['in','规划'],'path-replay':['in','路径'],'path-diverged':['wn','路径'],'script-replayed':['in','回放'],'data-preparation':['in','数据'],'step-grounding':['wn','定位'],'step-grounded':['ok','定位'],'plan-correction':['wn','纠正'],'case-error':['er','错误'],'batch-stopped':['er','停止'],'test-data-reused':['in','数据'],captcha:['in','验证码']};
function rlLogLine(line){
 let e;try{e=JSON.parse(line);}catch{return line.length>2?'<div><span class="in">LOG</span> '+esc(line.slice(0,300))+'</div>':'';}
 if(e.directory)return '<div><span class="ok">DONE</span> 执行结束，报告已生成</div>';
 if(!e.event)return '';
 const [cls,tag]=rlEvents[e.event]||['in',e.event];const t=e.time?new Date(e.time).toLocaleTimeString('zh-CN',{hour12:false}):'';
 let text='';
 if(e.event==='case-start')text=e.caseId+'（'+e.index+'/'+e.total+'）';
 else if(e.event==='case-finished'){const s=e.status;return '<div><span class="ts">'+t+'</span> <span class="'+(['passed','repaired'].includes(s)?'ok':s==='failed'?'er':'wn')+'">'+(['passed','repaired'].includes(s)?'PASS':s==='failed'?'FAIL':'BLOCK')+'</span> '+esc(e.caseId)+'</div>';}
 else if(e.event==='case-error'||e.event==='batch-stopped')text=(e.caseId||'')+' '+(e.reason||e.error||'');
 else if(e.event==='step-grounding')text=e.caseId+' '+e.stepId+' 定位找不到，按当前页面重新选择（'+(e.problem||'')+'）';
 else if(e.event==='step-grounded')text=e.caseId+' '+e.stepId+' 已改用 '+(e.chosen||'');
 else if(e.event==='script-replayed')text=e.caseId+' 使用'+(rlSource[e.source]||e.source||'已有脚本');
 else if(e.event==='planning')text=e.caseId+' AI 读用例，按当前页面开始测';
 else if(e.event==='path-replay')text=e.caseId+' 照上次跑通的路径走（'+e.steps+' 步）';
 else if(e.event==='path-diverged')text=e.caseId+' 上次的路径在第 '+e.step+' 步走不通，AI 接着测';
 else if(e.event==='captcha')text='验证码 '+[e.mode,e.ms!==undefined?e.ms+'ms':'',e.result].filter(Boolean).join(' · ');
 else text=[e.caseId,e.url,e.reason,e.count!==undefined?e.count+' 项':''].filter(Boolean).join(' ');
 return '<div><span class="ts">'+t+'</span> <span class="'+cls+'">'+esc(tag)+'</span> '+esc(String(text).replace(/\u001b\[[0-9;]*m/g,'').slice(0,300))+'</div>';
}
$('#rl').addEventListener('click',async e=>{
 const t=e.target.closest('[data-rl-filter],[data-rl-log],[data-rl-copy]');if(!t)return;
 if(t.dataset.rlFilter!==undefined){rl.filter=t.dataset.rlFilter;renderRunLive();return;}
 if(t.dataset.rlLog!==undefined){rl.logOpen=!rl.logOpen;renderRunLive();return;}
 if(t.dataset.rlCopy!==undefined){const text=$$('#rl-log>div').map(d=>d.textContent).join('\n');try{await navigator.clipboard.writeText(text);toast('已复制运行日志');}catch{toast('复制失败，请手动选择日志文本');}}
});
