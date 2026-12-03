import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import {createPlatform} from '../src/platform.js';

test('demo seed creates one 演示系统 project with imported, pending AI and explore cases', {timeout:120000}, async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'rl-demo-seed-'));
 // Any model call fails the test: the seeded regression only replays confirmed scripts.
 let modelCalls=0;const gateway=http.createServer((req,res)=>{modelCalls++;res.writeHead(500).end('{}');});
 await new Promise<void>(resolve=>gateway.listen(0,'127.0.0.1',resolve));const gw='http://127.0.0.1:'+(gateway.address() as any).port;
 const saved={MODEL_BASE_URL:process.env.MODEL_BASE_URL,MODEL_NAME:process.env.MODEL_NAME,MIDSCENE_MODEL_BASE_URL:process.env.MIDSCENE_MODEL_BASE_URL,MIDSCENE_MODEL_NAME:process.env.MIDSCENE_MODEL_NAME};
 Object.assign(process.env,{MODEL_BASE_URL:gw+'/v1',MODEL_NAME:'fixture',MIDSCENE_MODEL_BASE_URL:gw+'/v1',MIDSCENE_MODEL_NAME:'fixture'});
 const app=await createPlatform({dataDir:dir,port:0});
 const call=async(route:string,method='GET')=>{const r=await fetch(app.url+route,{method});return {status:r.status,body:await r.json() as any};};
 try{
  const first=await call('/api/demo/seed','POST');assert.equal(first.status,201,JSON.stringify(first.body));
  const second=await call('/api/demo/seed','POST');assert.equal(second.status,200);assert.equal(second.body.id,first.body.id);
  const p=first.body;assert.equal(p.name,'演示系统');assert.equal(p.mode,undefined);assert.ok(p.baseURL.endsWith('/demo-target'));assert.ok(!p.demo);
  const list=(await call('/api/state')).body.projects;
  assert.equal(list.filter((x:any)=>x.name==='演示系统').length,1);
  const cases=(await call('/api/projects/'+p.id+'/cases/assets')).body.cases;
  assert.ok(cases.some((c:any)=>c.source==='import'&&c.id==='WEB-01'));
  assert.ok(cases.some((c:any)=>c.source==='ai'&&c.status==='pending'&&c.origin!=='explore'));
  assert.ok(cases.some((c:any)=>c.source==='ai'&&c.origin==='explore'));
  const lib=JSON.parse(await fs.readFile(path.join(dir,'scripts',p.id+'.json'),'utf8'));
  assert.ok(Object.values(lib.workspace).some((e:any)=>e.status==='confirmed'&&e.plan));
  assert.ok(cases.some((c:any)=>c.source==='import'&&c.status==='confirmed'));
  // The first seed starts one sample regression; the second does not start another.
  assert.ok(first.body.jobId);assert.equal(second.body.jobId,undefined);
  let job:any;for(const end=Date.now()+90000;Date.now()<end;await new Promise(r=>setTimeout(r,500))){job=(await call('/api/state')).body.jobs.find((j:any)=>j.id===first.body.jobId);if(!['queued','running','stopping'].includes(job.status))break;}
  assert.ok(['passed','failed'].includes(job.status),JSON.stringify(job));
  const reports=(await fs.readdir(path.join(dir,'runs',p.id),{recursive:true})).filter(f=>path.basename(String(f))==='report.json');assert.equal(reports.length,1);
  const reportFile=path.join(dir,'runs',p.id,String(reports[0]));const report=JSON.parse(await fs.readFile(reportFile,'utf8'));
  const shots=report.results.flatMap((r:any)=>r.attempts.at(-1).steps).filter((s:any)=>s.stepId&&s.screenshot);assert.ok(shots.length,JSON.stringify(report.results.map((r:any)=>r.status)));
  await fs.access(path.join(path.dirname(reportFile),shots[0].screenshot));
  const records=(await call('/api/records?type=regression')).body.records;assert.ok(records.some((r:any)=>r.id===first.body.jobId&&r.projectId===p.id));
  assert.equal(modelCalls,0);
 }finally{await app.close();await new Promise(r=>gateway.close(r));for(const [k,v] of Object.entries(saved))if(v===undefined)delete process.env[k];else process.env[k]=v;await fs.rm(dir,{recursive:true,force:true});}
});
