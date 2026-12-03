// Cases as Playwright scripts. Generation: each case goes to Playwright's generator agent (in an AI 助手 conversation,
// so approvals and screenshots show there), which performs it in the browser and writes tests/generated/case-<id>.spec.ts;
// a failing script gets at most two healer passes that may not touch assertions. Regression: confirmed scripts run with
// `playwright test`, one screenshot per step, and the result becomes a report in the platform's usual format.
import fs from 'node:fs/promises';
import path from 'node:path';
import {chromium} from '@playwright/test';
import type {Case} from './schema.js';
import type {CaseResult,StepResult} from './report.js';
import {writeReport} from './report.js';
import {login} from './login.js';
import type {LoginConfig} from './login-settings.js';
import type {ChatAgents,Session} from './chat-agent.js';
import {saveStartPage,startPage,caseSpecPath,specSteps,instrumentSpec,runConfig,runSpecs,runTests,recordRun,prepareWorkspace,type Workspace} from './pw-agents.js';

export const MAX_GENERATE=20,MAX_HEALS=2;
export type GenOutcome={caseId:string;file?:string;status:'passed'|'failed'|'not-written'|'stopped';error?:string;heals:number};

function casePrompt(c:Case,file:string){
 return ['为下面这条测试用例生成 Playwright 测试脚本，写到 '+file+'（只能写这个文件）。','',
  '用例 '+c.id+'「'+c.title+'」（模块：'+c.module+'）',
  c.preconditions?'前置条件：'+c.preconditions:'',
  '操作说明：\n'+c.instructions,
  '预期：\n'+c.expectations.map(e=>e.id+'：'+e.text).join('\n'),'',
  '要求：',
  '1. 先用 generator_setup_page 打开页面，按操作说明在浏览器里实际做一遍，看清每一步的真实页面，再写测试。',
  '2. 用 generator_write_test 写完整测试，fileName 写 '+path.basename(file)+'。每一步写成 test.step(\'中文描述\', async () => { … })，描述写用户能照着做的操作。',
  '3. 每条预期写一个断言步骤，标题以「断言 '+c.expectations[0].id+'：」这样的格式开头，里面用 expect 检查页面上看得到的结果（文字、元素、数量、输入值、网址）。',
  '4. 只能靠看图判断的预期（颜色、图标样式、布局），写成 test.step(\'断言 Ex（需人工确认）：…\', async () => {})，里面不写 expect。',
  '5. 不能改预期的意思。页面和用例不一致时，照预期写断言，让它如实失败，并在回复里说明不一致的地方。',
  '6. 需要新建数据时，名称里带本次运行的标记：const tag = \'RL\' + Date.now().toString(36).slice(-6).toUpperCase();。只操作测试自己新建的数据，不删除、不修改系统里原有的记录。',
  '7. 断言针对具体的那条记录（用它的完整名称），或者检查列表条数的变化，不要用几条记录共有的开头文字。',
  '8. 不要把系统里本来就有、会随时间或别人操作变化的数据写进断言：相对时间（4天前、刚刚）、日期时间、总数或计数（2/2、共 7 条）、别的会话或记录的标题。要检查列表时，断言它存在且至少有一条（toHaveCount 不写死数字，改用 expect(列表项).not.toHaveCount(0)），或者断言测试自己新建的那条。平台检查到这类断言会拒收。',
  '9. 写完用 test_run 运行一次。失败时先判断是脚本写错还是系统真的不符合预期：脚本错就修，系统问题就保留失败并说明。'].filter(x=>x!=='').join('\n');
}
function healPrompt(c:Case,file:string,error:string){
 return ['测试 '+file+'（用例 '+c.id+'）运行失败：'+error.slice(0,600),'',
  '先用 read_test 读出文件，再用 test_debug 或 browser_snapshot 看失败时的页面。',
  '只能改定位方式和等待（例如换成更准的 getByRole/getByText、等待元素出现、等加载结束），不能改任何断言步骤的标题、数量、顺序，也不能改 expect 的判断方式和期望值；平台会检查，改了会被拒绝。',
  '如果是系统真的不符合预期，不要改，直接说明原因。改好后用 generator_write_test 写回完整代码，再用 test_run 运行。'].join('\n');
}
const lastSay=(s:Session)=>[...s.entries].reverse().find(e=>e.kind==='assistant'||e.kind==='error') as {text?:string}|undefined;

