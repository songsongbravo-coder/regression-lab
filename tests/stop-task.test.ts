import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import ExcelJS from 'exceljs';
import {chromium,expect} from '@playwright/test';
import {createPlatform} from '../src/platform.js';
import {run} from '../src/runner.js';
import {configSchema} from '../src/schema.js';
import {preserveStoppedReport} from '../src/stopped-report.js';

test('stop UI aborts an active model request, retains partial evidence and releases the queue',{timeout:40000},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'stop-platform-'));const saved=process.env.PLATFORM_TOKEN;process.env.PLATFORM_TOKEN='stop-test-token';const calls:string[]=[];let aborted=0;
 const gateway=http.createServer(async(req,res)=>{let body='';for await(const c of req)body+=c;const text=JSON.parse(body).messages[1].content;const data=JSON.parse(text.slice(text.indexOf('\n')+1));const id=data.test.id;calls.push(id);if(id==='C2'){res.on('close',()=>{if(!res.writableEnded)aborted++;});return;}
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({caseId:id,steps:[{id:'check',description:'检查页面',action:'assertText',target:{by:'css',value:'body'},value:'任务管理',expectationId:'E1'}]})}}]}));
 });await new Promise<void>(resolve=>gateway.listen(0,'127.0.0.1',resolve));let app=await createPlatform({dataDir:dir,port:0});const browser=await chromium.launch({headless:true,channel:'chromium'});
 const headers={Authorization:'Bearer stop-test-token','Content-Type':'application/json'};
 const get=async(route:string)=>await (await fetch(app.url+route,{headers})).json() as any;
 const post=async(route:string,body:any={},method='POST')=>fetch(app.url+route,{method,headers,body:JSON.stringify(body)});
 try{
  const role={baseURL:'http://127.0.0.1:'+(gateway.address() as any).port,model:'fixture'};assert.equal((await post('/api/model-settings',{planner:role,vision:{baseURL:'',model:''}},'PUT')).status,200);
  const p=await (await post('/api/projects',{name:'停止任务验证',baseURL:app.url+'/demo-target',scriptEngine:'steps',executor:'steps'})).json() as any;
  const wb=new ExcelJS.Workbook();wb.addWorksheet('用例').addRows([['编号','模块','标题','步骤','预期'],['C1','执行','先通过','检查页面','任务管理'],['C2','执行','模型等待','检查页面','任务管理'],['C4','执行','剩余用例','检查页面','任务管理'],['C3','队列','排队任务','检查页面','任务管理']]);
  assert.equal((await fetch(app.url+'/api/projects/'+p.id+'/cases',{method:'POST',headers:{Authorization:headers.Authorization},body:Buffer.from(await wb.xlsx.writeBuffer())})).status,200);
  const first=await (await post('/api/projects/'+p.id+'/run',{modules:['执行']})).json() as any;
  await expect.poll(()=>calls.includes('C2'),{timeout:15000}).toBe(true);
  const queued=await (await post('/api/projects/'+p.id+'/run',{modules:['队列']})).json() as any;const cancel=await (await post('/api/projects/'+p.id+'/run',{modules:['队列']})).json() as any;
  assert.equal((await fetch(app.url+'/api/jobs/'+first.id+'/stop',{method:'POST'})).status,401);assert.equal((await fetch(app.url+'/api/jobs/'+first.id+'/stop',{method:'POST',headers:{...headers,Origin:'http://foreign.invalid'}})).status,403);
  const page=await browser.newPage();const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));await page.goto(app.url);await page.locator('#token').fill('stop-test-token');await page.getByRole('button',{name:'进入工作台'}).click();await expect(page.locator('#auth')).toBeHidden();await expect(page.locator('[data-project="'+p.id+'"]')).toBeVisible();await page.goto(app.url+'/#/p/'+p.id+'/overview');
  await page.locator('#tabs a',{hasText:'执行记录'}).click();await page.locator('#jobs [data-cancel="'+cancel.id+'"]').click();await expect.poll(async()=>(await get('/api/state')).jobs.find((j:any)=>j.id===cancel.id).status).toBe('cancelled');
  // While running, 报告 stays in its place, greyed out, so 停止 is never where 报告 was; stopping asks first.
  const row=page.locator('#jobs tr',{has:page.locator('[data-job="'+first.id+'"]')});await expect(row.getByRole('button',{name:'报告'})).toBeDisabled();
  const ops=await row.locator('.ops > *').allInnerTexts();assert.deepEqual(ops.map(x=>x.trim()),['详情','报告','停止']);
  page.once('dialog',d=>d.dismiss());await row.locator('[data-stop]').click();await page.waitForTimeout(300);assert.equal((await get('/api/state')).jobs.find((j:any)=>j.id===first.id).status,'running','dismissed: still running');
  await page.locator('#jobs [data-job="'+first.id+'"]').click();const stop=page.locator('#rl [data-stop="'+first.id+'"]');await expect(stop).toBeVisible();await expect(page.locator('#rl .rl-ci.cur')).toBeVisible();const began=Date.now();page.once('dialog',d=>{assert.match(d.message(),/剩下的用例不再执行/);void d.accept();});await stop.click();
  await expect.poll(async()=>(await get('/api/state')).jobs.find((j:any)=>j.id===first.id).status,{timeout:12000}).toBe('stopped');assert.ok(Date.now()-began<12000);
  await expect.poll(async()=>(await get('/api/state')).jobs.find((j:any)=>j.id===queued.id).status,{timeout:15000}).toBe('passed');
  const detail=await get('/api/jobs/'+first.id+'/detail');assert.equal(detail.report.stopped,true);assert.deepEqual(detail.report.results.map((r:any)=>r.status),['passed','interrupted']);assert.deepEqual(detail.report.unexecuted.map((c:any)=>c.id),['C4']);assert.ok(detail.report.results[0].attempts[0].steps[0].screenshot);assert.ok(detail.report.results[0].attempts[0].trace);assert.ok(aborted>=1);assert.ok(!calls.includes('C4'));
  assert.equal((await fetch(app.url+detail.job.reportURL,{headers})).status,200);assert.equal((await post('/api/jobs/'+first.id+'/stop')).status,200);assert.equal((await post('/api/jobs/'+queued.id+'/stop')).status,409);
  // Early stop before worker initialization must not be lost.
  const early=await (await post('/api/projects/'+p.id+'/run',{modules:['执行']})).json() as any;assert.ok([200,202].includes((await post('/api/jobs/'+early.id+'/stop')).status));await expect.poll(async()=>(await get('/api/state')).jobs.find((j:any)=>j.id===early.id).status,{timeout:12000}).toBe('stopped');assert.ok((await get('/api/jobs/'+early.id+'/detail')).report);
  if(process.platform!=='win32'){
   // A suspended worker cannot handle IPC; verify the bounded force-stop path too.
   const previous=calls.filter(id=>id==='C2').length;const forced=await (await post('/api/projects/'+p.id+'/run',{modules:['执行']})).json() as any;
   await expect.poll(()=>calls.filter(id=>id==='C2').length,{timeout:12000}).toBe(previous+1);
   const commandFile=path.join(dir,'jobs',forced.id+'.json');const line=execFileSync('ps',['-axo','pid=,command='],{encoding:'utf8',maxBuffer:16*1024*1024}).split('\n').find(line=>line.includes('src/cli.ts')&&line.includes(commandFile));assert.ok(line);const pid=Number(line.trim().split(/\s+/)[0]);assert.notEqual(pid,process.pid);process.kill(pid,'SIGSTOP');
   assert.equal((await post('/api/jobs/'+forced.id+'/stop')).status,202);await expect.poll(async()=>(await get('/api/state')).jobs.find((j:any)=>j.id===forced.id).status,{timeout:13000}).toBe('stopped');const recovered=await get('/api/jobs/'+forced.id+'/detail');assert.equal(recovered.report.stopped,true);assert.equal(recovered.report.results[0].status,'passed');assert.deepEqual(recovered.report.unexecuted.map((c:any)=>c.id),['C4']);
  }
  assert.deepEqual(errors,[]);await app.close();app=await createPlatform({dataDir:dir,port:0});assert.equal((await get('/api/state')).jobs.find((j:any)=>j.id===first.id).status,'stopped');
 }finally{await browser.close();await app.close();gateway.closeAllConnections();await new Promise<void>(resolve=>gateway.close(()=>resolve()));await fs.rm(dir,{recursive:true,force:true});if(saved===undefined)delete process.env.PLATFORM_TOKEN;else process.env.PLATFORM_TOKEN=saved;}
});

