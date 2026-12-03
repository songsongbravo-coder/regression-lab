// In-app run reports (#/p/<project>/report/<job>): the case report and the AI exploration report.
// Data comes from /api/jobs/<id>/detail; evidence files are served from /reports/<job>/<relative path>.
// Loaded after app.js, workbench.js and explore.js; uses their helpers ($, esc, api, paint, bar, fmtTime, fmtDur ...).
const rp={job:null,data:null,ex:null,urlJob:'',scrollEx:false,prev:null,open:new Set(),filter:'',limit:60,shot:new Map(),loading:null};
const rpCaseLabels={passed:'通过',repaired:'通过',failed:'失败',blocked:'未得出结论',interrupted:'中断',unexecuted:'未执行'};
const rpCaseClass={passed:'pass',repaired:'pass',failed:'fail',blocked:'block',interrupted:'stop',unexecuted:'queue'};
// AI-led runs: a case that neither passed nor failed is unverifiable, to be reviewed, or outdated — not "blocked".
const rpOutcomeLabels={unverifiable:'无法验证',review:'待确认',outdated:'用例需更新'};
const rpOutcome=x=>x?.status!=='blocked'||!x.verdicts?null:x.outcome||(x.verdicts.some(v=>v.status==='unverifiable')?'unverifiable':x.verdicts.some(v=>v.status==='review')?'review':x.verdicts.length?'outdated':'unverifiable');
const rpCaseLabel=x=>rpOutcomeLabels[rpOutcome(x)]||rpCaseLabels[x.status];
const rpSource={version:'版本脚本',workspace:'最新脚本',planned:'新规划',fixture:'示例计划',replayed:'照上次路径',replanned:'上次路径走不通，AI 接着测',ai:'AI 现场测'};
const rpActions={verify:'核对预期',hover:'悬停',wait:'等待',scroll:'滚动',step:'步骤',expect:'断言',manualCheck:'人工确认',click:'点击',fill:'填写',select:'选择',press:'按键',goto:'打开',upload:'上传',captcha:'验证码',assertText:'检查文字',assertVisible:'检查可见',assertValue:'检查值',assertURL:'检查网址',aiAct:'视觉操作',aiAssert:'视觉检查'};
const rpKinds={'page-error':['页面错误','bug'],'http-error':['接口错误','bug'],'script-error':['脚本报错','bug'],'error-message':['错误提示','bug'],blank:['空白页面','bug'],'scenario-failed':['场景失败','base'],'baseline-drift':['与上次结果不一致','base'],'page-missing':['页面消失','gone'],defect:['功能缺陷','bug'],undetermined:['待判定','tbd'],observation:['可疑现象','sus']};
const rpKindOrder=['defect','http-error','page-error','script-error','error-message','blank','baseline-drift','scenario-failed','page-missing','undetermined','observation'];
const rpPage={ok:['正常','pass'],problem:['有问题','fail'],unreachable:['打不开','fail'],skipped:['未测','queue']};
const rpScen={baseline:['通过','pass'],passed:['通过','pass'],failed:['失败','fail'],pending:['待判定','block'],blocked:['被拦截','stop']};

