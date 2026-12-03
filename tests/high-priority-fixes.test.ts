import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {chromium} from '@playwright/test';
import {ActionGuard,GuardError} from '../src/action-guard.js';
import {askJSON,modelTokens,withTokenCounter} from '../src/model.js';
import {explore} from '../src/explore.js';
import {runAiCases} from '../src/ai-case-run.js';
import {writeReport} from '../src/report.js';
import {configSchema} from '../src/schema.js';

const listen=(s:http.Server)=>new Promise<number>(r=>s.listen(0,'127.0.0.1',()=>r((s.address() as any).port)));
const closeServer=(s:http.Server)=>{s.closeAllConnections();return new Promise<void>(r=>s.close(()=>r()));};

test('ActionGuard.fork isolates delete arming and blocked list while sharing AI quota and safety feed',async()=>{
 const browser=await chromium.launch({channel:'chromium'});
 try{
  const pageA=await browser.newPage(),pageB=await browser.newPage();
  await pageA.setContent('<main><table><tr><td>RL1 数据</td><td><button id="delA">删除</button></td></tr><tr><td>旧数据</td><td><button id="oldA">删除</button></td></tr></table><button id="genA">生成内容</button></main>');
  await pageB.setContent('<main><div role="dialog">确认删除这条记录？<button id="confirmB">确定</button></div><button id="genB">生成内容</button></main>');
  const root=new ActionGuard({writes:true,runTag:'RL1',aiQuota:1},'http://127.0.0.1');
  const gA=root.fork(),gB=root.fork();

  // Worker A arms delete confirmation on its own tagged row; worker B must NOT inherit that armed state.
  await gA.check(pageA,{id:'1',description:'删 A',action:'click'},pageA.locator('#delA'));
  await assert.rejects(gB.check(pageB,{id:'2',description:'误确认 B',action:'click'},pageB.locator('#confirmB')),GuardError);

  // Blocked actions stay in each forked guard's own blocked list, while all appear in shared root.events.
  await assert.rejects(gA.check(pageA,{id:'3',description:'删旧数据',action:'click'},pageA.locator('#oldA')),GuardError);
  assert.equal(gA.blocked.length,1);
  assert.equal(gB.blocked.length,1);
  assert.equal(root.blocked.length,0);
  assert.equal(root.events.filter(e=>e.kind==='block').length,2);

  // AI quota is shared across forks: 1st call succeeds via A, 2nd call via B hits the shared limit.
  await gA.check(pageA,{id:'4',description:'生成 A',action:'click'},pageA.locator('#genA'));
  assert.equal(root.aiUsed,1);
  await assert.rejects(gB.check(pageB,{id:'5',description:'生成 B',action:'click'},pageB.locator('#genB')),/上限/);
 }finally{await browser.close();}
});

test('withTokenCounter tracks overlapping async scopes independently',async()=>{
 const gateway=http.createServer(async(req,res)=>{
  let body='';for await(const c of req)body+=c;
  const prompt=String(JSON.parse(body).messages[1].content);
  const tokens=prompt.includes('SCOPE_A')?100:700;
  await new Promise(r=>setTimeout(r,prompt.includes('SCOPE_A')?60:20));
  res.setHeader('Content-Type','application/json');
  res.end(JSON.stringify({choices:[{message:{content:'{"ok":true}'}}],usage:{total_tokens:tokens}}));
 });
 const port=await listen(gateway);
 const env={MODEL_BASE_URL:'http://127.0.0.1:'+port,MODEL_NAME:'fixture'};
 const before=modelTokens();
 const cA={tokens:0},cB={tokens:0};
 try{
  await Promise.all([
   withTokenCounter(cA,()=>askJSON('SCOPE_A',[],env)),
   withTokenCounter(cB,()=>askJSON('SCOPE_B',[],env)),
  ]);
  assert.equal(cA.tokens,100);
  assert.equal(cB.tokens,700);
  assert.equal(modelTokens()-before,800);
 }finally{await closeServer(gateway);}
});