test('stopping a browser step saves its screenshot and trace without starting the next case',{timeout:15000},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'stop-runner-'));const target=http.createServer((_,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<label>名称<input></label><button disabled>保存</button>');});await new Promise<void>(resolve=>target.listen(0,'127.0.0.1',resolve));
 try{const cases=[1,2].map(n=>({id:'C'+n,module:'模块',title:'用例',instructions:'填写并保存',expectations:[{id:'E1',text:'保存成功'}],origin:'Sheet:'+n}));const casesFile=path.join(dir,'cases.json');await fs.writeFile(casesFile,JSON.stringify(cases));const plans=path.join(dir,'plans.json');await fs.writeFile(plans,JSON.stringify(Object.fromEntries(cases.map(c=>[c.id,{caseId:c.id,steps:[{id:'fill',description:'填写名称',action:'fill',target:{by:'label',value:'名称'},value:'测试'},{id:'save',description:'等待保存按钮',action:'click',target:{by:'role',value:'button',name:'保存'}},{id:'check',description:'检查结果',action:'assertText',target:{by:'css',value:'body'},value:'保存成功',expectationId:'E1'}]}]))));
  const controller=new AbortController(),outputDir=path.join(dir,'runs');const pending=run(configSchema.parse({baseURL:'http://127.0.0.1:'+(target.address() as any).port,casesFile,demoPlansFile:plans,outputDir}),{signal:controller.signal});
  await expect.poll(async()=>{try{const batch=(await fs.readdir(outputDir))[0];return JSON.parse(await fs.readFile(path.join(outputDir,batch,'progress.json'),'utf8')).step;}catch{return '';}}).toBe('等待保存按钮');controller.abort(Error('用户停止'));const result=await pending;
  assert.equal(result.report.stopped,true);assert.equal(result.report.results.length,1);assert.equal(result.report.unexecuted.length,1);const attempt=result.report.results[0].attempts[0];assert.equal(attempt.steps[1].status,'interrupted');assert.ok(attempt.steps[1].screenshot);assert.ok(attempt.trace);assert.match(await fs.readFile(path.join(result.directory,'junit.xml'),'utf8'),/<skipped/);
 }finally{target.closeAllConnections();await new Promise<void>(resolve=>target.close(()=>resolve()));await fs.rm(dir,{recursive:true,force:true});}
});