function reportTitle(){const j=state.jobs.find(x=>x.id===reportJob);return j?'执行 #'+(j.number||'')+(j.kind==='explore'?' 探索报告':' 报告'):'报告';}
const rpURL=f=>f?'/reports/'+encodeURIComponent(rp.urlJob||rp.job)+'/'+String(f).split('/').map(encodeURIComponent).join('/'):'';
const rpClean=e=>String(e||'').replace(/\u001b\[[0-9;]*m/g,'').replace(/^(Error: )+/,'').replace(/^BLOCKED: /,'').replace(/\n\s*Call log:[\s\S]*$/,'').trim();
const rpSize=n=>n>=1048576?(n/1048576).toFixed(1)+' MB':n>=1024?(n/1024).toFixed(1)+' KB':n+' B';
const rpDur=ms=>ms<1000?ms+'ms':(ms/1000).toFixed(1)+'s';
const rpHost=u=>{try{return new URL(u).host;}catch{return u||'';}};

async function loadReport(id){
 if(!id){go(selected,'runs');return;}
 const fresh=rp.job!==id;if(fresh){rp.job=id;rp.data=null;rp.prev=null;rp.open.clear();rp.filter='';rp.limit=60;rp.shot.clear();$('#rp').innerHTML='<div class="card empty-box">正在加载报告…</div>';}
 const req=api('/api/jobs/'+encodeURIComponent(id)+'/detail');rp.loading=req;const d=await req;if(rp.loading!==req||reportJob!==id)return;
 if(d.job.kind==='explore'&&d.job.parentJobId&&state.jobs.some(x=>x.id===d.job.parentJobId)){rp.scrollEx=true;location.hash='#/p/'+encodeURIComponent(d.job.projectId)+'/report/'+encodeURIComponent(d.job.parentJobId);return;}
 rp.data=d;rp.ex=null;
 if(d.job.kind!=='explore'&&d.job.explore?.id&&!['queued','running','stopping'].includes(d.job.explore.status)){rp.ex=await api('/api/jobs/'+encodeURIComponent(d.job.explore.id)+'/detail').catch(()=>null);if(rp.job!==id)return;} if(!d.report){$('#rp').innerHTML='<div class="card empty-box"><b>报告还没有生成</b>'+(['queued','running','stopping'].includes(d.job.status)?'执行结束后在这里查看。':esc(d.job.error||'这次执行没有留下报告。'))+'</div>';return;}
 if(d.job.kind!=='explore'&&fresh)rp.prev=await previousRun(d.job).catch(()=>null);
 if(rp.job!==id)return;
 // The first problem or failing case starts open.
 if(fresh){if(d.job.kind==='explore'){if(d.report.explore?.problems.some(p=>!['observation','undetermined'].includes(p.kind)))rp.open.add('p:0');}else{const rs=d.report.results||[];for(const x of rs.filter(x=>x.status==='failed')){rp.open.add('a:'+x.test.id);rp.open.add('r:'+x.test.id);}const f=rs.find(x=>x.status==='failed')||rs.find(x=>x.status==='blocked');if(f)rp.open.add('a:'+f.test.id);}}
 if(fresh&&rp.ex?.report?.explore?.problems?.some(p=>!['observation','undetermined'].includes(p.kind)))rp.open.add('p:0');
 renderReport();renderShell();
 if(rp.scrollEx){rp.scrollEx=false;$('#rp-ex')?.scrollIntoView({block:'start'});}else if(fresh&&d.job.kind!=='explore')rpFocusFailure();
}
function rpFocusFailure(){const el=$('#rp .rp-case-steps .st-failed');if(el){el.focus({preventScroll:true});el.scrollIntoView({block:'center'});}}
// The previous finished case run of the same project, to show what was fixed and what newly failed.
async function previousRun(job){
 const prev=state.jobs.filter(j=>j.projectId===job.projectId&&j.kind!=='explore'&&j.reportURL&&['passed','failed'].includes(j.status)&&j.id!==job.id&&Date.parse(j.createdAt)<Date.parse(job.createdAt)).sort((a,b)=>Date.parse(b.createdAt)-Date.parse(a.createdAt))[0];
 if(!prev)return null;const d=await api('/api/jobs/'+prev.id+'/detail');if(!d.report?.results)return null;
 return {job:prev,status:new Map(d.report.results.map(r=>[r.test.id,r.status]))};
}
function renderReport(){const d=rp.data;if(!d?.report)return;$('#rp').innerHTML=d.job.kind==='explore'?exploreReport(d):caseReport(d)+rpExploreSection(d.job);paint($('#rp'));
 // CSP forbids inline style attributes; the ring is drawn through the CSSOM instead.
 for(const el of $$('[data-donut]')){const [a,b,c]=el.dataset.donut.split(',');el.style.background='conic-gradient(var(--pass) 0 '+a+'%,var(--fail) 0 '+b+'%,var(--block) 0 '+c+'%,var(--track) 0 100%)';}}

// The exploration that followed this run belongs to the same record: its state, or a link to its report.
function rpExplore(job){const e=job.explore;if(!e)return '';
 if(['queued','running','stopping'].includes(e.status))return '<span class="badge run">'+(e.status==='queued'?'探索排队中':e.status==='stopping'?'探索停止中':'探索中')+'</span>';
 return e.reportURL?'<button class="btn" type="button" data-rp-goex>探索结果'+(e.summary?' · '+e.summary.scenarios+' 场景'+(e.summary.problems?' · '+e.summary.problems+' 个问题':''):'')+'</button>':'';}
function rpHead(title,badges,meta,actions){return '<div class="page-head rp-head"><div><h1>'+title+' '+badges+'</h1><p>'+meta.map(m=>'<span>'+m+'</span>').join('')+'</p></div><div class="actions">'+actions+'</div></div>';}
function rpMeta(job){const t=[job.startedAt&&fmtTime(job.startedAt)+(job.finishedAt?' → '+fmtTime(job.finishedAt).slice(6):''),job.startedAt&&job.finishedAt&&'用时 '+fmtDur(Date.parse(job.finishedAt)-Date.parse(job.startedAt))].filter(Boolean).join(' · ');return t;}
function rpKpi(k,v,d,dot='',tone=''){return '<div class="card kpi"><div class="k">'+(dot?'<i class="dot '+dot+'"></i>':'')+k+'</div><div class="v'+(tone?' '+tone:'')+'">'+v+'</div><div class="d" title="'+esc(String(d).replace(/<[^>]+>/g,''))+'">'+d+'</div></div>';}

// ---------- case report ----------
function caseReport(d){
 const job=d.job,r=d.report,p=project();const results=r.results||[];const unexec=r.unexecuted||[];
 const c={passed:0,failed:0,blocked:0,interrupted:0};let regrounded=0;
 for(const x of results){const s=x.status==='repaired'?'passed':x.status;if(s in c)c[s]++;if(s==='passed'&&x.attempts.some(a=>a.steps.some(st=>st.grounding)))regrounded++;}
 const total=results.length+unexec.length,rate=total?c.passed/total*100:0;const bad=results.filter(x=>['failed','blocked'].includes(x.status)).sort((a,b)=>(a.status==='failed'?0:1)-(b.status==='failed'?0:1));
 const prev=rp.prev;let fixed=0,newly=new Set();
 if(prev)for(const x of results){const was=prev.status.get(x.test.id);if(!was)continue;const ok=['passed','repaired'].includes(x.status),wasOk=['passed','repaired'].includes(was);if(ok&&!wasOk)fixed++;if(x.status==='failed'&&wasOk)newly.add(x.test.id);}
 const prevRate=prev?.job.summary?(prev.job.summary.passed/Math.max(1,prev.job.summary.total)*100):undefined;const delta=prevRate===undefined?undefined:rate-prevRate;
 const scope=(job.caseIds?.length?job.caseIds.length+' 条用例'+(job.replan?'（重新测试）':''):(job.modules.join('、')||'全部模块'))+' '+total+' 条';
 const badge=r.abortedReason?'<span class="badge stop">'+(r.stopped?'已停止':'提前结束')+'</span>':c.failed+c.blocked?'<span class="badge fail">'+(c.failed?c.failed+' 条失败':'')+(c.failed&&c.blocked?' · ':'')+(c.blocked?c.blocked+(r.engine==='ai'?' 条未判定':' 条未得出结论'):'')+'</span>':'<span class="badge pass">全部通过</span>';
 const reRun=bad.map(x=>x.test.id);
 const head=rpHead('执行 #'+(job.number||'')+' 报告',badge+(r.demo?' <span class="chip">示例计划</span>':''),[(triggerLabels[job.trigger]||'手动')+'触发',esc(scope),rpMeta(job)].filter(Boolean),
  rpExplore(job)+'<a class="btn" href="/api/jobs/'+encodeURIComponent(job.id)+'/archive" download>⇩ 下载报告</a>'+(r.testData?.length?'<a class="btn" href="'+rpURL('test-data/manifest.json')+'" target="_blank" rel="noopener">测试数据清单</a>':'')+'<a class="btn" href="'+esc(job.reportURL)+'" target="_blank" rel="noopener">原始报告 ↗</a>'
  +(reRun.length&&!p?.demo?'<button class="btn primary" type="button" data-rp-rerun>↻ 重新执行失败的 '+reRun.length+' 条</button>':''));
 const rateDeg=(c.passed/Math.max(1,total)*100),failDeg=rateDeg+c.failed/Math.max(1,total)*100,blockDeg=failDeg+c.blocked/Math.max(1,total)*100;
 const donut='<div class="card donut-card"><div class="donut" data-donut="'+rateDeg.toFixed(2)+','+failDeg.toFixed(2)+','+blockDeg.toFixed(2)+'"><div>'+(total?rate.toFixed(1)+'%':'—')+'<small>通过率</small></div></div><div><b class="dn-t">'+c.passed+' / '+total+' 通过</b>'
  +(delta!==undefined?'<div class="t2 dn-s">较上一次执行 #'+(prev.job.number||'')+' <span class="'+(delta>=0?'up':'down')+'">'+(delta>=0?'▲ ':'▼ ')+Math.abs(delta).toFixed(1)+'%</span></div>':'<div class="t2 dn-s">'+(prev?'上一次执行 #'+(prev.job.number||''):'第一次执行这些用例')+'</div>')
  +(prev?'<div class="muted dn-m">修复 '+fixed+' 条 · 新增失败 '+newly.size+' 条</div>':'')+'</div></div>';
 const notRun=unexec.length+c.interrupted;
 const sum='<div class="rp-sum">'+donut+rpKpi('通过',c.passed,regrounded?'含 '+regrounded+' 条定位重新选择后通过':'断言全部通过','ok')+rpKpi('失败',c.failed,c.failed?'业务断言不符，已留证':'没有失败','fail','down')
  +(r.engine==='ai'?(()=>{const k=o=>results.filter(x=>rpOutcome(x)===o).length;return rpKpi('无法验证',k('unverifiable'),'待确认 '+k('review')+' · 用例需更新 '+k('outdated'),'warn','amber');})():rpKpi('未得出结论',c.blocked,c.blocked?'无法执行，已记录原因':'没有未得出结论','warn','amber'))+rpKpi('未执行',notRun,r.abortedReason?esc(rpClean(r.abortedReason).slice(0,40)):'整批未中断','idle','muted-v')+'</div>';
 const alert=r.abortedReason?'<div class="note warn rp-alert"><b>'+(r.stopped?'执行已停止':'执行提前结束')+'：</b>'+esc(rpClean(r.abortedReason))+'。计划 '+total+' 条，已处理 '+results.length+' 条，未执行的 '+unexec.length+' 条不算产品失败。</div>':'';
 // attention list
 const attention='<div class="card"><div class="card-h"><h3>需要关注</h3><span class="sub">失败 '+c.failed+' · 未得出结论 '+c.blocked+'</span></div>'
  +(bad.length?bad.map(x=>failItem(x,newly.has(x.test.id),rp.open.has('a:'+x.test.id))).join(''):'<div class="empty-box"><b>没有失败或未得出结论的用例</b>'+(notRun?'有 '+notRun+' 条未执行，见下方列表。':'本轮全部通过。')+'</div>')+'</div>';
 // all cases
 const rows=[...results.map(x=>({id:x.test.id,title:x.test.title,module:x.test.module,status:x.status==='repaired'?'passed':x.status,x})),...unexec.map(u=>({id:u.id,title:u.title,module:(u.origin||'').split(':')[0],status:'unexecuted'}))];
 const counts=s=>rows.filter(x=>x.status===s).length;
 const chip=(label,v,n)=>'<button type="button" class="chip'+(rp.filter===v?' on':'')+'" data-rp-filter="'+v+'">'+label+(v?' <b>'+n+'</b>':'')+'</button>';
 const shown=rows.filter(x=>!rp.filter||x.status===rp.filter);
 const table='<div class="card"><div class="card-h"><h3>全部用例</h3><span class="sub">'+rows.length+' 条</span><div class="right rp-chips">'+chip('全部','',0)+['passed','failed','blocked','interrupted','unexecuted'].filter(s=>counts(s)).map(s=>chip(s==='blocked'&&r.engine==='ai'?'未判定':rpCaseLabels[s],s,counts(s))).join('')+'</div></div>'
  +'<table class="rp-table rp-case-table"><thead><tr><th>编号</th><th>用例</th><th>模块</th><th>结果</th><th>执行方式</th><th>耗时</th><th class="r">步骤 / 证据</th></tr></thead><tbody>'+shown.slice(0,rp.limit).map(caseRow).join('')+'</tbody></table>'
  +(shown.length>rp.limit?'<div class="rp-more">显示 '+rp.limit+' / '+shown.length+' 条 · <button type="button" class="link" data-rp-more>显示全部</button></div>':'')+'</div>';
 // right column
 const mods=new Map();for(const x of rows){const m=mods.get(x.module)||{t:0,p:0,f:0,b:0};m.t++;if(x.status==='passed')m.p++;else if(x.status==='failed')m.f++;else if(x.status==='blocked')m.b++;mods.set(x.module,m);}
 const modCard='<div class="card"><div class="card-h"><h3>按模块</h3><span class="sub">'+mods.size+' 个</span></div><div class="card-b rp-mods">'+[...mods].sort((a,b)=>(b[1].f+b[1].b)/b[1].t-(a[1].f+a[1].b)/a[1].t).map(([n,m])=>'<div><div class="rm-h"><b title="'+esc(n)+'">'+esc(n)+'</b><span class="t2">'+m.p+' / '+m.t+'</span></div><div class="progress">'+bar(m.p/m.t*100+'%','var(--pass)')+bar(m.f/m.t*100+'%','var(--fail)')+bar(m.b/m.t*100+'%','var(--block)')+'</div></div>').join('')+'</div></div>';
 const files=(r.testData||[]);
 const dataCard=files.length?'<div class="card"><div class="card-h"><h3>本轮生成的测试数据</h3><span class="sub">'+files.length+' 项</span><div class="right"><a class="btn sm ghost" href="/api/jobs/'+encodeURIComponent(job.id)+'/archive" download>全部下载</a></div></div><div class="card-b rp-files">'
  +files.slice(0,8).map(f=>{const ext=(f.format||f.kind||'').toUpperCase().slice(0,4)||'TXT';return '<div class="file-row"><span class="fic">'+esc(f.file?ext:'TEXT')+'</span><div><span class="fn" title="'+esc(f.file?f.file.split('/').pop():f.name)+'">'+esc(f.file?f.file.split('/').pop():f.name)+'</span><small>'+(f.file?rpSize(f.size)+' · SHA256 '+esc(f.sha256.slice(0,4)+'…'+f.sha256.slice(-4)):esc(String(f.value??'').slice(0,40)))+(f.caseId?' · '+esc(f.caseId):'')+'</small></div>'+(f.file?'<a href="'+rpURL(f.file)+'" download>下载</a>':'<span></span>')+'</div>';}).join('')
  +(files.length>8?'<div class="file-row more"><span></span><div class="muted">另有 '+(files.length-8)+' 项，见数据清单</div><span></span></div>':'')
  +'<div class="file-row"><span class="fic">JSON</span><div><span class="fn">数据清单.json</span><small>实际输入与文件对照</small></div><a href="'+rpURL('test-data/manifest.json')+'" target="_blank" rel="noopener">查看</a></div></div></div>':'';
 const m=state.model||{};const login=p?.login?.enabled?'自动登录 · '+captchaLabel(p.login):'未启用自动登录';
 const env='<div class="card"><div class="card-h"><h3>执行环境</h3></div><div class="card-b rp-kv">'+[['系统地址',esc(rpHost(r.baseURL))],['登录',esc(login)],['规划模型',r.demo?'示例计划，不调用模型':esc(m.plannerName||'—')],['会话','同一浏览器顺序执行'],['浏览器','Chromium · 1440×1000']].map(([k,v])=>'<div><span class="muted">'+k+'</span><span>'+v+'</span></div>').join('')+'</div></div>';
 return head+sum+alert+'<div class="rp-cols"><div class="rp-main">'+attention+table+'</div><div class="rp-side">'+modCard+dataCard+env+'</div></div>';
}
function lastAttempt(x){return x.attempts?.at(-1)||{steps:[]};}
function failStep(x){const a=lastAttempt(x);const i=a.steps.findIndex(s=>s.status==='failed'||s.status==='blocked'||s.error);return i<0?null:{i,step:a.steps[i]};}
function splitAssertion(err){const t=rpClean(err);const exp=t.match(/Expected(?: substring| string| pattern| value)?:\s*"?([^\n]*?)"?\s*(?:\n|$)/),got=t.match(/Received(?: string| value)?:\s*"?([^\n]*?)"?\s*(?:\n|$)/);return {text:t.replace(/\n\s*Locator:[\s\S]*$/,'').split('\n')[0],expected:exp?.[1],received:got?.[1],locator:t.match(/Locator:\s*([^\n]+)/)?.[1]};}
function failItem(x,isNew,open){
 const id=x.test.id;const f=failStep(x);const a=lastAttempt(x);const blocked=x.status==='blocked';
 const shortReason=blocked?rpClean(x.error).slice(0,60):f?(f.step.expectationId?'断言 '+f.step.expectationId+' 未通过':'第 '+(f.i+1)+' 步：'+f.step.description).slice(0,60):rpClean(x.error).slice(0,60);
 const h='<div class="fi-h"><span class="badge '+rpCaseClass[x.status]+'">'+rpCaseLabel(x)+'</span><span class="mono">'+esc(id)+'</span><b title="'+esc(x.test.title)+'">'+esc(x.test.title)+'</b><span class="muted fi-sub">'+esc(x.test.module)+(f&&!blocked?' · 第 '+(f.i+1)+'/'+a.steps.length+' 步':'')+(open?'':' · '+esc(shortReason))+'</span><div class="right">'+(isNew?'<span class="chip c-failed">新增失败</span>':'')
  +(!project()?.demo?'<button type="button" class="btn sm" data-rp-replan="'+esc(id)+'" title="不照上次的路径走，由 AI 重新测">重新测试</button>':'')+'<button type="button" class="btn sm" data-rp-open="a:'+esc(id)+'" aria-expanded="'+open+'">'+(open?'收起 ▴':'展开 ▾')+'</button></div></div>';
 if(!open)return '<div class="fail-item">'+h+'</div>';
 const shots=a.steps.map((s,i)=>({i,s})).filter(o=>o.s.screenshot);const cur=rp.shot.has(id)?rp.shot.get(id):(f&&f.step.screenshot?f.i:shots.at(-1)?.i);const curStep=a.steps[cur];
 const ev='<div class="ev">'+(curStep?.screenshot?'<button type="button" class="img ev-preview" data-rp-lightbox="'+rpURL(curStep.screenshot)+'" data-rp-cap="步骤 '+(cur+1)+' 截图 · '+esc(rpActions[curStep.action]||curStep.action)+'" aria-label="预览步骤 '+(cur+1)+' 截图"><img src="'+rpURL(curStep.screenshot)+'" alt="步骤 '+(cur+1)+' 截图" loading="lazy"><span class="ev-zoom">点击放大</span></button>':'<div class="img none">'+(blocked?'未得出结论时没有执行任何步骤，没有截图':'这一步没有截图')+'</div>')
  +(shots.length>1?'<div class="thumbs">'+shots.map(o=>'<button type="button" class="'+(o.i===cur?'on':'')+(o.s.status==='failed'?' bad':'')+'" data-rp-shot="'+esc(id)+'" data-i="'+o.i+'" title="步骤 '+(o.i+1)+'：'+esc(o.s.description)+'"><img src="'+rpURL(o.s.screenshot)+'" alt="" loading="lazy"></button>').join('')+'</div>':'')
  +'<div class="cap"><span>'+(curStep?'步骤 '+(cur+1)+' 截图 · '+esc(rpActions[curStep.action]||curStep.action):'无截图')+'</span>'+(curStep?.screenshot?'<a href="'+rpURL(curStep.screenshot)+'" target="_blank" rel="noopener">查看大图 ↗</a>':'')+'</div></div>';
 let detail;
 if(blocked&&!f){detail='<div class="section-title">无法执行</div><dl class="diff"><dt>原因</dt><dd><span class="act">'+esc(rpClean(x.error))+'</span></dd>'+(x.test.preconditions?'<dt>前置条件</dt><dd>'+esc(x.test.preconditions)+'</dd>':'')+'</dl>';}
 else{const s=f?.step||{};const as=splitAssertion(s.error||x.error);const exp=s.expectationId&&x.test.expectations.find(e=>e.id===s.expectationId);
  detail='<div class="section-title">'+(s.expectationId?'断言 '+esc(s.expectationId)+' 未通过':f?'第 '+(f.i+1)+' 步'+(blocked?'无法执行':'失败'):'执行失败')+'</div><dl class="diff">'
   +(exp?'<dt>预期</dt><dd><span class="exp">'+esc(exp.text)+'</span></dd>':as.expected?'<dt>预期</dt><dd><span class="exp">'+esc(as.expected)+'</span></dd>':'')
   +'<dt>实际</dt><dd><span class="act">'+esc(as.received?'页面上是「'+as.received+'」':as.text||'—')+'</span></dd>'
   +(f?'<dt>步骤</dt><dd>'+(f.i+1)+'. '+esc(rpActions[s.action]||s.action)+' · '+esc(s.description)+(as.locator?' <code class="mono">'+esc(as.locator)+'</code>':'')+'</dd>':'')
   +(f?'<dt>耗时</dt><dd>'+rpDur(s.durationMs||0)+(rp.prev?.status.has(x.test.id)?' · 上次执行 #'+(rp.prev.job.number||'')+'：'+(rpCaseLabels[rp.prev.status.get(x.test.id)]||'—'):'')+'</dd>':'')+'</dl>'
   +a.steps.filter(st=>st.grounding).map(st=>'<div class="note info">定位已按当前页面重新选择：<code class="mono">'+esc(st.grounding.planned)+'</code> → <code class="mono">'+esc(st.grounding.chosen)+'</code>（'+esc(st.grounding.problem)+'），可对照截图确认是否选对。</div>').join('');}
 const btns='<div class="fi-acts">'+(a.trace?'<a class="btn sm" href="'+rpURL(a.trace)+'" download>Trace</a>':'')+(a.visualReport?'<a class="btn sm" href="'+rpURL(a.visualReport)+'" target="_blank" rel="noopener">视觉操作记录</a>':'')+'<a class="btn sm" href="#/p/'+encodeURIComponent(selected)+'/cases" data-rp-script="'+esc(id)+'">查看用例</a><button type="button" class="btn sm ghost" data-rp-copy="'+esc(id)+'">复制问题描述</button></div>';
 return '<div class="fail-item open">'+h+'<div class="fi-b'+(shots.length?'':' noev')+'">'+(shots.length?ev:'')+'<div>'+detail+btns+'</div></div>'+stepList(a)+'</div>';
}
// AI-led runs: a verdict step (verify) carries its verdict as the first word of its text; an in-flow check (expect) its result.
const rpVerdicts={'通过':'pass','不符合':'fail','用例需更新':'warn','无法验证':'warn','待确认':'warn'};
function rpVerdict(s){
 if(s.action==='verify'){const m=/^(通过|不符合|用例需更新|无法验证|待确认)：/.exec(s.error||'');const word=m?m[1]:s.status==='passed'?'通过':s.status==='failed'?'不符合':'待确认';return {word,kind:rpVerdicts[word],text:m?(s.error||'').slice(m[0].length):s.error||''};}
 if(s.action==='expect')return s.status==='passed'?{word:'核对通过',kind:'pass',text:s.inputValue||''}:s.status==='manual'?{word:'需人工确认',kind:'warn',text:s.error||''}:{word:'核对不上',kind:'fail',text:s.error||''};
}
// Platform check notes name page elements by role; say them in Chinese (older reports too).
const rpRoles={button:'按钮',dialog:'弹窗',textbox:'输入框',link:'链接',menuitem:'菜单项',checkbox:'复选框',radio:'单选项',tab:'标签页',option:'选项',heading:'标题',img:'图片',listitem:'列表项',combobox:'下拉框',switch:'开关',status:'提示',alert:'提示',row:'行',cell:'单元格'};
const rpReadable=t=>String(t||'').replace(/(看得到|找不到可见的) (\w+)(「[^」]*」)?/g,(_,v,role,name)=>(v==='看得到'?'页面上看得到':'页面上找不到')+(name||'')+(rpRoles[role]||role)).replace(/｜核对：/g,'｜平台核对：').replace(/执行中核对：/g,'执行过程中当场核对：');
function stepList(a){return a.steps.length?'<ol class="rp-steps rp-case-steps" aria-label="执行步骤">'+a.steps.map((s,i)=>{
 const v=rpVerdict(s);
 const passed=v?v.kind==='pass':['passed','repaired'].includes(s.status),failed=v?v.kind==='fail':['failed','blocked'].includes(s.status),label=v?v.word:passed?'通过':failed?'失败':'跳过';
 const assertion=s.action==='aiAssert'||/^assert/.test(s.action||'');
 const kindLabel=v?'核对':assertion?'断言':s.action==='upload'?'上传':'操作';
 const note=v?(v.text?'<small class="'+(v.kind==='fail'?'bad':v.kind==='warn'?'warn':'')+'">'+esc(rpReadable(rpClean(v.text)))+'</small>':'')
  :(s.error?'<small class="bad">'+esc(rpReadable(rpClean(s.error)))+'</small>':failed?'<small class="bad">未记录失败原因</small>':'');
 return '<li tabindex="-1" data-step-id="'+esc(s.id||'')+'" class="st-'+(failed?'failed':passed?'passed':'skipped')+'"><span class="act">'+(i+1)+' · '+kindLabel+'</span><div class="rp-step-text"><b>'+esc(s.description)+'</b>'+note+(s.evidenceError?'<small>'+esc(rpClean(s.evidenceError))+'</small>':'')+(s.inputValue!==undefined&&!v?'<small>'+(s.action==='upload'?'':'实际输入：')+esc(s.inputValue)+'</small>':'')+(s.attachment?'<small>上传文件：<a href="'+rpURL(s.attachment.file)+'" download>'+esc(s.attachment.file.split('/').pop())+'</a></small>':'')+'</div><span class="badge '+(passed?'pass':failed?'fail':v?.kind==='warn'?'stop':'queue')+'">'+label+'</span>'+(s.screenshot?'<a class="rp-step-shot" href="'+rpURL(s.screenshot)+'" target="_blank" rel="noopener" aria-label="查看第 '+(i+1)+' 步截图大图"><img src="'+rpURL(s.screenshot)+'" alt="第 '+(i+1)+' 步截图" loading="lazy"></a>':'<span class="rp-no-shot">无截图</span>')+'</li>';
 }).join('')+'</ol>':'<p class="muted rp-empty-steps">本次没有执行步骤</p>';}
function caseRow(o){
 const x=o.x;const a=x?lastAttempt(x):null;const shots=a?a.steps.filter(s=>s.screenshot).length:0;const dur=a?a.steps.reduce((n,s)=>n+(s.durationMs||0),0):0;const open=rp.open.has('r:'+o.id);const reg=a?.steps.some(s=>s.grounding);
 const ev=x?'<button type="button" class="link" aria-expanded="'+open+'" data-rp-open="r:'+esc(o.id)+'">'+(open?'收起步骤':'展开步骤')+' · '+shots+' 张截图</button>':'<span class="muted">未执行</span>';
 return '<tr class="'+(open?'open':'')+'"><td class="mono">'+esc(o.id)+'</td><td class="t"><span title="'+esc(o.title)+'">'+esc(o.title)+'</span></td><td>'+esc(o.module)+'</td><td><span class="badge '+rpCaseClass[o.status]+'">'+(x?rpCaseLabel(x):rpCaseLabels[o.status])+'</span>'+(reg?'<span class="s">定位已重新选择</span>':'')+'</td><td>'+(x?.source?esc(rpSource[x.source]||x.source):'<span class="muted">—</span>')+'</td><td class="num">'+(x&&a.steps.length?rpDur(dur):'—')+'</td><td class="r">'+ev+'</td></tr>'
  +(open&&a?'<tr class="rp-detail"><td colspan="7">'+(x.error?'<div class="note '+(x.status==='blocked'?'warn':'err')+'">'+esc(splitAssertion(x.error).text)+'</div>':'')+stepList(a)+'</td></tr>':'');
}

// ---------- exploration report ----------
function exploreReport(d,embedded=false){
 const job=d.job,rep=d.report,r=rep.explore,s=d.settings||{};
 if(!r&&embedded)return '<div class="note err rp-alert"><b>探索没有完成：</b>'+esc(rpClean(rep.abortedReason||job.error||'未知错误'))+'</div>';
 if(!r)return rpHead('执行 #'+(job.number||'')+' 探索报告','<span class="kind">✦ AI 自动探索</span><span class="badge fail">未完成</span>',[rpMeta(job)],'<a class="btn" href="'+esc(job.reportURL)+'" target="_blank" rel="noopener">原始报告 ↗</a>')+'<div class="note err rp-alert"><b>探索没有完成：</b>'+esc(rpClean(rep.abortedReason||job.error||'未知错误'))+'</div>';
 const problems=r.problems.filter(p=>!['observation','undetermined'].includes(p.kind)),tbd=r.problems.filter(p=>['observation','undetermined'].includes(p.kind));
 const scen=r.pages.flatMap(p=>p.scenarios);const sc=k=>scen.filter(x=>x.status===k).length;
 const kinds=new Map();for(const p of problems)kinds.set(p.kind,(kinds.get(p.kind)||0)+1);
 const writes=s.writes!==false;
 const badge='<span class="kind">✦ AI 自动探索</span>'+(rep.abortedReason?'<span class="badge stop">'+(rep.stopped?'已停止':'提前结束')+'</span>':'')+(problems.length?'<span class="badge fail">'+problems.length+' 个问题</span>':'<span class="badge pass">没有发现问题</span>');
 const head=rpHead('执行 #'+(job.number||'')+' 探索报告',badge,[(triggerLabels[job.trigger]||'手动')+'触发 · '+(job.parentJobId&&!job.modules.length?'用例执行时到过的页面':esc(job.modules.join('、')||'全部菜单')),'运行标记 <span class="mark">'+esc(r.runTag)+'</span>',rpMeta(job),'token '+Math.round(r.tokens/1000).toLocaleString()+'K'+(s.tokenBudget?' / '+Math.round(s.tokenBudget/1000).toLocaleString()+'K':'')],
  '<a class="btn" href="/api/jobs/'+encodeURIComponent(job.id)+'/archive" download>⇩ 下载报告</a><a class="btn" href="'+esc(job.reportURL)+'" target="_blank" rel="noopener">原始报告 ↗</a><a class="btn" href="#/p/'+encodeURIComponent(job.projectId)+'/explore">打开探索记录</a>'+(project()?.demo?'':'<button class="btn primary" type="button" data-rp-explore>✦ 再次探索</button>'));
 const tested=r.pages.filter(p=>!['skipped','unreachable'].includes(p.status)).length,unreach=r.pages.filter(p=>p.status==='unreachable').length;
 const sum='<div class="rp-sum six">'
  +rpKpi('页面',r.pages.length,'已测 '+tested+(unreach?' · 打不开 '+unreach:'')+(r.pages.length-tested-unreach?' · 未测 '+(r.pages.length-tested-unreach):''))
  +rpKpi('问题',problems.length,problems.length?[...kinds].sort((a,b)=>b[1]-a[1]).slice(0,2).map(([k,n])=>rpKinds[k][0]+' '+n).join(' · '):'已发现范围内没有问题','fail',problems.length?'down':'')
  +rpKpi('待判定 / 可疑',tbd.length,tbd.length?'需要人工确认':'没有','warn',tbd.length?'amber':'')
  +(()=>{const pts=r.pages.map(p=>p.points).filter(Boolean);const tot=pts.reduce((n,x)=>n+x.total,0),cov=pts.reduce((n,x)=>n+x.covered,0);
   return tot?rpKpi('测试点覆盖',Math.round(cov/tot*100)+'%','已覆盖 '+cov+' / '+tot+' · 场景 '+scen.length+'（通过 '+(sc('passed')+sc('baseline'))+(sc('failed')?' · 失败 '+sc('failed'):'')+'）'):rpKpi('测试场景',scen.length,'通过 '+(sc('passed')+sc('baseline'))+(sc('failed')?' · 失败 '+sc('failed'):''));})()
  +rpKpi('被拦截的操作',r.blocked.length,writes?'安全规则自动拦截':'只读：网络层拦截写请求')
  +rpKpi('数据清理',writes?r.cleanup.done.length+' / '+r.created.length:'—',writes?(r.cleanup.failed.length?'<span class="down">'+r.cleanup.failed.length+' 条未删除，请手动处理</span>':r.created.length?'带标记数据已删除':'没有新建数据'):'只读探索，没有写入',r.cleanup.failed.length?'fail':'ok',r.cleanup.failed.length?'down':'')+'</div>';
 const alert=(rep.abortedReason||r.budgetStop)?'<div class="note warn rp-alert"><b>提前结束：</b>'+esc(rpClean(rep.abortedReason||r.budgetStop))+'。未测的页面在下方标为「未测」，下次执行时继续。</div>':'';
 const list=[...problems,...tbd].sort((a,b)=>rpKindOrder.indexOf(a.kind)-rpKindOrder.indexOf(b.kind));
 const probCard='<div class="card"><div class="card-h"><h3>问题</h3><span class="sub">只报告看得见的错误和前后矛盾，不能证明业务规则正确</span></div>'
  +(list.length?list.map((p,i)=>probItem(p,i,r,rp.open.has('p:'+i))).join(''):'<div class="empty-box"><b>没有发现问题</b>已发现范围内没有报错、接口错误或前后矛盾，不代表业务规则全部正确。</div>')+'</div>';
 const cov='<div class="card"><div class="card-h"><h3>页面与覆盖</h3><span class="sub">每个页面的操作入口：已测 / 拦截 / 未测</span><div class="right rp-legend"><span class="chip"><i class="dot ok"></i>已测</span><span class="chip"><i class="dot fail"></i>拦截</span><span class="chip"><i class="dot idle"></i>未测</span></div></div>'
  +'<table class="rp-table cov"><thead><tr><th>页面</th><th>结果</th><th>入口</th><th>覆盖</th><th>场景</th><th>未测原因</th></tr></thead><tbody>'+r.pages.map((p,i)=>covRow(p,i,r)).join('')+'</tbody></table></div>';
 // safety
 const group=(items,key)=>{const m=new Map();for(const x of items){const k=key(x);const g=m.get(k)||{n:0,x};g.n++;m.set(k,g);}return [...m.values()].sort((a,b)=>b.n-a.n);};
 const blocked=group(r.blocked,b=>b.description+'|'+b.reason);
 const pathOf=u=>{try{return new URL(u).pathname;}catch{return u;}};
 const wr=group(r.writes,w=>w.method+' '+pathOf(w.url));
 const safety='<div class="card"><div class="card-h"><h3>安全记录</h3></div>'
  +'<div class="sub-h">被拦截的操作 · '+r.blocked.length+'</div>'+(blocked.length?blocked.slice(0,8).map(g=>'<div class="sg"><span class="ic x">×</span><div><span class="sg-t" title="'+esc(g.x.description)+'">'+esc(g.x.description.replace(/https?:\/\/[^/]+/,''))+'</span><small>'+esc(g.x.page)+' · '+esc(g.x.reason)+'</small></div><span class="muted">'+g.n+' 次</span></div>').join('')+(blocked.length>8?'<div class="sg more"><span></span><div class="muted">另有 '+(blocked.length-8)+' 类，见原始报告</div><span></span></div>':''):'<div class="sg"><span class="ic ok">✓</span><div>没有操作被拦截</div><span></span></div>')
  +'<div class="sub-h">写入类请求 · '+r.writes.length+'</div>'+(wr.length?wr.slice(0,6).map(g=>'<div class="sg"><span class="ic w">W</span><div><span class="sg-t mono" title="'+esc(g.x.url)+'">'+esc(g.x.method+' '+pathOf(g.x.url))+' · '+g.n+' 次</span><small>'+esc(g.x.page)+'</small></div><span class="'+(g.x.status<400?'up':'down')+'">'+(g.x.status<400?'允许':g.x.status)+'</span></div>').join('')+(wr.length>6?'<div class="sg more"><span></span><div class="muted">另有 '+(wr.length-6)+' 类请求</div><span></span></div>':''):'<div class="sg"><span class="ic ok">✓</span><div>没有发出写入类请求</div><span></span></div>')
  +'<div class="sub-h">清理结果</div>'+(writes?(r.cleanup.failed.length?r.cleanup.failed.map(x=>'<div class="sg"><span class="ic x">!</span><div>未能删除 '+esc(x)+'<small>请手动处理带 '+esc(r.runTag)+' 标记的数据</small></div><span class="down">失败</span></div>').join(''):'')+'<div class="sg"><span class="ic ok">✓</span><div>按标记删除 '+r.cleanup.done.length+' 条数据<small>'+(r.created.length?'本次新建 '+r.created.length+' 条':'本次没有新建数据')+'</small></div><span class="up">'+(r.cleanup.failed.length?'部分完成':'完成')+'</span></div>':'<div class="sg"><span class="ic ok">✓</span><div>只读探索，不需要清理<small>写请求在网络层被拦截</small></div><span></span></div>')+'</div>';
 const set='<div class="card"><div class="card-h"><h3>本次设置</h3></div><div class="card-b rp-kv">'+[['写操作',writes?'允许新建、修改、上传':'只读'],['结束后清理',writes?(s.cleanup===false?'否':'是'):'—'],['最多页面数',(s.maxPages??'—')+'（用了 '+r.pages.length+'）'],['每页新场景',s.maxScenariosPerPage??'—'],['token 预算',s.tokenBudget?Math.round(s.tokenBudget/10000)+' 万（用了 '+(r.tokens/10000).toFixed(1)+' 万）':'—'],['系统 AI 功能上限',(s.aiQuota??'—')+' 次'],['探索范围',esc(job.modules.join('、')||'全部菜单')]].map(([k,v])=>'<div><span class="muted">'+k+'</span><span>'+v+'</span></div>').join('')+'</div></div>';
 const covered=new Set(r.pages.flatMap(p=>p.scenarios.flatMap(x=>x.covers||[])));
 const sys=r.system?'<div class="card"><div class="card-h"><h3>系统理解</h3><span class="sub">测试前 AI 对系统的理解：业务对象和跨页面的流程</span></div><div class="card-b">'+(r.system.summary?'<p>'+esc(r.system.summary)+'</p>':'')
  +(r.system.entities.length?'<p class="muted">业务对象：'+r.system.entities.map(x=>esc(x.name)+(x.pages.length?'（'+esc(x.pages.join('、'))+'）':'')).join('；')+'</p>':'')
  +(r.system.flows.length?'<ul class="rp-flows">'+r.system.flows.map(f=>{const hit=[...covered].some(c=>c.startsWith('业务流程：'+f.name+'：'));return '<li><span class="badge '+(hit?'pass':'queue')+'">'+(hit?'已测':'未测')+'</span><b>'+esc(f.name)+'</b> <span class="muted">'+esc(f.steps)+'；核对：'+esc(f.check)+'</span></li>';}).join('')+'</ul>':'')+'</div></div>':'';
 const body=sum+alert+'<div class="rp-cols ex"><div class="rp-main">'+probCard+sys+cov+'</div><div class="rp-side">'+safety+set+'</div></div>';
 return embedded?body:head+body;
}
/** The exploration after the cases, as a section of the run's own report. */
function rpExploreSection(job){const e=job.explore;if(!e)return '';
 const title='<div class="rp-ex-h"><h2>✦ 跑完用例后的 AI 探索</h2>';
 if(['queued','running','stopping'].includes(e.status))return '<section id="rp-ex" class="rp-ex">'+title+'<p class="muted">'+(e.status==='queued'?'排队中':e.status==='stopping'?'正在停止':'正在探索')+'，在执行详情页可以看实时进度。</p></div><div class="card empty-box"><b>探索还没结束</b><a class="btn" href="#/p/'+encodeURIComponent(job.projectId)+'/run/'+encodeURIComponent(job.id)+'">查看实时进度</a></div></section>';
 const d=rp.ex;if(!d?.report)return '<section id="rp-ex" class="rp-ex">'+title+'</div><div class="note warn">'+esc(e.error||'探索没有留下报告')+'</div></section>';
 const r=d.report.explore;const meta=r?['范围：用例执行时到过的页面','运行标记 <span class="mark">'+esc(r.runTag)+'</span>',rpMeta(d.job),'token '+Math.round((r.tokens||0)/1000).toLocaleString()+'K']:[rpMeta(d.job)];
 rp.urlJob=d.job.id;let body;try{body=exploreReport(d,true);}finally{rp.urlJob='';}
 return '<section id="rp-ex" class="rp-ex">'+title+'<p class="muted">'+meta.map(m=>'<span>'+m+'</span>').join(' · ')+'</p></div>'+body+'</section>';
}
function probItem(p,i,r,open){
 const [label,tone]=rpKinds[p.kind]||[p.kind,'sus'];const pg=r.pages.find(x=>x.key===p.pageKey);const sc=p.scenarioId?r.pages.flatMap(x=>x.scenarios).find(x=>x.id===p.scenarioId):null;
 const where=pg?pg.path.join(' / '):p.pageTitle;const title=p.text.split(/[。\n]/)[0].slice(0,70);
 const h='<div class="pb-h"><span class="type t-'+tone+'">'+label+'</span><b title="'+esc(p.text)+'">'+esc(title)+'</b><span class="muted fi-sub">'+esc(where)+(sc?' · '+esc(sc.title):'')+'</span><div class="right">'+(open&&p.scenarioId&&['baseline-drift','scenario-failed'].includes(p.kind)&&!project()?.demo?'<button type="button" class="btn sm" data-rp-scen="rebaseline" data-id="'+esc(p.scenarioId)+'">重新测这个场景</button><button type="button" class="btn sm" data-rp-scen="exclude" data-id="'+esc(p.scenarioId)+'">排除场景</button>':'')+'<button type="button" class="btn sm" data-rp-open="p:'+i+'" aria-expanded="'+open+'">'+(open?'收起 ▴':'展开 ▾')+'</button></div></div>';
 if(!open)return '<div class="pb">'+h+'</div>';
 const img=p.evidence||pg?.screenshot;const failed=sc?.steps.find(s=>s.status==='failed');
 const ev='<div class="ev">'+(img?'<button type="button" class="img ev-preview" data-rp-lightbox="'+rpURL(img)+'" data-rp-cap="'+esc(where)+'" aria-label="预览问题证据截图"><img src="'+rpURL(img)+'" alt="问题证据" loading="lazy"><span class="ev-zoom">点击放大</span></button>':'<div class="img none">没有截图</div>')+'<div class="cap"><span>'+esc(where)+'</span>'+(img?'<a href="'+rpURL(img)+'" target="_blank" rel="noopener">查看大图 ↗</a>':'')+'</div></div>';
 const dl='<dl class="diff">'+(sc?'<dt>操作</dt><dd>'+sc.steps.map(s=>markTags(esc(s.description))).join(' → ')+'</dd>':'')
  +(sc?.checks?.length&&['baseline-drift','scenario-failed'].includes(p.kind)?'<dt>检查</dt><dd><span class="exp">'+sc.checks.map(c=>markTags(esc(c))).join('；')+'</span></dd>':'')
  +'<dt>'+(p.kind==='observation'||p.kind==='undetermined'?'现象':'实际')+'</dt><dd><span class="'+(tone==='bug'||tone==='base'?'act':'tbd')+'">'+markTags(esc(p.text))+'</span></dd>'
  +(failed?.error?'<dt>失败步骤</dt><dd>'+esc(failed.description)+'<small class="bad">'+esc(rpClean(failed.error).slice(0,300))+'</small></dd>':'')
  +'<dt>判断</dt><dd>'+({bug:'看得见的错误，建议按缺陷处理',base:'和上次的结果不一致；如果是产品有意修改，可以让下次探索重新测这个场景',gone:'上次扫描时还在的页面，这次在菜单里找不到',tbd:'模型无法确定对错，需要人工判断',sus:'模型在操作中觉得不对劲的地方，没有业务规则支撑，需要人工判断'})[tone]+'</dd></dl>';
 return '<div class="pb open">'+h+'<div class="pb-b">'+ev+dl+'</div></div>';
}
function covRow(p,i,r){
 const t=p.actions.filter(a=>a.status==='tested').length,b=p.actions.filter(a=>a.status==='blocked').length,n=p.actions.length;const u=n-t-b;
 const bad=r.problems.filter(x=>x.pageKey===p.key&&!['observation','undetermined'].includes(x.kind));const [pl,pc]=rpPage[p.status]||[p.status,'queue'];
 const res=bad.length?'<span class="badge fail">'+esc(rpKinds[bad[0].kind]?.[0]||'有问题')+(bad.length>1?' 等 '+bad.length+' 个':'')+'</span>':p.status==='ok'&&p.scenarios.length&&p.scenarios.every(s=>['passed','baseline'].includes(s.status))?'<span class="badge pass">正常</span>':'<span class="badge '+pc+'">'+pl+'</span>';
 const reasons=[...new Set(p.actions.filter(a=>a.status!=='tested'&&a.reason).map(a=>a.reason))];const why=p.reason?rpClean(p.reason).slice(0,80):p.points?.untested?.length?'还有 '+p.points.untested.length+' 个测试点未覆盖，下次探索继续':reasons.length?reasons.slice(0,2).join('；'):u?'达到每页新场景上限':'—';
 const open=rp.open.has('c:'+i);
 return '<tr class="'+(open?'open':'')+'"><td class="t"><button type="button" class="link" data-rp-open="c:'+i+'" title="'+esc(p.path.join(' / '))+'">'+esc(p.path.join(' / '))+'</button></td><td>'+res+'</td><td class="num">'+n+'</td><td><div class="cbar">'+(p.points?.total?bar(p.points.covered/p.points.total*100+'%','var(--pass)'):n?bar(t/n*100+'%','var(--pass)')+bar(b/n*100+'%','var(--fail)'):'')+'</div><span class="s">'+(p.points?.total?'测试点 '+p.points.covered+' / '+p.points.total:'已测 '+t+(b?' · 拦截 '+b:'')+(u?' · 未测 '+u:''))+'</span></td><td class="num">'+p.scenarios.length+'</td><td class="why" title="'+esc(why)+'">'+esc(why)+'</td></tr>'
  +(open?'<tr class="rp-detail"><td colspan="6">'+(p.scenarios.length?p.scenarios.map(scenBlock).join(''):'<p class="muted">这个页面没有场景。</p>'+(p.screenshot?'<a href="'+rpURL(p.screenshot)+'" target="_blank" rel="noopener"><img class="rp-page-shot" src="'+rpURL(p.screenshot)+'" alt="页面截图" loading="lazy"></a>':''))+'</td></tr>':'');
}
function scenBlock(s){
 return '<div class="rp-scen"><div class="rs-h"><span class="badge '+(rpScen[s.status]?.[1]||'queue')+'">'+(rpScen[s.status]?.[0]||s.status)+'</span><b>'+esc(s.title)+'</b>'+(s.new?'<span class="chip">新探索</span>':'')+(s.kind==='write'?'<span class="chip">写操作</span>':'')+'</div>'
  +(s.error?'<div class="note err">'+markTags(esc(rpClean(s.error)))+'</div>':'')+(s.review&&!(s.error||'').includes(s.review)?'<div class="note '+(s.status==='passed'?'ok':'warn')+'"><b>复核</b> '+markTags(esc(rpClean(s.review)))+'</div>':'')+(s.checks.length?'<p class="muted">检查：'+s.checks.map(c=>markTags(esc(c))).join('；')+'</p>':'')
  +'<ol class="rp-steps">'+s.steps.map((st,k)=>'<li class="st-'+esc(st.status)+'"><span class="act">'+(k+1)+'</span><div><b>'+markTags(esc(st.description))+'</b>'+(st.error?'<small class="bad">'+esc(rpClean(st.error).slice(0,200))+'</small>':'')+(st.grounding?'<small>定位已按当前页面重新选择：'+esc(st.grounding)+'</small>':'')+'</div><span></span>'+(st.screenshot?'<a href="'+rpURL(st.screenshot)+'" target="_blank" rel="noopener"><img src="'+rpURL(st.screenshot)+'" alt="" loading="lazy"></a>':'<span></span>')+'</li>').join('')+'</ol></div>';
}

// ---------- interactions ----------
$('#rp').addEventListener('click',async e=>{
 const t=e.target.closest('[data-rp-open],[data-rp-filter],[data-rp-more],[data-rp-shot],[data-rp-lightbox],[data-rp-rerun],[data-rp-replan],[data-rp-copy],[data-rp-scen],[data-rp-explore],[data-rp-script],[data-rp-goex]');if(!t)return;
 const d=rp.data;
 try{
  if(t.dataset.rpLightbox){
   const dlg=$('#shot-lightbox'),img=$('#shot-lightbox-img');
   if(dlg&&img){
    img.src=t.dataset.rpLightbox;img.hidden=false;
    $('#shot-lightbox-cap').textContent=t.dataset.rpCap||'证据截图';
    $('#shot-lightbox-raw').href=t.dataset.rpLightbox;
    dlg.showModal();
   }
   return;
  }
  if(t.dataset.rpGoex!==undefined){$('#rp-ex')?.scrollIntoView({behavior:'smooth',block:'start'});return;}
  if(t.dataset.rpOpen){const k=t.dataset.rpOpen;const opening=!rp.open.has(k);if(!opening)rp.open.delete(k);else rp.open.add(k);renderReport();if(opening){const button=$$('[data-rp-open]').find(el=>el.dataset.rpOpen===k);const container=k.startsWith('r:')?button?.closest('tr')?.nextElementSibling:button?.closest('.fail-item');const failed=container?.querySelector('.rp-case-steps .st-failed');if(failed){failed.focus({preventScroll:true});failed.scrollIntoView({block:'center'});}}return;}
  if(t.dataset.rpFilter!==undefined){rp.filter=rp.filter===t.dataset.rpFilter?'':t.dataset.rpFilter;rp.limit=60;renderReport();return;}
  if(t.dataset.rpMore!==undefined){rp.limit=100000;renderReport();return;}
  if(t.dataset.rpShot){rp.shot.set(t.dataset.rpShot,Number(t.dataset.i));renderReport();return;}
  if(t.dataset.rpScript){e.preventDefault();go(selected,'cases');setTimeout(()=>{const s=$('#wb-search');if(s){s.value=t.dataset.rpScript;s.dispatchEvent(new Event('input'));}},300);return;}
  if(t.dataset.rpCopy){const x=d.report.results.find(r=>r.test.id===t.dataset.rpCopy);const f=failStep(x);const as=splitAssertion(f?.step.error||x.error);const exp=f?.step.expectationId&&x.test.expectations.find(e=>e.id===f.step.expectationId);
   const text=['【'+(x.status==='blocked'?'未得出结论':'失败')+'】'+x.test.id+' '+x.test.title,'模块：'+x.test.module,'执行：#'+(d.job.number||'')+' '+fmtTime(d.job.createdAt),exp?'预期：'+exp.text:as.expected?'预期：'+as.expected:'',as.received?'实际：页面上是「'+as.received+'」':'实际：'+as.text,f?'步骤：'+(f.i+1)+'. '+f.step.description:'','报告：'+location.origin+'/#/p/'+encodeURIComponent(d.job.projectId)+'/report/'+encodeURIComponent(d.job.id)].filter(Boolean).join('\n');
   await navigator.clipboard.writeText(text);toast('已复制问题描述');return;}
  if(t.dataset.rpRerun!==undefined||t.dataset.rpReplan){const ids=t.dataset.rpReplan?[t.dataset.rpReplan]:d.report.results.filter(x=>['failed','blocked'].includes(x.status)).map(x=>x.test.id);
   t.disabled=true;const job=await api('/api/projects/'+d.job.projectId+'/run',{method:'POST',body:JSON.stringify({caseIds:ids,replan:!!t.dataset.rpReplan})});activeJob=job.id;await refresh();toast((t.dataset.rpReplan?'已加入队列：重新测试 ':'已加入队列：重新执行 ')+ids.length+' 条用例');go(selected,'runs');return;}
  if(t.dataset.rpScen){t.disabled=true;await api('/api/projects/'+d.job.projectId+'/explore/scenarios',{method:'POST',body:JSON.stringify({ids:[t.dataset.id],action:t.dataset.rpScen})});toast(t.dataset.rpScen==='exclude'?'已排除这个场景，探索时不再计入':'已删除这个场景，下次探索会重新测试这个页面');t.disabled=false;return;}
  if(t.dataset.rpExplore!==undefined){t.disabled=true;const job=await api('/api/projects/'+d.job.projectId+'/explore/run',{method:'POST',body:JSON.stringify({modules:d.job.modules})});activeJob=job.id;await refresh();toast('已加入执行队列：AI 自动探索 #'+(job.number||''));go(selected,'runs');return;}
 }catch(err){t.disabled=false;toast(err.message);}
});
const shotLightbox=$('#shot-lightbox');
$('#shot-lightbox-close')?.addEventListener('click',()=>shotLightbox?.close());
shotLightbox?.addEventListener('click',e=>{if(e.target===shotLightbox)shotLightbox.close();});
shotLightbox?.addEventListener('close',()=>{const img=$('#shot-lightbox-img');if(img){img.hidden=true;img.src='data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';}});