test('explore isolates parallel workers and populates page entries before understandSystem',{timeout:120000},async()=>{
 const site=http.createServer((req,res)=>{
  res.setHeader('Content-Type','text/html; charset=utf-8');
  const cur=(u:string)=>req.url===u?' aria-current="page"':'';
  const nav=`<nav><a href="/alpha"${cur('/alpha')}>甲模块</a><a href="/beta"${cur('/beta')}>乙模块</a></nav>`;
  if(req.url==='/beta'){
   res.end(`<!doctype html><meta charset="utf-8"><title>乙模块</title>${nav}<main><h1>乙模块</h1><button id="b1">乙按钮</button></main>`);
   return;
  }
  res.end(`<!doctype html><meta charset="utf-8"><title>甲模块</title>${nav}<main><h1>甲模块</h1><button id="a1">甲按钮</button><button id="wipe">清空全部</button></main>`);
 });
 const sp=await listen(site);
 let systemPrompt='';
 const gateway=http.createServer(async(req,res)=>{
  let body='';for await(const c of req)body+=c;
  const text=String(JSON.parse(body).messages[1].content);
  let answer:unknown={finished:true};let tokens=10;
  if(text.startsWith('You are a QA lead')){
   systemPrompt=text;
   answer={summary:'双模块系统',entities:[],flows:[]};tokens=50;
  }else if(text.startsWith('You are about to test one page')){
   answer={flows:[]};tokens=text.includes('甲模块')?100:200;
  }else if(text.startsWith('You are exploring a web system')){
   const ctx=JSON.parse(text.slice(text.indexOf('\nCONTEXT:\n')+10));
   const isAlpha=ctx.page.title==='甲模块';
   tokens=isAlpha?300:600;
   if(isAlpha&&!(ctx.current?.stepsSoFar||[]).length){
    const m=/button "清空全部" \[ref=([^\]]+)\]/.exec(ctx.snapshot);
    answer=m?{say:'尝试清空',scenario:'尝试清空甲',kind:'write',action:{action:'click',target:{by:'ref',value:m[1]}}}:{finished:true};
   }else{
    answer={finished:true,say:'结束'};
   }
  }
  await new Promise(r=>setTimeout(r,30));
  res.setHeader('Content-Type','application/json');
  res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(answer)}}],usage:{total_tokens:tokens}}));
 });
 const gp=await listen(gateway);
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'explore-parallel-'));
 const saved={MODEL_BASE_URL:process.env.MODEL_BASE_URL,MODEL_NAME:process.env.MODEL_NAME};
 Object.assign(process.env,{MODEL_BASE_URL:'http://127.0.0.1:'+gp,MODEL_NAME:'fixture'});
 const liveSnaps:any[]=[];
 try{
  const r=await explore(
   configSchema.parse({baseURL:'http://127.0.0.1:'+sp+'/alpha',casesFile:'x',stepTimeoutMs:3000}),
   {maxPages:5,maxScenariosPerPage:2,maxSteps:4,tokenBudget:500000,writes:true,cleanup:false,aiQuota:0,parallel:2,understand:true,review:false},
   {pages:[],scenarios:[]},
   dir,
   ()=>{},
   async(_c,_s,_d,_t,live)=>{if(live)liveSnaps.push(live);},
  );
  // 1. understandSystem saw non-empty page entries on the very first run.
  assert.ok(systemPrompt,'understandSystem was called');
  const sysCtx=JSON.parse(systemPrompt.slice(systemPrompt.indexOf('\n{')+1));
  const alphaSys=sysCtx.pages.find((p:any)=>p.title==='甲模块');
  const betaSys=sysCtx.pages.find((p:any)=>p.title==='乙模块');
  assert.ok(alphaSys.entries.includes('甲按钮'),JSON.stringify(alphaSys));
  assert.ok(betaSys.entries.includes('乙按钮'),JSON.stringify(betaSys));

  // 2. Blocked action on 甲模块 is never attributed to 乙模块.
  assert.ok(r.blocked.some(b=>b.page==='甲模块'&&/禁止操作/.test(b.reason)),JSON.stringify(r.blocked));
  assert.ok(!r.blocked.some(b=>b.page==='乙模块'),JSON.stringify(r.blocked));

  // 3. Per-page tokens stay isolated: 甲 = 100+300+300 = 700, 乙 = 200+600 = 800.
  const pAlpha=r.pages.find(p=>p.title==='甲模块')!;
  const pBeta=r.pages.find(p=>p.title==='乙模块')!;
  assert.equal(pAlpha.tokens,700);
  assert.equal(pBeta.tokens,800);

  // 4. Final live snapshot reflects both pages finished and total pagesDone === 2.
  const last=liveSnaps.at(-1);
  assert.equal(last.pagesDone,2);
  assert.ok(last.pages.every((p:any)=>p.status==='ok'),JSON.stringify(last.pages));
 }finally{
  for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
  await closeServer(site);await closeServer(gateway);await fs.rm(dir,{recursive:true,force:true});
 }
});