test('forced termination recovery preserves completed results and lists unexecuted cases',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'stop-recovery-'));
 try{const cases=[1,2,3].map(n=>({id:'C'+n,module:'模块',title:'测试',preconditions:'',instructions:'检查',expectations:[{id:'E1',text:'结果'}],origin:'Sheet:'+n}));const file=path.join(dir,'cases.json');await fs.writeFile(file,JSON.stringify(cases));const batch=path.join(dir,'runs','batch');await fs.mkdir(path.join(batch,'001'),{recursive:true});await fs.mkdir(path.join(batch,'002'));await fs.writeFile(path.join(batch,'cases-snapshot.json'),JSON.stringify(cases));await fs.writeFile(path.join(batch,'001/result.json'),JSON.stringify({test:cases[0],status:'passed',attempts:[{index:0,status:'passed',steps:[]}]}));
  await preserveStoppedReport(configSchema.parse({baseURL:'http://localhost',casesFile:file,outputDir:path.join(dir,'runs')}),batch,undefined,'用户已停止执行');const report=JSON.parse(await fs.readFile(path.join(batch,'report.json'),'utf8'));assert.deepEqual(report.results.map((r:any)=>r.status),['passed','interrupted']);assert.deepEqual(report.unexecuted.map((c:any)=>c.id),['C3']);await fs.access(path.join(batch,'index.html'));
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
