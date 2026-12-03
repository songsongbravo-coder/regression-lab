// AI-led case testing: the case guides, the model leads. Per case the model works in rounds: it plans a few steps from
// the current page, the platform performs them, and the model sees the new page (or the failed step) and plans on, until
// it says the case is covered. Then the model gives one verdict per expectation — passed / failed / case outdated / unverifiable — with
// evidence (page text, element, URL, API response), and the platform checks that evidence on the live page. Evidence
// that does not hold, or that only a picture could show, becomes 待确认: the model never passes a case on its word.
import fs from 'node:fs/promises';
import path from 'node:path';
import {chromium,type Browser,type BrowserContext,type Page,type Locator} from '@playwright/test';
import type {Case} from './schema.js';
import type {CaseResult,StepResult} from './report.js';
import {writeReport} from './report.js';
import {login} from './login.js';
import type {LoginConfig} from './login-settings.js';
import {askJSON} from './model.js';
import {pageSnapshot,durableTarget} from './page-snapshot.js';
import {clickRevealing} from './browser.js';
import {createHash} from 'node:crypto';
import {forbidden} from './action-guard.js';
import {waitForSettled,safeURL} from './page-state.js';
import {redact} from './redact.js';
import {withRunSignal,interruptible} from './run-control.js';

export type Verdict={id:string;text:string;status:'passed'|'failed'|'outdated'|'unverifiable'|'review';reason:string;evidence?:Evidence;checked?:string};
type Evidence={kind:'text'|'absent-text'|'element'|'url'|'network'|'visual'|'upload'|'images';accept?:string;multiple?:boolean;checked?:boolean;index?:number;broken?:boolean;distinct?:boolean;value?:string;role?:string;name?:string;status?:number;contains?:string;returns?:string;disabled?:boolean};
type Target={by:'ref'|'role'|'text'|'label'|'placeholder'|'locator';value:string;name?:string};
type Op={do:'click'|'fill'|'select'|'press'|'hover'|'goto'|'wait'|'scroll'|'check'|'upload';target?:Target;value?:string;count?:number;why:string;expectation?:string;evidence?:Evidence};
type MakeFile=(format:string,i:number)=>Promise<{path:string;name:string;text:string}>;
type Check={ok:boolean;note:string;evidence:Evidence};
type Net={method:string;url:string;status:number;at:number;body?:string;reply?:string};
/** The steps a case took the last time it reached a verdict, with stable locators; replayed first next time. */
export type CasePath={digest:string;steps:Op[];at:string};
export type AiRunOptions={cases:Case[];baseURL:string;login?:LoginConfig;env:NodeJS.ProcessEnv;batchDir:string;concurrency?:number;signal:AbortSignal;paths?:Record<string,CasePath>;
 log:(event:string,details?:Record<string,unknown>)=>void};

const MAX_OPS=30,MAX_REPLANS=4,MAX_ROUNDS=30,CASE_MS=Number(process.env.AI_CASE_TIMEOUT_MS||300000);
const clip=(s:string,n:number)=>s.length>n?s.slice(0,n)+'…':s;
const now=()=>new Date().toISOString();

