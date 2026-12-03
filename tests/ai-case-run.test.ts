import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {expect} from '@playwright/test';
import ExcelJS from 'exceljs';
import {createPlatform} from '../src/platform.js';

// AI-led case testing: 开始执行 on unscripted cases runs them with the model leading, guided by the case. Each
// expectation gets passed / failed / outdated / unverifiable with evidence the platform checks on the page; evidence that
// does not hold becomes 待确认. The run has the usual live page, log and report.
const page=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>任务</title><body><nav><a href="#">报表</a></nav><h1>任务管理</h1>
<label>任务名称 <input id="n"></label><button id="add">新增</button><button id="out">退出登录</button><p id="msg" role="status"></p><ul id="list"></ul>
<label>搜索 <input id="q" maxlength="50" placeholder="搜索会话或内容"></label><div id="hist"><span>会话历史 5/7</span><button>加载更多</button></div>
<button id="up">上传图片</button><input id="f" type="file" accept=".png,.jpg" hidden><p id="fname"></p>
<script>document.getElementById('add').onclick=()=>{const v=document.getElementById('n').value.trim();const m=document.getElementById('msg');if(!v){m.textContent='请输入任务名称';return;}
const li=document.createElement('li');li.textContent=v;document.getElementById('list').append(li);m.textContent='新增成功';fetch('/api/tasks',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:v,password:'p@ss-secret'})});};
document.getElementById('q').addEventListener('keydown',e=>{if(e.key==='/')document.getElementById('msg').textContent='指令列表已打开';});
document.getElementById('out').onclick=()=>{document.body.textContent='已退出';};
document.getElementById('up').onclick=()=>document.getElementById('f').click();document.getElementById('f').onchange=e=>{document.getElementById('fname').textContent='已上传 '+e.target.files[0].name;};</script></body></html>`;
test('AI-led case testing: four verdicts with checked evidence, refused actions, run page and report',{timeout:120000},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'ai-case-'));const old=process.env.PLATFORM_TOKEN;delete process.env.PLATFORM_TOKEN;
 const site=http.createServer(async(req,res)=>{if(req.url==='/api/tasks'){for await(const _ of req);res.setHeader('Content-Type','application/json');res.end('{"ok":true}');return;}res.setHeader('Content-Type','text/html; charset=utf-8');res.end(page);});
 const calls:{kind:string;id:string}[]=[];
 const gateway=http.createServer(async(req,res)=>{let body='';for await(const c of req)body+=c;const text=String(JSON.parse(body).messages[1].content);
  const ctx=JSON.parse(text.slice(text.lastIndexOf('\n{')+1));const id=ctx.case.id;const tag=ctx.runTag;const kind=text.startsWith('根据测试过程')?'verdict':ctx.done?.length?'replan':'plan';calls.push({kind,id});
  const ref=(name:string)=>new RegExp('"'+name+'"[^\\n]*\\[ref=(\\w+)\\]').exec(ctx.page?.snapshot||'')?.[1];
  let a:any;
  if(kind==='replan'&&id!=='T5'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({steps:[],done:true})}}],usage:{total_tokens:10}}));return;}
  if(id==='T1')a=kind==='plan'?{understanding:'新增一条任务',steps:[{do:'fill',target:{by:'label',value:'任务名称'},value:tag+' 任务',why:'填写任务名称'},{do:'click',target:{by:'ref',value:ref('新增')},why:'点击新增'}]}
   :{verdicts:[{id:'E1',status:'passed',reason:'出现新增成功提示',evidence:{kind:'text',value:'新增成功'}},{id:'E2',status:'passed',reason:'列表出现新任务',evidence:{kind:'text',value:tag+' 任务'}},{id:'E3',status:'passed',reason:'接口带着任务名',evidence:{kind:'network',value:'/api/tasks',status:200,contains:tag+' 任务',returns:'"ok":true'}}]};
  else if(id==='T2')a=kind==='plan'?{steps:[{do:'fill',target:{by:'placeholder',value:'搜索会话或内容'},value:'字'.repeat(60),why:'输入 60 个字'}]}
   // The input stops at 50 characters but there is no hint: a defect, proven by the hint's absence.
   :{verdicts:[{id:'E1',status:'passed',reason:'只能输入 50 个字',evidence:{kind:'element',role:'textbox',name:'搜索'}},{id:'E2',status:'failed',reason:'没有提示最多支持 50 个字符',evidence:{kind:'absent-text',value:'最多支持50个字符'}}]};
  else if(id==='T3')a=kind==='plan'?{steps:[{do:'click',target:{by:'role',value:'button',name:'加载更多'},why:'点加载更多'}]}
   // The case says scroll, the system loads more: case outdated. A pass whose text is not on the page becomes 待确认.
   :{verdicts:[{id:'E1',status:'outdated',reason:'系统用「加载更多」代替滚动'},{id:'E2',status:'passed',reason:'显示全部',evidence:{kind:'text',value:'全部 7 条已加载'}}]};
  // T6: the upload button opens a file chooser; the platform answers it with a generated image.
  else if(id==='T6')a=kind==='plan'?{steps:[{do:'upload',target:{by:'role',value:'button',name:'上传图片'},value:'png',why:'上传一张图片'}],done:true}
   :{verdicts:[{id:'E1',status:'passed',reason:'只收 png/jpg，单选',evidence:{kind:'upload',accept:'.png',multiple:false}}]};
  // T7: text found only in the navigation, and a failure shown by missing text never seen before: both go to review.
  else if(id==='T7')a=kind==='plan'?{steps:[],done:true}
   :{verdicts:[{id:'E1',status:'passed',reason:'有报表',evidence:{kind:'text',value:'报表'}},{id:'E2',status:'failed',reason:'旧数据被清除了',evidence:{kind:'absent-text',value:'旧数据甲乙丙'}}]};
  // T8: a slash command menu opens on the key press, which only key-by-key typing sends.
  else if(id==='T8')a=kind==='plan'?{steps:[{do:'fill',target:{by:'placeholder',value:'搜索会话或内容'},value:'/',why:'输入斜杠'}],done:true}
   :{verdicts:[{id:'E1',status:'passed',reason:'弹出指令列表',evidence:{kind:'text',value:'指令列表已打开'}}]};
  else if(id==='T4')a=kind==='plan'?{blocked:'需要一个包含 100 条对话的会话，系统里没有'}:{};
  // T5: the plan clicks 退出登录 (refused), the re-plan drops it; the page never logs out.
  else if(id==='T5')a=kind==='plan'?{steps:[{do:'click',target:{by:'role',value:'button',name:'退出登录'},why:'退出'}]}:kind==='replan'?{steps:[]}
   :{verdicts:[{id:'E1',status:'passed',reason:'仍在任务管理页',evidence:{kind:'text',value:'任务管理'}}]};
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(a)}}],usage:{total_tokens:10}}));
 });
 for(const s of [site,gateway])await new Promise<void>(r=>s.listen(0,'127.0.0.1',r));
 const app=await createPlatform({dataDir:dir,port:0});
 const call=async(route:string,body?:unknown,method=body===undefined?'GET':'POST')=>{const r=await fetch(app.url+route,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,body:await r.json() as any};};
 try{
  await call('/api/model-settings',{planner:{baseURL:'http://127.0.0.1:'+(gateway.address() as any).port,model:'planner'},vision:{baseURL:'',model:''}},'PUT');
  const p=(await call('/api/projects',{name:'AI 测试',baseURL:'http://127.0.0.1:'+(site.address() as any).port+'/',scriptEngine:'steps'})).body;
  const wb=new ExcelJS.Workbook();wb.addWorksheet('任务').addRows([['编号','模块','标题','步骤','预期'],
   ['T1','任务','新增任务','填写名称并新增','提示新增成功\n列表出现新任务\n接口调用成功'],['T2','任务','搜索字数上限','输入超过 50 个字','可输入 50 个字\n提示最多支持50个字符'],
   ['T3','任务','列表可滚动','滚动列表','可滚动查看\n能看到全部记录'],['T4','任务','100 条对话','打开 100 条对话的会话','全部显示'],['T5','任务','退出','点退出','停留在任务页'],['T6','任务','上传图片','点上传图片选一张图','显示已上传的文件'],['T7','任务','报表与清除','看报表；删除后数据保留','页面显示报表\n删除后数据不清除'],['T8','任务','斜杠指令','输入框输入/','弹出指令列表']]);
  assert.equal((await fetch(app.url+'/api/projects/'+p.id+'/cases',{method:'POST',body:Buffer.from(await wb.xlsx.writeBuffer())})).status,200);
  const run=await call('/api/projects/'+p.id+'/run',{modules:['任务']});assert.equal(run.status,202,JSON.stringify(run.body));assert.equal(run.body.kind,'ai');
  // No conversation is created for it.
  await expect.poll(async()=>(await call('/api/state')).body.jobs.find((j:any)=>j.id===run.body.id).status,{timeout:90000}).toMatch(/passed|failed|stopped/);
  assert.equal((await call('/api/projects/'+p.id+'/chat')).body.sessions.length,0,'no chat history entry');
  const job=(await call('/api/state')).body.jobs.find((j:any)=>j.id===run.body.id);assert.equal(job.status,'failed');assert.ok(job.reportURL,'has a report');
  assert.deepEqual({t:job.summary.total,p:job.summary.passed,f:job.summary.failed,b:job.summary.blocked},{t:8,p:4,f:1,b:3});
  const r=(await call('/api/jobs/'+job.id+'/detail')).body.report;assert.equal(r.engine,'ai');
  // The pages the cases ran on: an exploration after the cases is limited to them.
  assert.ok(r.visited.length>=1&&r.visited.every((u:string)=>u.startsWith('http://127.0.0.1:'+(site.address() as any).port)),JSON.stringify(r.visited));const by=(id:string)=>r.results.find((x:any)=>x.test.id===id);
  assert.equal(by('T1').status,'passed');assert.deepEqual(by('T1').verdicts.map((v:any)=>v.status),['passed','passed','passed']);assert.match(by('T1').verdicts[2].checked,/请求里带着「RL\w+ 任务」 的返回里有「"ok":true」，返回 200/);
  // Cases that neither passed nor failed say what they are.
  assert.deepEqual({u:job.summary.unverifiable,r:job.summary.review,o:job.summary.outdated},{u:1,r:2,o:0});assert.equal(by('T3').outcome,'review');assert.equal(by('T4').outcome,'unverifiable');
  assert.deepEqual(by('T7').verdicts.map((v:any)=>v.status),['review','review']);assert.equal(by('T8').status,'passed',by('T8').error);assert.match(by('T7').verdicts[0].reason,/只出现在导航菜单里/);assert.match(by('T7').verdicts[1].reason,/没有当场核对过它原来在页面上/);
  assert.equal(by('T2').status,'failed');assert.equal(by('T2').verdicts[1].status,'failed');assert.match(by('T2').verdicts[1].checked,/确实没有/);
  assert.equal(by('T3').status,'blocked');assert.deepEqual(by('T3').verdicts.map((v:any)=>v.status),['outdated','review']);assert.match(by('T3').verdicts[1].reason,/找不到「全部 7 条已加载」/);
  assert.equal(by('T4').status,'blocked');assert.ok(by('T4').verdicts.every((v:any)=>v.status==='unverifiable'));assert.ok(!calls.some(c=>c.id==='T4'&&c.kind==='verdict'),'blocked cases are not judged');
  assert.equal(by('T5').status,'passed');assert.equal(by('T5').attempts[0].steps[0].status,'blocked');assert.match(by('T5').attempts[0].steps[0].error,/禁止操作/);
  // The upload went through the file chooser without showing it; the step tells the file and the input's limits.
  const up=by('T6').attempts[0].steps[0];assert.equal(by('T6').status,'passed');assert.equal(up.status,'passed',up.error);assert.match(up.inputValue,/test-RL\w+-1\.png/);assert.match(up.inputValue,/\.png,\.jpg/);assert.match(up.inputValue,/只能单选/);assert.match(by('T6').verdicts[0].checked,/上传时记录到：上传框允许的格式：\.png,\.jpg/);
  // Steps have screenshots; verification steps carry the verdict.
  const st=by('T1').attempts[0].steps;assert.ok(st[0].screenshot);assert.equal((await fetch(app.url+'/reports/'+job.id+'/'+st[0].screenshot)).status,200);
  assert.deepEqual(st.filter((s:any)=>s.action==='verify').map((s:any)=>s.status),['passed','passed','passed']);
  // The run page reads the live view and the log.
  const live=(await call('/api/jobs/'+job.id+'/live')).body;assert.equal(live.live.cases.length,8);assert.match(live.log,/case-finished/);assert.match(live.log,/"directory"/);
  assert.equal((await fetch(app.url+'/reports/'+job.id+'/index.html')).status,200);
  // Second run: cases that reached a verdict replay last time's path (stable locators, a new run tag) without planning.
  calls.length=0;const again=await call('/api/projects/'+p.id+'/run',{modules:['任务']});
  await expect.poll(async()=>(await call('/api/state')).body.jobs.find((j:any)=>j.id===again.body.id).status,{timeout:90000}).toMatch(/passed|failed|stopped/);
  const r2=(await call('/api/jobs/'+again.body.id+'/detail')).body.report;const by2=(id:string)=>r2.results.find((x:any)=>x.test.id===id);
  assert.equal(by2('T1').source,'replayed');assert.equal(by2('T1').status,'passed',by2('T1').error);assert.ok(!calls.some(c=>c.id==='T1'&&c.kind!=='verdict'),JSON.stringify(calls.filter(c=>c.id==='T1')));
  assert.match(by2('T1').verdicts[1].checked,new RegExp(r2.runTag));assert.ok(!by2('T1').attempts[0].steps.some((s:any)=>String(s.inputValue||'').includes(r.runTag)),'the old run tag is not reused');
  assert.equal(by2('T6').source,'replayed');assert.equal(by2('T6').status,'passed');assert.ok(!('path' in by2('T1')),'paths stay out of the report');
 }finally{await Promise.race([app.close(),new Promise(r=>setTimeout(r,8000))]);site.close();gateway.close();if(old===undefined)delete process.env.PLATFORM_TOKEN;else process.env.PLATFORM_TOKEN=old;}
});
