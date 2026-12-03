import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createPlatform} from '../src/platform.js';

test('assistant-saved case, once confirmed, runs with a seeded system in one multi-system regression and shows in records', {timeout:240000}, async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'rl-e2e-backend-'));
 // Fake gateway: every model question is answered "true", which is how Midscene's aiAssert reads a pass.
 let modelCalls=0;const gateway=http.createServer(async(req,res)=>{for await(const _ of req);modelCalls++;res.setHeader('Content-Type','application/json');
  res.end(JSON.stringify({choices:[{message:{role:'assistant',content:'<thought>页面符合预期</thought>\n<data-json>\n{"StatementIsTruthy": true}\n</data-json>'}}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}}));});
 await new Promise<void>(resolve=>gateway.listen(0,'127.0.0.1',resolve));const gw='http://127.0.0.1:'+(gateway.address() as any).port;
 const keys=['MODEL_BASE_URL','MODEL_NAME','MODEL_API_KEY','MIDSCENE_MODEL_BASE_URL','MIDSCENE_MODEL_NAME','MIDSCENE_MODEL_API_KEY'];const saved=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
 Object.assign(process.env,{MODEL_BASE_URL:gw+'/v1',MODEL_NAME:'fixture',MODEL_API_KEY:'fixture',MIDSCENE_MODEL_BASE_URL:gw+'/v1',MIDSCENE_MODEL_NAME:'fixture',MIDSCENE_MODEL_API_KEY:'fixture'});
 const app=await createPlatform({dataDir:dir,port:0});
 const call=async(route:string,body?:unknown)=>{const r=await fetch(app.url+route,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,body:await r.json() as any};};
 const waitJobs=async(ids:string[])=>{let jobs:any[]=[];for(const end=Date.now()+120000;Date.now()<end;await new Promise(r=>setTimeout(r,500))){
  jobs=(await call('/api/state')).body.jobs.filter((j:any)=>ids.includes(j.id));if(jobs.length===ids.length&&jobs.every((j:any)=>!['queued','running','stopping'].includes(j.status)))return jobs;}
  assert.fail('jobs did not finish in 120s: '+JSON.stringify(jobs.map(j=>j.status)));};
 const caseRows=async(pid:string)=>(await call('/api/projects/'+pid+'/cases/assets')).body.cases as any[];
 try{
  const target=app.url.replace(/\/$/,'')+'/demo-target';
  // System one (B mode): an assistant conversation whose candidate carries a recorded navigate.
  const p1=(await call('/api/projects',{name:'系统甲',baseURL:target,scriptEngine:'steps',executor:'steps'})).body;assert.ok(p1.id,JSON.stringify(p1));
  const at=new Date().toISOString(),sid='22222222-3333-4444-8555-666666666666';
  const session={id:sid,projectId:p1.id,title:'新对话',createdAt:at,updatedAt:at,status:'idle',skills:[],runTag:'RL-e2e',tokens:0,steps:0,messages:[],
   entries:[{kind:'user',at,text:'看看首页'},{kind:'tool',at,name:'navigate',label:'navigate',status:'ok',ms:5,step:{action:'goto',description:'打开首页',value:target}}],
   candidates:[{title:'打开首页',module:'首页',preconditions:'',steps:['打开首页'],expected:['页面正常显示'],verified:true,evidence:'已执行',at,ops:[1]}]};
  await fs.mkdir(path.join(dir,'chat',p1.id,sid),{recursive:true});await fs.writeFile(path.join(dir,'chat',p1.id,sid,'session.json'),JSON.stringify(session));
  const save=await call('/api/projects/'+p1.id+'/chat/'+sid+'/save-cases',{requestId:'req-e2e-save-0001',confirm:false,items:[{candidateIndex:0}]});
  assert.equal(save.status,200,JSON.stringify(save.body));const aiId=save.body.saved[0].id;
  assert.equal((await caseRows(p1.id)).find(c=>c.id===aiId)?.status,'pending');
  // A pending case does not make the system eligible for a multi-system run.
  const early=await call('/api/regression/runs',{requestId:'req-e2e-early-0001',targets:[{projectId:p1.id,scope:{kind:'all-confirmed'}}]});
  assert.equal(early.status,400,JSON.stringify(early.body));assert.match(early.body.error??JSON.stringify(early.body),/没有已确认/);
  const confirm=await call('/api/projects/'+p1.id+'/cases/assets/review',{caseIds:[aiId],action:'confirm'});assert.equal(confirm.status,200,JSON.stringify(confirm.body));
  assert.equal((await caseRows(p1.id)).find(c=>c.id===aiId)?.status,'confirmed');
  // System two: the demo seed, whose own sample run must end before another run can queue.
  const seed=await call('/api/demo/seed',{});assert.equal(seed.status,201,JSON.stringify(seed.body));const p2=seed.body;
  await waitJobs([p2.jobId]);
  const replayable=(await caseRows(p2.id)).filter(c=>c.status==='confirmed'&&c.latest?.status==='passed').map(c=>c.id);assert.ok(replayable.length,'seed has a confirmed case that passed');
  const requestId='req-e2e-batch-0001';
  const run=await call('/api/regression/runs',{requestId,targets:[{projectId:p1.id,scope:{kind:'all-confirmed'}},{projectId:p2.id,scope:{kind:'cases',caseIds:replayable}}]});
  assert.equal(run.status,202,JSON.stringify(run.body));assert.equal(run.body.jobs.length,2);
  const jobs=await waitJobs(run.body.jobs.map((j:any)=>j.jobId));
  for(const j of jobs)assert.equal(j.status,'passed',JSON.stringify(j));
  for(const pid of [p1.id,p2.id]){
   const files=(await fs.readdir(path.join(dir,'runs',pid),{recursive:true})).map(String).filter(f=>path.basename(f)==='report.json').map(f=>path.join(dir,'runs',pid,f));
   const newest=(await Promise.all(files.map(async f=>({f,t:(await fs.stat(f)).mtimeMs})))).sort((a,b)=>a.t-b.t).at(-1)!.f;
   const report=JSON.parse(await fs.readFile(newest,'utf8'));
   const shots=report.results.flatMap((r:any)=>r.attempts.at(-1).steps).filter((s:any)=>s.stepId&&s.screenshot);assert.ok(shots.length,pid+' has a step screenshot');
   await fs.access(path.join(path.dirname(newest),shots[0].screenshot));}
  const records=(await call('/api/records?type=regression')).body.records.filter((r:any)=>r.batchId===requestId);
  assert.deepEqual(records.map((r:any)=>r.projectId).sort(),[p1.id,p2.id].sort());
  assert.ok(modelCalls>0,'aiAssert went through the fake gateway');
 }finally{await app.close();await new Promise(r=>gateway.close(r));for(const [k,v] of Object.entries(saved))if(v===undefined)delete process.env[k];else process.env[k]=v;await fs.rm(dir,{recursive:true,force:true});}
});
