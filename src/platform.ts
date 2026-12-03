import 'dotenv/config';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID,timingSafeEqual} from 'node:crypto';
import {spawn,type ChildProcess} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import cron from 'node-cron';
import {z} from 'zod';
import JSZip from 'jszip';
import {configSchema,type Config} from './schema.js';
import {importCases} from './excel.js';
import {semanticImport} from './model.js';
import {sample} from './sample.js';
import {seedDemo,DEMO_SEED_NAME} from './demo-seed.js';
import {LoginSettings,loginInputSchema,type LoginConfig} from './login-settings.js';
import {preserveStoppedReport} from './stopped-report.js';
import {ModelSettings} from './model-settings.js';
import {localOcrStatus} from './local-ocr.js';
import {ScriptLibrary,shotFolder,caseDigest,type Library} from './script-library.js';
import type {ExploreResult} from './explore.js';
import {caseSchema,validatePlan,type Case} from './schema.js';
import {ChatAgents,FREE,toolGroups} from './chat-agent.js';
import {generateScripts,runCaseScripts,freshLogin,MAX_GENERATE} from './case-scripts.js';
import {runAiCases} from './ai-case-run.js';
import {specSteps} from './pw-agents.js';
import {CaseAssets,runnable,numbered,type CaseSpec,exploreCandidates,caseSteps,stepsToCase,type AssetCase} from './case-assets.js';
import {agentModes,listScripts,runTests,recordRun,prepareWorkspace,portableConfig,testPath,specPath,type AgentMode} from './pw-agents.js';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const inputSchema=z.object({login:loginInputSchema.optional(),name:z.string().trim().min(1).max(100),baseURL:z.url().refine(s=>/^https?:/.test(s)),extensionPath:z.string().default(''),sourceDir:z.string().default(''),explore:z.boolean().default(false),exploreAfterCases:z.boolean().default(false),runMode:z.enum(['cases','explore']).default('cases'),exploreSettings:z.object({writes:z.boolean().default(true),cleanup:z.boolean().default(true),maxPages:z.number().int().min(1).max(200).default(30),maxScenariosPerPage:z.number().int().min(0).max(30).default(10),tokenBudget:z.number().int().min(100000).max(20000000).default(3000000),aiQuota:z.number().int().min(0).max(50).default(10)}).default({writes:true,cleanup:true,maxPages:30,maxScenariosPerPage:10,tokenBudget:3000000,aiQuota:10}),cron:z.string().default(''),timezone:z.string().default('Asia/Shanghai'),scheduleEnabled:z.boolean().default(false),
 // How cases become automation: 'playwright' = a Playwright script per case (generated, reviewed, replayed); 'steps' = the older platform step plans.
 scriptEngine:z.enum(['playwright','steps']).default('playwright'),
 // How 开始执行 runs cases: 'ai' = the model tests each case, guided by it (src/ai-case-run.ts); 'steps' = the older step runner.
 executor:z.enum(['ai','steps']).default('ai')}).strict();
/** Project input without the retired A/B mode field, which older pages and API clients may still send. */
const projectInput=(raw:unknown)=>{if(raw&&typeof raw==='object'&&!Array.isArray(raw)){const {mode:_mode,...rest}=raw as Record<string,unknown>;return rest;}return raw;};
const executionSettingsSchema=inputSchema.pick({login:true,extensionPath:true,sourceDir:true,cron:true,timezone:true,scheduleEnabled:true});
const projectSettingsSchema=inputSchema.pick({name:true,baseURL:true}).extend({configuration:executionSettingsSchema.optional()});
type Project=Omit<z.infer<typeof inputSchema>,'login'|'runMode'|'exploreSettings'|'exploreAfterCases'|'scriptEngine'|'executor'>&Partial<Pick<z.infer<typeof inputSchema>,'runMode'|'exploreSettings'|'exploreAfterCases'|'scriptEngine'|'executor'>>&{login?:LoginConfig}&{id:string;createdAt:string;casesFile?:string;filename?:string;modules:string[];caseCount:number;demo?:boolean;seeded?:boolean;importNote?:string;importError?:string;fromChat?:{sessionId:string;requestId:string}};
type Job={id:string;projectId:string;projectName:string;kind?:'run'|'explore'|'generate'|'spec'|'ai';sessionId?:string;approval?:'ask'|'auto';note?:string;exploreAfterCases?:boolean;parentJobId?:string;exploreJobId?:string;exploreScope?:string[];batchId?:string;snapshot?:{caseId:string;source:'import'|'ai';versionId:string|null}[];caseIds?:string[];replan?:boolean;status:'queued'|'running'|'passed'|'failed'|'interrupted'|'cancelled'|'stopping'|'stopped';createdAt:string;startedAt?:string;finishedAt?:string;modules:string[];trigger:string;config:Config;reportDir?:string;batchDir?:string;stopRequestedAt?:string;error?:string;number?:number;summary?:JobSummary};
/** Outcome counts kept on the job, so lists and charts never re-read every report. */
type JobSummary={total:number;passed:number;failed:number;blocked:number;interrupted:number;unexecuted:number;unverifiable?:number;review?:number;outdated?:number;modules?:Record<string,{total:number;passed:number;failed:number;blocked:number}>;pages?:number;problems?:number;scenarios?:number;tokens?:number};
type State={projects:Project[];jobs:Job[];numbers?:Record<string,number>};
function fail(message:string,status=400):never{throw Object.assign(Error(message),{status});}
/** Projects whose cases are Playwright scripts. Existing projects without the field count as such; the demo projects keep step plans. */
const usesSpecs=(p:{demo?:boolean;seeded?:boolean;scriptEngine?:string})=>!p.demo&&!p.seeded&&(p.scriptEngine??'playwright')==='playwright';
/** A case script is runnable when confirmed and written for the case's current content. */
const specReady=(c:AssetCase,spec?:CaseSpec)=>!!spec&&spec.status==='confirmed'&&spec.digest===caseDigest(c);
/** Real projects run their cases AI-led (the default executor); the demo and seeded examples keep their step plans. */
const aiLed=(p:{demo?:boolean;seeded?:boolean;executor?:string})=>!p.demo&&!p.seeded&&(p.executor??'ai')==='ai';
function isConfirmedForRun(c:AssetCase,lib:Library,spec?:CaseSpec,specs=false,ai=false){
 // AI-led: an imported case runs unless excluded (no script to confirm); a case saved by the AI assistant or found by exploration once confirmed.
 if(ai)return c.source==='ai'?c.status==='confirmed':lib.workspace[c.id]?.status!=='excluded'&&spec?.status!=='excluded';
 if(specs)return (c.source!=='ai'||c.status!=='excluded')&&specReady(c,spec);
 const script=lib.workspace[c.id];
 if(script?.status==='excluded')return false;
 return c.source==='ai'?c.status==='confirmed':script?.status==='confirmed'&&!script.stale;
}
type JobLike={projectId:string;kind?:string;status:string;exploreAfterCases?:boolean};
// An explicit per-run choice takes precedence over the default on legacy jobs.
export function shouldExploreAfter(job:JobLike,project:{id:string;demo?:boolean;exploreAfterCases?:boolean},jobs:JobLike[]){
 return job.kind!=='explore'&&['passed','failed'].includes(job.status)&&!!(job.exploreAfterCases??project.exploreAfterCases)&&!project.demo
  &&!jobs.some(x=>x.projectId===project.id&&x.kind==='explore'&&['queued','running','stopping'].includes(x.status));}
