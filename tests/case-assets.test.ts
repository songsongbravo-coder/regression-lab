import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {chromium,expect} from '@playwright/test';
import ExcelJS from 'exceljs';
import {createPlatform} from '../src/platform.js';
import {reply} from './fixtures/openai-reply.js';
import {caseSteps,stepsToCase} from '../src/case-assets.js';

// docs/case-asset-contract.md: one case library for imported and AI-saved cases, save from the assistant, edits,
// confirmed-only regression, suites, a multi-system batch and records.
const page=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>任务</title><body><h1 id="title">任务管理</h1><button>新增</button></body></html>`;
test('case library: imported + AI cases, save from the assistant, edits, confirmed-only regression, suites, multi-system batch, records',{timeout:240000},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'case-assets-'));const old=process.env.PLATFORM_TOKEN;delete process.env.PLATFORM_TOKEN;
 const evidence=path.resolve('work/chat-verification');await fs.mkdir(evidence,{recursive:true});
 const web=http.createServer((_,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end(page);});
 const planned:string[]=[];let chatTurn=0;
 const gateway=http.createServer(async(req,res)=>{let body='';for await(const c of req)body+=c;const b=JSON.parse(body);
  // The assistant: record two candidates (one verified, one not), then answer.
  if(b.tools){chatTurn++;const after=b.messages.slice(b.messages.map((m:any)=>m.role).lastIndexOf('user')+1).filter((m:any)=>m.role==='assistant').length;const usage={prompt_tokens:5,completion_tokens:1,total_tokens:6};
   const steps=[{name:'record_case',args:{title:'新增按钮可见',module:'任务',steps:['打开首页'],expected:['页面显示「新增」按钮'],verified:true,evidence:'看到新增按钮'}},
    {name:'record_case',args:{title:'标题显示任务管理',module:'任务',steps:['打开首页'],expected:['标题是「任务管理」'],verified:false,evidence:'没来得及检查'}}];
   if(after<steps.length){await reply(res,b,{role:'assistant',content:null,tool_calls:[{id:'c'+chatTurn+after,type:'function',function:{name:steps[after].name,arguments:JSON.stringify(steps[after].args)}}]},'tool_calls',usage);return;}
   await reply(res,b,{role:'assistant',content:'测完了，记录了 2 条用例。'},'stop',usage);return;}
  // The planner of a regression: one assertion per case.
  const content=b.messages[1].content;const text=typeof content==='string'?content:content[0].text;const t=JSON.parse(text.slice(text.indexOf('\n')+1)).test;planned.push(t.id);
  res.setHeader('Content-Type','application/json');
  res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({caseId:t.id,steps:[{id:'s1',description:'检查标题',action:'assertText',target:{by:'css',value:'#title'},value:'任务管理',expectationId:t.expectations[0].id}]})}}]}));
 });
 for(const s of [web,gateway])await new Promise<void>(r=>s.listen(0,'127.0.0.1',r));
 const site='http://127.0.0.1:'+(web.address() as any).port;
 const app=await createPlatform({dataDir:dir,port:0});const browser=await chromium.launch({headless:true,channel:'chromium'});
 const call=async(route:string,body?:unknown,method=body===undefined?'GET':'POST')=>{const r=await fetch(app.url+route,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,body:await r.json() as any};};
 const settle=async()=>expect.poll(async()=>(await call('/api/state')).body.jobs.filter((j:any)=>['queued','running','stopping'].includes(j.status)).length,{timeout:40000}).toBe(0);
 try{
  await call('/api/model-settings',{planner:{baseURL:'http://127.0.0.1:'+(gateway.address() as any).port+'/v1',model:'planner'},vision:{baseURL:'',model:''}},'PUT');
  const a=(await call('/api/projects',{name:'系统甲',baseURL:site,scriptEngine:'steps',executor:'steps'})).body;const b=(await call('/api/projects',{name:'系统乙',baseURL:site,scriptEngine:'steps',executor:'steps'})).body;
  const wb=new ExcelJS.Workbook();wb.addWorksheet('任务').addRows([['编号','模块','标题','步骤','预期'],['T1','任务','标题正确','打开首页','标题是任务管理'],['T2','任务','标题仍正确','打开首页','标题是任务管理']]);
  for(const p of [a,b])assert.equal((await fetch(app.url+'/api/projects/'+p.id+'/cases',{method:'POST',body:Buffer.from(await wb.xlsx.writeBuffer())})).status,200);

  // 1. The library lists imported cases with their source; nothing is confirmed yet.
  let rows=(await call('/api/projects/'+a.id+'/cases/assets')).body.cases;
  assert.deepEqual(rows.map((r:any)=>[r.id,r.source,r.status,r.script.status]),[['T1','import','pending','none'],['T2','import','pending','none']]);
  // Without a script the steps come from the case text.
  const t1Exp=(await call('/api/projects/'+a.id+'/cases/assets/T1')).body.case.expectations[0].id;
  assert.equal(rows[0].stepsSource,'case');assert.deepEqual(rows[0].steps,[{id:'op-1',kind:'operation',text:'打开首页'},{id:t1Exp,kind:'assertion',text:'标题是任务管理'}]);

  // 2. The assistant records two candidates; a save card appears; unverified ones start unticked.
  const ui=await browser.newPage({viewport:{width:1440,height:1000}});const errors:string[]=[];ui.on('pageerror',e=>errors.push(e.message));
  await ui.goto(app.url+'/#/p/'+a.id+'/chat');await ui.locator('#ch-input').fill('测一下首页');await ui.locator('#ch-input').press('Enter');
  // Under full-suite load the assistant can be slow: wait for the session to finish first, then for the card.
  await expect.poll(async()=>{const ss=(await call('/api/projects/'+a.id+'/chat')).body.sessions;if(!ss?.length)return 'none';const v=(await call('/api/projects/'+a.id+'/chat/'+ss[0].id)).body;return v.status+':'+(v.candidates?.length??0);},{timeout:90000}).toBe('idle:2');
  const card=ui.locator('.ch-save');await expect(card).toBeVisible({timeout:30000});await expect(card.locator('[data-save-pick="1"]')).toBeAttached({timeout:15000});
  await expect(card.locator('[data-save-pick="0"]')).toBeChecked();await expect(card.locator('[data-save-pick="1"]')).not.toBeChecked();
  await card.screenshot({path:path.join(evidence,'case-save-card.png')});
  const sid=(await call('/api/projects/'+a.id+'/chat')).body.sessions[0].id;
  // Saving twice with one request id creates one case.
  const req={requestId:'req-save-0001',confirm:false,items:[{candidateIndex:0,relatesTo:['T1']}]};
  const first=await call('/api/projects/'+a.id+'/chat/'+sid+'/save-cases',req);assert.equal(first.status,200,JSON.stringify(first.body));const again=await call('/api/projects/'+a.id+'/chat/'+sid+'/save-cases',req);
  assert.equal(first.body.saved.length,1);assert.deepEqual(again.body.saved.map((x:any)=>x.id),first.body.saved.map((x:any)=>x.id));
  const aiId=first.body.saved[0].id;assert.match(aiId,/^ai-/);assert.equal(first.body.saved[0].status,'pending');
  // The same candidate under another request id is skipped, not duplicated.
  const dup=await call('/api/projects/'+a.id+'/chat/'+sid+'/save-cases',{...req,requestId:'req-save-0002'});assert.equal(dup.body.saved.length,0);assert.match(dup.body.skipped[0].reason,/已保存/);
  // The card in the page: save the second one confirmed.
  // Restore this exact session; its detail and script files load asynchronously after reload.
  await ui.evaluate(({project,session})=>sessionStorage.setItem('rl-open-session',JSON.stringify({project,session})),{project:a.id,session:sid});
  const restored=ui.waitForResponse(r=>new URL(r.url()).pathname==='/api/projects/'+a.id+'/chat/'+sid&&r.request().method()==='GET'&&r.ok(),{timeout:60000});
  await ui.reload();await restored;
  await expect(card).toBeVisible({timeout:60000});await expect(card.locator('[data-save-pick]')).toHaveCount(2,{timeout:30000});
  await expect(card.locator('[data-save-pick="0"]')).toBeDisabled();
  await expect(card.locator('[data-save-pick="1"]')).toBeEnabled({timeout:30000});await card.locator('[data-save-pick="1"]').check();await card.locator('[data-save-cases="confirm"]').click();
  await expect(ui.locator('.ch-note').filter({hasText:'已保存 2 条候选用例'})).toBeVisible({timeout:10000});await expect(ui.locator('.ch-cl .ch-saved')).toHaveCount(2);
  rows=(await call('/api/projects/'+a.id+'/cases/assets')).body.cases;const ai=rows.filter((r:any)=>r.source==='ai');assert.equal(ai.length,2);
  const ai2=ai.find((r:any)=>r.id!==aiId);assert.equal(ai2.status,'confirmed');

  // 3. Detail: relations both ways, readable content; the imported case can be edited and reset.
  const det=(await call('/api/projects/'+a.id+'/cases/assets/'+aiId)).body;assert.equal(det.case.source,'ai');assert.equal(det.script,null);assert.deepEqual(det.related.map((r:any)=>[r.id,r.direction]),[['T1','out']]);
  // A pending AI case and an unscripted import both show steps from the case: operations from the candidate's steps, assertions from expected.
  assert.equal(det.case.stepsSource,'case');assert.deepEqual(det.case.steps,[{id:'op-1',kind:'operation',text:'打开首页'},{id:det.case.expectations[0].id,kind:'assertion',text:'页面显示「新增」按钮'}]);
  const t1Det=(await call('/api/projects/'+a.id+'/cases/assets/T1')).body;assert.equal(t1Det.case.stepsSource,'case');
  assert.deepEqual(t1Det.related.map((r:any)=>[r.id,r.direction]),[[aiId,'in']]);
  assert.equal((await call('/api/projects/'+a.id+'/cases/assets/T2',{title:'标题仍然正确'},'PATCH')).status,200);
  rows=(await call('/api/projects/'+a.id+'/cases/assets')).body.cases;assert.equal(rows.find((r:any)=>r.id==='T2').title,'标题仍然正确');assert.equal(rows.find((r:any)=>r.id==='T2').edited,true);
  assert.equal((await call('/api/projects/'+a.id+'/cases/assets/T9',{title:'x'},'PATCH')).status,404);
  assert.equal((await call('/api/projects/'+a.id+'/cases/assets/T1',{relations:['nope']},'PATCH')).status,400);
  // Editing by steps: operations become numbered instructions, assertions the expectations; both kinds are required, and steps replace the text fields.
  const newSteps=[{id:'op-1',kind:'operation',text:'打开首页'},{id:'op-2',kind:'operation',text:'点击「新增」'},{id:det.case.expectations[0].id,kind:'assertion',text:'弹出新增任务表单'}];
  const byStep=await call('/api/projects/'+a.id+'/cases/assets/'+aiId,{steps:newSteps},'PATCH');assert.equal(byStep.status,200,JSON.stringify(byStep.body));
  const det3=(await call('/api/projects/'+a.id+'/cases/assets/'+aiId)).body;assert.equal(det3.case.stepsSource,'case');assert.deepEqual(det3.case.steps.map((s:any)=>s.text),newSteps.map(s=>s.text));
  assert.equal(det3.case.instructions,'1. 打开首页\n2. 点击「新增」');assert.deepEqual(det3.case.expectations,[{id:det.case.expectations[0].id,text:'弹出新增任务表单'}]);
  const noOp=await call('/api/projects/'+a.id+'/cases/assets/'+aiId,{steps:[newSteps[2]]},'PATCH');assert.equal(noOp.status,400);assert.match(noOp.body.error,/至少要有一个操作和一个断言/);
  assert.equal((await call('/api/projects/'+a.id+'/cases/assets/'+aiId,{steps:newSteps,instructions:'打开首页'},'PATCH')).status,400);

  // 4. A module run plans imported cases and the confirmed AI case; the pending AI case waits for confirmation.
  assert.equal((await call('/api/projects/'+a.id+'/run',{modules:['任务']})).status,202);await settle();
  assert.deepEqual(planned.sort(),['T1','T2',ai2.id].sort());
  let job=(await call('/api/state')).body.jobs.find((j:any)=>j.projectId===a.id);assert.deepEqual(job.snapshot.map((x:any)=>x.caseId).sort(),['T1','T2',ai2.id].sort());
  const d2=(await call('/api/projects/'+a.id+'/cases/assets/'+ai2.id)).body;assert.equal(d2.script.steps[0].kind,'assertion');assert.equal(d2.script.steps[0].expectation,'标题是「任务管理」');assert.equal(d2.executions[0].jobId,job.id);
  // The edited title reached the run.
  const report=(await call('/api/jobs/'+job.id+'/detail')).body.report;assert.ok(JSON.stringify(report).includes('标题仍然正确'));
  // Confirm and exclude through the library: imported via their scripts, AI via their own status.
  const conf=await call('/api/projects/'+a.id+'/cases/assets/review',{caseIds:['T1',aiId],action:'confirm'});assert.equal(conf.status,200,JSON.stringify(conf.body));
  assert.equal((await call('/api/projects/'+a.id+'/cases/assets/review',{caseIds:['T2'],action:'exclude'})).status,200);
  rows=(await call('/api/projects/'+a.id+'/cases/assets')).body.cases;assert.deepEqual(Object.fromEntries(rows.map((r:any)=>[r.id,r.status])),{T1:'confirmed',T2:'excluded',[aiId]:'confirmed',[ai2.id]:'confirmed'});
  // Once its script is confirmed, T1 shows the script's steps.
  const t1Row=rows.find((r:any)=>r.id==='T1');const t1Script=(await call('/api/projects/'+a.id+'/cases/assets/T1')).body;
  assert.equal(t1Row.stepsSource,'script');assert.equal(t1Script.case.stepsSource,'script');
  assert.deepEqual(t1Row.steps.map((s:any)=>[s.id,s.text]),t1Script.script.steps.map((s:any)=>[s.id,s.text]));assert.deepEqual(t1Script.case.steps,t1Row.steps);

  // 5. Suites: names unique per system, case ids checked.
  const suite=(await call('/api/projects/'+a.id+'/suites',{name:'冒烟测试',caseIds:['T1',aiId]})).body;assert.equal(suite.caseIds.length,2);
  assert.equal((await call('/api/projects/'+a.id+'/suites',{name:'冒烟测试',caseIds:[]})).status,409);
  assert.equal((await call('/api/projects/'+a.id+'/suites',{name:'坏的',caseIds:['T9']})).status,400);

  // 6. The regression page: two systems, one request, one job each in the shared queue; the same request id never queues twice.
  const overview=(await call('/api/regression')).body.systems;const rowA=overview.find((x:any)=>x.projectId===a.id);
  assert.equal(rowA.counts.confirmed,3);assert.equal(rowA.counts.total,4);assert.deepEqual(rowA.counts.bySource,{import:2,ai:2});assert.equal(rowA.suites[0].name,'冒烟测试');assert.equal(rowA.lastRun.jobId,job.id);
  assert.equal(rowA.counts.eligible,3);
  assert.equal(rowA.counts.replayable,2);
  assert.equal(rowA.counts.requiresPlanning,1);
  assert.equal(overview.find((row:any)=>row.projectId===b.id).counts.eligible,0);
  assert.equal((await call('/api/regression/runs',{requestId:'batch-bad-01',targets:[{projectId:a.id,scope:{kind:'cases',caseIds:['T9']}}]})).status,400);
  // System B has nothing confirmed: the whole batch is refused before anything is queued.
  const refused=await call('/api/regression/runs',{requestId:'batch-0001',targets:[{projectId:a.id,scope:{kind:'suite',suiteId:suite.id}},{projectId:b.id,scope:{kind:'all-confirmed'}}]});
  assert.equal(refused.status,400);assert.match(refused.body.error,/系统乙.*已确认/);assert.equal((await call('/api/state')).body.jobs.filter((j:any)=>j.batchId).length,0);
  const batch=await call('/api/regression/runs',{requestId:'batch-0002',targets:[{projectId:a.id,scope:{kind:'suite',suiteId:suite.id}},{projectId:b.id,scope:{kind:'cases',caseIds:['T1']}}]});
  assert.equal(batch.status,202,JSON.stringify(batch.body));assert.equal(batch.body.jobs.length,2);
  const repeated=await call('/api/regression/runs',{requestId:'batch-0002',targets:[{projectId:a.id,scope:{kind:'all-confirmed'}}]});assert.equal(repeated.body.repeated,true);assert.equal(repeated.body.jobs.length,2);
  await settle();const jobs=(await call('/api/state')).body.jobs.filter((j:any)=>j.batchId==='batch-0002');
  assert.deepEqual(jobs.map((j:any)=>j.projectId).sort(),[a.id,b.id].sort());assert.deepEqual(jobs.find((j:any)=>j.projectId===a.id).snapshot.map((x:any)=>x.caseId).sort(),['T1',aiId].sort());

  // 7. Records: regression jobs always; a conversation only after the user saves it there.
  let recs=(await call('/api/records')).body.records;assert.ok(recs.every((r:any)=>r.type==='regression'));assert.equal(recs.filter((r:any)=>r.batchId==='batch-0002').length,2);
  await ui.locator('[data-record="on"]').click();await expect(ui.locator('[data-record="off"]')).toBeVisible();
  recs=(await call('/api/records?type=assistant')).body.records;assert.equal(recs.length,1);assert.equal(recs[0].id,sid);assert.deepEqual(recs[0].summary,{candidates:2,saved:2});
  assert.equal((await call('/api/records?project='+b.id+'&type=assistant')).body.records.length,0);
  // The platform-level list filters by source across systems.
  assert.equal((await call('/api/cases?source=ai')).body.total,2);assert.equal((await call('/api/cases?project='+b.id)).body.total,2);
  assert.deepEqual((await call('/api/cases?project='+b.id+'&module=不存在')).body.filters.modules,['任务']);

  // 8. A free conversation saves only into a chosen system (R1).
  const free=(await call('/api/chat',{mode:'chat'})).body;await call('/api/chat/'+free.id+'/target',{url:site+'/'},'PUT');
  assert.equal((await call('/api/chat/'+free.id+'/save-cases',{requestId:'req-free-01',items:[{candidateIndex:0}]})).status,400);
  // ... or into a new project made from it in one call; the same request id never makes a second project.
  assert.equal((await call('/api/chat/'+free.id+'/messages',{text:'测一下首页'})).status,202);
  await expect.poll(async()=>{const v=(await call('/api/chat/'+free.id)).body;return v.status+':'+v.candidates.length;},{timeout:30000}).toBe('idle:2');
  const projectsBefore=(await call('/api/state')).body.projects.length;
  const oneCall={requestId:'req-new-project-01',confirm:true,items:[{candidateIndex:0},{candidateIndex:1}]};
  const made=await call('/api/chat/'+free.id+'/save-project',oneCall);assert.equal(made.status,201,JSON.stringify(made.body));
  assert.equal(made.body.project.name,'127.0.0.1');assert.equal(made.body.saved.length,2);assert.equal(made.body.session.savedProjectId,made.body.project.id);
  assert.deepEqual([made.body.project.login.enabled,made.body.project.login.username,made.body.project.login.hasPassword],[false,'',false]);
  const inNew=(await call('/api/cases?project='+made.body.project.id)).body.cases;
  // A new project runs its cases AI-led: confirmed content is runnable at once, with no script to confirm.
  assert.deepEqual(inNew.map((r:any)=>[r.source,r.status,r.script.status,r.readiness.eligible]),[['ai','confirmed','none',true],['ai','confirmed','none',true]]);
  const madeAgain=await call('/api/chat/'+free.id+'/save-project',oneCall);assert.equal(madeAgain.status,200,JSON.stringify(madeAgain.body));
  assert.equal(madeAgain.body.project.id,made.body.project.id);assert.deepEqual(madeAgain.body.saved.map((x:any)=>x.id),made.body.saved.map((x:any)=>x.id));
  const madeOther=await call('/api/chat/'+free.id+'/save-project',{requestId:'req-new-project-02'});assert.equal(madeOther.status,409);assert.match(madeOther.body.error,/已经保存为项目/);
  assert.equal((await call('/api/state')).body.projects.length,projectsBefore+1);
  // Deleting an AI case removes it from suites and relations.
  assert.equal((await call('/api/projects/'+a.id+'/cases/assets/'+aiId,undefined,'DELETE')).status,200);
  assert.deepEqual((await call('/api/projects/'+a.id+'/suites')).body.suites[0].caseIds,['T1']);assert.equal((await call('/api/projects/'+a.id+'/cases/assets/T1')).body.related.length,0);
  assert.equal((await call('/api/projects/'+a.id+'/cases/assets/T1',undefined,'DELETE')).status,400);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();await Promise.race([app.close(),new Promise(r=>setTimeout(r,8000))]);web.close();gateway.closeAllConnections();gateway.close();if(old===undefined)delete process.env.PLATFORM_TOKEN;else process.env.PLATFORM_TOKEN=old;}
});

test('caseSteps: plan steps become operations and assertions from the script',()=>{
 const plan={steps:[{id:'s1',description:'打开登录页',action:'goto'},{id:'s2',description:'输入用户名',action:'fill'},{id:'s3',description:'看到欢迎语',action:'assertText'},{id:'s4',description:'页面正确',action:'aiAssert'}]};
 const r=caseSteps({instructions:'忽略',expectations:[{id:'E1',text:'忽略'}]},plan);
 assert.equal(r.stepsSource,'script');
 assert.deepEqual(r.steps.map(s=>[s.id,s.kind,s.text]),[['s1','operation','打开登录页'],['s2','operation','输入用户名'],['s3','assertion','看到欢迎语'],['s4','assertion','页面正确']]);
});

test('caseSteps: case text is split into numbered operations plus expectations',()=>{
 const c={instructions:'1. 打开首页\n\n2、点击登录\n(3) 输入账号\n④ 输入密码\n步骤5：提交\n6.5 元的商品加入购物车',expectations:[{id:'E1',text:'进入首页'},{id:'E2',text:'显示用户名'}]};
 const r=caseSteps(c);
 assert.equal(r.stepsSource,'case');
 assert.deepEqual(r.steps,[{id:'op-1',kind:'operation',text:'打开首页'},{id:'op-2',kind:'operation',text:'点击登录'},{id:'op-3',kind:'operation',text:'输入账号'},{id:'op-4',kind:'operation',text:'输入密码'},{id:'op-5',kind:'operation',text:'提交'},{id:'op-6',kind:'operation',text:'6.5 元的商品加入购物车'},{id:'E1',kind:'assertion',text:'进入首页'},{id:'E2',kind:'assertion',text:'显示用户名'}]);
 assert.deepEqual(caseSteps(c),r);assert.deepEqual(caseSteps(c,null),r);
 const one=caseSteps({instructions:'打开首页；点击登录; 1. 输入账号',expectations:[]});
 assert.deepEqual(one.steps.map(s=>s.id+':'+s.text),['op-1:打开首页','op-2:点击登录','op-3:输入账号']);
});

test('stepsToCase: operations become numbered instructions, assertions become expectations',()=>{
 const c={instructions:'1. 打开首页\n2. 点击登录',expectations:[{id:'E1',text:'进入首页'}]};
 assert.deepEqual(stepsToCase(caseSteps(c).steps),c);
 assert.deepEqual(stepsToCase([{id:'a',kind:'assertion',text:'看到结果'},{id:'x',kind:'operation',text:'搜索'},{id:'y',kind:'operation',text:'翻页'}]),{instructions:'1. 搜索\n2. 翻页',expectations:[{id:'a',text:'看到结果'}]});
});
