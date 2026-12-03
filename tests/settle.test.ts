import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {chromium} from '@playwright/test';
import {waitForSettled} from '../src/page-state.js';
import {visualAssert} from '../src/browser.js';
import {run} from '../src/runner.js';
import {configSchema} from '../src/schema.js';

// The misjudgments of poc run #15 (会话历史): a dialog judged while closing, a list judged while loading ("0/0"),
// a block decided before the list arrived. Assertions and planning now wait for a settled page.
test('waitForSettled waits for closing dialogs, loading lists and pending requests, not for endless spinners',{timeout:60000},async()=>{
 const server=http.createServer((req,res)=>{if(req.url==='/api/list'){setTimeout(()=>{res.setHeader('Content-Type','application/json');res.end('[1,2,3]');},1200);return;}res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<!doctype html><body></body>');});
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const url='http://127.0.0.1:'+(server.address() as any).port+'/';
 const browser=await chromium.launch({headless:true,channel:'chromium'});const page=await browser.newPage();
 try{
  await page.goto(url);
  // 1. A dialog fading out over 900 ms: not settled until the animation ends.
  await page.setContent('<div id="d" style="width:200px;height:100px;background:#ccc">标题重命名</div>');
  await page.evaluate(()=>{document.getElementById('d')!.animate([{opacity:1},{opacity:0}],{duration:900,fill:'forwards'}).onfinish=()=>document.getElementById('d')!.remove();});
  let r=await waitForSettled(page,5000);assert.ok(r.settled,JSON.stringify(r));assert.ok(r.waitedMs>=700,'waited for the fade: '+r.waitedMs);assert.equal(await page.locator('#d').count(),0);
  // 2. A list loading: spinner visible and a request in flight, then "0/0" becomes "3/3".
  await page.goto(url);
  await page.evaluate(()=>{document.body.innerHTML='<p id="n">会话历史 0/0</p><div class="ant-spin-spinning" style="width:20px;height:20px">…</div>';
   fetch('/api/list').then(x=>x.json()).then(v=>{document.getElementById('n')!.textContent='会话历史 '+v.length+'/'+v.length;document.querySelector('.ant-spin-spinning')!.remove();});});
  r=await waitForSettled(page,5000);assert.ok(r.settled);assert.ok(r.waitedMs>=1000,'waited for the list: '+r.waitedMs);assert.equal(await page.locator('#n').innerText(),'会话历史 3/3');
  // 3. An endless spinner animation (not a loading class) does not hold anything up.
  await page.setContent('<style>@keyframes s{to{transform:rotate(360deg)}}</style><i style="display:block;width:10px;height:10px;animation:s 1s linear infinite"></i><p>好了</p>');
  r=await waitForSettled(page,5000);assert.ok(r.settled);assert.ok(r.waitedMs<1000,'endless animation ignored: '+r.waitedMs);
  // 4. Something that never settles: the wait gives up at its limit and says why, without throwing.
  await page.setContent('<div class="ant-skeleton" style="width:50px;height:50px"></div>');
  r=await waitForSettled(page,600);assert.equal(r.settled,false);assert.equal(r.reason,'加载中');assert.ok(r.waitedMs>=600&&r.waitedMs<1500);
  // 5. A visual assertion that fails while the page changes is checked again and passes once it holds.
  await page.setContent('<p>x</p>');let calls=0;
  const flaky={aiAssert:async()=>{calls++;if(calls<3)throw Error('Assertion failed: 弹窗仍显示');}};
  assert.equal(await visualAssert(page,flaky,'弹窗已关闭',10000),3);
  // One that never holds fails after its limit with the last reason and the number of checks.
  const never={aiAssert:async()=>{throw Error('Assertion failed: 列表里仍有这条记录');}};const started=Date.now();
  await assert.rejects(visualAssert(page,never,'记录已删除',2000),(e:Error)=>/仍有这条记录/.test(e.message)&&/共检查 \d+ 次/.test(e.message));
  assert.ok(Date.now()-started<6000);
  // A passing one costs one check.
  calls=0;assert.equal(await visualAssert(page,{aiAssert:async()=>{calls++;}},'ok',2000),1);assert.equal(calls,1);
 }finally{await browser.close();server.close();}
});

test('a case blocked on a still-loading page is planned again once the page has settled',{timeout:60000},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'settle-plan-'));const seen:string[]=[];
 // The history list arrives 1.5 s after the page: 0/0 with a spinner first.
 const web=http.createServer((req,res)=>{if(req.url==='/api/history'){setTimeout(()=>{res.setHeader('Content-Type','application/json');res.end('["RL-1 会话","RL-2 会话"]');},1500);return;}
  res.setHeader('Content-Type','text/html; charset=utf-8');
  res.end('<!doctype html><html lang="zh-CN"><body><nav><a href="/">聊天</a></nav><h2 id="n">会话历史 0/0</h2><div class="ant-spin-spinning" style="width:20px;height:20px">加载中</div><ul id="l"></ul><script>fetch("/api/history").then(r=>r.json()).then(v=>{document.getElementById("n").textContent="会话历史 "+v.length+"/"+v.length;document.querySelector(".ant-spin-spinning").remove();document.getElementById("l").innerHTML=v.map(x=>"<li>"+x+"</li>").join("");});</script></body></html>');});
 // The planner blocks when it sees 0/0, plans otherwise.
 const gateway=http.createServer(async(req,res)=>{let body='';for await(const b of req)body+=b;const content=JSON.parse(body).messages[1].content;const payload=JSON.parse(content.slice(content.indexOf('\n')+1));
  const text=String(payload.observation?.text||'');seen.push(text.includes('0/0')?'empty':'loaded');
  const plan=text.includes('0/0')?{caseId:payload.test.id,blockedReason:'会话历史为空 0/0，没有可验证的数据',blockedScope:'case',steps:[{id:'s1',description:'说明',action:'assertURL',value:'/',expectationId:'E1'}]}
   :{caseId:payload.test.id,steps:[{id:'s1',description:'列表有两条',action:'assertText',target:{by:'css',value:'#n'},value:'2/2',expectationId:'E1'}]};
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(plan)}}]}));});
 for(const s of [web,gateway])await new Promise<void>(r=>s.listen(0,'127.0.0.1',r));
 const saved={MODEL_BASE_URL:process.env.MODEL_BASE_URL,MODEL_NAME:process.env.MODEL_NAME};
 Object.assign(process.env,{MODEL_BASE_URL:'http://127.0.0.1:'+(gateway.address() as any).port,MODEL_NAME:'planner'});
 try{
  const casesFile=path.join(dir,'cases.json');await fs.writeFile(casesFile,JSON.stringify([{id:'LT-45',module:'会话历史',title:'会话历史列表',instructions:'查看会话历史',expectations:[{id:'E1',text:'展示历史记录'}],origin:'Sheet:1'}]));
  // Without waiting the planner would see 0/0 and block; with the settle wait it sees the loaded list at once.
  const config=configSchema.parse({baseURL:'http://127.0.0.1:'+(web.address() as any).port+'/',casesFile,outputDir:path.join(dir,'runs'),stepTimeoutMs:3000});
  const result=await run(config);
  assert.equal(result.report.results[0].status,'passed',JSON.stringify(result.report.results[0].error));assert.deepEqual(seen,['loaded']);
  // A block that still holds after the re-check stands (one extra look, not a loop).
  seen.length=0;process.env.STEP_SETTLE_MS='0';
  const r2=await run(config);
  assert.deepEqual(seen,['empty','loaded'],'blocked on the first look, planned after the re-check');assert.equal(r2.report.results[0].status,'passed');
 }finally{delete process.env.STEP_SETTLE_MS;for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}web.close();gateway.close();await fs.rm(dir,{recursive:true,force:true});}
});