test('runAiCases aborts in-flight model call immediately on stop and keeps valid progress.json',{timeout:60000},async()=>{
 const site=http.createServer((_,res)=>{
  res.setHeader('Content-Type','text/html; charset=utf-8');
  res.end('<!doctype html><meta charset="utf-8"><title>首页</title><main><h1>欢迎</h1></main>');
 });
 let abortedOnGateway=0;let arrivedResolve!:()=>void;const arrived=new Promise<void>(r=>{arrivedResolve=r;});
 const gateway=http.createServer(async(req,res)=>{
  for await(const _ of req);
  arrivedResolve();
  res.on('close',()=>{if(!res.writableEnded)abortedOnGateway++;});
  // Intentionally hold open until aborted by the caller.
 });
 const sp=await listen(site),gp=await listen(gateway);
 const batchDir=await fs.mkdtemp(path.join(os.tmpdir(),'ai-stop-'));
 const ctl=new AbortController();
 try{
  const started=Date.now();
  const pending=runAiCases({
   cases:[
    {id:'C1',module:'首页',title:'用例1',preconditions:'',instructions:'检查标题',expectations:[{id:'E1',text:'显示欢迎'}],origin:'Sheet:1'},
    {id:'C2',module:'首页',title:'用例2',preconditions:'',instructions:'检查标题',expectations:[{id:'E1',text:'显示欢迎'}],origin:'Sheet:2'},
   ],
   baseURL:'http://127.0.0.1:'+sp+'/',
   env:{...process.env,MODEL_BASE_URL:'http://127.0.0.1:'+gp,MODEL_NAME:'fixture',MODEL_TIMEOUT_MS:'60000'},
   batchDir,
   concurrency:1,
   signal:ctl.signal,
   log:()=>{},
  });
  await arrived;
  ctl.abort(Error('用户停止'));
  const report=await pending;
  assert.ok(Date.now()-started<10000,'aborted promptly instead of waiting 60s model timeout');
  assert.ok(abortedOnGateway>=1,'gateway saw aborted connection');
  assert.equal(report.stopped,true);
  assert.equal(report.results[0].status,'interrupted');
  assert.equal(report.unexecuted.length,1);
  const progress=JSON.parse(await fs.readFile(path.join(batchDir,'progress.json'),'utf8'));
  assert.equal(progress.counts.interrupted,1);
 }finally{
  await closeServer(site);await closeServer(gateway);await fs.rm(batchDir,{recursive:true,force:true});
 }
});

