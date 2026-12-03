import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {expect} from '@playwright/test';
import ExcelJS from 'exceljs';
process.env.CHAT_ACTION_TIMEOUT_MS??='8000';
import {createPlatform} from '../src/platform.js';
import {reply} from './fixtures/openai-reply.js';

// Cases become Playwright scripts: 开始执行 on unscripted cases queues a generation job; the generator writes
// case-<id>.spec.ts (checked: one assertion step per expectation), a failing one gets a healer pass that may not change
// assertions; confirmed scripts replay with playwright test, one screenshot per step; edits make a script stale.
const page=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>任务</title><body><h1>任务管理</h1>
<label>任务名称 <input id="n"></label><button id="add">新增</button><p id="msg" role="status"></p><ul id="list"></ul>
<script>document.getElementById('add').onclick=()=>{const v=document.getElementById('n').value.trim();const m=document.getElementById('msg');if(!v){m.textContent='请输入任务名称';return;}
const li=document.createElement('li');li.textContent=v;document.getElementById('list').append(li);m.textContent='新增成功';};</script></body></html>`;
const spec=(msg:string,locator='page.getByRole(\'button\', { name: \'新增\' })')=>`import { test, expect } from '@playwright/test';
test('T1 新增任务', async ({ page }) => {
  const tag = 'RL' + Date.now().toString(36).slice(-6).toUpperCase();
  await test.step('打开任务页', async () => { await page.goto('/'); });
  await test.step('填写任务名称', async () => { await page.getByLabel('任务名称').fill(tag + ' 任务'); });
  await test.step('点击新增', async () => { await ${locator}.click(); });
  await test.step('断言 E1：提示新增成功', async () => { await expect(page.getByRole('status')).toHaveText('${msg}'); });
  await test.step('断言 E2：列表出现新任务', async () => { await expect(page.getByText(tag + ' 任务')).toBeVisible(); });
});
`;
const empty=`import { test, expect } from '@playwright/test';
test('T2 空名称', async ({ page }) => {
  await test.step('打开任务页', async () => { await page.goto('/'); });
  await test.step('不填名称点击新增', async () => { await page.getByRole('button', { name: '新增' }).click(); });
  await test.step('断言 E1：提示请输入任务名称', async () => { await expect(page.getByRole('status')).toHaveText('请输入任务名称'); });
  await test.step('断言 E2（需人工确认）：提示是红色', async () => {});
});
`;
type Call={name:string;args:(snap:string)=>any}|{text:string};
const ref=(snap:string,role:string,name:string)=>new RegExp('- '+role+' "'+name+'"[^\\n]*\\[ref=(\\w+)\\]').exec(snap)?.[1]||'missing';
// Each case: a first message from the platform ("为下面这条测试用例…用例 T1") and, for T1, one heal message.
const scripts:Record<string,Call[]>={
 'T1 gen':[{name:'generator_setup_page',args:()=>({plan:'新增任务',seedFile:'tests/seed.spec.ts'})},
  {name:'browser_type',args:s=>({target:ref(s,'textbox','任务名称'),element:'任务名称',text:'RL 任务',intent:'填写'})},
  {name:'browser_click',args:s=>({target:ref(s,'button','新增'),element:'新增',intent:'新增'})},
  // First a script missing E2 (refused), then one with a wrong expected text (written; it fails when run).
  {name:'generator_write_test',args:()=>({fileName:'whatever.spec.ts',code:spec('新增成功').replace(/\n  await test.step\('断言 E2[^\n]*/,'')})},
  {name:'generator_write_test',args:()=>({fileName:'whatever.spec.ts',code:spec('保存成功')})},
  {text:'脚本已写好，运行时提示文字不一致。'}],
 'T1 heal':[{name:'read_test',args:()=>({fileName:'case-T1.spec.ts'})},
  // Changing the expected text is refused; re-pointing the locator is accepted (it still fails: the page says 新增成功).
  {name:'generator_write_test',args:()=>({fileName:'case-T1.spec.ts',code:spec('新增成功')})},
  {name:'generator_write_test',args:()=>({fileName:'case-T1.spec.ts',code:spec('保存成功','page.locator(\'#add\')')})},
  {text:'断言不能改；按预期这是系统和用例不一致。'}],
 'T2 gen':[{name:'generator_setup_page',args:()=>({plan:'空名称',seedFile:'tests/seed.spec.ts'})},
  {name:'browser_click',args:s=>({target:ref(s,'button','新增'),element:'新增',intent:'新增'})},
  // A relative time or counter in an assertion is refused, the clean script is accepted.
  {name:'generator_write_test',args:()=>({fileName:'x.spec.ts',code:empty.replace("toHaveText('请输入任务名称')","toHaveText('2/2')")})},
  {name:'generator_write_test',args:()=>({fileName:'x.spec.ts',code:empty})},
  {text:'脚本已写好，颜色需要人工确认。'}],
};
test('case scripts: generate with the Playwright generator, heal without touching assertions, confirm, replay with per-step screenshots',{timeout:240000},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'case-scripts-'));const saved=process.env.PLATFORM_TOKEN;delete process.env.PLATFORM_TOKEN;
 const site=http.createServer((_,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end(page);});
 const requests:any[]=[];
 const gateway=http.createServer(async(req,res)=>{let body='';for await(const c of req)body+=c;const b=JSON.parse(body);requests.push(b);
  const users=b.messages.filter((m:any)=>m.role==='user');const last=String(users.at(-1).content);
  const id=/用例 (T\d)/.exec(last)?.[1]||'';const key=id+(last.startsWith('测试 ')?' heal':' gen');
  const after=b.messages.slice(b.messages.lastIndexOf(users.at(-1))+1);const results=after.filter((m:any)=>m.role==='tool').map((m:any)=>String(m.content));
  const snap=[...results].reverse().find(t=>t.includes('[ref='))||'';const step=(scripts[key]||[{text:'?'}])[after.filter((m:any)=>m.role==='assistant').length]||{text:'完成'};
  const usage={prompt_tokens:10,completion_tokens:2,total_tokens:12};
  if('text' in step){await reply(res,b,{role:'assistant',content:step.text},'stop',usage);return;}
  await reply(res,b,{role:'assistant',content:null,tool_calls:[{id:'c'+requests.length,type:'function',function:{name:step.name,arguments:JSON.stringify(step.args(snap.replace(/\\"/g,'"').replace(/\\n/g,'\n')))}}]},'tool_calls',usage);
 });
 for(const s of [site,gateway])await new Promise<void>(r=>s.listen(0,'127.0.0.1',r));
 const siteURL='http://127.0.0.1:'+(site.address() as any).port+'/';
 const app=await createPlatform({dataDir:dir,port:0});
 const call=async(route:string,body?:unknown,method=body===undefined?'GET':'POST')=>{const r=await fetch(app.url+route,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,body:await r.json() as any};};
 const settle=()=>expect.poll(async()=>(await call('/api/state')).body.jobs.filter((j:any)=>['queued','running','stopping'].includes(j.status)).length,{timeout:150000}).toBe(0);
 try{
  await call('/api/model-settings',{planner:{baseURL:'http://127.0.0.1:'+(gateway.address() as any).port+'/v1',model:'fixture'},vision:{baseURL:'',model:''}},'PUT');
  const p=(await call('/api/projects',{name:'脚本验证',baseURL:siteURL,executor:'steps'})).body;assert.equal(p.scriptEngine,'playwright');
  const wb=new ExcelJS.Workbook();wb.addWorksheet('任务').addRows([['编号','模块','标题','步骤','预期'],['T1','任务','新增任务','填写名称；点击新增','提示新增成功\n列表出现新任务'],['T2','任务','空名称','不填名称点击新增','提示请输入任务名称\n提示是红色']]);
  assert.equal((await fetch(app.url+'/api/projects/'+p.id+'/cases',{method:'POST',body:Buffer.from(await wb.xlsx.writeBuffer())})).status,200);
  // Nothing scripted: confirming is refused, the regression page has nothing to run.
  assert.match((await call('/api/projects/'+p.id+'/cases/assets/review',{caseIds:['T1'],action:'confirm'})).body.error,/先「开始执行」生成/);

  // 1. 开始执行 on unscripted cases = one generation job (auto approval: the 新增 clicks need no card).
  const gen=await call('/api/projects/'+p.id+'/run',{modules:['任务'],approval:'auto',generate:true});assert.equal(gen.status,202,JSON.stringify(gen.body));assert.equal(gen.body.kind,'generate');
  await settle();
  let job=(await call('/api/state')).body.jobs.find((j:any)=>j.id===gen.body.id);
  assert.equal(job.status,'failed');assert.deepEqual({total:job.summary.total,passed:job.summary.passed,failed:job.summary.failed},{total:2,passed:1,failed:1});assert.match(job.error,/1 条脚本运行失败/);
  // The conversation shows the work: the refused write (E2 missing) and the refused heal (assertion changed).
  const sess=(await call('/api/projects/'+p.id+'/chat/'+job.sessionId)).body;const writes=sess.entries.filter((e:any)=>e.name==='generator_write_test');
  assert.equal(writes[0].status,'blocked');assert.match(writes[0].detail,/E2/);assert.equal(writes[1].status,'ok');assert.equal(writes[1].label,'写入测试 tests/generated/case-T1.spec.ts');
  assert.ok(writes.some((x:any)=>x.status==='blocked'&&/不能改断言/.test(x.detail)),'heal that changes an assertion is refused');
  const s2=(await call('/api/projects/'+p.id+'/chat/'+job.sessionId)).body.entries.filter((e:any)=>e.name==='generator_write_test'&&/会变的值「2\/2」/.test(e.detail||''));assert.equal(s2.length,1,'volatile assertion refused');
  let rows=(await call('/api/projects/'+p.id+'/cases/assets')).body.cases;const row=(id:string)=>rows.find((r:any)=>r.id===id);
  assert.equal(row('T1').script.status,'pending');assert.equal(row('T1').stepsSource,'script');assert.deepEqual(row('T1').steps.map((s:any)=>s.kind),['operation','operation','operation','assertion','assertion']);
  assert.equal(row('T1').latest.status,'failed');assert.equal(row('T2').latest.status,'passed');assert.equal(row('T1').readiness.eligible,false);
  // Detail: readable steps, the manual check marked, the code apart.
  const d2=(await call('/api/projects/'+p.id+'/cases/assets/T2')).body;assert.equal(d2.script.engine,'playwright');assert.equal(d2.script.steps.at(-1).manual,true);assert.match(d2.script.code,/test\.step\('断言 E1/);

  // 2. Confirm both (a failing script that asserts the case's expectation may be confirmed: R4); replay from the regression page.
  assert.equal((await call('/api/projects/'+p.id+'/cases/assets/review',{caseIds:['T1','T2'],action:'confirm'})).status,200);
  rows=(await call('/api/projects/'+p.id+'/cases/assets')).body.cases;assert.ok(rows.every((r:any)=>r.readiness.eligible));
  const run=await call('/api/regression/runs',{requestId:'scripts-run-0001',targets:[{projectId:p.id,scope:{kind:'all-confirmed'}}]});assert.equal(run.status,202,JSON.stringify(run.body));
  await settle();job=(await call('/api/state')).body.jobs.find((j:any)=>j.id===run.body.jobs[0].jobId);assert.equal(job.kind,'spec');assert.equal(job.status,'failed');
  const report=(await call('/api/jobs/'+job.id+'/detail')).body.report;assert.equal(report.engine,'playwright');
  const t1=report.results.find((r:any)=>r.test.id==='T1'),t2=report.results.find((r:any)=>r.test.id==='T2');
  assert.equal(t1.status,'failed');assert.match(t1.error,/保存成功|新增成功/);assert.equal(t2.status,'passed');
  const st=t1.attempts[0].steps;assert.deepEqual(st.map((s:any)=>s.status),['passed','passed','passed','failed','skipped']);assert.equal(st[3].expectationId,'E1');
  assert.ok(st.slice(0,4).every((s:any)=>s.screenshot),'a screenshot per step that ran');assert.equal((await fetch(app.url+'/reports/'+job.id+'/'+st[0].screenshot)).status,200);
  assert.equal(t2.attempts[0].steps.at(-1).status,'manual');
  assert.equal((await call('/api/state')).body.jobs.find((j:any)=>j.id===job.id).summary.failed,1);

  // 3. Editing the case makes its script stale: not runnable, not confirmable until generated again.
  assert.equal((await call('/api/projects/'+p.id+'/cases/assets/T2',{title:'空名称不能新增'},'PATCH')).status,200);
  rows=(await call('/api/projects/'+p.id+'/cases/assets')).body.cases;assert.equal(row('T2').script.stale,true);assert.equal(row('T2').readiness.eligible,false);assert.equal(row('T2').stepsSource,'case');
  const again=await call('/api/regression/runs',{requestId:'scripts-run-0002',targets:[{projectId:p.id,scope:{kind:'cases',caseIds:['T1']}}]});assert.equal(again.status,202);await settle();
  // The old step runner was never used: no case-script messages, no planner prompts.
  assert.ok(!requests.some(r=>!r.tools),'only the generator conversation called the model');
 }finally{await Promise.race([app.close(),new Promise(r=>setTimeout(r,8000))]);site.close();gateway.closeAllConnections();gateway.close();if(saved===undefined)delete process.env.PLATFORM_TOKEN;else process.env.PLATFORM_TOKEN=saved;}
});
