import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {chromium,expect} from '@playwright/test';
import {createPlatform} from '../src/platform.js';
test('platform UI upload, execution queue, evidence, access control and restart',{timeout:120000},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'regression-platform-'));const evidence=path.resolve('work/platform-verification');await fs.mkdir(evidence,{recursive:true});
 const plans=JSON.parse(await fs.readFile('examples/demo-plans.json','utf8'));
 for(const plan of Object.values(plans) as any[])for(const step of plan.steps)if(step.action==='goto'&&step.value==='/')step.value='/demo-target';
 const gateway=http.createServer(async(req,res)=>{
  let b='';for await(const c of req)b+=c;const raw=JSON.parse(b).messages[1].content;
  if(raw.startsWith('You are a QA lead')||raw.startsWith('You are a senior QA engineer')){res.setHeader('content-type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(raw.startsWith('You are a QA lead')?{summary:'',entities:[],flows:[]}:{verdict:'unclear',reason:'测试替身不复核'})}}]}));return;}
  if(raw.startsWith('You are about to test one page')){res.setHeader('content-type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({flows:[]})}}]}));return;}
  const exploring=raw.startsWith('You are exploring a web system');
  const context='\nCONTEXT:\n';
  const input=JSON.parse(exploring?raw.slice(raw.indexOf(context)+context.length):raw.slice(raw.indexOf('\n')+1));
  const result=exploring
   ?(input.current?{done:true,verify:[{action:'assertVisible',target:{by:'role',value:'heading',name:'任务管理'},check:'显示任务管理标题',effect:true}]}
    :{scenario:'验证任务管理首页',kind:'read',say:'打开任务管理首页',action:{action:'goto',value:'/demo-target'}})
   :plans[input.test.id];
  res.setHeader('content-type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(result)}}]}));
 });
 await new Promise<void>(resolve=>gateway.listen(0,'127.0.0.1',resolve));const saved={PLATFORM_TOKEN:process.env.PLATFORM_TOKEN,MODEL_BASE_URL:process.env.MODEL_BASE_URL,MODEL_NAME:process.env.MODEL_NAME};
 process.env.PLATFORM_TOKEN='platform-test-token';process.env.MODEL_BASE_URL='http://127.0.0.1:'+(gateway.address() as any).port+'/v1';process.env.MODEL_NAME='mock-testing-only';
 let app=await createPlatform({dataDir:dir,port:0});const browser=await chromium.launch({headless:true,channel:'chromium'});const page=await browser.newPage({viewport:{width:1440,height:1100}});const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 const auth={Authorization:'Bearer platform-test-token'};
 // This test covers the step runner: its project is switched to it.
 const useSteps=async(id:string)=>{const p=(await (await fetch(app.url+'/api/state',{headers:auth})).json() as any).projects.find((x:any)=>x.id===id);
  const r=await fetch(app.url+'/api/projects/'+id,{method:'PUT',headers:{...auth,'Content-Type':'application/json'},body:JSON.stringify({name:p.name,baseURL:p.baseURL,mode:p.mode,scriptEngine:'steps',executor:'steps'})});assert.equal(r.status,200,await r.text());};
 const state=async()=>{const r=await fetch(app.url+'/api/state',{headers:auth});return r.json() as Promise<any>;};
 try{
 assert.equal((await fetch(app.url+'/api/state')).status,401);
 assert.equal((await fetch(app.url+'/api/projects',{method:'POST',headers:{...auth,Origin:'http://foreign.invalid','Content-Type':'application/json'},body:'{}'})).status,403);
 await page.goto(app.url+'/#/new');await expect(page.locator('#auth')).toBeVisible();await page.locator('#token').fill('platform-test-token');await page.getByRole('button',{name:'进入工作台'}).click();await expect(page.locator('#auth')).not.toBeVisible();
 await page.locator('[name=name]').fill('订单系统 · 平台验收');await page.locator('[name=baseURL]').fill(app.url+'/demo-target');await page.locator('#save-project').click();await expect(page.locator('#project-dialog')).toBeHidden();
 await useSteps((await state()).projects[0].id);
 await page.locator('#tabs a',{hasText:'测试用例'}).click();const chooser=page.waitForEvent('filechooser');await page.locator('#select-file').click();await (await chooser).setFiles('examples/cases.xlsx');await expect(page.locator('#case-count')).toContainText('3 条用例');
 await expect(page.locator('#wb-table')).toContainText('新增任务');await page.locator('#tabs a',{hasText:'概览'}).click();await page.locator('[data-head=run]').click();await page.locator('#modules [name=module][value=插件]').uncheck();await page.waitForTimeout(2800);assert.equal(await page.locator('#modules [name=module][value=插件]').isChecked(),false);
 await page.locator('#run').click();await expect.poll(async()=>((await state()).jobs[0]?.status),{timeout:30000}).toBe('passed');
 let st=await state();const first=st.jobs[0];const report=await fetch(app.url+first.reportURL,{headers:auth});assert.equal(report.status,200);assert.match(await report.text(),/WEB-01/);
 const detail=await (await fetch(app.url+'/api/jobs/'+first.id+'/detail',{headers:auth})).json() as any;assert.equal(detail.report.results.length,2);assert.equal(detail.report.demo,false);
 const screenshot=detail.report.results[0].attempts[0].steps[0].screenshot;assert.equal((await fetch(app.url+'/reports/'+first.id+'/'+screenshot,{headers:auth})).status,200);
 const archive=await fetch(app.url+'/api/jobs/'+first.id+'/archive',{headers:auth});assert.equal(archive.status,200);assert.equal(archive.headers.get('content-type'),'application/zip');assert.ok((await archive.arrayBuffer()).byteLength>1000);
 await page.goto(app.url+'/#/p/'+first.projectId+'/report/'+first.id);await expect(page.locator('.rp-head h1')).toContainText('报告');await expect(page.locator('.rp-table')).toContainText('WEB-01');await expect(page.locator('.rp-sum')).toContainText('通过');
 const reportPage=await browser.newPage();await reportPage.goto(app.url+first.reportURL);await expect.poll(()=>reportPage.locator('img').evaluateAll(imgs=>imgs.every(img=>(img as HTMLImageElement).naturalWidth>0))).toBe(true);await reportPage.close();
 await page.goto(app.url+'/#/p/'+first.projectId+'/overview');
 await page.getByRole('button',{name:'项目设置',exact:true}).click();
 await page.locator('#project-form [name=name]').fill('订单系统 · 已更新');
 await page.locator('#save-project').click();
 await expect(page.locator('#project-dialog')).toBeHidden();
 await expect.poll(async()=>(await state()).projects[0].name).toBe('订单系统 · 已更新');
 assert.equal((await state()).projects[0].caseCount,3);
 await page.locator('#tabs a',{hasText:'执行记录'}).click();await page.locator('#jobs').getByRole('button',{name:'详情',exact:true}).first().click();await expect(page.locator('#rl .rl-head h1')).toContainText('通过');await expect(page.locator('#rl .rl-ci').first()).toBeVisible();await expect(page.locator('#rl-log')).toContainText('PASS');
 await page.evaluate(()=>scrollTo(0,0));await page.screenshot({path:path.join(evidence,'desktop.png'),fullPage:true});
 await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await page.evaluate(()=>scrollTo(0,0));await page.screenshot({path:path.join(evidence,'mobile.png')});await page.setViewportSize({width:1440,height:1100});
 const p=st.projects[0];
 // Rapid concurrent submissions must never run multiple browser workers simultaneously.
 const jobs=await Promise.all([1,2].map(()=>fetch(app.url+'/api/projects/'+p.id+'/run',{method:'POST',headers:{...auth,'Content-Type':'application/json'},body:JSON.stringify({modules:['校验']})}).then(r=>r.json() as Promise<any>)));
 await expect.poll(async()=>{const s=await state();assert.ok(s.jobs.filter((j:any)=>j.status==='running').length<=1);return jobs.every(j=>s.jobs.find((x:any)=>x.id===j.id)?.status==='passed');},{timeout:30000}).toBe(true);
 st=await state();const ordered=st.jobs.filter((j:any)=>jobs.some(a=>a.id===j.id)).sort((a:any,b:any)=>a.startedAt.localeCompare(b.startedAt));assert.ok(ordered[1].startedAt>=ordered[0].finishedAt);
 // Save a per-second schedule, see a real scheduled run, then disable it.
 const input={name:p.name,baseURL:p.baseURL,scriptEngine:'steps',executor:'steps',extensionPath:'',sourceDir:'',explore:false,cron:'* * * * * *',timezone:'Asia/Shanghai',scheduleEnabled:true};
 assert.equal((await fetch(app.url+'/api/projects/'+p.id,{method:'PUT',headers:{...auth,'Content-Type':'application/json'},body:JSON.stringify(input)})).status,200);
 await expect.poll(async()=>(await state()).jobs.some((j:any)=>j.trigger==='schedule'),{timeout:6000}).toBe(true);
 await fetch(app.url+'/api/projects/'+p.id,{method:'PUT',headers:{...auth,'Content-Type':'application/json'},body:JSON.stringify({...input,scheduleEnabled:false})});
 await expect.poll(async()=>(await state()).jobs.every((j:any)=>!['queued','running'].includes(j.status)),{timeout:30000}).toBe(true);
 await fetch(app.url+'/api/projects/'+p.id,{method:'PUT',headers:{...auth,'Content-Type':'application/json'},body:JSON.stringify({...input,cron:'0 2 * * *',scheduleEnabled:true})});
 // The dialog's choice is stored on the run, even for a project with a legacy exploration default.
 const config={...input,runMode:'explore',exploreAfterCases:true,exploreSettings:{maxScenariosPerPage:0,maxPages:1}};
 assert.equal((await fetch(app.url+'/api/projects/'+p.id,{method:'PUT',headers:{...auth,'Content-Type':'application/json'},body:JSON.stringify(config)})).status,200);
 const submit=async(exploreAfterCases:boolean)=>{
  const response=await fetch(app.url+'/api/projects/'+p.id+'/run',{method:'POST',headers:{...auth,'Content-Type':'application/json'},body:JSON.stringify({modules:['校验'],exploreAfterCases})});
  assert.equal(response.status,202);
  const job=await response.json() as any;
  assert.equal(job.kind,'run');
  assert.equal(job.exploreAfterCases,exploreAfterCases);
  return job.id as string;
 };
 const ordinary=await submit(false);
 await expect.poll(async()=>(await state()).jobs.find((j:any)=>j.id===ordinary).status,{timeout:25000}).toBe('passed');
 const withExplore=await submit(true);
 await expect.poll(async()=>(await state()).jobs.find((j:any)=>j.parentJobId===withExplore)?.status,{timeout:30000}).toBe('passed');
 const combined=await state();
 assert.equal(combined.jobs.filter((j:any)=>j.parentJobId===ordinary).length,0);
 const followup=combined.jobs.find((j:any)=>j.parentJobId===withExplore);
 assert.equal(followup.trigger,'after-cases');
 assert.ok(followup.startedAt>=combined.jobs.find((j:any)=>j.id===withExplore).finishedAt);
 const records=await (await fetch(app.url+'/api/records',{headers:auth})).json() as any;
 // The follow-up exploration is part of the run's record, not a record of its own.
 assert.ok(!records.records.some((j:any)=>j.id===followup.id));assert.equal(records.records.find((j:any)=>j.id===withExplore)?.explore?.id,followup.id);
 const emptyResponse=await fetch(app.url+'/api/projects',{method:'POST',headers:{...auth,'Content-Type':'application/json'},body:JSON.stringify({name:'零用例探索',baseURL:app.url+'/demo-target',exploreSettings:{writes:false,maxPages:1,maxScenariosPerPage:1}})});
 assert.equal(emptyResponse.status,201);
 const empty=await emptyResponse.json() as any;
 await page.locator('#projects a').filter({hasText:'零用例探索'}).click();
 await expect(page.locator('#heading')).toHaveText('零用例探索');
 await page.locator('[data-head=run]').click();
 const exploreOnly=page.getByRole('dialog',{name:'仅 AI 探索'});
 await exploreOnly.getByRole('button',{name:'开始探索',exact:true}).click();
 await expect(page).toHaveURL(/\/explore$/);
 await expect.poll(async()=>(await state()).jobs.find((j:any)=>j.projectId===empty.id)?.status,{timeout:30000}).toBe('passed');
 const exploreRecords=await (await fetch(app.url+'/api/records?type=explore&project='+empty.id,{headers:auth})).json() as any;
 assert.equal(exploreRecords.records.length,1);
 assert.equal(exploreRecords.records[0].hasReport,true);
 const candidates=await (await fetch(app.url+'/api/cases?project='+empty.id+'&source=ai',{headers:auth})).json() as any;
 assert.deepEqual(candidates.cases.map((c:any)=>[c.title,c.origin,c.status]),[['验证任务管理首页','explore','pending']]);
 await page.close();await app.close();
 const stored=JSON.parse(await fs.readFile(path.join(dir,'state.json'),'utf8'));stored.jobs.push({...stored.jobs[0],id:'interrupted-fixture',status:'running',reportDir:undefined});await fs.writeFile(path.join(dir,'state.json'),JSON.stringify(stored));
 app=await createPlatform({dataDir:dir,port:0});const restored=await state();assert.equal(restored.projects[0].scheduleActive,true);assert.ok(restored.projects[0].nextRun);assert.equal(restored.jobs.find((j:any)=>j.id==='interrupted-fixture').status,'interrupted');assert.equal(restored.projects[0].caseCount,3);assert.ok(restored.jobs.some((j:any)=>j.id===first.id&&j.status==='passed'));
 assert.equal((await fetch(app.url+first.reportURL,{headers:auth})).status,200);
 assert.deepEqual(errors,[]);
 }catch(e){await fs.writeFile(path.join(evidence,'failure-state.json'),JSON.stringify(await state(),null,2));await page.screenshot({path:path.join(evidence,'failure.png'),fullPage:true});throw e;}finally{await browser.close();await app.close();gateway.close();for(const[k,v]of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}await fs.rm(dir,{recursive:true,force:true});}
});