test('writeReport renders AI-led, Playwright, and legacy reports cleanly without undefined',async()=>{
 const dirAi=await fs.mkdtemp(path.join(os.tmpdir(),'report-ai-'));
 const dirPw=await fs.mkdtemp(path.join(os.tmpdir(),'report-pw-'));
 const dirLegacy=await fs.mkdtemp(path.join(os.tmpdir(),'report-legacy-'));
 try{
  const mkCase=(id:string,title:string)=>({id,module:'核心',title,preconditions:'',instructions:'步骤',expectations:[{id:'E1',text:'预期1'}],origin:'Sheet:1'});
  await writeReport(dirAi,{
   engine:'ai',id:'batch-ai',baseURL:'http://127.0.0.1:4400/',createdAt:new Date().toISOString(),runTag:'RLABC123',total:5,unexecuted:[],
   results:[
    {test:mkCase('C1','通过用例'),status:'passed',attempts:[{index:0,status:'passed',steps:[]}],verdicts:[{id:'E1',text:'预期1',status:'passed',reason:'页面已显示',checked:'页面上有「预期1」'}]},
    {test:mkCase('C2','失败用例'),status:'failed',attempts:[{index:0,status:'failed',steps:[]}],verdicts:[{id:'E1',text:'预期1',status:'failed',reason:'缺少提示'}]},
    {test:mkCase('C3','待确认用例'),status:'blocked',outcome:'review',attempts:[{index:0,status:'blocked',steps:[]}],verdicts:[{id:'E1',text:'预期1',status:'review',reason:'核对不上'}]},
    {test:mkCase('C4','无法验证用例'),status:'blocked',outcome:'unverifiable',attempts:[{index:0,status:'blocked',steps:[]}],verdicts:[{id:'E1',text:'预期1',status:'unverifiable',reason:'缺数据'}]},
    {test:mkCase('C5','需更新用例'),status:'blocked',outcome:'outdated',attempts:[{index:0,status:'blocked',steps:[]}],verdicts:[{id:'E1',text:'预期1',status:'outdated',reason:'交互已改'}]},
   ],
  });
  const htmlAi=await fs.readFile(path.join(dirAi,'index.html'),'utf8');
  for(const token of ['AI 主导执行','通过','不符合','待确认','无法验证','用例需更新','页面上有「预期1」'])assert.ok(htmlAi.includes(token),'missing '+token);
  assert.ok(!htmlAi.includes('undefined'));
  assert.ok(!htmlAi.includes('AI 探索错误：无'));

  await writeReport(dirPw,{
   engine:'playwright',id:'batch-pw',baseURL:'http://127.0.0.1:4400/',createdAt:new Date().toISOString(),total:1,unexecuted:[],
   results:[{test:mkCase('P1','回放用例'),status:'passed',attempts:[{index:0,status:'passed',steps:[{id:'s1',description:'点击登录',action:'click',status:'passed',durationMs:120,screenshot:'missing.png'}]}]}],
  });
  const htmlPw=await fs.readFile(path.join(dirPw,'index.html'),'utf8');
  assert.ok(htmlPw.includes('Playwright 脚本回放'));
  assert.ok(!htmlPw.includes('undefined'));

  await writeReport(dirLegacy,{
   mode:'replay',id:'batch-leg',baseURL:'http://127.0.0.1:4400/',total:2,abortedReason:'用户停止',unexecuted:[{id:'L2',title:'未跑用例',origin:'Sheet:2'}],
   testData:[{name:'user',kind:'text',value:'alice'}],
   results:[{test:mkCase('L1','定位重选'),status:'passed',attempts:[{index:0,status:'passed',steps:[{id:'s1',description:'点击',action:'click',status:'passed',durationMs:50,grounding:{problem:'旧定位失效',planned:'btn1',chosen:'btn2'}}]}]}],
  });
  const htmlLeg=await fs.readFile(path.join(dirLegacy,'index.html'),'utf8');
  assert.ok(htmlLeg.includes('下载数据清单'));
  assert.ok(htmlLeg.includes('未执行 1 条'));
  assert.ok(htmlLeg.includes('定位已按当前页面重新选择'));
  assert.ok(!htmlLeg.includes('undefined'));
 }finally{
  await fs.rm(dirAi,{recursive:true,force:true});
  await fs.rm(dirPw,{recursive:true,force:true});
  await fs.rm(dirLegacy,{recursive:true,force:true});
 }
});