export async function createPlatform(opts:{dataDir?:string;port?:number;host?:string}={}){
 const host=opts.host||process.env.HOST||'127.0.0.1';const token=process.env.PLATFORM_TOKEN;
 if(!['127.0.0.1','localhost','::1'].includes(host)&&!token)fail('对外监听前请配置 PLATFORM_TOKEN');
 const data=path.resolve(opts.dataDir||process.env.PLATFORM_DATA_DIR||path.join(root,'platform-data'));await fs.mkdir(data,{recursive:true});
 const lock=await fs.open(path.join(data,'server.lock'),'wx').catch(()=>fail('平台目录已被占用；确认旧进程已停止后删除 server.lock',409));await lock.writeFile(String(process.pid));
 const stateFile=path.join(data,'state.json');let state:State={projects:[],jobs:[]};try{state=JSON.parse(await fs.readFile(stateFile,'utf8'));}catch(e){if((e as any).code!=='ENOENT'){await lock.close();await fs.unlink(path.join(data,'server.lock'));throw e;}}
 for(const j of state.jobs)if(['running','stopping'].includes(j.status)){j.status=j.stopRequestedAt?'stopped':'interrupted';j.finishedAt=new Date().toISOString();j.error=j.stopRequestedAt?'用户已停止执行，剩余用例未执行':'服务重启中断；请检查测试数据后重新执行';}
 const logins=new LoginSettings(path.join(data,'login-secrets.json'));await logins.load();
 const scripts=new ScriptLibrary(path.join(data,'scripts'));
 // Projects from before scriptEngine existed: one that already has confirmed step scripts keeps them (steps), so its
 // regression keeps working; the others start with Playwright scripts. Decided once and saved; the user can switch.
 {let changed=false;for(const p of state.projects as any[]){if(p.scriptEngine||p.demo)continue;
  const lib=await scripts.load(p.id).catch(()=>undefined);p.scriptEngine=p.seeded||Object.values(lib?.workspace||{}).some((e:any)=>e.status==='confirmed')?'steps':'playwright';changed=true;}
  for(const p of state.projects as any[])if('mode' in p){delete p.mode;changed=true;}
  for(const p of state.projects as any[])if(p.exploreSettings?.aiQuota===3){p.exploreSettings.aiQuota=10;changed=true;}
  for(const p of state.projects as any[])if(p.exploreSettings?.maxScenariosPerPage===3){p.exploreSettings.maxScenariosPerPage=10;changed=true;}
  // Explorations that followed a run before they were part of its record: link them to that run.
  for(const j of state.jobs)if(j.kind==='explore'&&j.parentJobId){const parent=state.jobs.find(x=>x.id===j.parentJobId);if(parent&&!parent.exploreJobId){parent.exploreJobId=j.id;changed=true;}}
  if(changed){await fs.writeFile(stateFile+'.tmp',JSON.stringify(state,null,2),{mode:0o600});await fs.rename(stateFile+'.tmp',stateFile);}}
 const models=new ModelSettings(path.join(data,'model-settings.json'),path.join(root,'web/model-probe.png'));try{await models.load();}catch(e){await lock.close();await fs.unlink(path.join(data,'server.lock'));throw e;}
 const scriptRuns=new Map<string,AbortController>();
 const chats=new ChatAgents(path.join(data,'chat'),[path.join(data,'skills'),path.join(root,'skills')],{modelEnv:()=>models.environment(),loginEnv:p=>logins.environment(p.id,p.login),project:id=>project(id),headless:process.env.CHAT_HEADED!=='1',dataDir:data,
  saveProjectLogin:async(id,l)=>{const p=project(id);if(p.demo)throw Error('示例项目保持固定配置');p.login=await logins.save(p.id,{...(p.login||{captchaMode:'local'}),username:l.username,...(l.url?{url:l.url}:{}),enabled:true,...(l.password?{password:l.password}:{})});await persist();}});
 let write=Promise.resolve();const persist=()=>{const snapshot=JSON.stringify(state,null,2);write=write.then(async()=>{await fs.writeFile(stateFile+'.tmp',snapshot,{mode:0o600});await fs.rename(stateFile+'.tmp',stateFile);});return write;};await persist();
 let child:ChildProcess|undefined;let activeJobId:string|undefined;let forceStop:ReturnType<typeof setTimeout>|undefined;let pumping=false;let stopping=false;let origin='';let activeDone:Promise<void>|undefined;const tasks=new Map<string,ReturnType<typeof cron.schedule>>();
 const isActiveJob=(j:Job)=>['queued','running','stopping'].includes(j.status);
 const publicProject=(p:Project)=>({...p,login:logins.public(p.id,p.login),casesFile:undefined,scheduleActive:tasks.has(p.id),nextRun:tasks.get(p.id)?.getNextRun()?.toISOString()});const exploreView=(j:Job)=>{const c=j.exploreJobId?state.jobs.find(x=>x.id===j.exploreJobId):undefined;return c&&{id:c.id,status:c.status,summary:c.summary,error:c.error,startedAt:c.startedAt,finishedAt:c.finishedAt,reportURL:c.reportDir?'/reports/'+c.id+'/index.html':undefined};};
 const publicJob=(j:Job)=>({...j,config:undefined,batchDir:undefined,reportDir:undefined,exploreScope:undefined,reportURL:j.reportDir?'/reports/'+j.id+'/index.html':undefined,explore:exploreView(j)});
 function project(id:string){return state.projects.find(p=>p.id===id)||fail('项目不存在',404);}
 // Run numbers count per project (#1, #2…); jobs from before numbering get theirs in creation order.
 const nextNumber=(projectId:string)=>{const n=Math.max(state.numbers?.[projectId]||0,...state.jobs.filter(j=>j.projectId===projectId).map(j=>j.number||0))+1;(state.numbers??={})[projectId]=n;return n;};
 /** Removes a file or folder only when it lies inside data/<area>, at least `depth` levels down (stored paths may name the same folder through another path). */
 async function removeInside(target:string|undefined,area:string,depth=1){
  if(!target)return;const base=await fs.realpath(path.join(data,area)).catch(()=>'');const real=await fs.realpath(target).catch(()=>'');if(!base||!real)return;
  const rel=path.relative(base,real);if(!rel||rel.startsWith('..')||path.isAbsolute(rel)||rel.split(path.sep).length<depth)return;
  await fs.rm(real,{recursive:true,force:true});
 }
 /** Deletes execution records with their logs, screenshots and reports. */
 async function deleteJobs(list:Job[]){
  // Numbers keep counting past the deleted ones.
  for(const j of list)if(j.number)(state.numbers??={})[j.projectId]=Math.max(state.numbers[j.projectId]||0,j.number);
  const gone=new Set(list.map(j=>j.id));state.jobs=state.jobs.filter(j=>!gone.has(j.id));
  for(const j of state.jobs)if(j.exploreJobId&&gone.has(j.exploreJobId))delete j.exploreJobId;
  await persist();
  for(const j of list){for(const f of [j.id+'.log',j.id+'.json',j.id+'-cases.json'])await fs.rm(path.join(data,'jobs',f),{force:true});
   for(const dir of new Set([j.batchDir,j.reportDir]))await removeInside(dir,'runs',2);}
 }
 const liveJob=(id?:string)=>id&&state.jobs.some(j=>j.id===id)?id:undefined;
 for(const p of state.projects){let n=0;for(const j of [...state.jobs].filter(j=>j.projectId===p.id).sort((a,b)=>a.createdAt.localeCompare(b.createdAt))){if(j.number)n=Math.max(n,j.number);else j.number=++n;}}
 async function summarize(j:Job){
  if(!j.reportDir||j.summary)return;
  try{const r=JSON.parse(await fs.readFile(path.join(j.reportDir,'report.json'),'utf8'));
   if(r.kind==='explore'){const e=r.explore;j.summary={total:e?.pages?.length||0,passed:0,failed:0,blocked:0,interrupted:0,unexecuted:0,pages:e?.pages?.length||0,problems:(e?.problems||[]).filter((x:any)=>x.kind!=='observation').length,scenarios:(e?.pages||[]).reduce((n:number,p:any)=>n+(p.scenarios?.length||0),0),tokens:e?.tokens||0};return;}
   const count=(st:string)=>r.results.filter((x:any)=>st==='passed'?['passed','repaired'].includes(x.status):x.status===st).length;
   const modules:NonNullable<JobSummary['modules']>={};for(const x of r.results){const m=modules[x.test.module]||(modules[x.test.module]={total:0,passed:0,failed:0,blocked:0});m.total++;if(['passed','repaired'].includes(x.status))m.passed++;else if(x.status==='failed')m.failed++;else if(x.status==='blocked')m.blocked++;}
   j.summary={total:r.total??r.results.length,passed:count('passed'),failed:count('failed'),blocked:count('blocked'),interrupted:count('interrupted'),unexecuted:(r.unexecuted||[]).length,modules};
   // AI-led runs: what the cases that neither passed nor failed are.
   if(r.engine==='ai'){const of=(x:any)=>x.outcome||(x.verdicts?.some((v:any)=>v.status==='unverifiable')?'unverifiable':x.verdicts?.some((v:any)=>v.status==='review')?'review':x.verdicts?.length?'outdated':'unverifiable');const o=(k:string)=>r.results.filter((x:any)=>x.status==='blocked'&&of(x)===k).length;j.summary.unverifiable=o('unverifiable');j.summary.review=o('review');j.summary.outdated=o('outdated');}
  }catch{}
 }
 for(const j of state.jobs)if(j.kind==='ai'&&j.summary&&j.summary.unverifiable===undefined&&j.reportDir){j.summary=undefined;await summarize(j);}
 for(const j of state.jobs)await summarize(j);
 // Imported cases from the workbook; AI exploration keeps its own scenarios in the script library.
 // Parsing a large workbook takes seconds; the parsed cases are kept until the file changes.
 const caseCache=new Map<string,{key:string;cases:Promise<Case[]>}>();
 const caseAssets=new CaseAssets(path.join(data,'cases'));
 async function importedCases(p:Project):Promise<Case[]>{
  if(!p.casesFile)return [];const file=p.casesFile;const stat=await fs.stat(file).catch(()=>undefined);const key=file+'|'+(stat?.mtimeMs??0)+'|'+(stat?.size??0);
  const hit=caseCache.get(file);if(hit?.key===key)return hit.cases;
  const cases=(async()=>file.endsWith('.xlsx')?await importCases(file):(JSON.parse(await fs.readFile(file,'utf8')) as unknown[]).map(x=>caseSchema.parse(x)))();
  caseCache.set(file,{key,cases});cases.catch(()=>caseCache.delete(file));return cases;
 }
 /** Imported cases (with platform edits) and saved AI cases. `imported` keeps its name for existing callers: it is every case of the project. */
 async function allCases(p:Project){const merged=await caseAssets.merge(p.id,await importedCases(p).catch(e=>{if(p.casesFile)throw e;return [] as Case[];}));return {imported:merged as Case[],assets:merged};}
 /** Scripts to replay per case: the selected version of the case's module first, then the workspace script. */
 /** Everything the case workbench shows: each case with its script status, versions per module, exploration. */
 async function workbench(p:Project){
  const {imported}=await allCases(p);const all=imported;
  await scripts.reconcile(p.id,all);if(!p.demo&&p.casesFile)await scripts.migrate(p.id,path.join(data,'runs',p.id,'assets'),all);
  const lib=await scripts.load(p.id);
  // Modules a regression can run: an AI case (chat or exploration) counts only once confirmed, so a pending exploration finding does not add an empty module.
  const modules=[...new Set(all.filter(c=>(c as AssetCase).source!=='ai'||(c as AssetCase).status==='confirmed').map(c=>c.module))];
  const latestReport=(jobId?:string)=>jobId&&state.jobs.find(j=>j.id===jobId)?.reportDir?'/reports/'+jobId+'/index.html':undefined;
  const ai=aiLed(p);const paths=ai?JSON.parse(await fs.readFile(path.join(data,'ai-paths',p.id+'.json'),'utf8').catch(()=>'{}')):{};
  return {aiLed:ai,
   cases:all.map(c=>{const e=lib.workspace[c.id];return {...c,source:(c as AssetCase).source||'import',script:e?{status:e.status,stale:!!e.stale,steps:e.plan?.steps.map(s=>({id:s.id,action:s.action,description:s.description,target:s.target?(s.target.code||(s.target.by+' '+s.target.value+(s.target.name?' '+s.target.name:''))):undefined,value:s.action==='fill'&&/password|密码/i.test(s.description)?undefined:s.value,prompt:s.prompt,expectationId:s.expectationId})),data:e.plan?.data?.map(d=>({name:d.name,kind:d.kind,format:d.format})),grounded:e.grounded?.map(g=>({index:g.index,planned:g.planned,chosen:g.chosen,problem:g.problem})),updatedAt:e.updatedAt,lastResult:e.lastResult&&{...e.lastResult,reportURL:latestReport(e.lastResult.jobId)}}:undefined,
    path:paths[c.id]?{at:paths[c.id].at,steps:(paths[c.id].steps||[]).map((x:any)=>({do:x.do,why:x.why}))}:undefined};}),
   modules:modules.map(m=>({name:m,source:'import',selected:lib.selected[m]||null,versions:(lib.versions[m]||[]).map(v=>({id:v.id,number:v.number,note:v.note,createdAt:v.createdAt,count:Object.keys(v.plans).length}))})),
   explore:exploration(p,lib),
  };
 }
 /** Numbers for the project overview: latest full run vs the one before, recent runs, module health, open work. */
 async function overview(p:Project){
  const jobs=state.jobs.filter(j=>j.projectId===p.id);
  const done=jobs.filter(j=>j.kind!=='explore'&&j.summary&&['passed','failed'].includes(j.status)&&!j.caseIds);
  const full=done.filter(j=>!j.modules.length||p.modules.every(m=>j.modules.includes(m)));
  const rate=(j?:Job)=>j?.summary&&j.summary.total?j.summary.passed/j.summary.total*100:undefined;
  const lib=await scripts.load(p.id);const ws=Object.values(lib.workspace);const cases=await importedCases(p).catch(()=>[] as Case[]);
  const latest=new Map<string,NonNullable<JobSummary['modules']>[string]&{at:string}>();
  for(const j of done){for(const [m,v] of Object.entries(j.summary!.modules||{}))if(!latest.has(m))latest.set(m,{...v,at:j.createdAt});}
  const week=Date.now()-7*864e5;const weekFull=full.filter(j=>j.startedAt&&j.finishedAt&&Date.parse(j.createdAt)>=week);
  const explore=jobs.find(j=>j.kind==='explore'&&j.summary);
  return {
   passRate:rate(full[0]),passRateDelta:full[1]&&rate(full[0])!==undefined?rate(full[0])!-rate(full[1])!:undefined,lastFull:full[0]&&{id:full[0].id,number:full[0].number,at:full[0].createdAt},
   recent:jobs.filter(j=>j.kind!=='explore'&&j.summary&&j.summary.total).slice(0,10).reverse().map(j=>({id:j.id,number:j.number,at:j.createdAt,status:j.status,...j.summary,modules:undefined})),
   modules:p.modules.map(m=>{const ids=cases.filter(c=>c.module===m).map(c=>c.id);const version=(lib.versions[m]||[]).find(v=>v.id===lib.selected[m]);return {name:m,cases:ids.length,pending:ids.filter(id=>lib.workspace[id]?.status==='pending'&&lib.workspace[id]?.plan).length,grounding:ids.filter(id=>lib.workspace[id]?.status==='grounding').length,version:version?.number,last:latest.get(m)};}),
   review:{pending:ws.filter(e=>e.status==='pending'&&e.plan&&!e.stale).length,grounding:ws.filter(e=>e.status==='grounding').length,confirmed:ws.filter(e=>e.status==='confirmed'&&!e.stale).length},
   avgMinutes:weekFull.length?weekFull.reduce((n,j)=>n+(Date.parse(j.finishedAt!)-Date.parse(j.startedAt!)),0)/weekFull.length/60000:undefined,weekFullRuns:weekFull.length,
   explore:explore&&{id:explore.id,number:explore.number,at:explore.createdAt,...explore.summary},
   nextRun:tasks.get(p.id)?.getNextRun()?.toISOString(),
  };
 }
 /** What the exploration panel shows: menus found last time, kept scenarios with their latest outcome, the last run. */
 function exploration(p:Project,lib:Library){
  const running=state.jobs.some(j=>j.projectId===p.id&&j.kind==='explore'&&['queued','running','stopping'].includes(j.status));
  const roots=[...new Set(lib.auto.pages.filter(x=>!x.missingSince).map(x=>x.path[0]))];
  const lastJob=lib.auto.lastRun?.jobId?state.jobs.find(j=>j.id===lib.auto.lastRun!.jobId):undefined;
  return {running,menus:roots,pages:lib.auto.pages.map(x=>({key:x.key,title:x.title,path:x.path,missing:!!x.missingSince,actions:x.actions.length,scenarios:lib.auto.scenarios.filter(s=>s.pageKey===x.key).length})),
   scenarios:lib.auto.scenarios.map(s=>({id:s.id,pageKey:s.pageKey,pageTitle:s.pageTitle,title:s.title,kind:s.kind,status:s.status,checks:s.checks,steps:s.steps.map(x=>({action:x.action,description:x.description})),lastStatus:s.lastStatus,lastAt:s.lastAt,lastError:s.lastError,createdAt:s.createdAt})),
   lastRun:lib.auto.lastRun&&{...lib.auto.lastRun,reportURL:lastJob?.reportDir?'/reports/'+lastJob.id+'/index.html':undefined},settings:p.exploreSettings};
 }
 /** Queues one AI exploration of the whole system, or of the chosen top-level menus. */
 async function enqueueExplore(p:Project,menus:string[],trigger:string,parentJobId?:string,scopeURLs?:string[]){
  if(p.demo)fail('示例项目不支持 AI 自动探索');
  if(trigger==='schedule'&&state.jobs.some(j=>j.projectId===p.id&&['queued','running','stopping'].includes(j.status)))return;
  if(state.jobs.some(j=>j.projectId===p.id&&j.kind==='explore'&&['queued','running','stopping'].includes(j.status)))fail('这个项目已有探索任务在排队或运行',409);
  if(state.jobs.filter(j=>j.status==='queued').length>=100)fail('任务队列已满',429);
  const lib=await scripts.load(p.id);const settings=p.exploreSettings||inputSchema.shape.exploreSettings.parse(undefined);
  await fs.writeFile(path.join(data,'empty-cases.json'),'[]');
  // Following a run: the cases it ran (title and expectations), so exploration looks for what they did not test.
  const ran=parentJobId?state.jobs.find(x=>x.id===parentJobId)?.snapshot?.map(x=>x.caseId):undefined;
  const covered=ran?.length?(await allCases(p)).assets.filter(c=>ran.includes(c.id)).map(c=>(c.title+'：'+c.expectations.map(e=>e.text).join('；')).slice(0,200)).slice(0,200):undefined;
  const config=configSchema.parse({login:p.login,baseURL:p.baseURL,casesFile:path.join(data,'empty-cases.json'),headless:true,extensionPath:p.extensionPath||undefined,outputDir:path.join(data,'runs',p.id),
   autoExplore:{...settings,maxSteps:8,mapOnly:trigger==='map'?true:undefined,scope:menus.length?menus:undefined,scopeURLs:scopeURLs?.length?scopeURLs:undefined,covered,memory:scripts.memory(lib)}});
  const parent=parentJobId?state.jobs.find(x=>x.id===parentJobId):undefined;
  const j:Job={id:randomUUID(),number:parent?.number??nextNumber(p.id),projectId:p.id,projectName:p.name,kind:'explore',parentJobId,status:'queued',createdAt:new Date().toISOString(),modules:menus,trigger,config};if(parent)parent.exploreJobId=j.id;state.jobs.unshift(j);await persist();void pump();return publicJob(j);
 }
 async function scriptPlan(p:Project,cases:Case[],forcePlan:string[],picked=false){
  const lib=await scripts.load(p.id);const result:Record<string,{plan:unknown;source:'version'|'workspace'}>={};const excluded:string[]=[];
  for(const c of cases){
   // A case picked by id still runs when excluded: running one case on purpose is how it gets reviewed again.
   const entry=lib.workspace[c.id];if(entry?.status==='excluded'&&!picked){excluded.push(c.id);continue;}
   if(forcePlan.includes(c.id))continue;
   const version=(lib.versions[c.module]||[]).find(v=>v.id===lib.selected[c.module]);
   if(version?.plans[c.id]&&!entry?.stale){result[c.id]={plan:version.plans[c.id],source:'version'};continue;}
   // With a version selected, cases outside it are planned live on a module run; a single run uses the latest script.
   if(version&&!picked)continue;
   if(entry?.plan&&!entry.stale)result[c.id]={plan:entry.plan,source:'workspace'};
  }
  return {scripts:result,excluded};
 }
 async function enqueue(p:Project,modules:string[],trigger:string,options:{caseIds?:string[];forcePlan?:string[];batchId?:string;source?:'import'|'ai';onlyConfirmed?:boolean;exploreAfterCases?:boolean;approval?:'ask'|'auto';generate?:boolean}={}){
 if(options.exploreAfterCases&&p.demo)fail('示例项目不支持 AI 自动探索');
 if(p.runMode==='explore'&&!options.caseIds&&options.exploreAfterCases===undefined)return enqueueExplore(p,modules,trigger);
 const {imported}=await allCases(p);const known=new Set(p.modules);
 if(!imported.length)fail('请先上传 Excel 用例，或在 AI 助手里保存用例');const known2=new Set([...known,...imported.map(c=>c.module)]);if(modules.some(m=>!known2.has(m)))fail('模块不存在');
 if(trigger==='schedule'&&state.jobs.some(j=>j.projectId===p.id&&['queued','running','stopping'].includes(j.status)))return;
 if(state.jobs.filter(j=>j.status==='queued').length>=100)fail('任务队列已满',429);
 let demoPlansFile:string|undefined;if(p.demo){const plans=JSON.parse(await fs.readFile(path.join(root,'examples/demo-plans.json'),'utf8'));for(const plan of Object.values(plans) as any[])for(const step of plan.steps)if(step.action==='goto'&&step.value==='/')step.value='/demo-target';demoPlansFile=path.join(data,'demo-plans.json');await fs.writeFile(demoPlansFile,JSON.stringify(plans));}
 // Which cases run: the chosen modules, or the chosen case ids; excluded cases are skipped unless picked by id.
 // An AI case joins a module or full run only once confirmed (R3); picked by id it always runs. The demo keeps its own cases.
 const all=imported as AssetCase[];
 let selectedCases:AssetCase[]=options.caseIds?all.filter(c=>options.caseIds!.includes(c.id)):all.filter(c=>(!modules.length||modules.includes(c.module))&&(!options.source||c.source===options.source)&&(c.source!=='ai'||c.status==='confirmed'));
 if(options.caseIds&&selectedCases.length!==new Set(options.caseIds).size)fail('部分用例不存在，请刷新后重试');
 const forcePlan=options.forcePlan||[];const plan=await scriptPlan(p,selectedCases,forcePlan,!!options.caseIds);
 if(!options.caseIds)selectedCases=selectedCases.filter(c=>!plan.excluded.includes(c.id));
 // From the regression page (R3): only cases confirmed for regression; an imported case counts as confirmed when its script is.
 const specMode=usesSpecs(p);const specs=specMode?await caseAssets.specs(p.id):{} as Record<string,CaseSpec>;
 // Script projects: an excluded case script is skipped unless the case is picked by id.
 if(specMode&&!options.caseIds)selectedCases=selectedCases.filter(c=>specs[c.id]?.status!=='excluded');
 if(options.onlyConfirmed){const lib=await scripts.load(p.id);selectedCases=selectedCases.filter(c=>isConfirmedForRun(c,lib,specs[c.id],specMode,aiLed(p)));
  if(!selectedCases.length)fail('「'+p.name+'」所选范围内没有已确认的用例');}
 if(!selectedCases.length)fail(plan.excluded.length?'所选范围内的用例都已排除':'所选范围内没有用例（AI 保存的用例要先确认才进入回归）');
 // AI-led execution (the default): every selected case is tested by the model, guided by the case; confirmed scripts are
 // not replayed. The demo and seeded examples keep their fixed step plans; generate:true asks for Playwright's generator.
 if(aiLed(p)&&!(usesSpecs(p)&&options.generate)){
  // "重新测试": the cases picked for it do not follow the path they took last time.
  if(forcePlan.length){const file=path.join(data,'ai-paths',p.id+'.json');const paths=JSON.parse(await fs.readFile(file,'utf8').catch(()=>'{}'));let gone=0;for(const id of forcePlan)if(paths[id]){delete paths[id];gone++;}if(gone){await fs.writeFile(file+'.tmp',JSON.stringify(paths),{mode:0o600});await fs.rename(file+'.tmp',file);}}
  const made:Job[]=[];for(let i=0;i<selectedCases.length;i+=200)made.push(await queueCaseJob(p,'ai',selectedCases.slice(i,i+200),trigger,{...options,modules}));
  void pump();return publicJob(made[0]);
 }
 // Script projects: cases with a script for their current content replay it with Playwright; the rest are first
 // scripted by the generator (at most MAX_GENERATE per job). Never planned live by the step runner.
 if(specMode){
  // Only confirmed scripts replay; generated but unreviewed ones are not trusted yet, so those cases are tested by the model.
  const ready=selectedCases.filter(c=>{const sp=specs[c.id];return !!sp&&sp.status==='confirmed'&&sp.digest===caseDigest(c);});
  const fresh=selectedCases.filter(c=>!ready.includes(c));const made:Job[]=[];
  // Cases without a confirmed script are tested by the model, guided by the case (live page, log and report as usual).
  // generate:true asks for Playwright's generator instead (writes scripts in an AI 助手 conversation; slower).
  if(fresh.length&&!options.onlyConfirmed&&options.generate)made.push(await queueCaseJob(p,'generate',fresh.slice(0,MAX_GENERATE),trigger,{...options,modules}));
  else if(fresh.length&&!options.onlyConfirmed)made.push(await queueCaseJob(p,'ai',fresh.slice(0,200),trigger,{...options,modules},fresh.length>200?'这次测前 200 条，还有 '+(fresh.length-200)+' 条，测完再执行一次':undefined));
  if(ready.length)made.push(await queueCaseJob(p,'spec',ready,trigger,{...options,modules}));
  if(!made.length)fail('所选范围内没有可执行的用例');
  void pump();return publicJob(made[0]);
 }
 const replay=plan.scripts;
 // The runner reads cases from a file: each job gets its own, holding exactly the cases it runs (imported with edits, and AI cases).
 const jobId=randomUUID();const casesFile=path.join(data,'jobs',jobId+'-cases.json');await fs.mkdir(path.dirname(casesFile),{recursive:true});
 await fs.writeFile(casesFile,JSON.stringify(selectedCases.map(c=>runnable(c as AssetCase))));
 const lib=await scripts.load(p.id);
 const snapshot=selectedCases.map(c=>({caseId:c.id,source:((c as AssetCase).source||'import') as 'import'|'ai',versionId:(replay[c.id]?.source==='version'?lib.selected[c.module]:null)||null}));
 const config=configSchema.parse({login:p.login,baseURL:p.baseURL,casesFile:p.demo?p.casesFile!:casesFile,headless:true,extensionPath:p.extensionPath||undefined,sourceDir:p.sourceDir||undefined,explore:false,outputDir:path.join(data,'runs',p.id),modules:options.caseIds?undefined:modules.length?modules:undefined,caseIds:selectedCases.map(c=>c.id),forcePlan:forcePlan.length?forcePlan:undefined,scripts:Object.keys(replay).length?replay:undefined,...(p.demo?{baseURL:origin+'/demo-target',demoPlansFile}:{} )});
 const j:Job={id:jobId,number:nextNumber(p.id),projectId:p.id,projectName:p.name,kind:'run',batchId:options.batchId,exploreAfterCases:options.exploreAfterCases,snapshot,caseIds:options.caseIds,replan:forcePlan.length?true:undefined,status:'queued',createdAt:new Date().toISOString(),modules,trigger,config};state.jobs.unshift(j);await persist();void pump();return publicJob(j);
 }
 /** Queues a script-generation or script-replay job for these cases. Both run inside the platform, not in the worker. */
 async function queueCaseJob(p:Project,kind:'generate'|'spec'|'ai',cases:AssetCase[],trigger:string,options:{batchId?:string;caseIds?:string[];approval?:'ask'|'auto';modules?:string[];exploreAfterCases?:boolean},note?:string){
  const empty=path.join(data,'empty-cases.json');await fs.writeFile(empty,'[]');
  const specs=await caseAssets.specs(p.id);
  const config=configSchema.parse({login:p.login,baseURL:p.baseURL,casesFile:empty,headless:true,outputDir:path.join(data,'runs',p.id)});
  const j:Job={id:randomUUID(),number:nextNumber(p.id),projectId:p.id,projectName:p.name,kind,batchId:options.batchId,approval:options.approval,note,exploreAfterCases:kind==='ai'?options.exploreAfterCases:undefined,
   snapshot:cases.map(c=>({caseId:c.id,source:(c.source||'import') as 'import'|'ai',versionId:kind==='spec'?specs[c.id]?.generatedAt||null:null})),caseIds:options.caseIds,status:'queued',createdAt:new Date().toISOString(),modules:options.modules||[],trigger,config};
  state.jobs.unshift(j);await persist();return j;
 }
 const inproc=new Map<string,AbortController>();
 /** Generation: one AI 助手 conversation drives Playwright's generator (and healer) case by case. */
 async function runGenerateJob(j:Job,signal:AbortSignal){
  const p=project(j.projectId);const {assets}=await allCases(p);const cases=(j.snapshot||[]).map(x=>assets.find(c=>c.id===x.caseId)).filter((c):c is AssetCase=>!!c);
  const session=await chats.create(p.id,[],'generator',{approval:j.approval||'ask'});session.title='生成脚本 · '+cases.length+' 条（第 '+j.number+' 次执行）';await chats.settings(session,{});
  j.sessionId=session.id;await persist();const w=chats.workspace(p.id);
  const outcomes=await generateScripts({chats,session,w,cases:cases.map(c=>runnable(c)),signal,onCase:async r=>{const c=cases.find(x=>x.id===r.caseId)!;
   if(r.file)await caseAssets.setSpec(p.id,c.id,{file:r.file,digest:caseDigest(c),sessionId:session.id,last:{status:r.status,at:new Date().toISOString(),jobId:j.id,error:r.error}});}});
  const n=(st:string)=>outcomes.filter(o=>o.status===st).length;
  j.summary={total:cases.length,passed:n('passed'),failed:n('failed'),blocked:n('not-written'),interrupted:n('stopped'),unexecuted:0};
  j.status=signal.aborted?'stopped':n('passed')===cases.length?'passed':'failed';
  if(j.status==='failed')j.error=[n('not-written')?n('not-written')+' 条没有写出脚本':'',n('failed')?n('failed')+' 条脚本运行失败':''].filter(Boolean).join('，')+'。脚本都要在用例库里审核确认后才进入回归';
 }
 /** AI-led case testing (src/ai-case-run.ts): progress, log and report in the usual places for the run page. */
 async function runAiJob(j:Job,signal:AbortSignal){
  const p=project(j.projectId);const {assets}=await allCases(p);const cases=(j.snapshot||[]).map(x=>assets.find(c=>c.id===x.caseId)).filter((c):c is AssetCase=>!!c);
  const batchDir=path.join(data,'runs',p.id,new Date().toISOString().replace(/[:.]/g,'-')+'-'+j.id.slice(0,8));await fs.mkdir(batchDir,{recursive:true});j.batchDir=batchDir;await persist();
  const logFile=path.join(data,'jobs',j.id+'.log');await fs.mkdir(path.dirname(logFile),{recursive:true});let writes=Promise.resolve();
  const log=(event:string,d:Record<string,unknown>={})=>{const line=JSON.stringify({time:new Date().toISOString(),event,...d})+'\n';writes=writes.then(()=>fs.appendFile(logFile,line)).catch(()=>{});};
  const env={...process.env,...models.environment(),...logins.environment(p.id,p.login)};
  // Paths that reached a verdict last time, per case (src/ai-case-run.ts); kept with the project's data, owner-only.
  const pathFile=path.join(data,'ai-paths',p.id+'.json');const paths=JSON.parse(await fs.readFile(pathFile,'utf8').catch(()=>'{}'));
  const report=await runAiCases({cases:cases.map(c=>runnable(c)),baseURL:p.baseURL,login:p.login,env,batchDir,concurrency:Number(process.env.AI_CASE_CONCURRENCY||3),signal,log,paths});
  if(Object.keys(report.paths).length){Object.assign(paths,report.paths);await fs.mkdir(path.dirname(pathFile),{recursive:true});await fs.writeFile(pathFile+'.tmp',JSON.stringify(paths),{mode:0o600});await fs.rename(pathFile+'.tmp',pathFile);}
  writes=writes.then(()=>fs.appendFile(logFile,JSON.stringify({directory:batchDir})+'\n')).catch(()=>{});await writes;
  j.reportDir=batchDir;j.exploreScope=(report as any).visited||[];
  for(const r of report.results as any[]){const c=cases.find(x=>x.id===r.test.id);if(c)await scripts.record(p.id,{test:runnable(c),source:'ai',status:r.status,outcome:r.outcome,error:typeof r.error==='string'?r.error:undefined,jobId:j.id}).catch(e=>console.error('记录用例结果失败',e));}
  j.status=signal.aborted?'stopped':report.results.length&&report.results.every((r:any)=>r.status==='passed')&&report.results.length===cases.length?'passed':'failed';
  if(j.status==='failed')j.error='有不符合、无法验证或待确认的用例，请查看报告';
 }
 /** Replay: confirmed (or, from the project, just generated) case scripts run with playwright test. */
 async function runSpecJob(j:Job,signal:AbortSignal){
  const p=project(j.projectId);const {assets}=await allCases(p);const specs=await caseAssets.specs(p.id);
  const cases=(j.snapshot||[]).map(x=>assets.find(c=>c.id===x.caseId)).filter((c):c is AssetCase=>!!c&&!!specs[c.id]);
  const w=chats.workspace(p.id);const env={...process.env,...models.environment(),...logins.environment(p.id,p.login)};
  try{await freshLogin(w,p.baseURL,p.login,env);}catch(e){j.status='failed';j.error='登录失败，脚本没有运行：'+String((e as Error).message||e).split('\n')[0].slice(0,300);return;}
  const reportDir=path.join(data,'runs',p.id,new Date().toISOString().replace(/[:.]/g,'-')+'-'+j.id.slice(0,8));
  const report=await runCaseScripts({w,baseURL:p.baseURL,cases:cases.map(c=>runnable(c)),files:Object.fromEntries(cases.map(c=>[c.id,specs[c.id].file])),reportDir,runId:j.id.slice(0,12),signal});
  j.reportDir=reportDir;
  for(const r of report.results)await caseAssets.specResult(p.id,r.test.id,{status:r.status,at:new Date().toISOString(),jobId:j.id,error:r.error});
  j.status=signal.aborted?'stopped':report.results.length===cases.length&&report.results.every(r=>r.status==='passed')?'passed':'failed';
  if(j.status==='failed')j.error='存在失败或未得出结论的用例，请查看报告';
 }
 async function pump(){if(pumping||stopping)return;const j=[...state.jobs].reverse().find(j=>j.status==='queued');if(!j)return;pumping=true;let done!:()=>void;activeDone=new Promise<void>(resolve=>{done=resolve;});activeJobId=j.id;j.status='running';j.startedAt=new Date().toISOString();
 try{
 if(j.kind==='generate'||j.kind==='spec'||j.kind==='ai'){
  const ctl=new AbortController();inproc.set(j.id,ctl);if(j.stopRequestedAt||stopping)ctl.abort();await persist();
  try{if(j.kind==='generate')await runGenerateJob(j,ctl.signal);else if(j.kind==='ai')await runAiJob(j,ctl.signal);else await runSpecJob(j,ctl.signal);}
  catch(e){j.status='failed';j.error=String((e as Error).message||e).split('\n')[0].slice(0,500);}
  finally{inproc.delete(j.id);if(j.sessionId){const ss=await chats.find(j.sessionId).catch(()=>undefined);if(ss)await chats.release(ss).catch(()=>{});}j.finishedAt=new Date().toISOString();if(j.stopRequestedAt){j.status='stopped';j.error='用户已停止执行，剩余用例未执行';}else if(stopping){j.status='interrupted';j.error='服务关闭中断执行';}
   await summarize(j).catch(()=>{});await persist();
   const p=j.kind==='ai'?state.projects.find(x=>x.id===j.projectId):undefined;
   // Explore the pages the cases ran on (not the whole system); the exploration is part of this run's record.
   if(p&&j.reportDir&&j.status!=='stopped'&&!(j.summary?.unexecuted)&&j.exploreScope?.length&&shouldExploreAfter(j,p,state.jobs))await enqueueExplore(p,[],'after-cases',j.id,j.exploreScope).catch(e=>console.error(e));
   activeJobId=undefined;pumping=false;done();void pump();}
  return;}
 const configFile=path.join(data,'jobs',j.id+'.json');await fs.mkdir(path.dirname(configFile),{recursive:true});await fs.writeFile(configFile,JSON.stringify(j.config));await persist();
 const logFile=await fs.open(path.join(data,'jobs',j.id+'.log'),'a');let output='';let libraryWrites:Promise<unknown>=Promise.resolve();
 child=spawn(process.execPath,['--import','tsx',path.join(root,'src/cli.ts'),'run',configFile],{cwd:root,env:{...process.env,...models.environment(),...logins.environment(j.projectId,j.config.login)},detached:process.platform!=='win32',stdio:['ignore','pipe','pipe','ipc']});
 if(j.stopRequestedAt||stopping)signalStop();
 child.on('message',message=>{const m=message as any;if(m?.type==='worker-ready'&&(j.stopRequestedAt||stopping))signalStop();
 // Every case's script and outcome goes to the project's script library; exploration candidates wait for review.
 if(m?.type==='case-script'&&typeof m.caseId==='string'){const test=caseSchema.safeParse(m.test);if(test.success)libraryWrites=libraryWrites.then(()=>scripts.record(j.projectId,{test:test.data,plan:m.plan,source:m.source,status:String(m.status),error:m.error,jobId:j.id,report:typeof m.report==='string'?m.report:undefined,grounded:m.grounded})).catch(e=>console.error('脚本库记录失败',e));
  // A replayed workspace script refreshes the shot of every step that passed; a missing image only skips that step.
  if(test.success&&m.source==='workspace'&&Array.isArray(m.shots)&&Array.isArray(m.plan?.steps))for(const s of m.shots){const st=m.plan.steps.find((x:any)=>x?.id===s?.stepId);
   if(st&&typeof s.file==='string')libraryWrites=libraryWrites.then(()=>scripts.putShot(j.projectId,m.caseId,st.id,s.file,st,'run')).catch(()=>{});}}
 if(m?.type==='auto-explore-result'&&m.result){const result=m.result as ExploreResult;libraryWrites=libraryWrites.then(()=>scripts.recordExploration(j.projectId,result,j.id)).catch(e=>console.error('探索结果保存失败',e));
  // User-initiated exploration creates candidates for review, whether or not it follows a case run.
  if(j.kind==='explore'&&['manual','after-cases'].includes(j.trigger))libraryWrites=libraryWrites.then(async()=>{const p=state.projects.find(x=>x.id===j.projectId);if(!p)return;const items=exploreCandidates(result,(await allCases(p)).assets.map(c=>c.title));
   if(items.length)await caseAssets.saveAI(p.id,'explore-'+j.id,false,items.map((content,i)=>({content,sessionId:'explore-'+j.id,candidateIndex:i,verified:true,evidence:'探索任务 '+j.id+' 发现的新场景',relatesTo:[],origin:'explore' as const})));}).catch(e=>console.error('探索用例保存失败',e));}if(m?.type==='batch-started'&&typeof m.directory==='string'&&path.resolve(m.directory).startsWith(path.resolve(j.config.outputDir)+path.sep)){j.batchDir=m.directory;void persist();}});
 let logWrites=Promise.resolve();const log=(b:Buffer)=>{const s=b.toString();output=(output+s).slice(-20000);logWrites=logWrites.then(()=>logFile.write(s)).then(()=>{});};child.stdout?.on('data',log);child.stderr?.on('data',log);
 const finish=async(code:number|null,error?:Error)=>{await logWrites;await libraryWrites;await logFile.close();j.finishedAt=new Date().toISOString();j.status=j.stopRequestedAt?'stopped':stopping?'interrupted':code===0?'passed':'failed';if(forceStop){clearTimeout(forceStop);forceStop=undefined;}
 let batchAborted=false;
 for(const line of output.trim().split('\n').reverse()){try{const last=JSON.parse(line);if(last.directory){j.reportDir=last.directory;if(last.abortedReason){j.error=last.abortedReason;batchAborted=true;}break;}}catch{}}
 if(j.status==='stopped'||j.status==='interrupted'){j.error=j.stopRequestedAt?'用户已停止执行，剩余用例未执行':'服务关闭中断执行';try{j.reportDir=await preserveStoppedReport(j.config,j.reportDir||j.batchDir,j.startedAt,j.error);}catch(e){j.error+='；部分报告整理失败：'+String(e);}}
 await summarize(j);
 if(j.status!=='passed'){
  const fallback=j.kind==='explore'?(j.summary?.problems?'探索发现 '+j.summary.problems+' 个问题，请查看报告':'探索发现异常，请查看报告'):'存在失败或未得出结论的用例，请查看报告';
  j.error=j.error||error?.message||(j.reportDir?fallback:'任务未完成，请查看运行日志');
 }
 await persist();
 const p=state.projects.find(x=>x.id===j.projectId);if(p&&j.reportDir&&!batchAborted&&!(j.summary?.unexecuted)&&shouldExploreAfter(j,p,state.jobs)){
  // Spreadsheet modules do not necessarily match the application's navigation labels.
  const menus=j.exploreAfterCases===undefined?j.modules:[];
  await enqueueExplore(p,menus,'after-cases',j.id).catch(e=>console.error(e));
 }};
 let spawnError:Error|undefined;child.once('error',e=>{spawnError=e;});child.once('close',code=>{void finish(code,spawnError).catch(console.error).finally(()=>{child=undefined;activeJobId=undefined;pumping=false;done();void pump();});});
 }catch(e){j.status=j.stopRequestedAt?'stopped':'failed';j.error=String(e);j.finishedAt=new Date().toISOString();try{await persist();}finally{pumping=false;done();void pump();}}
 }
 function signalStop(){
 const worker=child;if(!worker)return;
 if(worker.connected)worker.send({type:'stop'},()=>{});else worker.kill('SIGTERM');
 if(!forceStop)forceStop=setTimeout(()=>{if(child!==worker)return;try{if(process.platform!=='win32'&&worker.pid)process.kill(-worker.pid,'SIGKILL');else worker.kill('SIGKILL');}catch{}},8000);
 }
 function reschedule(p:Project){tasks.get(p.id)?.destroy();tasks.delete(p.id);if(p.scheduleEnabled&&p.cron&&(p.casesFile||p.runMode==='explore')){tasks.set(p.id,cron.schedule(p.cron,()=>{void enqueue(p,[],'schedule').catch(console.error);},{timezone:p.timezone,noOverlap:true}));}}
 function validateSchedule(p:Pick<Project,'scheduleEnabled'|'cron'|'timezone'>){if(p.scheduleEnabled&&(!p.cron||!cron.validate(p.cron)))fail('请输入有效 Cron 表达式');try{new Intl.DateTimeFormat('en',{timeZone:p.timezone});}catch{fail('时区无效');}}
 async function body(req:http.IncomingMessage,limit=16*1024*1024){let size=0;const chunks:Buffer[]=[];for await(const b of req){size+=b.length;if(size>limit)fail('上传超过16MB',413);chunks.push(b);}return Buffer.concat(chunks);}
 async function json(req:http.IncomingMessage){try{return JSON.parse((await body(req)).toString());}catch(e){if((e as any).status)throw e;fail('请求 JSON 格式错误');}}
 function send(res:http.ServerResponse,status:number,value:unknown){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(value));}
 const mime:Record<string,string>={'.svg':'image/svg+xml','.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.png':'image/png','.jpg':'image/jpeg','.json':'application/json','.zip':'application/zip','.xml':'application/xml'};
 async function file(res:http.ServerResponse,filename:string,isReport=false){try{const b=await fs.readFile(filename);res.writeHead(200,{'Content-Type':mime[path.extname(filename)]||'application/octet-stream','X-Content-Type-Options':'nosniff','Cache-Control':'no-store',...(isReport?{'Content-Security-Policy':"sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'"}:{'Content-Security-Policy':"default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; frame-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'self'"})});res.end(b);}catch{fail('文件不存在',404);}}
 // ---------- Case library (docs/case-asset-contract.md 2.1) ----------
 /** One row of the case list: content, source, script and review state, the latest result. */
 async function caseRows(p:Project){
  const {assets}=await allCases(p);await scripts.reconcile(p.id,assets);const lib=await scripts.load(p.id);
  const incoming=new Map<string,number>();for(const c of assets)for(const r of c.relations)incoming.set(r.caseId,(incoming.get(r.caseId)||0)+1);
  if(aiLed(p)){const specs=usesSpecs(p)?await caseAssets.specs(p.id):{} as Record<string,CaseSpec>;const paths=JSON.parse(await fs.readFile(path.join(data,'ai-paths',p.id+'.json'),'utf8').catch(()=>'{}'));
   return assets.map(c=>{const e=lib.workspace[c.id];const eligible=isConfirmedForRun(c,lib,specs[c.id],false,true);const excluded=e?.status==='excluded'||specs[c.id]?.status==='excluded'||c.source==='ai'&&c.status==='excluded';
    return {id:c.id,projectId:p.id,projectName:p.name,source:c.source,module:c.module,title:c.title,origin:c.origin,status:excluded?'excluded':eligible?'confirmed':'pending',edited:!!c.edited,updatedAt:c.updatedAt||e?.updatedAt||p.createdAt,
     readiness:{eligible,replayable:eligible&&!!paths[c.id]},script:{status:'none',stale:false,versionId:null,engine:'ai'},
     latest:liveJob(e?.lastResult?.jobId)?{jobId:e!.lastResult!.jobId!,status:e!.lastResult!.status,at:e!.lastResult!.at}:undefined,relatedCount:c.relations.length+(incoming.get(c.id)||0),...caseSteps(c,undefined)};});}
  if(usesSpecs(p)){const specs=await caseAssets.specs(p.id);const w=chats.workspace(p.id);
   return Promise.all(assets.map(async c=>{const sp=specs[c.id];const stale=!!sp&&sp.digest!==caseDigest(c);const eligible=isConfirmedForRun(c,lib,sp,true);
    const code=sp&&!stale?await fs.readFile(path.join(w.dir,sp.file),'utf8').catch(()=>undefined):undefined;
    const steps=code?{steps:specSteps(code,c.expectations.map(e=>e.id)).map(x=>({id:x.id,kind:x.kind,text:x.text})),stepsSource:'script' as const}:caseSteps(c,undefined);
    const status=sp?.status==='excluded'||c.source==='ai'&&c.status==='excluded'?'excluded':eligible?'confirmed':'pending';
    return {id:c.id,projectId:p.id,projectName:p.name,source:c.source,module:c.module,title:c.title,origin:c.origin,status,edited:!!c.edited,updatedAt:c.updatedAt||sp?.generatedAt||p.createdAt,
     readiness:{eligible,replayable:eligible},script:{status:sp?sp.status:'none',stale,versionId:null,engine:'playwright',file:sp?.file},
     latest:sp?.last?.jobId?{jobId:sp.last.jobId,status:sp.last.status,at:sp.last.at}:undefined,relatedCount:c.relations.length+(incoming.get(c.id)||0),...steps};}));}
  return assets.map(c=>{const e=lib.workspace[c.id];const version=(lib.versions[c.module]||[]).find(v=>v.id===lib.selected[c.module]);
   // Review state: an AI case has its own (saved / confirmed); an imported case's is its script's.
   const status=c.source==='ai'?c.status||'pending':e?.status==='excluded'?'excluded':e?.status==='confirmed'&&!e.stale?'confirmed':'pending';
   // Steps come from the confirmed script when there is one; c.status is case review, not script review.
   const confirmedPlan=e?.status==='confirmed'&&!e.stale&&e.plan?e.plan:version?.plans[c.id]&&!e?.stale?version.plans[c.id]:undefined;
   const eligible=isConfirmedForRun(c,lib);
   const canReplay=!e?.stale&&!!(version?version.plans[c.id]:e?.plan);
   return {id:c.id,projectId:p.id,projectName:p.name,source:c.source,module:c.module,title:c.title,origin:c.origin,status,edited:!!c.edited,updatedAt:c.updatedAt||e?.updatedAt||p.createdAt,
    readiness:{eligible,replayable:eligible&&canReplay},
    script:{status:e?.plan||e?.status==='excluded'?e.status:'none',stale:!!e?.stale,versionId:version?.plans[c.id]?version.id:null},
    latest:liveJob(e?.lastResult?.jobId)?{jobId:e!.lastResult!.jobId!,status:e!.lastResult!.status,at:e!.lastResult!.at}:undefined,relatedCount:c.relations.length+(incoming.get(c.id)||0),...caseSteps(c,confirmedPlan)};});
 }
 const contentPatch=z.object({module:z.string().trim().min(1).max(100).optional(),title:z.string().trim().min(1).max(200).optional(),preconditions:z.string().max(2000).optional(),instructions:z.string().trim().min(1).max(8000).optional(),
  expectations:z.array(z.object({id:z.string().min(1).max(40),text:z.string().trim().min(1).max(1000)})).min(1).max(30).optional(),relations:z.array(z.string().max(120)).max(50).optional(),
  steps:z.array(z.object({id:z.string().min(1).max(40),kind:z.enum(['operation','assertion']),text:z.string().trim().min(1).max(1000)})).min(1).max(60).optional()}).strict();
 async function caseRoute(req:http.IncomingMessage,res:http.ServerResponse,url:URL,p:Project,rest:string[]){
  if(req.method==='GET'&&rest.length===0){send(res,200,{cases:await caseRows(p)});return;}
  if(req.method==='POST'&&rest[0]==='review'){const b=z.object({caseIds:z.array(z.string()).min(1).max(500),action:z.enum(['confirm','exclude','include','reset'])}).parse(await json(req));
   const {assets}=await allCases(p);const ai=b.caseIds.filter(id=>assets.find(c=>c.id===id)?.source==='ai');const imp=b.caseIds.filter(id=>!ai.includes(id));
   if(b.caseIds.some(id=>!assets.some(c=>c.id===id)))fail('部分用例不存在，请刷新后重试');
   if(usesSpecs(p)){const specs=await caseAssets.specs(p.id);
    // Confirming means confirming the case's script: a case without one (or with a stale one) is generated first.
    const none=b.action==='confirm'?b.caseIds.filter(id=>{const c=assets.find(x=>x.id===id)!;return !specs[id]||specs[id].digest!==caseDigest(c);}):[];
    if(none.length)fail('这些用例还没有和当前内容对应的脚本，请先「开始执行」生成：'+none.slice(0,5).join('、'));
    await caseAssets.reviewSpecs(p.id,b.caseIds,b.action);if(ai.length)await caseAssets.reviewAI(p.id,ai,b.action);
    send(res,200,{cases:await caseRows(p)});return;}
   if(ai.length)await caseAssets.reviewAI(p.id,ai,b.action);
   if(imp.length)try{await scripts.review(p.id,imp,b.action);}catch(e){fail((e as Error).message);}
   send(res,200,{cases:await caseRows(p)});return;}
  const {assets}=await allCases(p);const c=assets.find(x=>x.id===decodeURIComponent(rest[0]||''))||fail('用例不存在',404);
  if(req.method==='GET'&&rest.length===1){send(res,200,await caseDetail(p,c,assets));return;}
  if(req.method==='GET'&&rest[1]==='shots'&&rest[2]&&rest.length===3){await file(res,scripts.shotPath(p.id,shotFolder(c.id)+'/'+decodeURIComponent(rest[2])),true);return;}
  if(req.method==='PATCH'&&rest.length===1){const {steps,...b}=contentPatch.parse(await json(req));
   if(steps){if(b.instructions!==undefined||b.expectations!==undefined)fail('steps 不能和 instructions、expectations 同时传');
    if(!steps.some(s=>s.kind==='operation')||!steps.some(s=>s.kind==='assertion'))fail('步骤里至少要有一个操作和一个断言');Object.assign(b,stepsToCase(steps));}
   if(b.relations&&b.relations.some(id=>!assets.some(x=>x.id===id)))fail('关联的用例不存在');
   await caseAssets.edit(p.id,c,b);const after=(await allCases(p)).assets.find(x=>x.id===c.id)!;await scripts.reconcile(p.id,[after]);send(res,200,await caseDetail(p,after,(await allCases(p)).assets));return;}
  if(req.method==='POST'&&rest[1]==='reset-edit'){if(c.source!=='import')fail('只有导入用例可以恢复表格内容');await caseAssets.resetEdit(p.id,c.id);const after=(await allCases(p)).assets;await scripts.reconcile(p.id,after);send(res,200,await caseDetail(p,after.find(x=>x.id===c.id)!,after));return;}
  if(req.method==='DELETE'&&rest.length===1){if(c.source!=='ai')fail('导入用例请在表格里删除后重新上传');await caseAssets.removeAI(p.id,c.id);await scripts.review(p.id,[c.id],'reset').catch(()=>{});send(res,200,{ok:true});return;}
  fail('接口不存在',404);
 }
 /** Case detail (2.3): readable operations and assertions first, engine details apart, recent executions. */
 async function caseDetail(p:Project,c:AssetCase,assets:AssetCase[]){
  const lib=await scripts.load(p.id);const e=lib.workspace[c.id];const version=(lib.versions[c.module]||[]).find(v=>v.id===lib.selected[c.module]);
  const plan=(version?.plans[c.id]&&!e?.stale?version.plans[c.id]:e?.plan);
  const confirmedPlan=e?.status==='confirmed'&&!e.stale&&e.plan?e.plan:version?.plans[c.id]&&!e?.stale?version.plans[c.id]:undefined;const expect=new Map(c.expectations.map(x=>[x.id,x.text]));
  const related=[...c.relations.map(r=>({...r,direction:'out' as const})),...assets.flatMap(x=>x.relations.filter(r=>r.caseId===c.id).map(r=>({caseId:x.id,type:r.type,direction:'in' as const})))]
   .map(r=>{const o=assets.find(x=>x.id===r.caseId);return o?{id:o.id,title:o.title,source:o.source,type:r.type,direction:r.direction}:undefined;}).filter(Boolean);
  const executions=state.jobs.filter(j=>j.projectId===p.id&&j.kind!=='explore'&&(j.snapshot?j.snapshot.some(x=>x.caseId===c.id):j.config.caseIds?.includes(c.id))).slice(0,20)
   .map(j=>({jobId:j.id,number:j.number,at:j.createdAt,status:j.status,versionId:j.snapshot?.find(x=>x.caseId===c.id)?.versionId??null,durationMs:j.startedAt&&j.finishedAt?Date.parse(j.finishedAt)-Date.parse(j.startedAt):undefined}));
  if(usesSpecs(p)){const sp=(await caseAssets.specs(p.id))[c.id];const stale=!!sp&&sp.digest!==caseDigest(c);const w=chats.workspace(p.id);
   const code=sp?await fs.readFile(path.join(w.dir,sp.file),'utf8').catch(()=>undefined):undefined;const exp=new Map(c.expectations.map(x=>[x.id,x.text]));
   const steps=code?specSteps(code,c.expectations.map(e=>e.id)):[];const {relations:_x,...rest}=c;
   return {case:{...rest,projectId:p.id,...(code&&!stale?{steps:steps.map(x=>({id:x.id,kind:x.kind,text:x.text})),stepsSource:'script'}:caseSteps(c,undefined))},related,
    script:sp&&code!==undefined?{status:sp.status,versionId:null,stale,engine:'playwright',file:sp.file,generatedAt:sp.generatedAt,sessionId:sp.sessionId,last:sp.last,code,
     steps:steps.map(x=>({id:x.id,kind:x.kind,text:x.text,expectation:x.expectationId?exp.get(x.expectationId):undefined,manual:x.manual,technical:{action:x.kind==='assertion'?(x.manual?'manualCheck':'expect'):'step'}}))}:null,
    executions,stepShots:undefined,staleShots:[]};}
  const {relations:_r,...content}=c;const shotBase='/api/projects/'+p.id+'/cases/assets/'+encodeURIComponent(c.id)+'/shots/';
  const stepShots=e?.plan?Object.fromEntries(Object.entries(await scripts.shotsFor(p.id,c.id,e.plan)).map(([id,f])=>[id,shotBase+encodeURIComponent(path.basename(f))])):undefined;
  const staleShots=e?.plan?await scripts.staleShotsFor(p.id,c.id,e.plan):[];
  return {case:{...content,projectId:p.id,...caseSteps(c,confirmedPlan)},related,
   script:plan?{status:e?.status||'pending',versionId:version?.plans[c.id]&&!e?.stale?version.id:null,stale:!!e?.stale,
    steps:plan.steps.map(st=>({id:st.id,kind:/^(assert|aiAssert)/.test(st.action)?'assertion':'operation',text:st.description,expectation:st.expectationId?expect.get(st.expectationId):undefined,
     input:st.action==='fill'&&st.value&&!/password|密码|pwd/i.test(st.description+' '+JSON.stringify(st.target||{}))?st.value:undefined,technical:{action:st.action,target:st.target,timeoutMs:st.timeoutMs}}))}:null,
   executions,stepShots,staleShots};
 }
 async function suiteRoute(req:http.IncomingMessage,res:http.ServerResponse,p:Project,rest:string[]){
  const body=z.object({name:z.string().trim().min(1).max(60),caseIds:z.array(z.string()).max(500)});
  const check=async(ids:string[])=>{const {assets}=await allCases(p);const bad=ids.filter(id=>!assets.some(c=>c.id===id));if(bad.length)fail('用例不存在：'+bad.slice(0,3).join('、'));};
  if(req.method==='GET'&&rest.length===0){send(res,200,{suites:await caseAssets.suites(p.id)});return;}
  if(req.method==='POST'&&rest.length===0){const b=body.parse(await json(req));await check(b.caseIds);send(res,201,await caseAssets.saveSuite(p.id,b).catch(e=>fail((e as Error).message,(e as any).status||400)));return;}
  if(req.method==='PUT'&&rest[0]){const b=body.parse(await json(req));await check(b.caseIds);send(res,200,await caseAssets.saveSuite(p.id,{...b,id:rest[0]}).catch(e=>fail((e as Error).message,(e as any).status||400)));return;}
  if(req.method==='DELETE'&&rest[0]){if(!await caseAssets.removeSuite(p.id,rest[0]))fail('用例集不存在',404);send(res,200,{ok:true});return;}
  fail('接口不存在',404);
 }
 /** 2.2: candidates of a conversation become AI cases of a project (pending, or confirmed in one step). */
 async function saveCandidates(s:import('./chat-agent.js').Session,b:{projectId?:string;items:{candidateIndex:number;relatesTo?:string[]}[];confirm:boolean;requestId:string}){
  const target=s.projectId===FREE?(b.projectId||fail('临时对话请先选择要保存到的系统，或先「保存为项目」')):s.projectId;
  const p=project(target);if(p.demo)fail('示例项目不能保存用例');
  const {assets}=await allCases(p);const items=b.items.map(it=>{const c=s.candidates[it.candidateIndex]||fail('候选用例不存在：第 '+(it.candidateIndex+1)+' 条');
   const rel=it.relatesTo||[];if(rel.some(id=>!assets.some(x=>x.id===id)))fail('关联的用例不存在');
   return {content:{module:c.module||'AI 测试',title:c.title,preconditions:c.preconditions||'',instructions:numbered(c.steps),expectations:c.expected.map((t,i)=>({id:'E'+(i+1),text:t}))},
    sessionId:s.id,candidateIndex:it.candidateIndex,verified:c.verified,evidence:c.evidence,relatesTo:rel};});
  const r=await caseAssets.saveAI(p.id,b.requestId,b.confirm,items);
  // Cases recorded with operations get those steps as a regression script, plus one AI check per expectation.
  const fresh=items.filter(x=>!r.skipped.some(k=>k.candidateIndex===x.candidateIndex));
  if(!r.repeated)for(const [i,id] of r.ids.entries()){const it=fresh[i];if(!it)continue;
   const ops=s.candidates[it.candidateIndex].ops||[];const recorded=ops.flatMap(n=>{const e=s.entries[n];return e?.kind==='tool'&&e.step?[e.step]:[];});if(!recorded.length)continue;
   const test=caseSchema.parse({id,...it.content,origin:'ai'});
   const steps=[...recorded.map((x,k)=>({...x,id:'s'+(k+1)})),...test.expectations.map((e,k)=>({id:'s'+(recorded.length+k+1),action:'aiAssert' as const,description:'检查：'+e.text,prompt:e.text,expectationId:e.id}))];
   try{const plan=validatePlan(test,{caseId:id,steps});
    // Recorded steps keep the chat screenshot taken right after each operation.
    if(await scripts.adopt(p.id,test,plan,!!b.confirm))for(const [k,n] of ops.filter(n=>{const e=s.entries[n];return e?.kind==='tool'&&e.step;}).entries()){
     const e=s.entries[n];const st=plan.steps.find(x=>x.id==='s'+(k+1));
     if(e?.kind==='tool'&&e.shot&&st)try{await scripts.putShot(p.id,id,st.id,chats.shotFile(s,e.shot),st,'chat');}catch{}}
   }catch(e){console.error('对话脚本生成失败',id,e);}}
  const rows=await caseRows(p);if(!r.repeated)await chats.noteSaved(s,p.id,r.ids,b.items.map(x=>x.candidateIndex));
  return {project:{id:p.id,name:p.name},saved:rows.filter(x=>r.ids.includes(x.id)),skipped:r.skipped};
 }
 // AI 助手. `rest` starts at 'chat'. owner is a project id, or FREE for conversations without a project (/api/chat/...).
 const modeSchema=z.enum(agentModes as [AgentMode,...AgentMode[]]);
 const chatSettings=z.object({approval:z.enum(['ask','auto']).optional(),model:z.string().trim().max(200).nullable().optional(),off:z.array(z.string().max(20)).max(20).optional()});
 const saveItems=z.array(z.object({candidateIndex:z.number().int().min(0),relatesTo:z.array(z.string().max(120)).max(20).optional()})).min(1).max(100);
 async function chatRoute(req:http.IncomingMessage,res:http.ServerResponse,url:URL,rest:string[],owner:string){
  const known=state.projects.filter(x=>!x.demo).map(x=>x.id);
  if(req.method==='GET'&&rest[1]==='skills'&&rest.length===2){send(res,200,{skills:(await chats.skills()).map(k=>({name:k.name,description:k.description}))});return;}
  if(req.method==='GET'&&rest[1]==='tools'&&rest.length===2){send(res,200,{groups:toolGroups});return;}
  // The planner model's gateway, listed for the model picker; the key never leaves the server.
  if(req.method==='GET'&&rest[1]==='models'&&rest.length===2){const m=models.public().planner as any;let list:string[]=[];let error='';
   if(m.baseURL){try{list=(await models.list('planner',{baseURL:m.baseURL,model:m.model,timeoutMs:Math.min(m.timeoutMs||20000,20000)})).models;}catch(e){error=(e as Error).message;}}
   send(res,200,{current:m.model||'',models:list,error});return;}
  if(req.method==='GET'&&rest.length===1){send(res,200,{sessions:owner===FREE?await chats.listAll(known):await chats.list(owner)});return;}
  if(req.method==='POST'&&rest.length===1){const b=z.object({skills:z.array(z.string().max(64)).max(20).default([]),mode:modeSchema.default('chat'),projectId:z.string().optional()}).merge(chatSettings).parse(await json(req));
   // From the free page a saved project can still be picked: the conversation then belongs to it.
   const target=owner===FREE&&b.projectId?(known.includes(b.projectId)?b.projectId:fail('项目不存在或不支持 AI 助手',404)):owner;
   send(res,201,chats.view(await chats.create(target,b.skills,b.mode,{approval:b.approval,model:b.model||undefined,off:b.off})));return;}
  if(!rest[1])fail('接口不存在',404);
  // A project's Playwright workspace (shared by its conversations).
  if(rest[1]==='scripts'&&owner!==FREE){const w=chats.workspace(owner);const pr=project(owner);
   if(req.method==='GET'&&rest.length===2){send(res,200,{...await chats.scripts(owner),dir:w.dir,running:scriptRuns.has(owner)});return;}
   await scriptsRoute(req,res,url,rest.slice(2),owner,w,pr.baseURL,pr.name,false);return;}
  // A conversation by id: on the free page any conversation (free or a project's) is reachable; under a project only its own.
  const s=owner===FREE?await chats.listAll(known).then(()=>chats.find(rest[1])):await chats.get(owner,rest[1]);
  const sid=s.projectId===FREE?FREE+'/'+s.id:s.projectId;
  if(rest[2]==='scripts'){const w=chats.workspace(sid);const base=s.projectId===FREE?s.target?.url||'about:blank':project(s.projectId).baseURL;
   if(req.method==='GET'&&rest.length===3){send(res,200,{...await chats.scripts(sid),dir:w.dir,running:scriptRuns.has(sid)});return;}
   await scriptsRoute(req,res,url,rest.slice(3),sid,w,base,s.projectId===FREE?'临时测试':project(s.projectId).name,s.projectId===FREE);return;}
  if(req.method==='GET'&&rest.length===2){send(res,200,chats.view(s));return;}
  if(req.method==='GET'&&rest[2]==='shot'&&rest[3]){await file(res,chats.shotFile(s,rest[3]),true);return;}
  if(req.method==='POST'&&rest[2]==='messages'){const b=z.object({text:z.string().trim().min(1).max(4000),skills:z.array(z.string().max(64)).max(20).optional(),mode:modeSchema.optional()}).parse(await json(req));await chats.send(s,b.text,b.skills,b.mode);send(res,202,chats.view(s));return;}
  if(req.method==='POST'&&rest[2]==='stop'){await chats.stop(s);send(res,202,chats.view(s));return;}
  if(req.method==='POST'&&rest[2]==='approve'){const b=z.object({id:z.string(),approved:z.boolean()}).parse(await json(req));await chats.approve(s,b.id,b.approved);send(res,200,chats.view(s));return;}
  if(req.method==='POST'&&rest[2]==='captcha'){const b=z.object({id:z.string(),code:z.string().max(64).optional()}).parse(await json(req));await chats.answerCaptcha(s,b.id,b.code);send(res,200,chats.view(s));return;}
  if(req.method==='POST'&&rest[2]==='ask'){const b=z.object({id:z.string(),values:z.record(z.string(),z.string().max(2000)).optional(),cancel:z.boolean().optional()}).parse(await json(req));await chats.answerAsk(s,b.id,b.cancel?undefined:b.values);send(res,200,chats.view(s));return;}
  if(req.method==='PUT'&&rest[2]==='settings'){send(res,200,chats.view(await chats.settings(s,chatSettings.parse(await json(req)))));return;}
  if(req.method==='PUT'&&rest[2]==='target'){const b=z.object({url:z.string().trim().min(1).max(2000),login:z.object({url:z.string().trim().max(2000).optional(),username:z.string().trim().min(1).max(500),password:z.string().max(8192).optional(),captcha:z.enum(['auto','none','manual']).default('auto')}).nullable().optional()}).parse(await json(req));
   if(['running','waiting','stopping'].includes(s.status))fail('对话正在执行，请等它结束或先停止',409);send(res,200,chats.view(await chats.setTarget(s,b)));return;}
  if(rest[2]==='files'){
   if(req.method==='POST'&&rest.length===3){const name=decodeURIComponent(String(req.headers['x-filename']||'')).trim();if(!name)fail('缺少文件名');send(res,200,chats.view(await chats.upload(s,name,await body(req,20*1024*1024))));return;}
   if(req.method==='GET'&&rest[3]){const f=chats.uploadFile(s,decodeURIComponent(rest[3]));const b=await fs.readFile(f);res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(path.basename(f)),'X-Content-Type-Options':'nosniff','Cache-Control':'no-store'});res.end(b);return;}
   if(req.method==='DELETE'&&rest[3]){send(res,200,chats.view(await chats.removeUpload(s,decodeURIComponent(rest[3]))));return;}}
  // 保存为项目: a new project from this conversation's address; login is filled in the project's settings.
  if(req.method==='POST'&&rest[2]==='save-cases'){const b=z.object({projectId:z.string().optional(),items:saveItems,confirm:z.boolean().default(false),requestId:z.string().min(8).max(80)}).parse(await json(req));
   if(['running','waiting','stopping'].includes(s.status))fail('对话正在执行，请等它结束后再保存',409);send(res,200,{...await saveCandidates(s,b),session:chats.view(s)});return;}
  if(req.method==='POST'&&rest[2]==='save-offer'&&rest[3]==='dismiss'){send(res,200,chats.view(await chats.dismissOffer(s)));return;}
  if(rest[2]==='record'){if(req.method==='POST'){const b=z.object({title:z.string().trim().max(120).optional(),note:z.string().max(1000).optional()}).parse(await json(req));send(res,200,chats.view(await chats.setRecord(s,b)));return;}
   if(req.method==='DELETE'){send(res,200,chats.view(await chats.setRecord(s,null)));return;}}
  if(req.method==='POST'&&rest[2]==='save-project'){
   const b=z.object({name:z.string().trim().min(1).max(100).optional(),items:saveItems.optional(),confirm:z.boolean().default(false),requestId:z.string().min(8).max(80).default(()=>randomUUID())}).parse(await json(req));
   if(b.items&&['running','waiting','stopping'].includes(s.status))fail('对话正在执行，请等它结束后再保存',409);
   const save=async(p:Project)=>b.items?await saveCandidates(s,{projectId:p.id,items:b.items,confirm:b.confirm,requestId:b.requestId}):{saved:[],skipped:[]};
   // The same request id returns the project it created the first time and the cases saved into it.
   const done=state.projects.find(x=>x.fromChat?.sessionId===s.id&&x.fromChat.requestId===b.requestId);
   if(done){send(res,200,{...await save(done),project:publicProject(done),session:chats.view(s)});return;}
   if(s.projectId!==FREE)fail('这个对话已经属于一个项目');if(s.savedProjectId&&state.projects.some(x=>x.id===s.savedProjectId))fail('这个对话已经保存为项目',409);if(!s.target)fail('请先告诉 AI 要测试的地址，或在「补充信息」里填写');
   // Checked before the project exists, so a bad item does not leave a project behind.
   for(const it of b.items||[]){if(!s.candidates[it.candidateIndex])fail('候选用例不存在：第 '+(it.candidateIndex+1)+' 条');if(it.relatesTo?.length)fail('新项目里还没有可关联的用例');}
   const id=randomUUID();
   const target=new URL(s.target.url);const input=inputSchema.parse({name:b.name||target.hostname.slice(0,100),baseURL:target.origin+'/'});
   const np:Project={...input,id,createdAt:new Date().toISOString(),modules:[],caseCount:0,fromChat:{sessionId:s.id,requestId:b.requestId}};state.projects.push(np);await persist();reschedule(np);
   await chats.markSaved(s,id);send(res,201,{...await save(np),project:publicProject(np),session:chats.view(s)});return;}
  fail('接口不存在',404);
 }
 /** Plans and generated tests of one workspace: read, run, delete, export. Same for project and free conversations. */
 async function scriptsRoute(req:http.IncomingMessage,res:http.ServerResponse,url:URL,rest:string[],key:string,w:ReturnType<typeof chats.workspace>,baseURL:string,name:string,anySite:boolean){
  if(req.method==='GET'&&rest[0]==='file'){const rel=url.searchParams.get('path')||'';const target=rel.startsWith('specs/')?specPath(w,rel.slice(6)):rel.startsWith('tests/generated/')?testPath(w,rel.slice(16)):fail('只能查看测试计划和生成的测试',403);
   if(target.rel!==rel)fail('无效文件路径',403);let text='';try{text=await fs.readFile(target.abs,'utf8');}catch{fail('文件不存在',404);}send(res,200,{path:rel,text});return;}
  if(req.method==='POST'&&rest[0]==='run'){const b=z.object({files:z.array(z.string().regex(/^tests\/generated\/[^/]+\.spec\.ts$/)).max(200).default([])}).parse(await json(req));
   if(scriptRuns.has(key))fail('脚本正在运行，请等待',409);if(baseURL==='about:blank')fail('还没有测试地址');await prepareWorkspace(w,baseURL,{anySite});
   const controller=new AbortController();scriptRuns.set(key,controller);
   try{const r=await runTests(w,b.files.length?b.files:['tests/generated'],controller.signal);const runs=await recordRun(w);send(res,200,{code:r.code,output:r.output.slice(-20000),runs,scripts:await listScripts(w)});}
   finally{scriptRuns.delete(key);}return;}
  if(req.method==='POST'&&rest[0]==='stop'){scriptRuns.get(key)?.abort();send(res,202,{ok:true});return;}
  if(req.method==='DELETE'&&rest[0]==='file'){const rel=url.searchParams.get('path')||'';const target=rel.startsWith('specs/')?specPath(w,rel.slice(6)):rel.startsWith('tests/generated/')?testPath(w,rel.slice(16)):fail('只能删除测试计划和生成的测试',403);if(target.rel!==rel)fail('无效文件路径',403);await fs.rm(target.abs,{force:true});send(res,200,await chats.scripts(key));return;}
  if(req.method==='GET'&&rest[0]==='export'){const zip=new JSZip();const {plans,scripts:list}=await chats.scripts(key);
   zip.file('playwright.config.ts',portableConfig(baseURL));zip.file('package.json',JSON.stringify({name:'regression-lab-tests',private:true,type:'module',scripts:{test:'playwright test'},devDependencies:{'@playwright/test':JSON.parse(await fs.readFile(path.join(root,'node_modules/@playwright/test/package.json'),'utf8')).version}},null,2));
   zip.file('tests/seed.spec.ts',await fs.readFile(w.seed,'utf8').catch(()=>''));for(const x of list)zip.file(x.file,await fs.readFile(path.join(w.dir,x.file)));for(const x of plans)zip.file(x.file,await fs.readFile(path.join(w.dir,x.file)));
   zip.file('README.md','# '+name+' · Playwright 测试\n\n由 Regression Lab 的 AI 助手生成。\n\n```bash\nnpm install\nnpx playwright install chromium\nnpx playwright test\n```\n\n换地址：`BASE_URL=http://... npx playwright test`。需要登录的系统先保存登录状态：`npx playwright codegen --save-storage=.auth/state.json '+baseURL+'`。\n');
   res.writeHead(200,{'Content-Type':'application/zip','Content-Disposition':'attachment; filename="playwright-tests.zip"','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});zip.generateNodeStream({type:'nodebuffer',streamFiles:true}).pipe(res);return;}
  fail('接口不存在',404);
 }
 const server=http.createServer(async(req,res)=>{try{
 const url=new URL(req.url||'/',origin||'http://localhost');const parts=url.pathname.split('/').filter(Boolean);
 const protectedRoute=parts[0]==='api'||parts[0]==='reports';
 if(token&&protectedRoute){const supplied=req.headers.authorization?.replace(/^Bearer /,'')||decodeURIComponent(String(req.headers.cookie||'').split('; ').find(x=>x.startsWith('platform_token='))?.slice(15)||'');const a=Buffer.from(supplied),b=Buffer.from(token);if(a.length!==b.length||!timingSafeEqual(a,b))fail('请输入平台访问令牌',401);}
 if(req.method!=='GET'&&req.method!=='HEAD'&&req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)fail('跨站请求已拒绝',403);
 if(req.method==='POST'&&parts.join('/')==='session'){const b=await json(req);if(!token||b.token!==token)fail('访问令牌不正确',401);res.setHeader('Set-Cookie','platform_token='+encodeURIComponent(token)+'; HttpOnly; SameSite=Strict; Path=/');send(res,200,{ok:true});return;}
 if(parts[0]==='api'){
 if(req.method==='GET'&&parts[1]==='state'){const live=new Map<string,unknown>();for(const j of state.jobs)if(['running','stopping'].includes(j.status)&&j.batchDir){try{{const {live:_snapshot,...progress}=JSON.parse(await fs.readFile(path.join(j.batchDir,'progress.json'),'utf8'));live.set(j.id,{...progress,hasLive:!!_snapshot});}}catch{}}send(res,200,{canStopJobs:true,projects:state.projects.map(publicProject),jobs:state.jobs.map(j=>({...publicJob(j),progress:live.get(j.id)})),model:{planner:(models.public().planner as any).configured,vision:(models.public().vision as any).configured,plannerName:(models.public().planner as any).model||'',visionName:(models.public().vision as any).model||''},version:'0.2.2'});return;}
 if(req.method==='GET'&&parts[1]==='local-ocr'&&parts.length===2){send(res,200,await localOcrStatus());return;}
 if(parts[1]==='model-settings'){
 if(req.method==='GET'&&parts.length===2){send(res,200,models.public());return;}
 if(req.method==='PUT'&&parts.length===2){try{send(res,200,await models.save(await json(req)));}catch(e){fail((e as Error).message);}return;}
 if(req.method==='POST'&&parts[2]==='models'){const b=await json(req);const role=z.enum(['planner','vision']).parse(b.role);try{send(res,200,await models.list(role,b.settings));}catch(e){fail((e as Error).message);}return;}
 if(req.method==='POST'&&parts[2]==='test'){const b=await json(req);const role=z.enum(['planner','vision']).parse(b.role);try{send(res,200,await models.test(role,b.settings));}catch(e){fail((e as Error).message);}return;}
 }
 if(parts[1]==='chat'){await chatRoute(req,res,url,parts.slice(1),FREE);return;}
 // 2.4: every system on one page, and one request that queues a run per system (in order: one queue, R5).
 if(req.method==='GET'&&parts[1]==='regression'&&parts.length===2){
  const rows=await Promise.all(state.projects.filter(x=>!x.demo).map(async x=>{const cs=await caseRows(x).catch(()=>[]);const jobs=state.jobs.filter(j=>j.projectId===x.id&&j.kind!=='explore');
   const last=jobs.find(j=>j.summary&&!['queued','running','stopping'].includes(j.status));
   const eligible=cs.filter(c=>c.readiness.eligible).length;
   const replayable=cs.filter(c=>c.readiness.replayable).length;
   return {projectId:x.id,name:x.name,baseURL:x.baseURL,login:{enabled:!!x.login?.enabled,username:x.login?.enabled?x.login.username:undefined},
    counts:{total:cs.length,eligible,replayable,requiresPlanning:eligible-replayable,confirmed:cs.filter(c=>c.status==='confirmed').length,pending:cs.filter(c=>c.status==='pending').length,stale:cs.filter(c=>c.script.stale).length,bySource:{import:cs.filter(c=>c.source==='import').length,ai:cs.filter(c=>c.source==='ai').length}},
    suites:(await caseAssets.suites(x.id)).map(t=>({id:t.id,name:t.name,caseCount:t.caseIds.length})),
    lastRun:last&&{jobId:last.id,number:last.number,status:last.status,at:last.createdAt,passed:last.summary!.passed,failed:last.summary!.failed,blocked:last.summary!.blocked},
    running:jobs.some(j=>['queued','running','stopping'].includes(j.status))};}));
  send(res,200,{systems:rows});return;}
 if(req.method==='POST'&&parts[1]==='regression'&&parts[2]==='runs'&&parts.length===3){
  const scope=z.discriminatedUnion('kind',[z.object({kind:z.literal('all-confirmed')}),z.object({kind:z.literal('suite'),suiteId:z.string()}),z.object({kind:z.literal('modules'),modules:z.array(z.string()).min(1).max(100)}),z.object({kind:z.literal('cases'),caseIds:z.array(z.string()).min(1).max(500)})]);
  const b=z.object({requestId:z.string().min(8).max(80),targets:z.array(z.object({projectId:z.string(),scope,source:z.enum(['import','ai']).optional()})).min(1).max(20)}).parse(await json(req));
  if(new Set(b.targets.map(t=>t.projectId)).size!==b.targets.length)fail('同一个系统只能出现一次');
  const done=state.jobs.filter(j=>j.batchId===b.requestId);if(done.length){send(res,200,{batchId:b.requestId,repeated:true,jobs:done.map(j=>({projectId:j.projectId,jobId:j.id,caseCount:j.snapshot?.length??0}))});return;}
  // Validate every target before queueing any, so a bad one does not leave half a batch.
  const plans=[];for(const t of b.targets){const x=project(t.projectId);if(x.demo)fail('示例项目不能加入多系统回归');
   if(state.jobs.some(j=>j.projectId===x.id&&j.kind!=='explore'&&['queued','running','stopping'].includes(j.status)))fail('「'+x.name+'」已有回归在排队或运行',409);
   const {assets}=await allCases(x);let modules:string[]=[];let caseIds:string[]|undefined;
   if(t.scope.kind==='modules'){const known=new Set(assets.map(c=>c.module));const bad=t.scope.modules.filter(m=>!known.has(m));if(bad.length)fail('「'+x.name+'」没有模块：'+bad.join('、'));modules=t.scope.modules;}
   if(t.scope.kind==='cases'){const bad=t.scope.caseIds.filter(id=>!assets.some(c=>c.id===id));if(bad.length)fail('「'+x.name+'」没有用例：'+bad.slice(0,3).join('、'));caseIds=t.scope.caseIds;}
   if(t.scope.kind==='suite'){const suiteId=t.scope.suiteId;const suite=(await caseAssets.suites(x.id)).find(y=>y.id===suiteId)||fail('「'+x.name+'」的用例集不存在');
    caseIds=suite.caseIds.filter(id=>assets.some(c=>c.id===id));if(!caseIds.length)fail('「'+x.name+'」的用例集「'+suite.name+'」里没有可执行的用例');}
   const source=t.scope.kind==='all-confirmed'||t.scope.kind==='modules'?t.source:undefined;
   // Same rule as enqueue's onlyConfirmed, checked here so a system with nothing to run refuses the whole batch.
   if(!caseIds){const lib=await scripts.load(x.id);const sp=await caseAssets.specs(x.id);const ok=assets.filter(c=>(!modules.length||modules.includes(c.module))&&(!source||c.source===source)&&isConfirmedForRun(c,lib,sp[c.id],usesSpecs(x),aiLed(x)));
    if(!ok.length)fail('「'+x.name+'」所选范围内没有已确认的用例');}
   plans.push({x,modules,caseIds,source});}
  const jobs=[];for(const pl of plans){const j=await enqueue(pl.x,pl.modules,'manual',{caseIds:pl.caseIds,batchId:b.requestId,source:pl.source,onlyConfirmed:!pl.caseIds,exploreAfterCases:false}) as any;jobs.push({projectId:pl.x.id,jobId:j.id,caseCount:state.jobs.find(y=>y.id===j.id)?.snapshot?.length??0});}
  send(res,202,{batchId:b.requestId,jobs});return;}
 // 2.5: regression jobs and the conversations the user saved to records, newest first.
 if(req.method==='GET'&&parts[1]==='records'&&parts.length===2){
  const want=url.searchParams.getAll('project');const type=url.searchParams.get('type');const st=url.searchParams.get('status');const from=url.searchParams.get('from');const to=url.searchParams.get('to');
  const size=Math.min(200,Math.max(1,Number(url.searchParams.get('size')||50)));const page=Math.max(1,Number(url.searchParams.get('page')||1));
  const name=(id:string)=>id===FREE?'未绑定项目':state.projects.find(x=>x.id===id)?.name||'已删除的项目';
  const jobs=type==='assistant'?[]:state.jobs.flatMap(j=>{
   const standalone=j.kind==='explore'&&j.trigger==='manual';
   if(j.kind==='explore'&&(!standalone||j.trigger==='map'))return [];
   const jobType=standalone?'explore':'regression';
   if(type&&type!==jobType)return [];
   const title=j.kind==='explore'?(standalone?'AI 探索 #':'补充探索 #')+(j.number??'?'):'第 '+(j.number??'?')+' 次回归';
   return [{type:jobType,kind:j.kind,parentJobId:j.parentJobId,id:j.id,projectId:j.projectId,projectName:j.projectName,title,status:j.status,at:j.createdAt,batchId:j.batchId,hasReport:!!j.reportDir,
    summary:j.summary&&{passed:j.summary.passed,failed:j.summary.failed,blocked:j.summary.blocked,unverifiable:j.summary.unverifiable,review:j.summary.review,outdated:j.summary.outdated},explore:exploreView(j)}];
  });
  const talks=type&&type!=='assistant'?[]:(await chats.recorded(state.projects.filter(x=>!x.demo).map(x=>x.id))).map(c=>({type:'assistant' as const,id:c.id,projectId:c.projectId,projectName:name(c.projectId),title:c.record!.title,note:c.record!.note,status:c.status,at:c.record!.at,
   summary:{candidates:c.candidates.length,saved:c.candidates.filter(x=>x.saved).length}}));
  const rows=[...jobs,...talks].filter(r=>(!want.length||want.includes(r.projectId))&&(!st||r.status===st)&&(!from||r.at>=from)&&(!to||r.at<=to)).sort((x,y)=>y.at.localeCompare(x.at));
  send(res,200,{total:rows.length,page,size,records:rows.slice((page-1)*size,page*size)});return;}
 if(req.method==='GET'&&parts[1]==='cases'&&parts.length===2){
  const want=url.searchParams.getAll('project');const src=url.searchParams.get('source');const mod=url.searchParams.get('module');const st=url.searchParams.get('status');const q=(url.searchParams.get('q')||'').trim().toLowerCase();
  const size=Math.min(200,Math.max(1,Number(url.searchParams.get('size')||50)));const page=Math.max(1,Number(url.searchParams.get('page')||1));
  const scoped=(await Promise.all(state.projects.filter(x=>!x.demo&&(!want.length||want.includes(x.id))).map(x=>caseRows(x).catch(()=>[])))).flat();
  const modules=[...new Set(scoped.map(c=>c.module))].sort((a,b)=>a.localeCompare(b,'zh-CN'));
  const rows=scoped.filter(r=>(!src||r.source===src)&&(!mod||r.module===mod)&&(!st||r.status===st)&&(!q||r.title.toLowerCase().includes(q)||r.id.toLowerCase().includes(q)));
  send(res,200,{total:rows.length,page,size,cases:rows.slice((page-1)*size,page*size),filters:{modules}});return;}
 // A regular project filled with sample cases so every entry has something to open; the fixed p.demo sample above stays separate.
 if(req.method==='POST'&&parts[1]==='demo'&&parts[2]==='seed'&&parts.length===3){const existing=state.projects.find(p=>p.seeded&&p.name===DEMO_SEED_NAME);if(existing){send(res,200,publicProject(existing));return;}
  const id=randomUUID();const {casesFile,cases,confirmed}=await seedDemo(root,data,id,caseAssets,scripts);
  const p:Project={id,createdAt:new Date().toISOString(),name:DEMO_SEED_NAME,baseURL:origin+'/demo-target',sourceDir:path.join(root,'examples/source'),extensionPath:path.join(root,'examples/extension'),explore:false,cron:'',timezone:'Asia/Shanghai',scheduleEnabled:false,casesFile,filename:'cases.xlsx',modules:[...new Set(cases.map(c=>c.module))],caseCount:cases.length,seeded:true};
  state.projects.push(p);await persist();
  // One sample regression so the regression page and records have a result: only cases whose confirmed script replays without the model.
  const job=confirmed.length?await enqueue(p,[],'demo-seed',{caseIds:confirmed}) as any:undefined;
  send(res,201,{...publicProject(p),jobId:job?.id});return;}
 if(req.method==='POST'&&parts[1]==='demo'){const existing=state.projects.find(p=>p.demo);if(existing){send(res,200,publicProject(existing));return;}await sample();const p:Project={id:randomUUID(),createdAt:new Date().toISOString(),name:'示例 · Web 与插件回归',baseURL:origin+'/demo-target',sourceDir:path.join(root,'examples/source'),extensionPath:path.join(root,'examples/extension'),explore:false,cron:'',timezone:'Asia/Shanghai',scheduleEnabled:false,casesFile:path.join(root,'examples/cases.xlsx'),filename:'cases.xlsx',modules:['任务','校验','插件'],caseCount:3,demo:true};state.projects.push(p);await persist();send(res,201,publicProject(p));return;}
 if(req.method==='POST'&&parts.length===2&&parts[1]==='projects'){const input=inputSchema.parse(projectInput(await json(req)));validateSchedule(input);const id=randomUUID();const login=input.login?await logins.save(id,input.login).catch(e=>fail((e as Error).message)):undefined;const p:Project={...input,login,id,createdAt:new Date().toISOString(),modules:[],caseCount:0};state.projects.push(p);await persist();reschedule(p);send(res,201,publicProject(p));return;}
 if(parts[1]==='projects'&&parts[2]){const p=project(parts[2]);
 if(req.method==='DELETE'&&parts[3]==='jobs'&&parts.length===4){
  // Finished records only; a run stays while the exploration that follows it is still going.
  const mine=state.jobs.filter(j=>j.projectId===p.id);const busy=new Set(mine.filter(isActiveJob).flatMap(j=>[j.id,j.parentJobId||'']));
  const list=mine.filter(j=>!busy.has(j.id));await deleteJobs(list);send(res,200,{ok:true,deleted:list.length,kept:mine.length-list.length});return;
 }
 if(req.method==='DELETE'&&parts.length===3){
  if(state.jobs.some(j=>j.projectId===p.id&&isActiveJob(j)))fail('项目还有正在执行或排队的任务，请先停止或取消',409);
  await chats.removeProject(p.id).catch(e=>fail((e as Error).message,(e as any).status||500));
  tasks.get(p.id)?.destroy();tasks.delete(p.id);
  const jobs=state.jobs.filter(j=>j.projectId===p.id);state.projects=state.projects.filter(x=>x.id!==p.id);if(state.numbers)delete state.numbers[p.id];
  await deleteJobs(jobs);
  await caseAssets.removeProject(p.id);await scripts.removeProject(p.id);await logins.remove(p.id);await fs.rm(path.join(data,'ai-paths',p.id+'.json'),{force:true});
  await removeInside(path.join(data,'runs',p.id),'runs');await removeInside(path.join(data,'playwright',p.id),'playwright');
  if(p.casesFile){const base=p.casesFile.replace(/\.json$/,'');for(const f of [base,base+'.json'])await removeInside(f,'uploads');}
  send(res,200,{ok:true,deletedJobs:jobs.length});return;
 }
 if(req.method==='PATCH'&&parts.length===3){
  if(p.demo)fail('示例项目保持固定配置；请新建实际项目');
  const {configuration,...fields}=projectSettingsSchema.parse(await json(req));
  if(configuration){
   validateSchedule(configuration);
   const {login:loginDraft,...settings}=configuration;
   const login=loginDraft?await logins.save(p.id,loginDraft).catch(e=>fail((e as Error).message)):p.login;
   Object.assign(p,settings,{login});
  }
  Object.assign(p,fields);await persist();
  if(configuration)reschedule(p);
  send(res,200,publicProject(p));return;
 }
 if(req.method==='PUT'&&parts[3]==='execution-settings'&&parts.length===4){
  if(p.demo)fail('示例项目保持固定配置；请新建实际项目');
  const input=executionSettingsSchema.parse(await json(req));
  validateSchedule(input);
  const {login:loginDraft,...fields}=input;
  const login=loginDraft?await logins.save(p.id,loginDraft).catch(e=>fail((e as Error).message)):p.login;
  Object.assign(p,fields,{login});await persist();reschedule(p);send(res,200,publicProject(p));return;
 }
 if(req.method==='PUT'&&parts.length===3){const raw=projectInput(await json(req));const input=inputSchema.parse(raw);
  // A settings form that predates the field keeps the project's choice.
  if(raw&&typeof raw==='object'&&!('scriptEngine' in raw)&&p.scriptEngine)input.scriptEngine=p.scriptEngine;if(raw&&typeof raw==='object'&&!('executor' in raw)&&p.executor)input.executor=p.executor;validateSchedule(input);if(p.demo)fail('示例项目保持固定配置；请新建实际项目');const {login:loginDraft,...fields}=input;const login=loginDraft?await logins.save(p.id,loginDraft).catch(e=>fail((e as Error).message)):p.login;Object.assign(p,fields,{login});await persist();reschedule(p);send(res,200,publicProject(p));return;}
 if(req.method==='POST'&&parts[3]==='cases'&&parts.length===4){if(p.demo)fail('请新建项目上传实际用例');const bytes=await body(req);const temp=path.join(data,'uploads',randomUUID()+'.xlsx');await fs.mkdir(path.dirname(temp),{recursive:true});await fs.writeFile(temp,bytes);try{let cases;let importNote='已在本地读取用例；空白模块沿用上一行，无模块列使用工作表名';try{cases=await importCases(temp);}catch(e){if(!String(e).includes('Unrecognized Excel headers'))throw e;const mapped=await semanticImport(temp,{...process.env,...models.environment()});cases=mapped.cases;importNote='AI 已识别表头，全部用例由本地程序读取；请核对列映射及源行';await fs.writeFile(temp+'.mapping.json',JSON.stringify(mapped,null,2));const mappedFile=temp+'.json';await fs.writeFile(mappedFile,JSON.stringify(mapped.cases));p.casesFile=mappedFile;}
 p.casesFile=p.casesFile===temp+'.json'?p.casesFile:temp;p.filename=decodeURIComponent(String(req.headers['x-filename']||'cases.xlsx')).slice(0,200);p.caseCount=cases.length;p.modules=[...new Set(cases.map(c=>c.module))];p.importNote=importNote;p.importError=undefined;await persist();reschedule(p);send(res,200,{project:publicProject(p),cases});return;}catch(e){await fs.rm(temp,{force:true});const message=(e as Error).message;const timeout=(e as Error).name==='TimeoutError'||/timeout|timed out|请求超时/i.test(message);p.importError=timeout?'AI 识别表格超时：文件已上传，但模型未在配置时间内完成解析。请在「模型接入」调高规划模型请求超时，或使用响应更快的模型后重新上传。已有用例未被替换。':message;await persist();fail(p.importError,timeout?504:400);}}
 if(req.method==='POST'&&parts[3]==='run'){const b=z.object({modules:z.array(z.string()).default([]),caseIds:z.array(z.string()).min(1).max(500).optional(),replan:z.boolean().default(false),exploreAfterCases:z.boolean().default(false),approval:z.enum(['ask','auto']).optional(),generate:z.boolean().optional()}).parse(await json(req));send(res,202,await enqueue(p,b.modules,'manual',{caseIds:b.caseIds,forcePlan:b.replan?b.caseIds:undefined,exploreAfterCases:b.exploreAfterCases,approval:b.approval,generate:b.generate}));return;}
 if(parts[3]==='cases'&&parts[4]==='assets'){await caseRoute(req,res,url,p,parts.slice(5));return;}
 if(parts[3]==='suites'){await suiteRoute(req,res,p,parts.slice(4));return;}
 if(parts[3]==='scripts'){
  if(req.method==='GET'&&parts.length===4){send(res,200,await workbench(p));return;}
  if(req.method==='POST'&&parts[4]==='review'){const b=z.object({caseIds:z.array(z.string()).min(1).max(500),action:z.enum(['confirm','exclude','include','reset'])}).parse(await json(req));try{await scripts.review(p.id,b.caseIds,b.action);}catch(e){fail((e as Error).message);}send(res,200,await workbench(p));return;}
  if(req.method==='POST'&&parts[4]==='accept-grounding'){const b=z.object({caseId:z.string()}).parse(await json(req));const {imported}=await allCases(p);const c=imported.find(c=>c.id===b.caseId)||fail('用例不存在',404);try{await scripts.acceptGrounding(p.id,c.id,c.module);}catch(e){fail((e as Error).message);}send(res,200,await workbench(p));return;}
 }
 if(parts[3]==='versions'){
  if(req.method==='POST'&&parts.length===4){const b=z.object({module:z.string().min(1),note:z.string().max(200).default('')}).parse(await json(req));const {imported}=await allCases(p);const ids=imported.filter(c=>c.module===b.module).map(c=>c.id);if(!ids.length)fail('模块不存在');try{await scripts.createVersion(p.id,b.module,ids,b.note);}catch(e){fail((e as Error).message);}send(res,201,await workbench(p));return;}
  if(req.method==='POST'&&parts[4]==='select'){const b=z.object({module:z.string().min(1),versionId:z.string().nullable()}).parse(await json(req));try{await scripts.selectVersion(p.id,b.module,b.versionId);}catch(e){fail((e as Error).message);}send(res,200,await workbench(p));return;}
  if(req.method==='DELETE'&&parts[4]){const module=url.searchParams.get('module')||fail('缺少模块');try{await scripts.deleteVersion(p.id,module,parts[4]);}catch(e){fail((e as Error).message);}send(res,200,await workbench(p));return;}
 }
 if(parts[3]==='chat'){if(p.demo)fail('示例项目不支持 AI 助手');await chatRoute(req,res,url,parts.slice(3),p.id);return;}
 if(req.method==='GET'&&parts[3]==='overview'){send(res,200,await overview(p));return;}
 if(parts[3]==='explore'){
  if(req.method==='GET'&&parts.length===4){send(res,200,exploration(p,await scripts.load(p.id)));return;}
  // Menu scan only: logs in, walks the menus, saves the function map (no model), so a scope can be picked.
  if(req.method==='POST'&&parts[4]==='map'){if(p.demo)fail('示例项目不支持 AI 自动探索');send(res,202,await enqueueExplore(p,[],'map'));return;}
  if(req.method==='POST'&&parts[4]==='run'){if(p.demo)fail('示例项目不支持 AI 自动探索');const b=z.object({modules:z.array(z.string()).default([])}).parse(await json(req));send(res,202,await enqueueExplore(p,b.modules,'manual'));return;}
  if(req.method==='POST'&&parts[4]==='scenarios'){const b=z.object({ids:z.array(z.string()).min(1).max(500),action:z.enum(['exclude','include','rebaseline'])}).parse(await json(req));await scripts.reviewScenarios(p.id,b.ids,b.action);send(res,200,exploration(p,await scripts.load(p.id)));return;}
  if(req.method==='POST'&&parts[4]==='reset'){await scripts.resetExploration(p.id);send(res,200,exploration(p,await scripts.load(p.id)));return;}
 }
 if(req.method==='GET'&&parts[3]==='cases'&&parts.length===4){if(!p.casesFile)fail('尚未上传用例');send(res,200,{cases:await importedCases(p)});return;}
 }
 if(parts[1]==='jobs'&&parts[2]){const j=state.jobs.find(j=>j.id===parts[2])||fail('任务不存在',404);
 if(req.method==='POST'&&parts[3]==='stop'){
 if(j.status==='stopping'||j.status==='stopped'){send(res,200,publicJob(j));return;}
 const ex=j.status!=='running'&&j.exploreJobId?state.jobs.find(x=>x.id===j.exploreJobId):undefined;
 if(ex&&ex.status==='queued'){ex.status='cancelled';ex.finishedAt=new Date().toISOString();await persist();send(res,202,publicJob(j));return;}
 if(ex&&ex.status==='running'){ex.stopRequestedAt=new Date().toISOString();ex.status='stopping';ex.error='正在停止执行并整理已有报告';await persist();if(inproc.has(ex.id))inproc.get(ex.id)!.abort();else if(activeJobId===ex.id)signalStop();send(res,202,publicJob(j));return;}
 if(j.status!=='running')fail('任务已结束或尚未运行，无需停止',409);
 j.stopRequestedAt=new Date().toISOString();j.status='stopping';j.error='正在停止执行并整理已有报告';await persist();if(inproc.has(j.id))inproc.get(j.id)!.abort();else if(activeJobId===j.id)signalStop();send(res,202,publicJob(j));return;
 }
 if(req.method==='DELETE'&&parts.length===3){const ex=j.exploreJobId?state.jobs.find(x=>x.id===j.exploreJobId):undefined;const list=ex?[j,ex]:[j];
  if(list.some(isActiveJob))fail('执行中或排队中的记录不能删除，请先停止或取消',409);await deleteJobs(list);send(res,200,{ok:true,deleted:list.length});return;}
 if(req.method==='POST'&&parts[3]==='cancel'){if(j.status!=='queued')fail('仅可取消排队中的任务');j.status='cancelled';j.finishedAt=new Date().toISOString();await persist();send(res,200,publicJob(j));return;}
 if(req.method==='GET'&&parts[3]==='archive'){if(!j.reportDir)fail('报告未生成',404);const zip=new JSZip();const root=path.resolve(j.reportDir);const walk=async(dir:string):Promise<void>=>{for(const e of await fs.readdir(dir,{withFileTypes:true})){const f=path.join(dir,e.name);if(e.isDirectory())await walk(f);else zip.file(path.relative(root,f),await fs.readFile(f));}};await walk(root);const name='regression-'+(j.number?'run-'+j.number:j.id)+'.zip';res.writeHead(200,{'Content-Type':'application/zip','Content-Disposition':'attachment; filename="'+name+'"','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});zip.generateNodeStream({type:'nodebuffer',streamFiles:true,compression:'DEFLATE',compressionOptions:{level:3}}).pipe(res);return;}
 // Live exploration view: the engine's snapshot plus the newest screenshot, read only while the job runs.
 if(req.method==='GET'&&parts[3]==='live'){if(!j.batchDir)fail('任务尚未开始',404);let progress:any={};try{progress=JSON.parse(await fs.readFile(path.join(j.batchDir,'progress.json'),'utf8'));}catch{}let log='';try{log=(await fs.readFile(path.join(data,'jobs',j.id+'.log'),'utf8')).slice(-12000);}catch{}
  // Finished runs (and runs from before the live snapshot existed) take their case list from the report.
  let liveView=progress.live||null;
  if(!isActiveJob(j)&&j.kind!=='explore'&&j.reportDir){try{const r=JSON.parse(await fs.readFile(path.join(j.reportDir,'report.json'),'utf8'));const ms=(x:any)=>x.attempts?.reduce((n:number,a:any)=>n+a.steps.reduce((m:number,st:any)=>m+(st.durationMs||0),0),0);
   liveView={cases:[...r.results.map((x:any)=>({id:x.test.id,title:x.test.title,module:x.test.module,status:x.status,ms:ms(x),error:x.error?String(x.error).replace(/\u001b\[[0-9;]*m/g,'').slice(0,200):undefined})),...(r.unexecuted||[]).map((u:any)=>({id:u.id,title:u.title,module:String(u.origin||'').split(':')[0],status:'unexecuted'}))]};}catch{}}
  send(res,200,{job:publicJob(j),progress:{...progress,live:undefined},live:liveView,log});return;}
 if(req.method==='GET'&&parts[3]==='live-shot'){if(!j.batchDir)fail('任务尚未开始',404);let shot='';try{{const l=JSON.parse(await fs.readFile(path.join(j.batchDir,'progress.json'),'utf8')).live;shot=l?.shot||l?.cur?.shot||'';}}catch{}if(!shot)fail('暂无截图',404);const root=path.resolve(j.batchDir);const filename=path.resolve(root,shot);if(!filename.startsWith(root+path.sep))fail('无效截图路径',403);await file(res,filename,true);return;}
 if(req.method==='GET'&&parts[3]==='detail'){let log='';try{log=(await fs.readFile(path.join(data,'jobs',j.id+'.log'),'utf8')).slice(-20000);}catch{}let progress;try{const runRoot=j.config.outputDir;const dirs=(await fs.readdir(runRoot)).filter(x=>x!=='assets').sort().reverse();for(const d of dirs){try{const v=JSON.parse(await fs.readFile(path.join(runRoot,d,'progress.json'),'utf8'));if(j.startedAt&&v.startedAt>=j.startedAt&&(!j.finishedAt||v.startedAt<=j.finishedAt)){progress=v;break;}}catch{}}}catch{}let report;if(j.reportDir)try{const raw=await fs.readFile(path.join(j.reportDir,'report.json'),'utf8');report=JSON.parse(raw.split(JSON.stringify(path.resolve(j.reportDir)+path.sep).slice(1,-1)).join(''));}catch{}const {memory:_m,...exploreSettings}=(j.config.autoExplore||{}) as any;send(res,200,{job:publicJob(j),log,progress,report,settings:j.kind==='explore'?exploreSettings:undefined});return;}}
 fail('接口不存在',404);
 }
 if(parts[0]==='reports'){const j=state.jobs.find(j=>j.id===parts[1]);if(!j?.reportDir)fail('报告未生成',404);const relative=decodeURIComponent(parts.slice(2).join('/'))||'index.html';const filename=path.resolve(j.reportDir,relative);if(!filename.startsWith(path.resolve(j.reportDir)+path.sep))fail('无效报告路径',403);await file(res,filename,true);return;}
 if(url.pathname==='/demo-target'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end(await fs.readFile(path.join(root,'examples/source/index.html')));return;}
 if(req.method!=='GET')fail('不支持的请求',405);
 const files:Record<string,string>={'/':'index.html','/app.js':'app.js','/workbench.js':'workbench.js','/explore.js':'explore.js','/report.js':'report.js','/run-live.js':'run-live.js','/chat.js':'chat.js','/style.css':'style.css','/favicon.svg':'favicon.svg','/favicon.ico':'favicon.svg'};if(!files[url.pathname])fail('页面不存在',404);await file(res,path.join(root,'web',files[url.pathname]));
 }catch(e){send(res,(e as any).status||((e as any).name==='ZodError'?400:500),{error:(e as Error).message});}});
 try{await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(opts.port??Number(process.env.PORT||4400),host,resolve);});}catch(e){await lock.close();await fs.unlink(path.join(data,'server.lock'));throw e;}
 const address=server.address() as any;origin='http://'+(['0.0.0.0','::','::1'].includes(host)?'127.0.0.1':host)+':'+address.port;
 for(const p of state.projects)reschedule(p);void pump();
 return {server,url:origin,close:async()=>{stopping=true;for(const c of scriptRuns.values())c.abort();await chats.close();for(const task of tasks.values())task.destroy();if(child)signalStop();if(activeDone)await activeDone;await write;await new Promise<void>(resolve=>server.close(()=>resolve()));await lock.close();await fs.unlink(path.join(data,'server.lock'));}};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){const app=await createPlatform();console.log('Regression Lab 平台：'+app.url);let closing=false;for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{if(closing)return;closing=true;void app.close().then(()=>process.exit(0));});}