const planRules=`你是测试工程师，按一条测试用例测试一个 Web 系统。用例是引导：理解它想验证什么，按系统实际的页面去测，用例写到的每条预期都要测到。
你分几轮工作：每轮根据当前页面计划接下来的几步，平台执行后把新页面给你，你再计划下一轮，直到用例要测的都做完。
规则：
- 页面上暂时看不到的东西（折叠的分组、悬停才出现的按钮、弹窗、下一页）要先去展开、悬停、点开，再看页面。不要因为第一眼没看到就放弃。
- 元素：本轮快照里有的用 {"by":"ref","value":"e12"}；本轮之后才出现的用 {"by":"role","value":"button","name":"确定"}、{"by":"text","value":"文字"}、{"by":"label","value":"标签"} 或 {"by":"placeholder","value":"占位文字"}。不要猜测页面上没有的东西：不确定时，先做到能看见它为止，然后 "observe": true 让平台把新页面给你。
- 需要新建数据时，名称里带上运行标记 RUN_TAG。
- 改名、编辑类用例可以对已有的一条操作：记下原来的名称，改名时用不带运行标记的新名称（例如在原名后加「-改名测试」），用例测完后必须把它改回原名，再返回 done。
- 删除类用例只删本次运行自己新建的数据（名称里带 RUN_TAG 的那条），先新建再删除；不删系统里原有的记录，也不删以前运行留下的测试数据。新建不出来（例如发送失败、接口报错）就返回 blocked，写清原因。
- 核对：预期说的东西出现在页面上时（弹窗标题、提示文字、列表变化），马上加一步 {"do":"check","expectation":"E1","evidence":{...},"why":"核对 E1"}，平台当场核对，然后再关弹窗、继续往下。证据写法：{"kind":"text","value":"一定出现的文字"}、{"kind":"absent-text","value":"一定没有的文字"}、{"kind":"element","role":"dialog","name":"名称"}（要核对禁用状态加 "disabled":true 或 false）、{"kind":"url","value":"网址片段"}、{"kind":"network","value":"接口片段","status":200,"contains":"请求里应带的文字","returns":"返回里应有的文字"}。每条预期都尽量当场核对一次。要证明「某内容被清除/不再显示」，先在操作之前用 check 核对它在页面上，操作之后再核对它没有了。
- 上传文件：{"do":"upload","target":上传按钮、上传区域或文件输入框,"value":"png|jpg|pdf|txt|xlsx","count":1,"why":"…"}。平台临时生成测试文件并直接交给页面，不会弹出系统的文件选择框（不要用 click 去点上传按钮然后等选择框）。图片和 PDF 里印着一段带运行标记的文字，执行结果会告诉你文件名、文字内容，以及上传框允许的格式（accept）和能否多选，可用来核对识别结果、格式限制和数量限制。
- 没有文字和名称的图标按钮：先悬停看提示，没有提示就点一下，看它打开了什么（例如点开出现指令列表，就证明它是指令按钮），用 check 核对打开的内容，再关掉继续。不要因为按钮没名字就判测不了。
- 预期说要在某个地方看到结果（某个模块、页签、列表，例如「最近知识库」），当前页面上没有，就去左侧菜单或其他页签里找到那个地方再核对；找遍了都没有才算没有。
- 按用例的顺序把每一步都做到，不要中途换成别的流程。照用例的操作做，结果不对（例如点了 A 却打开了 B、按钮没反应），这本身就是要报的问题：不要换一条路（直接改网址、走别的入口）去绕过它然后判通过。上下文里 unchecked 是还没核对通过的预期，budget 是还能做的操作步数：优先去测 unchecked 里的预期，别在找数据上花光步数。
- 不点退出登录、切换租户、权限、系统设置这类按钮。
- 只有在你已经去找过、确定系统里没有用例需要的数据或前提（例如需要 100 条对话的会话而系统里没有），或者系统功能本身出错（接口报错、页面报错）时，才返回 blocked，写清你看到了什么。
只返回一个 JSON 对象，格式：
{"understanding":"这条用例要验证什么（第一轮写）","steps":[{"do":"click|fill|select|press|hover|goto|wait|scroll|check|upload","target":{...},"value":"填写的值/按键/网址/秒数","why":"中文描述这一步"}],"observe":true,"done":false,"blocked":null}
- observe: true 表示这几步做完后要看页面再计划；done: true 表示做完这些步骤后用例要测的都测到了；blocked: 非空字符串表示测不了。`;
const verdictRules=`根据测试过程和当前页面，给用例的每条预期一个结论。用例是引导，按它想验证的意图判断，而不是逐字比对。
status 只能是：
- passed：意图已满足；
- failed：系统表现和意图不符（这是缺陷，要说清哪里不符）；
- outdated：系统用了另一种合理的设计实现了同样的目的（例如用例写滚动、系统用「加载更多」），用例需要更新；
- unverifiable：缺数据、缺权限、依赖的功能出错，测不了（说明原因）。
每个 passed 和 failed 都必须给能在页面上核对的证据 evidence：
- {"kind":"text","value":"页面上一定出现的文字"}；{"kind":"absent-text","value":"页面上一定没有的文字"}（用来证明缺少某个提示）；
- {"kind":"element","role":"button","name":"名称"}，说按钮禁用或可用时加 "disabled":true/false；{"kind":"url","value":"网址里的一段"}；
- {"kind":"network","value":"接口地址的一段","status":200,"contains":"请求里带的文字"}：network 里能看到请求内容（body）和返回内容的开头（reply，流式接口在结束后才有），可以用 "returns":"返回里应有的文字" 核对。页面上没显示结果时，先看 reply：服务器没返回内容或返回了错误，是接口的问题；返回了内容但页面没显示，是页面的问题，在 reason 里写清是哪一种。说「内容传给了后端」「调用了某个 agent」时，必须用 contains 写出请求里实际带着的东西（例如输入的运行标记、指令名、agentId），只凭返回 200 不算；请求内容里看不出来就判 unverifiable。
- 复选框、单选项等没有名称的元素：{"kind":"element","role":"checkbox","index":0,"checked":true}（index 是同类元素里的第几个，从 0 开始）。
- {"kind":"images","broken":true}：页面上有图片加载失败；"broken":false 表示图片全部加载成功。{"kind":"images","distinct":true}：页面上的图片各不相同；"distinct":false 表示有重复的图片（例如所有商品用了同一张图）。
- 说「还停留在某个页面」「没有跳转」时，用那个页面上的东西作正面证据（它的标题、按钮或网址），不要只说另一个页面的文字不在。
- {"kind":"upload","accept":"image/png","multiple":false}：上传框允许的格式和能否多选，平台按上传步骤记下的信息核对。
- 说「调用了某个/所选指令对应的 agent」时，请求里的 agentId 必须能对应到那个 agent（例如页面或接口里能看到这个 id 对应的名称，或者选不同指令时 id 不同）；只看到有 agentId 不算，判 unverifiable。
- 只能看图判断的（颜色、图标、布局）用 {"kind":"visual"}。
checked 是执行过程中平台当场核对的结果（ok 为真表示当时页面上确实如此），可以作为证据；用了它时 evidence 写当时核对的那条。平台会核对证据，核对不上的结论作废。导航菜单里本来就有的文字（例如菜单名）不能当证据，要用页面内容区的文字或元素（例如 {"kind":"element","role":"heading","name":"OCR"}）。判 failed 说「某内容没有了」时，证据用 absent-text，并且执行过程中要有一次当场核对证明它原来在页面上，否则判 unverifiable。拿不准就判 unverifiable，不要因为「差不多」就判 passed。内容还在加载或生成时返回 "waitMore": true。
照用例填写时系统没有接受输入（填进的值消失、跑到别的输入框、被改掉），这也是系统表现不符，判 failed 并写清哪个输入框怎么了，不要判 unverifiable。
按用例写的操作得到的结果才算数：执行中照用例操作出现了错误结果（例如点击商品名称打开了别的商品），即使后来换别的方法得到了正确页面，这条预期也是 failed。
一条预期里有几个要点（例如两种输入、两种提示）时，每个要点都测到才算 passed；只测了一部分时 covered 写 "part"，并在 reason 里写清没测的部分。
只返回 JSON：{"verdicts":[{"id":"E1","status":"passed","covered":"all","reason":"中文说明","evidence":{...}}],"waitMore":false}`;

