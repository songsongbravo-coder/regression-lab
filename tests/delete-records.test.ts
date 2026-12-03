import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import {chromium,expect} from '@playwright/test';
import {createPlatform} from '../src/platform.js';

const exists=(f:string)=>fs.access(f).then(()=>true,()=>false);
const cases=async()=>{const wb=new ExcelJS.Workbook();const s=wb.addWorksheet('用例');s.addRow(['用例编号','模块','用例标题','前置条件','测试步骤','预期结果']);s.addRow(['A-01','首页','打开首页','','打开首页','显示首页']);return Buffer.from(await wb.xlsx.writeBuffer());};

test('execution records and projects can be deleted with their files; running work and folders outside the data directory are left alone',{timeout:120000},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'rl-delete-'));const outside=await fs.mkdtemp(path.join(os.tmpdir(),'rl-delete-outside-'));
 const token=process.env.PLATFORM_TOKEN;delete process.env.PLATFORM_TOKEN;
 // The system under test answers only when released, so a run stays active while deletion is tried.
 let release!:()=>void;const held=new Promise<void>(r=>{release=r;});
 const target=http.createServer(async(_req,res)=>{await held;res.writeHead(200,{'Content-Type':'text/html'});res.end('<h1>首页</h1>');});
 await new Promise<void>(r=>target.listen(0,'127.0.0.1',r));const targetURL='http://127.0.0.1:'+(target.address() as any).port+'/';
 let app=await createPlatform({dataDir:dir,port:0});let browser:Awaited<ReturnType<typeof chromium.launch>>|undefined;
 const call=async(p:string,method='GET',body?:unknown)=>{const r=await fetch(app.url+p,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,body:await r.json().catch(()=>({})) as any};};
 try{
  const made=await call('/api/projects','POST',{name:'要删的项目',baseURL:targetURL,login:{enabled:true,username:'tester',password:'secret-pw',captchaMode:'none'}});assert.equal(made.status,201,JSON.stringify(made.body));const a=made.body;
  const b=(await call('/api/projects','POST',{name:'保留的项目',baseURL:targetURL})).body;
  for(const p of [a,b])assert.equal((await fetch(app.url+'/api/projects/'+p.id+'/cases',{method:'POST',headers:{'Content-Type':'application/octet-stream','X-Filename':'cases.xlsx'},body:await cases()})).status,200);
  await app.close();

  // Finished records with their files: run 1 with the exploration that followed it, run 3, a record whose report path points
  // outside the data directory, one pointing at the project's whole runs folder, and a record of the other project.
  const state=JSON.parse(await fs.readFile(path.join(dir,'state.json'),'utf8'));const runs=(p:any,n:string)=>path.join(dir,'runs',p.id,n);
  const job=(p:any,id:string,number:number,extra:any={})=>({id,number,projectId:p.id,projectName:p.name,kind:'ai',status:'passed',createdAt:new Date(Date.now()-number*60000).toISOString(),finishedAt:new Date().toISOString(),modules:[],trigger:'manual',config:{},summary:{total:1,passed:1,failed:0,blocked:0,unexecuted:0,unverifiable:0,review:0,outdated:0},...extra});
  const jobs=[job(a,'run-1',1,{batchDir:runs(a,'r1'),reportDir:runs(a,'r1'),exploreJobId:'explore-1'}),job(a,'explore-1',1,{kind:'explore',trigger:'after-cases',parentJobId:'run-1',batchDir:runs(a,'e1'),reportDir:runs(a,'e1')}),
   job(a,'run-3',3,{batchDir:runs(a,'r3'),reportDir:runs(a,'r3')}),job(a,'trap-out',2,{reportDir:outside}),job(a,'trap-root',2,{reportDir:path.join(dir,'runs',a.id)}),job(b,'run-b',1,{batchDir:runs(b,'rb'),reportDir:runs(b,'rb')}),job(b,'run-b2',2,{batchDir:runs(b,'rb2'),reportDir:runs(b,'rb2')})];
  state.jobs=[...jobs].reverse();await fs.writeFile(path.join(dir,'state.json'),JSON.stringify(state));
  for(const j of jobs){if(j.batchDir){await fs.mkdir(j.batchDir,{recursive:true});await fs.writeFile(path.join(j.batchDir,'report.json'),'{"results":[]}');}await fs.mkdir(path.join(dir,'jobs'),{recursive:true});await fs.writeFile(path.join(dir,'jobs',j.id+'.log'),'log');}
  await fs.writeFile(path.join(outside,'keep.txt'),'not ours');
  await fs.mkdir(path.join(dir,'ai-paths'),{recursive:true});for(const p of [a,b])await fs.writeFile(path.join(dir,'ai-paths',p.id+'.json'),'{}');
  await fs.mkdir(path.join(dir,'chat',a.id,'s1'),{recursive:true});await fs.writeFile(path.join(dir,'chat',a.id,'s1','session.json'),JSON.stringify({id:'s1',projectId:a.id,title:'旧对话',createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z',status:'idle',skills:[],entries:[],candidates:[],files:[]}));
  app=await createPlatform({dataDir:dir,port:0});

  // One record goes with the exploration merged into it, and with its log and report folders.
  assert.equal((await call('/api/jobs/missing','DELETE')).status,404);
  const one=await call('/api/jobs/run-1','DELETE');assert.equal(one.status,200,JSON.stringify(one.body));assert.equal(one.body.deleted,2);
  let ids=(await call('/api/state')).body.jobs.map((j:any)=>j.id);assert.ok(!ids.includes('run-1')&&!ids.includes('explore-1')&&ids.includes('run-3'));
  assert.equal(await exists(runs(a,'r1')),false);assert.equal(await exists(runs(a,'e1')),false);assert.equal(await exists(path.join(dir,'jobs','run-1.log')),false);assert.equal(await exists(runs(a,'r3')),true);
  // Paths that are not one run's own folder inside the data directory are never removed.
  assert.equal((await call('/api/jobs/trap-out','DELETE')).status,200);assert.equal((await call('/api/jobs/trap-root','DELETE')).status,200);
  assert.equal(await exists(path.join(outside,'keep.txt')),true);assert.equal(await exists(runs(a,'r3')),true);
  // The highest number is deleted; the next run still gets a new one.
  assert.equal((await call('/api/jobs/run-3','DELETE')).status,200);

  // While a run is active, neither it nor its project can be deleted; clearing keeps it.
  const started=await call('/api/projects/'+a.id+'/run','POST',{modules:[]});assert.equal(started.status,202,JSON.stringify(started.body));
  const runId=started.body.id;assert.equal(started.body.number,4);
  await expect.poll(async()=>(await call('/api/state')).body.jobs.find((j:any)=>j.id===runId)?.status,{timeout:15000}).toBe('running');
  const busy=await call('/api/jobs/'+runId,'DELETE');assert.equal(busy.status,409);assert.match(busy.body.error,/请先停止/);
  const busyProject=await call('/api/projects/'+a.id,'DELETE');assert.equal(busyProject.status,409);assert.match(busyProject.body.error,/正在执行/);
  const cleared=await call('/api/projects/'+a.id+'/jobs','DELETE');assert.equal(cleared.status,200);assert.deepEqual([cleared.body.deleted,cleared.body.kept],[0,1]);
  assert.equal((await call('/api/jobs/'+runId+'/stop','POST',{})).status,202);release();
  await expect.poll(async()=>['queued','running','stopping'].includes((await call('/api/state')).body.jobs.find((j:any)=>j.id===runId)?.status),{timeout:60000}).toBe(false);

  // The project goes with everything it owns; the other project is untouched.
  const files=Object.fromEntries(JSON.parse(await fs.readFile(path.join(dir,'state.json'),'utf8')).projects.map((p:any)=>[p.id,p.casesFile]));assert.ok(await exists(files[a.id])&&await exists(files[b.id]));
  const gone=await call('/api/projects/'+a.id,'DELETE');assert.equal(gone.status,200,JSON.stringify(gone.body));
  const after=(await call('/api/state')).body;assert.deepEqual(after.projects.map((p:any)=>p.id),[b.id]);assert.ok(after.jobs.every((j:any)=>j.projectId===b.id));assert.equal(after.jobs.length,2);
  for(const f of [path.join(dir,'runs',a.id),files[a.id],path.join(dir,'ai-paths',a.id+'.json'),path.join(dir,'chat',a.id),path.join(dir,'jobs',runId+'.log')])assert.equal(await exists(f),false,f);
  for(const f of [runs(b,'rb'),files[b.id],path.join(dir,'ai-paths',b.id+'.json'),path.join(outside,'keep.txt')])assert.equal(await exists(f),true,f);
  assert.equal(JSON.parse(await fs.readFile(path.join(dir,'login-secrets.json'),'utf8'))[a.id],undefined);
  assert.equal((await call('/api/projects/'+a.id)).status,404);

  // In the page: delete one record, clear the rest, then delete the project from its settings.
  browser=await chromium.launch({channel:'chromium'});const page=await browser.newPage({viewport:{width:1440,height:950}});page.on('dialog',d=>void d.accept());
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(app.url+'/#/p/'+b.id+'/runs');await expect(page.locator('#jobs tbody tr')).toHaveCount(2);
  await page.locator('#jobs [data-del-job="run-b2"]').click();await expect(page.locator('#jobs tbody tr')).toHaveCount(1);await expect(page.locator('#toast')).toContainText('已删除这条执行记录');
  await page.locator('#clear-jobs').click();await expect(page.locator('#jobs')).toContainText('还没有执行记录');await expect(page.locator('#clear-jobs')).toBeHidden();
  assert.equal(await exists(runs(b,'rb')),false);
  await page.locator('[data-head="project-settings"]').click();await page.locator('#delete-project').click();
  await expect(page).toHaveURL(/#\/projects/);await expect(page.locator('#toast')).toContainText('已删除');
  assert.equal((await call('/api/state')).body.projects.length,0);assert.deepEqual(errors,[]);
 }finally{await browser?.close();await app.close();release();target.close();if(token===undefined)delete process.env.PLATFORM_TOKEN;else process.env.PLATFORM_TOKEN=token;await fs.rm(dir,{recursive:true,force:true});await fs.rm(outside,{recursive:true,force:true});}
});
