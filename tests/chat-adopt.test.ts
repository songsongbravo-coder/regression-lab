import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createPlatform} from '../src/platform.js';

test('saving assistant candidates with recorded operations adopts a regression script', async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'rl-chat-adopt-'));
 const site=http.createServer((_q,r)=>r.end('<title>任务管理</title>'));await new Promise<void>(r=>site.listen(0,'127.0.0.1',r));
 const base='http://127.0.0.1:'+(site.address() as any).port+'/';
 const app=await createPlatform({dataDir:dir,port:0});
 const call=async(route:string,body?:unknown)=>{const r=await fetch(app.url+route,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,body:await r.json() as any};};
 try{
  const p=(await call('/api/projects',{name:'系统甲',baseURL:base})).body;
  const at=new Date().toISOString(),sid='11111111-2222-4333-8444-555555555555';
  const tool=(name:string,step:unknown)=>({kind:'tool',at,name,label:name,status:'ok',ms:5,step});
  const cand=(title:string,ops?:number[])=>({title,module:'任务',preconditions:'',steps:['打开首页','填写名称'],expected:['保存成功','列表出现新任务'],verified:true,evidence:'已执行',at,...(ops?{ops}:{})});
  const session={id:sid,projectId:p.id,title:'新对话',createdAt:at,updatedAt:at,status:'idle',skills:[],runTag:'RL-chat-test',tokens:0,steps:0,messages:[],
   entries:[{kind:'user',at,text:'测一下'},tool('navigate',{action:'goto',description:'打开首页',value:base}),tool('click',{action:'click',description:'点击「新建」',target:{by:'ref',value:'e1'}}),
    tool('snapshot',undefined),tool('fill',{action:'fill',description:'填写「名称」',target:{by:'ref',value:'e2'},value:'任务一'})],
   candidates:[cand('新建任务',[1,2,3,4]),cand('没有操作'),cand('确认保存',[1,4]),cand('操作缺步骤',[3])]};
  await fs.mkdir(path.join(dir,'chat',p.id,sid),{recursive:true});await fs.writeFile(path.join(dir,'chat',p.id,sid,'session.json'),JSON.stringify(session));
  const save=(requestId:string,items:number[],confirm:boolean)=>call('/api/projects/'+p.id+'/chat/'+sid+'/save-cases',{requestId,confirm,items:items.map(candidateIndex=>({candidateIndex}))});
  const first=await save('req-adopt-0001',[0,1,3],false);assert.equal(first.status,200,JSON.stringify(first.body));
  const second=await save('req-adopt-0002',[2],true);assert.equal(second.status,200,JSON.stringify(second.body));
  const lib=JSON.parse(await fs.readFile(path.join(dir,'scripts',p.id+'.json'),'utf8'));
  const [withOps,noOps,noSteps]=first.body.saved.map((x:any)=>x.id),confirmed=second.body.saved[0].id;
  const e=lib.workspace[withOps];assert.equal(e.status,'pending');
  assert.deepEqual(e.plan.steps.map((s:any)=>[s.id,s.action,s.expectationId]),[['s1','goto',undefined],['s2','click',undefined],['s3','fill',undefined],['s4','aiAssert','E1'],['s5','aiAssert','E2']]);
  assert.equal(e.plan.caseId,withOps);assert.equal(e.plan.steps[3].prompt,'保存成功');
  assert.equal(lib.workspace[confirmed].status,'confirmed');assert.deepEqual(lib.workspace[confirmed].plan.steps.map((s:any)=>s.action),['goto','fill','aiAssert','aiAssert']);
  assert.equal(lib.workspace[noOps],undefined,'no ops, no plan');assert.equal(lib.workspace[noSteps],undefined,'ops without steps, no plan');
 }finally{await app.close();site.close();await fs.rm(dir,{recursive:true,force:true});}
});