/** Runs the cases with the model leading; writes progress.json, step screenshots, report.json and index.html into batchDir. */
export async function runAiCases(o:AiRunOptions){
 return withRunSignal(o.signal,async()=>{
  await fs.mkdir(o.batchDir,{recursive:true});const startedAt=now();const runTag='RL'+Date.now().toString(36).slice(-6).toUpperCase();
  const finished=new Map<string,{status:string;ms:number;error?:string;outcome?:string}>();const visited=new Set<string>();const starts=new Set<string>();const results:CaseResult[]=[];const activeViews=new Map<string,any>();let focusId:string|undefined;let progressChain=Promise.resolve();
  const progress=()=>{const counts={passed:0,failed:0,blocked:0,interrupted:0};for(const f of finished.values()){if(f.status==='passed')counts.passed++;else if(f.status==='failed')counts.failed++;else if(f.status==='interrupted')counts.interrupted++;else counts.blocked++;}
   const cur=(focusId?activeViews.get(focusId):undefined)||activeViews.values().next().value;
   const live={cases:o.cases.map(c=>{const f=finished.get(c.id);return {id:c.id,title:c.title,module:c.module,status:f?f.status:running.has(c.id)?'running':'queued',outcome:f?.outcome,ms:f?.ms,error:f?.error};}),cur,shot:cur?.shot};
   const payload=JSON.stringify({startedAt,total:o.cases.length,completed:finished.size,current:cur?.id,counts,live});
   const file=path.join(o.batchDir,'progress.json'),tmp=file+'.tmp';
   progressChain=progressChain.then(async()=>{await fs.writeFile(tmp,payload);try{await fs.rename(tmp,file);}catch{await fs.writeFile(file,payload);await fs.rm(tmp,{force:true}).catch(()=>{});}}).catch(()=>{});
   return progressChain;};
  const running=new Set<string>();
  let browser:Browser|undefined;const state=path.join(o.batchDir,'.state.json');
  try{
   browser=await chromium.launch({headless:true,channel:'chromium'});
   // One login for the batch; every case gets its own context from the saved state.
   // Login, up to 3 tries in a fresh context (captcha reading and the tenant dialog are not always right the first time);
   // screenshots of each try go to login/ for the run page, inputs masked.
   if(o.login?.enabled){const shots=path.join(o.batchDir,'login');await fs.mkdir(shots,{recursive:true});let last:unknown;
    for(let attempt=1;attempt<=4&&!o.signal.aborted;attempt++){if(attempt>1&&/超时|timeout/i.test(String((last as any)?.message||'')))await interruptible(new Promise(r=>setTimeout(r,5000*(attempt-1)))).catch(()=>{});if(o.signal.aborted)break;o.log('login-start',{captchaMode:o.login.captchaMode,attempt});const ctx=await browser.newContext({viewport:{width:1440,height:900}});const page=await ctx.newPage();
     try{await login(page,o.login,o.baseURL,async(name,image)=>{const img=path.join(shots,attempt+'-'+name+'.png');if(image)await fs.writeFile(img,image);else await page.screenshot({path:img,mask:[page.locator('input')],timeout:3000}).catch(()=>{});},o.env,d=>o.log('login-step',{attempt,...d}));
      await ctx.storageState({path:state});await fs.chmod(state,0o600).catch(()=>{});o.log('login-success',{attempt});last=undefined;break;}
     catch(e){last=e;o.log('login-failed',{attempt,error:clip(redact(String((e as Error).message||e).split('\n')[0]),400)});}
     finally{await ctx.close().catch(()=>{});}}
    if(last&&!o.signal.aborted)throw last;}
   await progress();
   // Cases that delete data run after the others, one at a time, so they cannot remove what another case is using.
   const all=[...o.cases.entries()];const late=all.filter(([,c])=>destructive(c));const queue=all.filter(x=>!late.includes(x));
   const pool=async(queue:[number,Case][],size:number)=>Promise.all(Array.from({length:Math.max(1,Math.min(size,queue.length))},async()=>{
    for(let next=queue.shift();next&&!o.signal.aborted;next=queue.shift()){const [index,c]=next;running.add(c.id);o.log('case-start',{caseId:c.id,index:index+1,total:o.cases.length});
     const r=await runCase(browser!,c,index,o,runTag+'C'+(index+1),state,(view:any)=>{activeViews.set(c.id,view);focusId=c.id;void progress();},visited,starts);
     results[index]=r;running.delete(c.id);activeViews.delete(c.id);if(focusId===c.id)focusId=activeViews.keys().next().value;const ms=r.attempts[0]?.steps.reduce((n,s)=>n+(s.durationMs||0),0)||0;
     finished.set(c.id,{status:r.status,ms,error:r.error,outcome:(r as any).outcome});o.log('case-finished',{caseId:c.id,status:r.status});await progress();}
   }));
   await pool(queue,o.concurrency||3);await pool(late,1);
  }finally{await browser?.close().catch(()=>{});await fs.rm(state,{force:true});}
  await progressChain;
  const done=results.filter(Boolean);const unexecuted=o.cases.filter((_,i)=>!results[i]);
  // Paths go back to the platform's store, not into the report (fill values may come from the case text).
  const paths:Record<string,CasePath>={};for(const r of done as any[]){if(r.path)paths[r.test.id]=r.path;delete r.path;}
  const report={engine:'ai',id:path.basename(o.batchDir),baseURL:o.baseURL,createdAt:now(),runTag,stopped:o.signal.aborted,
   abortedReason:o.signal.aborted?'用户已停止执行，剩余用例未执行':undefined,total:o.cases.length,visited:visited.size?[...visited]:[...starts],unexecuted:unexecuted.map(c=>({id:c.id,title:c.title,origin:c.origin})),results:done};
  await fs.writeFile(path.join(o.batchDir,'report.json'),JSON.stringify(report,null,2));await writeReport(o.batchDir,report);
  return Object.assign(report,{paths});
 });
}

