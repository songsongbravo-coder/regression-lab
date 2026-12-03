import fs from 'node:fs/promises';
import {z} from 'zod';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import type {Page,Locator} from '@playwright/test';
import {caseSchema,validatePlan,validateRepair,PlanBlockedError,type Case,type Config,type Plan,type Step} from './schema.js';
import {importCases,assertUnique} from './excel.js';
import {askJSON,generate,sourceSnapshot,discover,planInstructions,ModelUnavailableError,modelWaitTime} from './model.js';
import {safeURL,waitForAppReady,waitForSettled} from './page-state.js';
import {withRunSignal,runSignal,checkStopped,interruptible} from './run-control.js';
import {resolveActionTarget,findUnique} from './action-target.js';
import {pinRefs,groundStep,durableTarget,describeTarget,type Target} from './page-snapshot.js';
import {redact} from './redact.js';
import {login} from './login.js';
import {TestDataStore,TestDataConflictError} from './test-data.js';
import {writeReport,type CaseResult,type StepResult} from './report.js';
import {save,substitute,locator,observe,openContext,extensionID,perform} from './browser.js';
import {explore,scenarioSchema,mapPageSchema,type ExploreResult} from './explore.js';
import {writeExploreReport} from './explore-report.js';
export {save,substitute};
/** A case's final script and outcome, sent to the platform's script library whether the case passed or not. */
export type CaseScript={caseId:string;test:Case;source?:'version'|'workspace'|'planned'|'fixture';plan?:Plan;status:string;error?:string;grounded?:{index:number;target:Target;planned:string;chosen:string;problem:string}[];report:string;shots?:{stepId:string;file:string}[]};
export type RunOptions={signal?:AbortSignal;onCaseScript?:(script:CaseScript)=>void;onAutoExplore?:(result:ExploreResult)=>void};
export type BatchReport={results:CaseResult[];abortedReason?:string;stopped:boolean;exploratoryError?:string;total:number;unexecuted:{id:string;title:string;origin:string}[];[key:string]:unknown};
export type BatchResult={directory:string;ok:boolean;report:BatchReport};
export function run(config:Config,options:RunOptions={}):Promise<BatchResult>{return withRunSignal(options.signal,()=>runBatch(config,options));}
async function runBatch(config:Config,options:RunOptions):Promise<BatchResult>{
 const startedAt=new Date().toISOString();
 const batch=path.resolve(config.outputDir,new Date().toISOString().replace(/[:.]/g,'-')+'-'+randomUUID().slice(0,8));await fs.mkdir(batch,{recursive:true});
 // The tag for data this run creates (${RUN_ID} in plans): same form as exploration's, one per batch, so cases of a run share it.
 const runId='RL'+path.basename(batch).replace(/[^0-9a-z]/gi,'').slice(-6).toUpperCase();
 if(process.send)process.send({type:'batch-started',directory:batch});
 if(config.autoExplore)return autoExploreBatch(config,options,batch,startedAt);
 let cases:Case[];
 if(config.casesFile.endsWith('.xlsx')){try{cases=await importCases(config.casesFile);}catch(e){if(!String(e).includes('Unrecognized Excel headers'))throw e;const {semanticImport}=await import('./model.js');const mapped=await semanticImport(config.casesFile);await save(path.join(batch,'import-mapping.json'),mapped);cases=mapped.cases;}}
 else {const data=JSON.parse(await fs.readFile(config.casesFile,'utf8'));cases=(Array.isArray(data)?data:data.cases).map((x:unknown)=>caseSchema.parse(x));}
 cases.push(...(config.extraCases||[]).map(x=>caseSchema.parse(x)));
 assertUnique(cases);if(config.modules?.length)cases=cases.filter(c=>config.modules!.includes(c.module));if(config.caseIds)cases=cases.filter(c=>config.caseIds!.includes(c.id));if(!cases.length)throw Error(config.caseIds?'No cases match the selected case IDs':'No cases match requested modules');
 await save(path.join(batch,'cases-snapshot.json'),cases);
 const source=await sourceSnapshot(config.sourceDir);await save(path.join(batch,'source-index.json'),{digest:source.digest,truncated:source.truncated,paths:source.files.map(f=>f.path)});
 const data=new TestDataStore(batch,path.basename(batch));
 let shared:Awaited<ReturnType<typeof openContext>>|undefined;let sharedPage:Page|undefined;let loginCompleted=false;
 const getSession=async()=>{checkStopped();if(!shared){shared=await openContext(config);shared.context.setDefaultTimeout(config.stepTimeoutMs);shared.context.setDefaultNavigationTimeout(config.stepTimeoutMs);}if(!sharedPage||sharedPage.isClosed())sharedPage=await shared.context.newPage();return {session:shared,page:sharedPage};};
 const needsLogin=async(p:Page)=>{if(!config.login?.enabled)return false;if(!loginCompleted)return true;const fields=p.locator(config.login.passwordSelector||'input[type=password]');for(const field of await fields.all())if(await field.isVisible())return true;return false;};
 const fixturePlans=config.demoPlansFile?JSON.parse(await fs.readFile(config.demoPlansFile,'utf8')):undefined;
 let bootstrap:any;let exploratoryError:string|undefined;
 try{
 if(config.explore&&!runSignal()?.aborted){try{const {page:p}=await getSession();await interruptible(p.goto(config.baseURL));if(config.login?.enabled)await interruptible(login(p,config.login,config.baseURL,async(name,image)=>{if(image)await fs.writeFile(path.join(batch,name+'.png'),image);else await p.screenshot({path:path.join(batch,name+'.png'),mask:[p.locator('input')]});}));loginCompleted=!!config.login?.enabled;bootstrap=await observe(p);const additions=await discover(config,cases,bootstrap,source);await save(path.join(batch,'exploration.json'),additions);
  cases.push(...additions.cases.filter(c=>!config.modules?.length||config.modules.includes(c.module)));}catch(e){exploratoryError=redact(String(e));}}
 await save(path.join(batch,'cases-snapshot.json'),cases);
 const results:CaseResult[]=[];let abortedReason:string|undefined;
 // Consecutive cases whose model requests failed even after a retry: two in a row means the gateway is down.
 let modelOutages=0;
 const log=(event:string,details:object)=>console.log(JSON.stringify({time:new Date().toISOString(),event,...details}));
 // Each case's script goes back to the platform's script library, whether the case passed or not.
 const reportScript=(item:{test:Case;source?:CaseScript['source'];plan?:Plan;status:string;error?:string;grounded?:CaseScript['grounded'];folder:string;shots?:CaseScript['shots']})=>{options.onCaseScript?.({caseId:item.test.id,test:item.test,source:item.source,plan:item.plan,status:item.status,error:item.error,grounded:item.grounded,report:item.folder,shots:item.shots});};
 // What the live run page shows: every case's state, and the steps of the case in progress with its newest screenshot.
 const liveCase:{id?:string;plan?:Plan;source?:string;records?:StepResult[];startedAt?:number;shot?:string;shotAt?:string;phase?:string}={};
 const finished=new Map<string,{status:string;ms:number;error?:string}>();
 let progressChain=Promise.resolve();
 const progress=(current?:string,step?:string)=>progressChain=progressChain.then(async()=>{const done=results.filter(r=>finished.has(r.test.id));const count=(st:string)=>done.filter(r=>st==='passed'?['passed','repaired'].includes(r.status):r.status===st).length;
  const title=current?cases.find(c=>c.id===current)?.title:undefined;
  const cur=liveCase.id?{id:liveCase.id,source:liveCase.source,phase:liveCase.phase,elapsed:liveCase.startedAt?Date.now()-liveCase.startedAt:0,steps:[...(liveCase.records||[]).map(r=>({d:r.description,a:r.action,s:r.status==='failed'&&!r.error&&r===liveCase.records!.at(-1)?'run':r.status,ms:r.durationMs,e:r.error?redact(r.error).slice(0,200):undefined,x:r.expectationId})),...(liveCase.plan?.steps.slice(liveCase.records?.length||0)||[]).map(st=>({d:st.description,a:st.action,s:'todo',x:st.expectationId}))],shot:liveCase.shot,shotAt:liveCase.shotAt}:undefined;
  const live={cases:cases.map(c=>{const f=finished.get(c.id);return {id:c.id,title:c.title,module:c.module,status:f?f.status:c.id===liveCase.id?'running':'queued',ms:f?.ms,error:f?.error};}),cur};
  await save(path.join(batch,'progress.json'),{startedAt,total:cases.length,completed:done.length,current:current&&title?current+' '+title:current,step,counts:{passed:count('passed'),failed:count('failed'),blocked:count('blocked')},live});}).catch(()=>{});
 await progress();
 for(const [index,test]of cases.entries()){
 if(runSignal()?.aborted){abortedReason='用户已停止执行，剩余用例未执行';break;}
 log('case-start',{caseId:test.id,index:index+1,total:cases.length});const caseBegan=Date.now();Object.assign(liveCase,{id:test.id,plan:undefined,source:undefined,records:[],startedAt:caseBegan,shot:undefined,shotAt:undefined,phase:'准备浏览器'});void progress(test.id,'准备浏览器');
 let caseModelDown=false;let caseScript:{plan?:Plan;source?:'version'|'workspace'|'planned'|'fixture';grounded?:{index:number;target:Target;planned:string;chosen:string;problem:string}[]}={};const folder=String(index+1).padStart(3,'0');const dir=path.join(batch,folder);await fs.mkdir(dir);const result:CaseResult={test,status:'blocked',attempts:[],error:undefined};results.push(result);
 for(let attempt=0;attempt<=config.maxRepairs;attempt++){
  const attemptDir=path.join(dir,'attempt-'+attempt);await fs.mkdir(attemptDir);const records:StepResult[]=[];const record={index:attempt,steps:records,status:'blocked',error:undefined as string|undefined,loginScreenshots:[] as string[],visualReport:undefined as string|undefined};result.attempts.push(record);liveCase.records=records;
  let scriptSource:'version'|'workspace'|'planned'|'fixture'|undefined;const grounded=new Map<number,{target:Target;planned:string;chosen:string;problem:string}>();
  let session:Awaited<ReturnType<typeof openContext>>|undefined;let page:Page|undefined;let agentInstance:any;let tracing=false;let deadline:ReturnType<typeof setTimeout>|undefined;let expired=false;let plan:Plan|undefined;
  let onPageError:((e:Error)=>void)|undefined;let onResponse:((r:import('@playwright/test').Response)=>void)|undefined;
  const errors:string[]=[];let phase='initialization';
  try{
   checkStopped();({session,page}=await getSession());const ctx=session.context;
   // The case time limit counts browser and page time only; waiting on the model gateway (and its retry) is excluded.
   const caseStarted=Date.now(),waitAtStart=modelWaitTime();
   const watch=()=>{const remaining=config.caseTimeoutMs-((Date.now()-caseStarted)-(modelWaitTime()-waitAtStart));deadline=setTimeout(()=>{if(config.caseTimeoutMs-((Date.now()-caseStarted)-(modelWaitTime()-waitAtStart))>50){watch();return;}expired=true;void ctx.close().catch(()=>{});},Math.max(remaining,0));};watch();
   onPageError=(e:Error)=>errors.push(redact(e.message));
   onResponse=(r:import('@playwright/test').Response)=>{if(r.status()>=400)errors.push('HTTP '+r.status()+' '+redact(r.url().split('?')[0]));};
   page.on('pageerror',onPageError);page.on('response',onResponse);
   const ext=await interruptible(extensionID(ctx,config));phase='navigation';
   if(page.url()==='about:blank')await interruptible(page.goto(config.baseURL,{waitUntil:'domcontentloaded'}));
   if(config.login?.enabled&&await needsLogin(page)){phase='login';log('login-start',{caseId:test.id,captchaMode:config.login.captchaMode});await progress(test.id,'自动登录');await interruptible(login(page,config.login,config.baseURL,async(name,image)=>{const img=path.join(attemptDir,name+'.png');if(image)await fs.writeFile(img,image);else await page!.screenshot({path:img,mask:[page!.locator('input')],timeout:3000});record.loginScreenshots.push(path.relative(batch,img));},process.env,details=>log('captcha',{caseId:test.id,...details})));loginCompleted=true;log('login-success',{caseId:test.id});}
   else if(config.login?.enabled)log('session-reused',{caseId:test.id,url:safeURL(page.url())});
   // Start tracing only after login so credentials are never recorded in login actions.
   await ctx.tracing.start({screenshots:true,snapshots:true,sources:true});tracing=true;await interruptible(waitForAppReady(page,{authenticated:!!config.login?.enabled}));
   // The app shell can be ready while its lists still load; the planner judges data state from what it sees.
   await interruptible(waitForSettled(page));const observation=await observe(page);
   phase='planning';log('planning',{caseId:test.id});liveCase.phase='生成脚本';void progress(test.id,'生成脚本');
   if(attempt===0){
    const stored=config.forcePlan?.includes(test.id)?undefined:config.scripts?.[test.id];
    if(fixturePlans){plan=validatePlan(test,fixturePlans[test.id]);scriptSource='fixture';}
    else if(stored){plan=validatePlan(test,stored.plan);scriptSource=stored.source;log('script-replayed',{caseId:test.id,source:stored.source});}
    else{
     let generated:Plan;
     try{generated=await interruptible(generate(test,config,{...observation,availableTestData:data.summary()},source));}
     catch(e){
      // A case-scoped block ("no data", "list empty") may come from a page that had not finished loading: look again
      // once the page has settled and let the planner decide again. A second block stands.
      if(!(e instanceof PlanBlockedError)||e.scope!=='case')throw e;
      log('plan-blocked-recheck',{caseId:test.id,reason:redact(e.message).slice(0,300)});
      await page.waitForTimeout(2000);await interruptible(waitForSettled(page));const again=await observe(page);
      generated=await interruptible(generate(test,config,{...again,availableTestData:data.summary(),previousBlock:{reason:e.message.replace(/^BLOCKED: /,''),instruction:'You blocked this case on the previous observation. The page has now been observed again after it finished loading. Block again only if the reason still holds on THIS observation; otherwise plan the steps.'}},source));
     }
     plan=await pinRefs(page,generated,data.values());scriptSource='planned';}
   }
   else {const old=JSON.parse(await fs.readFile(path.join(dir,'attempt-'+(attempt-1),'plan.json'),'utf8'));plan=validatePlan(test,await askJSON(planInstructions+' Repair only action targets/timeouts; keep every other field identical including all assertions. '+JSON.stringify({old,previousFailure:result.attempts[attempt-1],observation,test})));validateRepair(old,plan);}
   phase='prerequisites';
   // Generate each named fixture once per batch, then resolve inputs and assertions together.
   if(plan.data?.length){phase='data-preparation';await progress(test.id,'AI 生成测试输入与上传文件');log('data-preparation',{caseId:test.id,count:plan.data.length});await interruptible(data.prepare(plan,test,page));}
   const resolve=(v:string)=>data.resolve(substitute(v,ext,runId));
   const resolveStep=(step:Step):Step=>({...step,...(step.value!==undefined&&step.action!=='upload'?{value:resolve(step.value)}:{}),...(step.prompt?{prompt:resolve(step.prompt)}:{}),...(step.target?{target:{...step.target,value:resolve(step.target.value),...(step.target.name?{name:resolve(step.target.name)}:{})}}:{})});
   for(const step of plan.steps){resolveStep(step);if(step.action==='upload')data.file(step.value!);}
   await save(path.join(attemptDir,'plan.json'),plan);phase='execution';liveCase.plan=plan;liveCase.source=scriptSource;liveCase.phase='执行';
   const getAgent=async()=>{if(!agentInstance){phase='visual-initialization';const {createVisualAgent}=await import('./visual-agent.js');agentInstance=createVisualAgent(page!);phase='execution';}return agentInstance;};
   let replans=0;
   const groundable=new Set(['click','fill','select','press','upload','assertText','assertVisible','assertValue']);
   // Every step re-checks the live page. A planned locator that does not mean exactly one element is re-chosen
   // from a fresh snapshot; the chosen element is kept for the cached plan. Fixed demo plans never call a model.
   const locateStep=async(i:number,step:Step,sr:StepResult):Promise<Locator|undefined>=>{
    if(!step.target||!groundable.has(step.action)||fixturePlans)return undefined;
    // Refs that could not be pinned during planning are never trusted: later snapshots may reuse the number.
    const found=step.target.by==='ref'?{target:undefined,problem:'计划里的元素编号在当前页面已失效'}:await interruptible(findUnique(locator(page!,step.target),step.action,step.timeoutMs||config.stepTimeoutMs));
    if(found.target)return found.target;
    log('step-grounding',{caseId:test.id,stepId:step.id,problem:found.problem});
    const choice=await interruptible(groundStep(page!,test,step,found.problem));const chosen=choice.ref?page!.getByRef(choice.ref):undefined;
    if(!chosen||await chosen.count()!==1)throw Error('页面上找不到这一步对应的元素：'+step.description+'（计划的定位'+found.problem+'；按当前页面重新选择也没有找到'+(choice.reason?'：'+choice.reason:'')+'）');
    const pinned=await durableTarget(page!,choice.ref!,data.values());
    sr.grounding={problem:found.problem,planned:describeTarget(plan!.steps[i].target!),chosen:pinned?describeTarget(pinned.target):'ref '+choice.ref};
    // Targets built from generated values stay as planned: the next run generates different values.
    if(pinned?.cacheable&&!JSON.stringify(plan!.steps[i].target).includes('${'))grounded.set(i,{target:pinned.target,...sr.grounding});
    log('step-grounded',{caseId:test.id,stepId:step.id,chosen:sr.grounding.chosen});
    return chosen;
   };
   for(let i=0;i<plan.steps.length;i++){
    let step=resolveStep(plan.steps[i]);
    // Replan only before any non-navigation action. Never replay submitted business actions.
    if(step.target&&['click','fill','select','press'].includes(step.action)&&records.every(r=>r.action==='goto')){
     const matches=locator(page,step.target);const resolved=await resolveActionTarget(matches);
     // After one replan, later misses go to grounding instead; fixed demo plans keep the old stop.
     if(!resolved.target&&(replans<1||fixturePlans)){
      if(replans>=1){phase='planning';throw Error('执行目标无法对应当前页面：'+step.description+'；已根据页面纠正一次，仍未找到唯一可见目标。');}
      // A failed replan blocks only this case: the first plan already passed validation and nothing has been submitted.
      phase='replanning';replans++;log('plan-correction',{caseId:test.id,reason:'初始操作目标未出现在当前页面'});
      await interruptible(waitForSettled(page));const current=await observe(page);plan=await pinRefs(page,await generate(test,config,{...current,availableTestData:data.summary(),previousPlanIssue:{description:step.description,target:step.target},instruction:'This first operation has no unique visible target. Regenerate ALL steps using the visible page. Use direct visible module navigation; do not invent hidden menus. Preserve all original case expectations.'},source),data.values());grounded.clear();scriptSource='planned';
      const adopted=data.adopt(plan,test.id);plan=adopted.plan;if(adopted.reused.length)log('test-data-reused',{caseId:test.id,names:adopted.reused});
      await interruptible(data.prepare(plan,test,page));for(const proposed of plan.steps){resolveStep(proposed);if(proposed.action==='upload')data.file(proposed.value!);}
      await save(path.join(attemptDir,'plan-revision-'+replans+'.json'),plan);liveCase.plan=plan;liveCase.source=scriptSource;i=-1;phase='execution';continue;
     }
    }
    checkStopped();if(expired)throw Error('Case deadline exceeded');const sr:StepResult={id:step.id,stepId:step.id,description:step.description,action:step.action,expectationId:step.expectationId,status:'failed',durationMs:0};records.push(sr);const start=Date.now();await progress(test.id,step.description);
    try{checkStopped();if(step.action==='upload'){const file=data.file(step.value!);sr.attachment={file:path.relative(batch,file.file!),sha256:file.sha256!,size:file.size!};}const resolvedTarget=await locateStep(i,step,sr);await interruptible(perform(page,step,config,ext,getAgent,data,resolvedTarget));checkStopped();if(expired)throw Error('Case deadline exceeded');sr.status='passed';if(step.action==='fill'){try{const input=resolvedTarget||(await resolveActionTarget(locator(page,step.target!))).target;if(input)sr.inputValue=await input.getAttribute('type')==='password'?'[REDACTED]':redact(step.value||'');}catch{/* Evidence metadata must not change the action result. */}}}
    catch(e){sr.error=runSignal()?.aborted?'用户已停止当前步骤':redact(String(e));if(runSignal()?.aborted)sr.status='interrupted';throw e;}
    finally{sr.durationMs=Date.now()-start;const img=path.join(attemptDir,'step-'+(i+1)+'.png');try{await page.screenshot({path:img,fullPage:true,timeout:3000,mask:[page.locator('input[type=password]')]});sr.screenshot=path.relative(batch,img);liveCase.shot=sr.screenshot;liveCase.shotAt=new Date().toISOString();}catch(e){sr.evidenceError=String(e);}await save(path.join(dir,'result.json'),result);void progress(test.id,step.description);}
   }
   record.status='passed';result.status=attempt?'repaired':'passed';
  }catch(e){const modelDown=e instanceof ModelUnavailableError;if(modelDown&&!caseModelDown){caseModelDown=true;modelOutages++;}
   const caseScoped=e instanceof TestDataConflictError||phase==='replanning'||modelDown&&modelOutages<2;
   record.error=redact(expired?'Case deadline exceeded':(phase==='replanning'&&!(e instanceof PlanBlockedError)?'按当前页面重新规划失败：':'')+String(e));record.status=records.length&&!caseScoped?'failed':'blocked';result.error=record.error;result.status=record.status==='failed'?'failed':'blocked';
   if(runSignal()?.aborted){record.error='用户已停止执行';record.status='interrupted';result.error=record.error;result.status='interrupted';abortedReason='用户已停止执行，剩余用例未执行';log('batch-stopped',{caseId:test.id,phase,reason:abortedReason});}
   // A planner block stops the batch only when the planner declares batch scope; its free-text reason is never keyword-matched.
   const blockedScope=e instanceof PlanBlockedError?e.scope:undefined;
   const fatal=blockedScope?blockedScope==='batch':/Missing environment variable|Extension ID unavailable/.test(record.error)||!caseScoped&&['initialization','navigation','login','planning','prerequisites','data-preparation','visual-initialization'].includes(phase);
   if(expired&&!runSignal()?.aborted){abortedReason='用例执行超时，浏览器会话已关闭，整批已停止：'+test.id;}
   if(fatal&&!runSignal()?.aborted){abortedReason=(modelDown?'模型中转站连续 2 条用例请求失败，整批已停止（'+test.id+'）：':'执行前提或计划校验失败，整批已停止（'+test.id+'）：')+record.error;log('batch-stopped',{caseId:test.id,phase,reason:abortedReason});}
   else if(!runSignal()?.aborted)log('case-error',{caseId:test.id,phase,error:record.error});
  }
  finally{if(deadline)clearTimeout(deadline);if(agentInstance){try{const {saveVisualReport}=await import('./visual-agent.js');await saveVisualReport(agentInstance,attemptDir);record.visualReport=path.relative(batch,path.join(attemptDir,'midscene.html'));}catch(e){errors.push('Visual report: '+redact(String(e)));}try{await agentInstance.destroy?.();}catch{}}if(session&&tracing){try{const trace=path.join(attemptDir,'trace.zip');await session.context.tracing.stop({path:trace});(record as any).trace=path.relative(batch,trace);}catch{}}if(page){if(onPageError)page.off('pageerror',onPageError);if(onResponse)page.off('response',onResponse);}await save(path.join(attemptDir,'browser-errors.json'),errors);}
  await save(path.join(attemptDir,'result.json'),record);
  if(plan&&scriptSource)caseScript={plan,source:scriptSource,grounded:[...grounded].map(([index,g])=>({index,...g}))};
  if(abortedReason||record.status==='passed')break;
  // Assertions and partially executed business operations never trigger automatic reruns.
  const last=records.at(-1);if(records.some(r=>['click','fill','select','press','upload','aiAct','captcha'].includes(r.action)))break;if(!last||!['click','fill','select','press'].includes(last.action)||!last.error?.includes('Timeout'))break;
 }
 if(!caseModelDown)modelOutages=0;
 finished.set(test.id,{status:result.status,ms:Date.now()-caseBegan,error:result.error?redact(result.error).slice(0,200):undefined});liveCase.id=undefined;
 await save(path.join(dir,'result.json'),result);await progress(test.id);log('case-finished',{caseId:test.id,status:result.status});
 if(caseScript.source)result.source=caseScript.source;
 reportScript({test,source:caseScript.source,plan:caseScript.plan,status:result.status,error:result.error,grounded:caseScript.grounded,folder,
  // Passed steps of the final attempt, with absolute image paths, so the platform can refresh the script library's step shots.
  shots:(result.attempts.at(-1)?.steps||[]).flatMap(s=>s.status==='passed'&&s.stepId&&s.screenshot?[{stepId:s.stepId,file:path.join(batch,s.screenshot)}]:[])});
 if(abortedReason)break;
 }
 if(runSignal()?.aborted)abortedReason='用户已停止执行，剩余用例未执行';
 await progressChain;
 const report={sessionMode:'shared-sequential',testData:data.summary(),stopped:!!runSignal()?.aborted,id:path.basename(batch),demo:!!fixturePlans,baseURL:config.baseURL,createdAt:new Date().toISOString(),source:{digest:source.digest,truncated:source.truncated},exploratoryError,abortedReason,total:cases.length,unexecuted:cases.slice(results.length).map(c=>({id:c.id,title:c.title,origin:c.origin})),results};
 await save(path.join(batch,'report.json'),report);await writeReport(batch,report);
 return {directory:batch,ok:!abortedReason&&!exploratoryError&&results.every(r=>r.status==='passed'||r.status==='repaired'),report};
 }finally{await shared?.close().catch(()=>{});}
}