test('the planner is told to act on its own uniquely named record and to name the record it asserts on',async()=>{
 const {planInstructions}=await import('../src/model.js');
 assert.match(planInstructions,/first create the record yourself with a name containing \$\{RUN_ID\}/);
 assert.match(planInstructions,/never delete or edit a record that existed before this run/);
 assert.match(planInstructions,/never a shared prefix/);
});

test('${RUN_ID} in a case plan becomes this run\'s tag instead of stopping the batch',{timeout:30000},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'run-id-'));
 const web=http.createServer((_,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<!doctype html><body><label>名称 <input id="n"></label><button onclick="document.getElementById(\'o\').textContent=document.getElementById(\'n\').value">保存</button><p id="o"></p></body>');});
 await new Promise<void>(r=>web.listen(0,'127.0.0.1',r));
 try{
  const casesFile=path.join(dir,'cases.json'),plans=path.join(dir,'plans.json');
  await fs.writeFile(casesFile,JSON.stringify([{id:'C1',module:'m',title:'新建',instructions:'新建一条',expectations:[{id:'E1',text:'显示新名称'}],origin:'Sheet:1'}]));
  await fs.writeFile(plans,JSON.stringify({C1:{caseId:'C1',steps:[{id:'s1',description:'填名称',action:'fill',target:{by:'css',value:'#n'},value:'${RUN_ID} 会话'},{id:'s2',description:'保存',action:'click',target:{by:'role',value:'button',name:'保存'}},{id:'s3',description:'显示新名称',action:'assertText',target:{by:'css',value:'#o'},value:'${RUN_ID} 会话',expectationId:'E1'}]}}));
  delete process.env.RUN_ID;
  const result=await run(configSchema.parse({baseURL:'http://127.0.0.1:'+(web.address() as any).port+'/',casesFile,demoPlansFile:plans,outputDir:path.join(dir,'runs'),stepTimeoutMs:3000}));
  assert.equal(result.report.abortedReason,undefined);assert.equal(result.report.results[0].status,'passed',JSON.stringify(result.report.results[0].error));
  assert.match(String(result.report.results[0].attempts[0].steps[0].inputValue||''),/^RL[0-9A-Z]{6} 会话$/);
 }finally{web.close();await fs.rm(dir,{recursive:true,force:true});}
});