async function runCase(browser:Browser,c:Case,index:number,o:AiRunOptions,runTag:string,state:string,show:(v:any)=>void,visited:Set<string>,starts:Set<string>):Promise<CaseResult>{
 const folder=String(index+1).padStart(3,'0');const dir=path.join(o.batchDir,folder,'attempt-0');await fs.mkdir(dir,{recursive:true});
 const steps:StepResult[]=[];const net:Net[]=[];const began=Date.now();let ctx:BrowserContext|undefined;
 const view=(phase:string,todo:string[]=[])=>show({id:c.id,source:'ai',phase,elapsed:Date.now()-began,steps:[...steps.map(s=>({d:s.description,a:s.action,s:s.status,ms:s.durationMs,e:s.error})),...todo.map(d=>({d,a:'step',s:'todo'}))],shot:[...steps].reverse().find(s=>s.screenshot)?.screenshot,shotAt:now()});
 const fail=(status:'failed'|'blocked',error:string,verdicts:Verdict[]=[]):CaseResult=>({test:c,status,outcome:status==='blocked'?'unverifiable':undefined,error,source:'planned' as any,attempts:[{index:0,steps,status,error}],verdicts} as any);
 let source:'planned'|'replayed'|'replanned'='planned';
 const interrupted=():CaseResult=>({test:c,status:'interrupted',error:'用户已停止执行',source:source as any,attempts:[{index:0,steps,status:'interrupted',error:'用户已停止执行'}],verdicts:[]} as any);
 try{
  ctx=await browser.newContext({viewport:{width:1440,height:900},storageState:await fs.stat(state).then(()=>state,()=>undefined)});const page=await ctx.newPage();
  page.on('response',r=>{const q=r.request();const t=q.resourceType();if(t==='xhr'||t==='fetch'){const raw=q.method()==='GET'?undefined:q.postData();const entry:Net={method:q.method(),url:safeURL(r.url()),status:r.status(),at:Date.now(),body:raw?clip(maskBody(raw),4000):undefined};net.push(entry);if(net.length>200)net.shift();
   void Promise.race([r.text(),new Promise<string>(res=>setTimeout(()=>res(''),60000))]).then(t=>{if(t)entry.reply=clip(maskBody(t),4000);},()=>{});}});
  page.on('dialog',d=>void d.dismiss().catch(()=>{}));
  await page.goto(o.baseURL,{waitUntil:'domcontentloaded',timeout:30000});await waitForSettled(page);
  // The exploration scope: pages where the case checked something or ended, not pages passed through on the way.
  // The page every case starts on (after login) counts only when no case of the run left it.
  const makeFile=fileMaker(browser,path.join(dir,'files'),runTag);
  const start=address(page.url());const mine=new Set<string>();let acted=false;
  const deadline=()=>Date.now()-began>CASE_MS||o.signal.aborted;
  // Rounds: the model plans a few steps at a time and sees the page again when it asks to or when a step fails.
  let understanding='';let failures=0;let pushedBack=false;let restoreAsked=false;const renames=/重命名|改名|编辑|修改/.test(c.title+' '+c.instructions);const checks=new Map<string,Check[]>();let lastFail:{step:Op;error?:string}|undefined;
  const acts=()=>steps.filter(s=>s.action!=='wait'&&s.action!=='expect').length;
  // The path that reached a verdict last time is replayed first (no model); where it no longer works, planning takes over.
  const digest=caseDigest(c);const last=o.paths?.[c.id];const recorded:Op[]=[];let pathOk=true;let replayedAll=false;
  const record=(op:Op,sr:StepResult)=>{if(sr.status!=='passed'||op.do==='wait')return;let target=op.target;
   if(target?.by==='ref'){const l=(sr as any).locator;if(!l){pathOk=false;return;}target={by:'locator',value:l};}
   recorded.push(untag({...op,target},runTag));};
  if(last&&last.digest===digest&&last.steps.length){
   o.log('path-replay',{caseId:c.id,steps:last.steps.length,from:last.at});source='replayed';
   for(const [i,raw] of last.steps.entries()){if(deadline())break;const op=retag(raw,runTag);view('按上次路径回放',[op.why]);
    const sr=op.do==='check'?await checkNow(page,op,net,steps.length,checks,steps):await perform(page,op,steps.length,dir,folder,makeFile);(sr as any).replayed=true;steps.push(sr);record(op,sr);
    if(sr.status==='passed'&&op.do!=='wait'){acted=true;if(op.do==='check'&&ownPage(page.url(),o.baseURL)&&address(page.url())!==start)mine.add(address(page.url()));}
    if(op.do!=='check'&&sr.status!=='passed'){source='replanned';lastFail={step:op,error:'上次的路径在第 '+(i+1)+' 步走不通了：'+(sr.error||'')};o.log('path-diverged',{caseId:c.id,step:i+1,reason:sr.error});break;}}
   replayedAll=source==='replayed';if(replayedAll)understanding='按上次跑通的路径执行';
  }
  for(let round=0;!replayedAll&&round<MAX_ROUNDS&&acts()<MAX_OPS&&steps.length<MAX_OPS*2&&!deadline();round++){
   view(round?'看页面，计划下一步':'理解用例并规划');if(round===0)o.log('planning',{caseId:c.id});
   const plan=await ask(planRules.replace('RUN_TAG',runTag),{case:caseView(c),understanding:understanding||undefined,done:steps.map(stepView),failed:lastFail,restore:restoreAsked?'用例已经测完，现在必须收尾：在 done 的步骤里找出你改过名称或内容的记录和它原来的名称，把它改回原样，改完用 check 核对原名已出现。只有确实没有改过任何记录时才直接返回 done。':undefined,unchecked:c.expectations.filter(e=>!(checks.get(e.id)||[]).some(x=>x.ok)).map(e=>e.id),budget:Math.min(MAX_OPS-acts(),MAX_ROUNDS-round),note:pushedBack&&!steps.length?'你还没有在页面上做任何操作就说测不了。先展开折叠的分组、点开列表或页面去找，确实找不到再返回 blocked。':undefined,page:await observe(page),runTag},o.env) as any;
   if(round===0)understanding=String(plan?.understanding||'');
   // A model may answer {"result":"blocked","reason":…} instead of the asked shape.
   const blocked=typeof plan?.blocked==='string'&&plan.blocked.trim()?plan.blocked:plan?.result==='blocked'?String(plan.reason||'模型认为测不了'):'';
   // Giving up before touching the page is pushed back once: look first.
   if(blocked){if(steps.length||pushedBack)return verdictsOnly(c,steps,blocked,'unverifiable');pushedBack=true;o.log('plan-correction',{caseId:c.id,reason:'未操作就判无法验证，要求先在页面上找'});continue;}
   const ops=sanitize(plan?.steps);lastFail=undefined;
   o.log('plan',{caseId:c.id,round,keys:Object.keys(plan||{}),raw:Array.isArray(plan?.steps)?plan.steps.length:typeof plan?.steps,steps:ops.length,done:!!plan?.done,sample:clip(JSON.stringify(plan?.steps?.[0]??plan),300)});
   if(!ops.length)break;
   for(const op of ops){if(deadline()||acts()>=MAX_OPS||steps.length>=MAX_OPS*2)break;view('执行',[op.why]);const sr=op.do==='check'?await checkNow(page,op,net,steps.length,checks,steps):await perform(page,op,steps.length,dir,folder,makeFile);steps.push(sr);record(op,sr);if(sr.status==='passed'&&op.do!=='wait'){acted=true;if(op.do==='check'&&ownPage(page.url(),o.baseURL)&&address(page.url())!==start)mine.add(address(page.url()));}
    if(op.do!=='check'&&(sr.status==='failed'||sr.status==='blocked')){lastFail={step:op,error:sr.error};failures++;o.log('plan-correction',{caseId:c.id,reason:sr.error});break;}}
   if(failures>MAX_REPLANS)break;
   if(plan?.done&&!lastFail){if(renames&&!restoreAsked){restoreAsked=true;continue;}break;}
  }
  if(acted&&ownPage(page.url(),o.baseURL)&&address(page.url())!==start)mine.add(address(page.url()));
  for(const u of mine)if(visited.size<20)visited.add(u);if(acted&&ownPage(start,o.baseURL))starts.add(start);
  if(o.signal.aborted)return interrupted();
  // 3. One verdict per expectation, with evidence the platform can check.
  view('判定结果');await waitForSettled(page);
  const uploadNotes=steps.filter(x=>x.action==='upload'&&x.status==='passed').map(x=>String(x.inputValue||''));
  const checked=Object.fromEntries([...checks].map(([k,v])=>[k,v.map(x=>({ok:x.ok,note:x.note}))]));
  let raw=await ask(verdictRules,{case:caseView(c),understanding,steps:steps.map(stepView),checked,page:await observe(page),network:recent(net),runTag},o.env) as any;
  if(raw?.waitMore){await interruptible(page.waitForTimeout(5000));await waitForSettled(page,20000);raw=await ask(verdictRules,{case:caseView(c),understanding,steps:steps.map(stepView),checked,page:await observe(page),network:recent(net),runTag,note:'已等待内容加载或生成完成'},o.env) as any;}
  const verdicts:Verdict[]=[];
  for(const e of c.expectations){const v=(Array.isArray(raw?.verdicts)?raw.verdicts:[]).find((x:any)=>x?.id===e.id);
   if(!v){verdicts.push({id:e.id,text:e.text,status:'review',reason:'模型没有给出这条预期的结论'});continue;}
   const status=['passed','failed','outdated','unverifiable'].includes(v.status)?v.status:'review';
   const verdict:Verdict={id:e.id,text:e.text,status,reason:clip(redact(String(v.reason||'')),600),evidence:v.evidence};
   // Only part of the expectation was tested: not a pass, a person decides.
   if(status==='passed'&&v.covered==='part'){verdict.status='review';verdict.reason+='（只测了一部分）';verdicts.push(verdict);continue;}
   if((status==='failed'||status==='passed')&&v.evidence?.kind==='absent-text'){const gone=String(v.evidence.value||'').replace(/\s+/g,'');const asked=e.text.replace(/\s+/g,'').includes(gone);
    const before=[...checks.values()].flat().some(x=>x.ok&&x.evidence?.kind==='text'&&String(x.evidence.value||'').replace(/\s+/g,'').includes(gone));
    if(gone&&!asked&&!before){verdict.status='review';verdict.reason+='（依据是页面上没有「'+clip(gone,30)+'」，但没有当场核对过它原来在页面上）';verdicts.push(verdict);continue;}}
   if(status==='passed'||status==='failed'){let check=await verify(page,v.evidence,net,uploadNotes);
    // A state that was on the page during the case (a dialog, a hint) counts when the platform checked it then.
    const during=(checks.get(e.id)||[]).filter(x=>x.ok);if(!check.ok&&during.length){check={ok:true,note:'执行中核对：'+during.at(-1)!.note};}
    verdict.checked=check.note;
    // Evidence that does not hold on the page voids the verdict; only a picture could tell → a person looks.
    if(!check.ok){verdict.status='review';verdict.reason+='（'+check.note+'）';}}
   verdicts.push(verdict);}
  const shot=path.join(dir,'verdict.png');await page.screenshot({path:shot,fullPage:true,mask:[page.locator('input[type=password]')],timeout:5000}).catch(()=>{});
  for(const v of verdicts)steps.push({id:'v-'+v.id,stepId:'v-'+v.id,description:'预期 '+v.id+'：'+v.text,action:'verify',expectationId:v.id,status:v.status==='passed'?'passed':v.status==='failed'?'failed':'manual',durationMs:0,
   error:label[v.status]+'：'+v.reason+(v.checked?'｜核对：'+v.checked:''),screenshot:path.relative(o.batchDir,shot)} as StepResult);
  const status=verdicts.some(v=>v.status==='failed')?'failed':verdicts.every(v=>v.status==='passed')?'passed':'blocked';
  const outcome=status!=='blocked'?undefined:verdicts.some(v=>v.status==='unverifiable')?'unverifiable':verdicts.some(v=>v.status==='review')?'review':'outdated';
  const error=status==='passed'?undefined:verdicts.filter(v=>v.status!=='passed').map(v=>v.id+' '+label[v.status]+'：'+clip(v.reason,120)).join('；');
  view('完成');
  // A verdict was reached (passed or failed): this run's steps become the path for next time.
  const nextPath:CasePath|undefined=status!=='blocked'&&pathOk&&recorded.length?{digest,steps:recorded,at:now()}:undefined;
  return {test:c,status,outcome,error,source:source as any,attempts:[{index:0,steps,status,error}],verdicts,path:nextPath} as any;
 }catch(e){if(o.signal.aborted)return interrupted();return fail('blocked',clip(redact(String((e as Error).message||e).split('\n')[0]),300));}
 finally{await ctx?.close().catch(()=>{});}
}
/** A page of the system under test worth exploring: same origin, not a login page. */
/** Address without query strings (also inside a hash route): tokens and filters do not make a different page. */
const address=(u:string)=>{try{const x=new URL(u);return x.origin+x.pathname.replace(/\/$/,'')+x.hash.split('?')[0];}catch{return u;}};
const ownPage=(u:string,base:string)=>{try{const x=new URL(u),b=new URL(base);return x.origin===b.origin&&!/\/(login|signin|sign-in|logout)\b/i.test(x.pathname);}catch{return false;}};
/** Test files for upload steps: images and PDFs carry a line of text with the run tag, so recognition can be checked. */
function fileMaker(browser:Browser,dir:string,runTag:string):MakeFile{
 let seq=0;
 return async(format,i)=>{
  await fs.mkdir(dir,{recursive:true});const f=format.toLowerCase().replace(/^\./,'').replace('jpeg','jpg');const n=++seq;
  const text=runTag+' 测试文件'+n+' 发票号码 2025'+String(1000+n)+' 金额 '+(100+n)+'.50';const name='test-'+runTag+'-'+n+'.'+(['png','jpg','pdf','txt','xlsx'].includes(f)?f:'txt');const file=path.join(dir,name);
  if(f==='txt'||!['png','jpg','pdf','xlsx'].includes(f)){await fs.writeFile(file,text+'\n');return {path:file,name,text};}
  if(f==='xlsx'){const {default:ExcelJS}=await import('exceljs');const wb=new ExcelJS.Workbook();wb.addWorksheet('Sheet1').addRows([['说明','金额'],[text,100+n]]);await wb.xlsx.writeFile(file);return {path:file,name,text};}
  const pg=await browser.newPage({viewport:{width:900,height:300}});
  try{await pg.setContent('<body style="margin:0;background:#fff"><div style="padding:60px 50px;font:36px/1.6 PingFang SC,Microsoft YaHei,sans-serif;color:#111">'+text.replace(/[&<>]/g,'')+'</div></body>');
   if(f==='pdf')await pg.pdf({path:file,width:'900px',height:'300px'});else await pg.screenshot({path:file,type:f==='jpg'?'jpeg':'png'});}
  finally{await pg.close().catch(()=>{});}
  return {path:file,name,text};
 };
}
const roleNames:Record<string,string>={button:'按钮',dialog:'弹窗',textbox:'输入框',link:'链接',menuitem:'菜单项',checkbox:'复选框',radio:'单选项',tab:'标签页',option:'选项',heading:'标题',img:'图片',listitem:'列表项',combobox:'下拉框',switch:'开关',status:'提示',alert:'提示',row:'行',cell:'单元格'};
/** Case content that a path belongs to: editing the case makes its path stale. */
export const caseDigest=(c:Case)=>createHash('sha256').update(JSON.stringify([c.title,c.preconditions,c.instructions,c.expectations.map(e=>e.text)])).digest('hex').slice(0,16);
// A path stores RUN_TAG where this run's tag was, so the next run creates its own data.
const swap=(op:Op,from:string,to:string):Op=>{const r=(v?:string)=>v===undefined?v:v.split(from).join(to);return {...op,value:r(op.value),why:r(op.why)!,target:op.target&&{...op.target,value:r(op.target.value)!,name:r(op.target.name)},evidence:op.evidence&&{...op.evidence,value:r(op.evidence.value),name:r(op.evidence.name),contains:r(op.evidence.contains)}};};
const untag=(op:Op,tag:string)=>swap(op,tag,'{{RUN_TAG}}');
const retag=(op:Op,tag:string)=>swap(op,'{{RUN_TAG}}',tag);
const destructive=(c:Case)=>/删除|清空|移除/.test(c.title+' '+c.instructions);
export const label:Record<Verdict['status'],string>={passed:'通过',failed:'不符合',outdated:'用例需更新',unverifiable:'无法验证',review:'待确认'};
function verdictsOnly(c:Case,steps:StepResult[],reason:string,status:'unverifiable'):CaseResult{
 const verdicts:Verdict[]=c.expectations.map(e=>({id:e.id,text:e.text,status,reason:clip(redact(reason),400)}));
 for(const v of verdicts)steps.push({id:'v-'+v.id,stepId:'v-'+v.id,description:'预期 '+v.id+'：'+v.text,action:'verify',expectationId:v.id,status:'manual',durationMs:0,error:'无法验证：'+v.reason} as StepResult);
 return {test:c,status:'blocked',outcome:'unverifiable',error:'无法验证：'+clip(reason,300),source:'planned' as any,attempts:[{index:0,steps,status:'blocked',error:'无法验证：'+clip(reason,300)}],verdicts} as any;
}
const caseView=(c:Case)=>({id:c.id,module:c.module,title:c.title,preconditions:c.preconditions,instructions:c.instructions,expectations:c.expectations});
const stepView=(s:StepResult)=>({do:s.description,result:s.status,error:s.error,detail:s.action==='upload'?s.inputValue:undefined});
const recent=(net:Net[])=>net.slice(-40).map(n=>({method:n.method,url:clip(n.url,160),status:n.status,body:n.body?clip(n.body,300):undefined,reply:n.reply?clip(n.reply,400):undefined}));
/** Request bodies are kept only with credentials masked (JSON fields and form fields named like secrets). */
const maskBody=(raw:string)=>redact(raw).replace(/("(?:password|passwd|pwd|token|accessToken|refreshToken|secret|apiKey|api_key|authorization|captcha|verifyCode)"\s*:\s*")[^"]*"/gi,'$1[REDACTED]"').replace(/(^|&)((?:password|passwd|pwd|token|secret|captcha)=)[^&]*/gi,'$1$2[REDACTED]');
async function observe(page:Page){
 const snapshot=await pageSnapshot(page).catch(()=>'');const text=await page.locator('body').innerText().catch(()=>'');
 const images=await page.evaluate(()=>{const im=[...document.images].filter(i=>i.complete);return {total:im.length,broken:im.filter(i=>i.naturalWidth===0).length,distinct:new Set(im.map(i=>i.currentSrc||i.src)).size};}).catch(()=>undefined);
 return {url:safeURL(page.url()),title:await page.title().catch(()=>''),text:clip(redact(text),5000),images,snapshot:clip(snapshot,14000)};
}
async function ask(rules:string,context:unknown,env:NodeJS.ProcessEnv){
 const prompt=rules+'\n'+JSON.stringify(context);
 try{return await askJSON(prompt,[],env);}
 catch(e){if(!(e instanceof SyntaxError)&&!/JSON/.test(String((e as Error).message)))throw e;return askJSON(prompt+'\n\n上次的回复不是一个合法的 JSON 对象。这次只返回一个 JSON 对象，不要任何其他文字。',[],env);}
}
function sanitize(raw:unknown):Op[]{
 if(!Array.isArray(raw))return [];
 return raw.filter((x:any)=>x&&['click','fill','select','press','hover','goto','wait','scroll','check','upload'].includes(x.do)).slice(0,MAX_OPS).map((x:any)=>({do:x.do,count:typeof x.count==='number'?Math.max(1,Math.min(10,Math.floor(x.count))):undefined,expectation:typeof x.expectation==='string'?x.expectation.slice(0,20):undefined,evidence:x.evidence&&typeof x.evidence==='object'?{kind:x.evidence.kind,value:x.evidence.value===undefined?undefined:String(x.evidence.value).slice(0,300),role:x.evidence.role?String(x.evidence.role):undefined,name:x.evidence.name?String(x.evidence.name).slice(0,200):undefined,status:typeof x.evidence.status==='number'?x.evidence.status:undefined,checked:typeof x.evidence.checked==='boolean'?x.evidence.checked:undefined,index:typeof x.evidence.index==='number'?Math.max(0,Math.floor(x.evidence.index)):undefined,broken:typeof x.evidence.broken==='boolean'?x.evidence.broken:undefined,distinct:typeof x.evidence.distinct==='boolean'?x.evidence.distinct:undefined,contains:x.evidence.contains?String(x.evidence.contains).slice(0,300):undefined,returns:x.evidence.returns?String(x.evidence.returns).slice(0,300):undefined,disabled:typeof x.evidence.disabled==='boolean'?x.evidence.disabled:undefined,accept:x.evidence.accept?String(x.evidence.accept).slice(0,200):undefined,multiple:typeof x.evidence.multiple==='boolean'?x.evidence.multiple:undefined}:undefined,target:x.target&&typeof x.target.value==='string'?{by:['ref','role','text','label','placeholder'].includes(x.target.by)?x.target.by:'text',value:String(x.target.value).slice(0,200),name:x.target.name?String(x.target.name).slice(0,200):undefined}:undefined,value:x.value===undefined?undefined:String(x.value).slice(0,2000),why:clip(String(x.why||x.do),120)}));
}
function locate(page:Page,t:Target):Locator{
 if(t.by==='ref')return page.locator('aria-ref='+t.value);
 if(t.by==='locator')return page.locator(t.value);
 if(t.by==='role')return page.getByRole(t.value as any,t.name?{name:t.name}:{});
 if(t.by==='label')return page.getByLabel(t.value);
 if(t.by==='placeholder')return page.getByPlaceholder(t.value);
 return page.getByText(t.value);
}
/** One planned step: the first visible match, safety rules first, a screenshot after. */
async function perform(page:Page,op:Op,n:number,dir:string,folder:string,makeFile?:MakeFile):Promise<StepResult>{
 const started=Date.now();const sr:StepResult={id:'s'+(n+1),stepId:'s'+(n+1),description:op.why,action:op.do,status:'passed',durationMs:0} as StepResult;
 try{
  if(op.do==='goto'){const u=new URL(op.value||'/',page.url());if(u.origin!==new URL(page.url()).origin)throw Object.assign(Error('不打开被测系统以外的地址'),{blocked:true});await page.goto(u.href,{waitUntil:'domcontentloaded',timeout:30000});}
  else if(op.do==='wait'){if(op.target)await locate(page,op.target).first().waitFor({timeout:15000});else await page.waitForTimeout(Math.min(15,Number(op.value)||2)*1000);}
  else if(op.do==='scroll'){if(op.target)await locate(page,op.target).first().hover({timeout:8000});await page.mouse.wheel(0,Number(op.value)||800);}
  else if(op.do==='press'&&!op.target)await page.keyboard.press(String(op.value||'Enter'));
  else if(op.do==='upload'){
   if(!makeFile)throw Error('这次执行不能上传文件');
   const files=[];for(let i=0;i<(op.count||1);i++)files.push(await makeFile(String(op.value||'png'),i));
   // A file input is filled directly; a button or drop area is clicked and its file chooser answered, never shown.
   let input:Locator|undefined;
   if(op.target){const t=locate(page,op.target).first();if(await t.evaluate(el=>el instanceof HTMLInputElement&&el.type==='file').catch(()=>false))input=t;}
   let accept='',multiple=false;
   if(input){accept=await input.getAttribute('accept')||'';multiple=await input.evaluate(el=>(el as HTMLInputElement).multiple);await input.setInputFiles(files.map(f=>f.path));}
   else{
    const chooser=page.waitForEvent('filechooser',{timeout:8000}).catch(()=>undefined);
    if(op.target)await locate(page,op.target).first().click({timeout:10000});
    const fc=await chooser;
    if(fc){accept=await fc.element().getAttribute('accept').catch(()=>null)||'';multiple=fc.isMultiple();await fc.setFiles(multiple?files.map(f=>f.path):files[0].path);}
    else{const any=page.locator('input[type=file]').first();if(!await any.count())throw Error('点击后没有出现文件选择，页面上也没有文件输入框');accept=await any.getAttribute('accept')||'';multiple=await any.evaluate(el=>(el as HTMLInputElement).multiple);await any.setInputFiles(files.map(f=>f.path));}
   }
   sr.inputValue=clip('上传 '+files.map(f=>f.name+(f.text?'（内容：'+f.text+'）':'')).join('、')+'；上传框允许的格式：'+(accept||'未限制')+'；'+(multiple?'可以多选':'只能单选')+(files.length>1&&!multiple?'，只交了第 1 个':''),400);
  }
  else{
   if(!op.target)throw Error('这一步没有目标元素');
   let t=locate(page,op.target);const count=await t.count();if(!count)throw Error('页面上找不到「'+describe(op.target)+'」');
   if(op.target.by==='ref'){(sr as any).locator=(await durableTarget(page,op.target.value).catch(()=>undefined))?.target.value;
    if(!(sr as any).locator){const a=await t.first().evaluate(el=>({text:((el as HTMLElement).innerText||'').trim(),ph:el.getAttribute('placeholder')||'',label:el.getAttribute('aria-label')||''})).catch(()=>undefined);
     for(const sel of a?[a.label&&'[aria-label="'+a.label.replace(/"/g,'\\"')+'"]',a.ph&&'[placeholder="'+a.ph.replace(/"/g,'\\"')+'"]',a.text&&a.text.length<=60&&'text="'+a.text.replace(/"/g,'\\"')+'"']:[])if(sel&&await page.locator(sel).count().catch(()=>0)===1){(sr as any).locator=sel;break;}}}
   // Prefer a visible match when the description fits several elements.
   let picked=t.first();for(let i=0;i<Math.min(count,8);i++){if(await t.nth(i).isVisible().catch(()=>false)){picked=t.nth(i);break;}}t=picked;
   if(op.do==='click'||op.do==='press'){const name=(await t.evaluate(el=>(el.getAttribute('aria-label')||(el as HTMLElement).innerText||el.getAttribute('title')||'').trim().slice(0,60)).catch(()=>''))||op.target.name||op.target.value;
    // A clear icon inside an input only empties the input; anything else named like that is refused.
    const inputClear=/^(清空|清除)$/.test(name.replace(/\s/g,''))&&await t.evaluate(el=>!!el.closest('[class*="input"],[class*="search"]')).catch(()=>false);
    if(forbidden.test(name.replace(/\s/g,''))&&!inputClear)throw Object.assign(Error('「'+name+'」属于禁止操作'),{blocked:true});}
   if(op.do==='click')await clickRevealing(t,10000);else if(op.do==='fill'){const v=op.value||'';if(/^[/@#＠]/.test(v)||v.length<=2){await t.fill('',{timeout:10000});await t.pressSequentially(v,{delay:60,timeout:10000});}else await t.fill(v,{timeout:10000});}else if(op.do==='select')await t.selectOption(op.value||'',{timeout:10000});
   else if(op.do==='hover')await t.hover({timeout:10000});else await t.press(String(op.value||'Enter'),{timeout:10000});
   if(op.do==='fill')sr.inputValue=/password|密码/i.test(op.why+describe(op.target))?'******':op.value;}
  await waitForSettled(page,6000);
 }catch(e){
  sr.status=(e as any).blocked?'blocked':'failed';sr.error=clip(redact(String((e as Error).message||e).replace(/\u001b\[[0-9;]*m/g,'').split('\n')[0]),240);}
 sr.durationMs=Date.now()-started;
 const file=path.join(dir,'step-'+(n+1)+'.png');await page.screenshot({path:file,mask:[page.locator('input[type=password]')],timeout:5000}).then(()=>{sr.screenshot=path.join(folder,'attempt-0','step-'+(n+1)+'.png');},()=>{});
 return sr;
}
/** A check the model asks for while the state is on the page: the platform checks the evidence now. */
async function checkNow(page:Page,op:Op,net:Net[],n:number,checks:Map<string,Check[]>,done:StepResult[]=[]):Promise<StepResult>{
 const id=op.expectation||'';const r=op.evidence?await verify(page,op.evidence,net,done.filter(x=>x.action==='upload'&&x.status==='passed').map(x=>String(x.inputValue||''))):{ok:false,note:'没有给出要核对的证据'};
 if(id){const list=checks.get(id)||[];list.push({...r,evidence:op.evidence!});checks.set(id,list);}
 return {id:'s'+(n+1),stepId:'s'+(n+1),description:op.why||'核对 '+id,action:'expect',expectationId:id||undefined,status:r.ok?'passed':op.evidence?.kind==='visual'?'manual':'failed',durationMs:0,error:r.ok?undefined:r.note,inputValue:r.ok?r.note:undefined} as StepResult;
}
const describe=(t:Target)=>t.by==='role'?t.value+(t.name?'「'+t.name+'」':''):t.by==='ref'?'元素 '+t.value:t.value;
/** Checks a verdict's evidence against the live page and the API responses seen during the case. */
async function verify(page:Page,ev:Evidence|undefined,net:Net[],uploads:string[]=[]):Promise<{ok:boolean;note:string}>{
 if(!ev||typeof ev!=='object')return {ok:false,note:'没有给出可核对的证据'};
 const values=await page.evaluate(()=>[...document.querySelectorAll('input:not([type=password]),textarea')].map(e=>(e as HTMLInputElement).value).join(' ')).catch(()=>'');
 const text=((await page.locator('body').innerText().catch(()=>''))+' '+values).replace(/\s+/g,'');const v=String(ev.value||'').replace(/\s+/g,'');
 switch(ev.kind){
  case 'text':{if(!v||!text.includes(v))return {ok:false,note:'页面上找不到「'+clip(String(ev.value||''),40)+'」'};
   const nav=(await page.evaluate(()=>[...document.querySelectorAll('nav,[role=navigation],[role=menubar],.ant-menu,.el-menu')].map(e=>(e as HTMLElement).innerText).join(' ')).catch(()=>'')).replace(/\s+/g,'');
   const count=(t:string)=>t.split(v).length-1;if(count(text)<=count(nav))return {ok:false,note:'「'+clip(ev.value!,40)+'」只出现在导航菜单里，不能证明页面内容'};
   return {ok:true,note:'页面上有「'+clip(ev.value!,40)+'」'};}
  case 'absent-text':return v&&!text.includes(v)?{ok:true,note:'页面上确实没有「'+clip(ev.value!,40)+'」'}:{ok:false,note:'页面上其实有「'+clip(String(ev.value||''),40)+'」'};
  case 'element':{if(!ev.role)return {ok:false,note:'元素证据缺少角色'};const l=page.getByRole(ev.role as any,ev.name?{name:ev.name}:{});const n=await l.count().catch(()=>0);let vis=false;let hit:Locator|undefined;
   if(typeof ev.index==='number'){const x=l.nth(ev.index);vis=ev.index<n&&await x.isVisible().catch(()=>false);if(vis)hit=x;}else for(let i=0;i<Math.min(n,5)&&!vis;i++){vis=await l.nth(i).isVisible().catch(()=>false);if(vis)hit=l.nth(i);}
   if(vis&&hit&&typeof ev.checked==='boolean'){const on=await hit.isChecked().catch(()=>null);const what='第 '+((ev.index??0)+1)+' 个'+(ev.name?'「'+clip(ev.name,30)+'」':'')+(roleNames[ev.role]||ev.role);if(on===null)return {ok:false,note:what+'不能勾选'};return on===ev.checked?{ok:true,note:what+(on?'已勾选':'未勾选')}:{ok:false,note:what+(on?'其实已勾选':'其实未勾选')};}
   if(vis&&hit&&typeof ev.disabled==='boolean'){const off=await hit.isDisabled().catch(()=>false);const what=(ev.name?'「'+clip(ev.name,30)+'」':'')+(roleNames[ev.role]||ev.role);return off===ev.disabled?{ok:true,note:what+(off?'是禁用的':'可以点击')}:{ok:false,note:what+(off?'其实是禁用的':'其实可以点击')};}
   const what=(ev.name?'「'+clip(ev.name,30)+'」':'')+(roleNames[ev.role]||ev.role);
   return vis?{ok:true,note:'页面上看得到'+what}:{ok:false,note:'页面上找不到'+what};}
  case 'url':return v&&page.url().includes(String(ev.value))?{ok:true,note:'网址包含 '+clip(ev.value!,60)}:{ok:false,note:'网址里没有 '+clip(String(ev.value||''),60)};
  case 'network':{const hit=net.filter(n=>v&&n.url.includes(String(ev.value)));const want=ev.contains?String(ev.contains).replace(/\s+/g,''):'';
   const back=ev.returns?String(ev.returns).replace(/\s+/g,''):'';
   const carried=hit.filter(n=>(!want||(n.body||'').replace(/\s+/g,'').includes(want))&&(!back||(n.reply||'').replace(/\s+/g,'').includes(back)));const ok=carried.some(n=>ev.status===undefined||n.status===ev.status);
   if(ok)return {ok:true,note:'接口 '+clip(ev.value!,60)+(want?' 的请求里带着「'+clip(String(ev.contains),40)+'」':'')+(back?' 的返回里有「'+clip(String(ev.returns),40)+'」':'')+'，返回 '+[...new Set(carried.map(n=>n.status))].join('/')};
   return {ok:false,note:!hit.length?'没有看到接口 '+clip(String(ev.value||''),60):(want||back)&&!carried.length?'接口 '+clip(ev.value!,60)+(want?' 的请求里没有「'+clip(String(ev.contains),40)+'」':' 的返回里没有「'+clip(String(ev.returns),40)+'」'):'接口 '+clip(ev.value!,60)+' 实际返回 '+[...new Set(hit.map(n=>n.status))].join('/')};}
  case 'upload':{if(!uploads.length)return {ok:false,note:'这条用例没有上传过文件'};
   const fits=uploads.filter(u=>(!ev.accept||u.replace(/\s+/g,'').includes(String(ev.accept).replace(/\s+/g,'')))&&(typeof ev.multiple!=='boolean'||u.includes(ev.multiple?'可以多选':'只能单选')));
   return fits.length?{ok:true,note:'上传时记录到：'+clip(fits[0].replace(/^.*?；/,''),120)}:{ok:false,note:'上传记录里没有'+(ev.accept?'允许「'+clip(String(ev.accept),40)+'」':'')+(typeof ev.multiple==='boolean'?(ev.multiple?'可以多选':'只能单选'):'')+'的上传框'};}
  case 'images':{const r=await page.evaluate(()=>{const im=[...document.images].filter(i=>i.complete&&getComputedStyle(i).display!=='none'&&i.width>=24);return {total:im.length,broken:im.filter(i=>i.naturalWidth===0).map(i=>i.getAttribute('src')||'').slice(0,5),distinct:new Set(im.map(i=>i.currentSrc||i.src)).size};}).catch(()=>({total:0,broken:[] as string[],distinct:0}));
   if(!r.total)return {ok:false,note:'页面上没有图片'};
   if(typeof ev.distinct==='boolean'){const all=r.distinct===r.total;const note=r.total+' 张图片里有 '+r.distinct+' 种不同的图片';return all===ev.distinct?{ok:true,note}:{ok:false,note:'核对不上：'+note};}
   const bad=r.broken.length>0;const note=r.total+' 张图片'+(bad?'，加载失败的有：'+r.broken.map(x=>clip(x,40)).join('、'):'都加载成功');
   return (ev.broken??false)===bad?{ok:true,note}:{ok:false,note:'核对不上：'+note};}
  case 'visual':return {ok:false,note:'只能看图判断，需要人工确认'};
  default:return {ok:false,note:'证据类型不认识'};
 }
}