/** AI autonomous exploration: the whole batch is one exploration of the system, with no cases. */
async function autoExploreBatch(config:Config,options:RunOptions,batch:string,startedAt:string):Promise<BatchResult>{
 const a=config.autoExplore!;const log=(event:string,details:object)=>console.log(JSON.stringify({time:new Date().toISOString(),event,...details}));
 const memory={pages:a.memory.pages.flatMap(p=>{const r=mapPageSchema.safeParse(p);return r.success?[r.data]:[];}),scenarios:a.memory.scenarios.flatMap(s=>{const r=scenarioSchema.extend({status:z.enum(['active','excluded'])}).safeParse(s);return r.success?[r.data]:[];})};
 const progress=(current:string,step:string,done:number,total:number,live?:unknown)=>save(path.join(batch,'progress.json'),{startedAt,total,completed:done,current,step,kind:'explore',live});
 let result:ExploreResult|undefined;let abortedReason:string|undefined;
 try{result=await explore(config,a,memory,batch,log,progress);}
 catch(e){abortedReason=runSignal()?.aborted?'用户已停止执行':redact(String(e)).slice(0,1000);log('explore-error',{error:abortedReason});}
 if(runSignal()?.aborted)abortedReason='用户已停止执行，已保存到目前为止的结果';
 if(result)options.onAutoExplore?.(result);
 const report={kind:'explore',id:path.basename(batch),baseURL:config.baseURL,createdAt:new Date().toISOString(),startedAt,abortedReason,stopped:!!runSignal()?.aborted,explore:result,results:[],unexecuted:[],total:result?.pages.length||0};
 await save(path.join(batch,'report.json'),report);await writeExploreReport(batch,report);
 const ok=!abortedReason&&!!result&&!result.problems.some(p=>p.kind!=='observation');
 return {directory:batch,ok,report:report as BatchReport};
}