/** Generates scripts for up to MAX_GENERATE cases in one conversation, one after another. */
export async function generateScripts(o:{chats:ChatAgents;session:Session;w:Workspace;cases:Case[];signal:AbortSignal;onCase:(r:GenOutcome)=>Promise<void>}){
 const out:GenOutcome[]=[];
 for(const c of o.cases.slice(0,MAX_GENERATE)){
  if(o.signal.aborted){out.push({caseId:c.id,status:'stopped',heals:0});await o.onCase(out.at(-1)!);continue;}
  const target=caseSpecPath(o.w,c.id);const ids=c.expectations.map(e=>e.id);
  // An old script of the case is not a starting point: the generator writes it again from the case.
  await fs.rm(target.abs,{force:true});
  o.session.caseTarget={caseId:c.id,file:target.rel,expectationIds:ids};
  await o.chats.sendAndWait(o.session,casePrompt(c,target.rel),'generator',o.signal);
  let code=await fs.readFile(target.abs,'utf8').catch(()=>undefined);
  if(code===undefined){const r:GenOutcome={caseId:c.id,status:o.signal.aborted?'stopped':'not-written',error:(lastSay(o.session)?.text||'没有写出脚本').slice(0,400),heals:0};out.push(r);await o.onCase(r);continue;}
  // The platform runs it once more itself: the outcome recorded is the platform's, not the model's account of it.
  let result=await runOne(o.w,target.rel,o.signal);let heals=0;
  while(result.status==='failed'&&heals<MAX_HEALS&&!o.signal.aborted){
   heals++;o.session.caseTarget={caseId:c.id,file:target.rel,expectationIds:ids,previous:code};
   await o.chats.sendAndWait(o.session,healPrompt(c,target.rel,result.error||'失败'),'healer',o.signal);
   const next=await fs.readFile(target.abs,'utf8').catch(()=>code!);if(next===code)break;code=next;result=await runOne(o.w,target.rel,o.signal);
  }
  const r:GenOutcome={caseId:c.id,file:target.rel,status:o.signal.aborted?'stopped':result.status==='passed'?'passed':'failed',error:result.error,heals};out.push(r);await o.onCase(r);
 }
 o.session.caseTarget=undefined;await o.chats.release(o.session);
 return out;
}
async function runOne(w:Workspace,file:string,signal:AbortSignal){
 await runTests(w,[file],signal);const runs=await recordRun(w);const r=runs.find(x=>x.file===file);
 return {status:r?.status==='passed'?'passed' as const:'failed' as const,error:r?.error||(r?undefined:'测试没有运行（可能有语法错误）')};
}

/** Logs in with the project's login (captcha handling included) and saves the state the scripts start from. */
export async function freshLogin(w:Workspace,baseURL:string,config:LoginConfig|undefined,env:NodeJS.ProcessEnv){
 if(!config?.enabled)return;
 const browser=await chromium.launch({headless:true,channel:'chromium'});
 try{const page=await (await browser.newContext({viewport:{width:1440,height:900}})).newPage();await login(page,config,baseURL,async()=>{},env);
  await fs.mkdir(path.dirname(w.state),{recursive:true});await page.context().storageState({path:w.state});await fs.chmod(w.state,0o600).catch(()=>{});await saveStartPage(w,page.url());}
 finally{await browser.close();}
}

