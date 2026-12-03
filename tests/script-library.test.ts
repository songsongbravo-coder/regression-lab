import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {ScriptLibrary,caseDigest} from '../src/script-library.js';
import type {Case,Plan} from '../src/schema.js';

const make=(id:string,module='OCR',title='用例 '+id):Case=>({id,module,title,preconditions:'',instructions:'检查标题',expectations:[{id:'E1',text:'标题为 OCR'}],origin:'Sheet:'+id});
const plan=(id:string,target='h1'):Plan=>({caseId:id,steps:[{id:'s1',description:'检查标题',action:'assertText',target:{by:'css',value:target},value:'OCR',expectationId:'E1'}]});

test('every outcome keeps a reviewable script; review, exclusion and stale detection follow the case',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'script-lib-'));const lib=new ScriptLibrary(dir);
 try{
  const [c1,c2,c3]=[make('C1'),make('C2'),make('C3')];
  // A failed case still keeps its newly planned script, pending review; a blocked case without a script records only the result.
  await lib.record('p1',{test:c1,plan:plan('C1'),source:'planned',status:'passed'});
  await lib.record('p1',{test:c2,plan:plan('C2'),source:'planned',status:'failed',error:'断言失败'});
  await lib.record('p1',{test:c3,source:undefined,status:'blocked',error:'BLOCKED: 需要其他账号'});
  let l=await lib.load('p1');
  assert.deepEqual(Object.fromEntries(Object.entries(l.workspace).map(([k,e])=>[k,[e.status,e.lastResult?.status,!!e.plan]])),{C1:['pending','passed',true],C2:['pending','failed',true],C3:['pending','blocked',false]});
  await assert.rejects(lib.review('p1',['C3'],'confirm'),/没有可确认的脚本/);
  assert.deepEqual(await lib.review('p1',['C1','C2'],'confirm'),['C1','C2']);
  assert.deepEqual(await lib.review('p1',['C3'],'exclude'),['C3']);
  // A replayed confirmed script keeps its status; a forced re-plan makes the new script pending again.
  await lib.record('p1',{test:c1,plan:plan('C1'),source:'version',status:'failed'});
  await lib.record('p1',{test:c2,plan:plan('C2','#title'),source:'planned',status:'passed'});
  l=await lib.load('p1');assert.equal(l.workspace.C1.status,'confirmed');assert.equal(l.workspace.C1.lastResult?.status,'failed');
  assert.equal(l.workspace.C2.status,'pending');assert.equal((l.workspace.C2.plan!.steps[0].target as any).value,'#title');
  // Excluded stays excluded even when it runs again by hand; include restores it.
  await lib.record('p1',{test:c3,plan:plan('C3'),source:'planned',status:'passed'});assert.equal((await lib.load('p1')).workspace.C3.status,'excluded');
  await lib.review('p1',['C3'],'include');assert.equal((await lib.load('p1')).workspace.C3.status,'pending');
  // Editing the case invalidates its script until it is re-planned.
  assert.deepEqual(await lib.reconcile('p1',[c1,{...c2,instructions:'改过的步骤'},c3]),['C2']);
  await assert.rejects(lib.review('p1',['C2'],'confirm'),/用例内容已变更/);
  await lib.record('p1',{test:{...c2,instructions:'改过的步骤'},plan:plan('C2'),source:'planned',status:'passed'});
  l=await lib.load('p1');assert.equal(l.workspace.C2.stale,undefined);assert.equal(l.workspace.C2.caseDigest,caseDigest({...c2,instructions:'改过的步骤'}));
  // The file on disk is the source of truth after a restart.
  assert.equal((await new ScriptLibrary(dir).load('p1')).workspace.C2.status,'pending');
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('versions freeze confirmed scripts per module; re-chosen locators are applied only after acceptance',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'script-ver-'));const lib=new ScriptLibrary(dir);
 try{
  for(const c of [make('C1'),make('C2'),make('K1','知识库')])await lib.record('p1',{test:c,plan:plan(c.id),source:'planned',status:'passed'});
  await assert.rejects(lib.createVersion('p1','OCR',['C1','C2'],'空'),/还没有已确认的脚本/);
  await lib.review('p1',['C1'],'confirm');
  const v1=await lib.createVersion('p1','OCR',['C1','C2'],' 基线 ');assert.equal(v1.number,1);assert.equal(v1.note,'基线');assert.deepEqual(Object.keys(v1.plans),['C1']);
  await lib.review('p1',['C2'],'confirm');const v2=await lib.createVersion('p1','OCR',['C1','C2'],'');assert.equal(v2.number,2);
  let l=await lib.load('p1');assert.equal(l.selected.OCR,v2.id);assert.equal(l.selected['知识库'],undefined);
  await assert.rejects(lib.deleteVersion('p1','OCR',v2.id),/当前选中的版本不能删除/);
  await lib.selectVersion('p1','OCR',v1.id);await lib.deleteVersion('p1','OCR',v2.id);assert.deepEqual((await lib.load('p1')).versions.OCR.map(v=>v.number),[1]);
  await assert.rejects(lib.selectVersion('p1','OCR','missing'),/版本不存在/);
  // Replay with a re-chosen locator: the suggestion waits; the version is untouched until it is accepted.
  const target={by:'locator' as const,value:'internal:role=heading[name="OCR"i]',code:"getByRole('heading', { name: 'OCR' })"};
  await lib.record('p1',{test:make('C1'),plan:plan('C1'),source:'version',status:'passed',grounded:[{index:0,target,planned:'css h1',chosen:target.code,problem:'没有找到可用的元素'}]});
  l=await lib.load('p1');assert.equal(l.workspace.C1.status,'grounding');assert.equal((l.versions.OCR[0].plans.C1.steps[0].target as any).value,'h1');
  assert.deepEqual(await lib.acceptGrounding('p1','C1','OCR'),{updatedVersion:1});
  l=await lib.load('p1');assert.equal(l.workspace.C1.status,'confirmed');assert.equal(l.workspace.C1.grounded,undefined);
  assert.equal((l.versions.OCR[0].plans.C1.steps[0].target as any).value,target.value);assert.equal((l.workspace.C1.plan!.steps[0].target as any).value,target.value);
  await assert.rejects(lib.acceptGrounding('p1','C1','OCR'),/没有待确认的定位修正/);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('AI exploration results are kept per project: baselines, latest outcome, exclusion and re-exploration; old cache is migrated once',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'script-explore-'));const lib=new ScriptLibrary(dir);
 const step={id:'s1',description:'点击新建',action:'click' as const,target:{by:'role' as const,value:'button',name:'新建'}};
 const scenario=(id:string,pageKey='k1')=>({id,pageKey,pageTitle:'知识库',title:'新建 '+id,kind:'write' as const,steps:[step],checks:['列表出现新记录'],createdAt:'2026-11-19T00:00:00.000Z'});
 const mapPage={key:'k1',title:'知识库',path:['知识库'],url:'http://x/kb',actions:[{label:'新建',role:'button'}],firstSeen:'t',lastSeen:'t'};
 const result=(scenarios:any[],pageScenarios:any[]):any=>({pages:[{key:'k1',title:'知识库',path:['知识库'],url:'',status:'ok',actions:[],scenarios:pageScenarios,tokens:0}],problems:[{pageKey:'k1',pageTitle:'知识库',kind:'http-error',text:'500'},{pageKey:'k1',pageTitle:'知识库',kind:'observation',text:'?'}],scenarios,map:[mapPage],writes:[],blocked:[],created:[],cleanup:{done:[],failed:[]},runTag:'RL1',tokens:5000,durationMs:1000});
 try{
  await lib.recordExploration('p1',result([scenario('A1'),scenario('A2')],[]),'job1');
  let l=await lib.load('p1');assert.deepEqual(l.auto.scenarios.map(s=>[s.id,s.status,s.lastStatus]),[['A1','active','passed'],['A2','active','passed']]);
  assert.deepEqual(l.auto.lastRun&&{problems:l.auto.lastRun.problems,scenarios:l.auto.lastRun.scenarios,jobId:l.auto.lastRun.jobId},{problems:1,scenarios:2,jobId:'job1'});
  // A replay records the outcome but never replaces the baseline steps.
  await lib.recordExploration('p1',result([],[{id:'A1',title:'x',status:'failed',kind:'write',new:false,checks:[],steps:[],error:'找不到元素'}]),'job2');
  l=await lib.load('p1');assert.equal(l.auto.scenarios[0].lastStatus,'failed');assert.equal(l.auto.scenarios[0].lastError,'找不到元素');assert.deepEqual(l.auto.scenarios[0].steps,[step]);
  assert.deepEqual(lib.memory(l).scenarios.map(s=>Object.keys(s).includes('lastStatus')),[false,false]);
  await lib.reviewScenarios('p1',['A2'],'exclude');assert.equal((await lib.load('p1')).auto.scenarios[1].status,'excluded');
  // Accepting a change as the new baseline drops the scenario and the page's entries, so the page is explored again.
  await lib.reviewScenarios('p1',['A1'],'rebaseline');l=await lib.load('p1');assert.deepEqual(l.auto.scenarios.map(s=>s.id),['A2']);assert.deepEqual(l.auto.pages[0].actions,[]);
  await lib.resetExploration('p1');assert.deepEqual((await lib.load('p1')).auto.scenarios,[]);
  let l2;
  // Migration imports the newest passed plan per known case as pending, once.
  const assets=path.join(dir,'assets');await fs.mkdir(assets);
  await fs.writeFile(path.join(assets,'old.json'),JSON.stringify(plan('C1','#old')));await new Promise(r=>setTimeout(r,20));
  await fs.writeFile(path.join(assets,'new.json'),JSON.stringify(plan('C1','#new')));await fs.writeFile(path.join(assets,'other.json'),JSON.stringify(plan('ZZ')));await fs.writeFile(path.join(assets,'bad.json'),'{');
  assert.equal(await lib.migrate('p2',assets,[make('C1')]),1);l2=await lib.load('p2');l=l2;assert.equal(l.workspace.C1.status,'pending');assert.equal((l.workspace.C1.plan!.steps[0].target as any).value,'#new');
  assert.equal(await lib.migrate('p2',assets,[make('C1')]),0);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
