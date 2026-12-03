import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {chromium,expect} from '@playwright/test';
import ExcelJS from 'exceljs';
import {createPlatform} from '../src/platform.js';

const exploreAnswer=(p:any)=>{
 if(p.done.length)return {finished:true,say:'已测完'};
 const ref=/button "生成内容" \[ref=(\w+)\]/.exec(p.snapshot)?.[1];
 return {say:'检查按钮',scenario:'生成内容按钮可见',done:true,verify:[{action:'assertVisible',target:{by:'ref',value:ref},check:'显示生成内容按钮',effect:true}]};
};
// Initialize once with AI planning, review per case in the workbench, freeze a version, then regress without the planner.
test('workbench: first run keeps every script, single-case run and re-plan, versions replay without planning; AI exploration runs without cases',{timeout:120000},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'workbench-'));const old=process.env.PLATFORM_TOKEN;delete process.env.PLATFORM_TOKEN;
 const calls={plans:[] as string[],explore:0};let heading='OCR';
 const web=http.createServer((_,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<h1 id="title">'+heading+'</h1><button>生成内容</button>');});
 const gateway=http.createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;const content=JSON.parse(body).messages[1].content;const text=typeof content==='string'?content:content[0].text;let answer:any;
  if(text.startsWith('You are about to test one page')){answer={flows:[]};}
  else if(text.startsWith('You are a QA lead')){answer={summary:'',entities:[],flows:[]};}
  else if(text.startsWith('You are a senior QA engineer')){answer={verdict:'unclear',reason:'测试替身不复核'};}
  else if(text.startsWith('You are exploring a web system')){calls.explore++;answer=exploreAnswer(JSON.parse(text.slice(text.indexOf('\nCONTEXT:\n')+10)));}
  else if(text.startsWith('Propose at most')){answer={cases:[{id:'Z1',module:'OCR',title:'生成内容按钮可见',preconditions:'',instructions:'查看页面',expectations:[{id:'E1',text:'显示生成内容按钮'}],origin:'AI exploration',provenance:'button "生成内容"'}],gaps:['生成结果规则未知']};}
  else{const id=JSON.parse(text.slice(text.indexOf('\n')+1)).test.id;calls.plans.push(id);
   answer=id==='C3'?{caseId:id,blockedReason:'需要无权限账号',blockedScope:'case',steps:[{id:'s1',description:'说明',action:'assertURL',value:'/',expectationId:'E1'}]}
    :{caseId:id,steps:[id.startsWith('EX-')?{id:'s1',description:'按钮可见',action:'assertVisible',target:{by:'role',value:'button',name:'生成内容'},expectationId:'E1'}:{id:'s1',description:'检查标题',action:'assertText',target:{by:'css',value:'#title'},value:id==='C2'?'旧文案':'OCR',expectationId:'E1'}]};}
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(answer)}}]}));
 });
 for(const server of [web,gateway])await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const app=await createPlatform({dataDir:dir,port:0});const browser=await chromium.launch({headless:true,channel:'chromium'});
 const api=async(route:string,body?:unknown,method=body?'POST':'GET')=>{const r=await fetch(app.url+route,{method,headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});const b=await r.json() as any;if(!r.ok)throw Error(b.error);return b;};
 let seen=0;
 const settle=async()=>{await expect.poll(async()=>(await api('/api/state')).jobs.length,{timeout:10000}).toBeGreaterThan(seen);const jobs=(await api('/api/state')).jobs;seen=jobs.length;
  await expect.poll(async()=>(await api('/api/state')).jobs.filter((j:any)=>['queued','running','stopping'].includes(j.status)).length,{timeout:30000}).toBe(0);};
 try{
  await api('/api/model-settings',{planner:{baseURL:'http://127.0.0.1:'+(gateway.address() as any).port,model:'planner'},vision:{baseURL:'',model:''}},'PUT');
  const project=await api('/api/projects',{name:'工作台验证',baseURL:'http://127.0.0.1:'+(web.address() as any).port,scriptEngine:'steps',executor:'steps'});const id=project.id;
  const workbook=new ExcelJS.Workbook();workbook.addWorksheet('OCR').addRows([['编号','模块','标题','步骤','预期'],['C1','OCR','标题','看标题','OCR'],['C2','OCR','旧文案','看标题','旧文案'],['C3','OCR','无权限','换账号','无菜单'],['C4','OCR','未确认','看标题','OCR']]);
  workbook.addWorksheet('知识库').addRows([['编号','模块','标题','步骤','预期'],['K1','知识库','标题','看标题','OCR']]);
  await fetch(app.url+'/api/projects/'+id+'/cases',{method:'POST',body:Buffer.from(await workbook.xlsx.writeBuffer())});
  const page=await browser.newPage({viewport:{width:1440,height:1000}});const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));await page.goto(app.url);
  await page.goto(app.url+'/#/p/'+id+'/overview');await page.locator('#tabs a',{hasText:'测试用例'}).click();await expect(page.locator('#workbench')).toBeVisible();await expect(page.locator('.wb-row')).toHaveCount(5);
  // 1. Initialize: every case gets a reviewable script whatever its outcome; blocked ones record the result only.
  await page.locator('[data-head=run]').click();await page.locator('#run').click();await settle();await page.locator('#tabs a',{hasText:'测试用例'}).click();
  await expect(page.locator('#wb-summary')).toContainText('脚本待确认 4');
  const row=(caseId:string)=>page.locator('.wb-row',{has:page.locator('[data-select="'+caseId+'"]')});
  await expect(row('C2').locator('td.res .badge')).toHaveText('失败');await expect(row('C2').locator('.sb')).toHaveText('待确认');await expect(row('C3').locator('td.res .badge')).toHaveText('未得出结论');await expect(row('C3').locator('.sb')).toHaveText('无脚本');
  // C3 is planned twice: its case-scoped block is re-checked once on a settled page before it stands.
  assert.deepEqual(calls.plans.sort(),['C1','C2','C3','C3','C4','K1']);
  // 2. Review: open the failing script, exclude the blocked case, confirm the rest of OCR.
  await row('C2').getByRole('button',{name:'查看详情'}).click();await expect(page.locator('#case-reader')).toContainText('css #title');await page.locator('#case-reader').getByRole('button',{name:'最近执行',exact:true}).click();await expect(page.locator('#case-reader .reader-error').first()).toContainText('旧文案');await page.keyboard.press('Escape');
  await row('C3').getByRole('button',{name:'排除'}).click();await expect(row('C3').locator('.sb')).toHaveText('已排除');
  await row('C1').locator('[data-select]').check();await row('C2').locator('[data-select]').check();await page.locator('[data-bulk=confirm]').click();await expect(page.locator('#wb-summary')).toContainText('已确认 2');
  // 3. Freeze an OCR version: the run card shows where scripts come from.
  await page.locator('.wb-side>details>summary').click();const save=page.locator('[data-version-save="OCR"]');await save.locator('input[name=note]').fill('OCR 基线');await save.getByRole('button',{name:'保存为新版本'}).click();
  await expect(page.locator('[data-version-select="OCR"] option:checked')).toHaveText(/^v1 · 2 条 · OCR 基线/);await page.locator('#tabs a',{hasText:'概览'}).click();await page.locator('[data-head=run]').click();await expect(page.locator('#run-versions')).toContainText('OCR：v1');
  // 4. Regress: version scripts replay with no planning; the excluded case is skipped; the unconfirmed case outside the version is planned live.
  calls.plans.length=0;await page.locator('#run').click();await settle();
  assert.deepEqual(calls.plans,['C4']);await page.locator('#tabs a',{hasText:'测试用例'}).click();await expect(row('C1').locator('td.res .s')).toContainText('版本脚本');
  let wb=await api('/api/projects/'+id+'/scripts');const byId=(x:string)=>wb.cases.find((c:any)=>c.id===x);
  assert.equal(byId('C1').script.lastResult.source,'version');assert.equal(byId('C3').script.lastResult.status,'blocked');assert.equal(byId('K1').script.lastResult.source,'workspace');
  // 5. Single-case re-plan after the product changed its wording: only that case is planned again.
  calls.plans.length=0;heading='旧文案';await row('C2').getByRole('button',{name:'重新规划'}).click();await settle();
  assert.deepEqual(calls.plans,['C2']);wb=await api('/api/projects/'+id+'/scripts');assert.equal(byId('C2').script.status,'pending');assert.equal(byId('C2').script.lastResult.source,'planned');assert.equal(byId('C2').script.lastResult.status,'passed');
  // A single run of a confirmed case replays its version script.
  calls.plans.length=0;await row('C1').getByRole('button',{name:'执行'}).click();await settle();assert.deepEqual(calls.plans,[]);
  // 6. AI exploration: switch the run card, no cases needed; scenarios land in their own panel, not in the case table.
  await api('/api/projects/'+id+'/explore/run',{});await settle();
  const ej=(await api('/api/state')).jobs[0];const detail=await api('/api/jobs/'+ej.id+'/detail');assert.ok(calls.explore>=1,JSON.stringify({kind:ej.kind,status:ej.status,error:ej.error,log:detail.log.slice(-1500)}));
  await page.goto(app.url+'/#/p/'+id+'/explore');await expect(page.locator('#ex-list .sc')).toHaveCount(1);
  await expect(page.locator('#ex-list .sc .badge')).toHaveText('通过');await expect(page.locator('#ex-last')).toContainText('已测场景');
  // The scenario the exploration found waits in the case list for review.
  await expect.poll(async()=>(await api('/api/projects/'+id+'/scripts')).cases.filter((c:any)=>c.origin==='explore').length,{timeout:10000}).toBe(1);
  await page.locator('#tabs a',{hasText:'测试用例'}).click();await expect(page.locator('.wb-row')).toHaveCount(6);await expect(page.locator('.wb-row',{hasText:'探索补充'})).toHaveCount(1);
  const jobs=(await api('/api/state')).jobs;assert.equal(jobs[0].kind,'explore');await page.locator('#tabs a',{hasText:'执行记录'}).click();await expect(page.locator('#jobs .kind').first()).toContainText('AI 探索');
  const report=await fetch(app.url+jobs[0].reportURL);assert.match(await report.text(),/AI 自动探索报告/);
  await page.goto(app.url+'/#/p/'+id+'/explore');await page.locator('[data-ex-op=exclude]').click();await expect(page.locator('#ex-list .sc.excl')).toHaveCount(1);
  // Selecting "no version" goes back to the working scripts.
  await page.locator('#tabs a',{hasText:'测试用例'}).click();await page.locator('[data-version-select="OCR"]').selectOption('');await page.locator('#tabs a',{hasText:'概览'}).click();await page.locator('[data-head=run]').click();await expect(page.locator('#run-versions')).toContainText('2 个模块：已有脚本直接回放');await page.keyboard.press('Escape');
  await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);assert.deepEqual(errors,[]);
 }finally{await browser.close();await app.close();for(const server of [web,gateway]){server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}await fs.rm(dir,{recursive:true,force:true});if(old===undefined)delete process.env.PLATFORM_TOKEN;else process.env.PLATFORM_TOKEN=old;}
});