/** Runs confirmed case scripts once; writes report.json and index.html into reportDir in the usual report format. */
export async function runCaseScripts(o:{w:Workspace;baseURL:string;anySite?:boolean;cases:Case[];files:Record<string,string>;reportDir:string;runId:string;signal:AbortSignal}){
 await prepareWorkspace(o.w,o.baseURL,{anySite:o.anySite});
 const runDir=path.join(o.w.tests,'runs',o.runId);await fs.mkdir(runDir,{recursive:true});
 const byFile=new Map<string,Case>();
 for(const c of o.cases){const src=path.join(o.w.dir,o.files[c.id]);const name=path.basename(src);byFile.set(name,c);await fs.writeFile(path.join(runDir,name),instrumentSpec(await fs.readFile(src,'utf8')));}
 const config=await runConfig(o.w,o.baseURL,o.runId,{anySite:o.anySite});const started=Date.now();
 const {output}=await runSpecs(o.w,config,o.signal);
 let json:any;try{json=JSON.parse(await fs.readFile(path.join(o.w.dir,'runs',o.runId+'.json'),'utf8'));}catch{}
 await fs.mkdir(o.reportDir,{recursive:true});
 const results:CaseResult[]=[];const seen=new Set<string>();
 const specs:any[]=[];const walk=(s:any)=>{for(const x of s.specs||[])specs.push(x);for(const c of s.suites||[])walk(c);};for(const s of json?.suites||[])walk(s);
 let index=0;
 for(const spec of specs){const c=byFile.get(path.basename(String(spec.file)));if(!c||seen.has(c.id))continue;seen.add(c.id);index++;
  const folder=String(index).padStart(3,'0');const t=spec.tests?.[0];const r=t?.results?.at(-1);
  const titles=specSteps(await fs.readFile(path.join(runDir,path.basename(String(spec.file))),'utf8').then(x=>x.replace(/__rlStep\(/g,'test.step(')),c.expectations.map(e=>e.id));
  const top=(r?.steps||[]).filter((x:any)=>x.category==='test.step'||x.category===undefined);
  const shots=new Map<number,string>();for(const a of r?.attachments||[]){const m=/^rl-shot:(\d+)$/.exec(String(a.name));if(m&&a.path){const rel=folder+'/attempt-0/step-'+m[1]+'.png';await fs.mkdir(path.join(o.reportDir,folder,'attempt-0'),{recursive:true});await fs.copyFile(a.path,path.join(o.reportDir,rel)).then(()=>shots.set(Number(m[1]),rel),()=>{});}}
  const steps:StepResult[]=titles.map((st,i)=>{const ran=top[i];const err=ran?.error?.message?clean(ran.error.message):undefined;
   const status=st.manual?'manual':!ran?'skipped':err?'failed':'passed';
   return {id:st.id,stepId:st.id,description:st.text,action:st.kind==='assertion'?(st.manual?'manualCheck':'expect'):'step',expectationId:st.expectationId,status,durationMs:ran?.duration||0,error:err||(st.manual?'需人工确认：这条预期要看图判断，脚本不自动检查':undefined),screenshot:shots.get(i+1)};});
  const failed=t?.status==='unexpected'||r?.status==='failed'||r?.status==='timedOut';const error=failed?clean(r?.errors?.[0]?.message||r?.error?.message||steps.find(s=>s.status==='failed')?.error||'失败'):undefined;
  let trace:string|undefined;const tr=(r?.attachments||[]).find((a:any)=>a.name==='trace'&&a.path);if(tr){trace=folder+'/attempt-0/trace.zip';await fs.mkdir(path.join(o.reportDir,folder,'attempt-0'),{recursive:true});await fs.copyFile(tr.path,path.join(o.reportDir,trace)).catch(()=>{trace=undefined;});}
  const status=o.signal.aborted&&!r?'interrupted':failed?'failed':r?.status==='skipped'?'blocked':'passed';
  results.push({test:c,status,error,source:'workspace',attempts:[{index:0,steps,status,error,trace}]});
 }
 const missing=o.cases.filter(c=>!seen.has(c.id));
 // A script that did not run at all (syntax error, stopped before it) is listed with the runner output's reason.
 for(const c of missing)if(!o.signal.aborted)results.push({test:c,status:'blocked',error:clean(/Error: (.+)/.exec(output)?.[1]||'脚本没有运行'),attempts:[]});
 const report={engine:'playwright',id:path.basename(o.reportDir),baseURL:o.baseURL,createdAt:new Date().toISOString(),durationMs:Date.now()-started,stopped:o.signal.aborted,
  abortedReason:o.signal.aborted?'用户已停止执行，剩余用例未执行':undefined,total:o.cases.length,unexecuted:o.signal.aborted?missing.map(c=>({id:c.id,title:c.title,origin:c.origin})):[],results};
 await fs.writeFile(path.join(o.reportDir,'report.json'),JSON.stringify(report,null,2));await writeReport(o.reportDir,report);
 await fs.rm(runDir,{recursive:true,force:true}).catch(()=>{});
 return report;
}
const clean=(s:string)=>String(s).replace(/\u001b\[[0-9;]*m/g,'').split('\n').filter(l=>l.trim()).slice(0,4).join(' ').slice(0,600);
