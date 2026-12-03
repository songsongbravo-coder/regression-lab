import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {run} from '../src/runner.js';
import {configSchema} from '../src/schema.js';

test('system prerequisites and invalid plans stop the batch; business assertion failures continue',{timeout:30000},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'fail-fast-'));const server=http.createServer((_,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<html><body><label>账号<input></label><p>首页</p></body></html>');});await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const baseURL='http://127.0.0.1:'+(server.address() as any).port;
 const cases=[1,2].map(i=>({id:'C'+i,module:'模块',title:'测试'+i,instructions:'检查首页',expectations:[{id:'E1',text:'首页可见'}],origin:'Sheet:'+i}));const casesFile=path.join(dir,'cases.json'),plansFile=path.join(dir,'plans.json');await fs.writeFile(casesFile,JSON.stringify(cases));
 const valid=(id:string)=>({caseId:id,steps:[{id:'s1',description:'检查首页',action:'assertText',target:{by:'css',value:'body'},value:'首页',expectationId:'E1'}]});
 const config=configSchema.parse({baseURL,casesFile,demoPlansFile:plansFile,outputDir:path.join(dir,'runs'),stepTimeoutMs:500});
 const envName='REGRESSION_UNCONFIGURED_CREDENTIAL_TEST';const old=process.env[envName];delete process.env[envName];
 try{
  await fs.writeFile(plansFile,JSON.stringify({C1:{...valid('C1'),steps:[{id:'login',description:'填写账号',action:'fill',target:{by:'label',value:'账号'},value:'${'+envName+'}'},...valid('C1').steps]},C2:valid('C2')}));
  let result=await run(config);assert.equal(result.ok,false);assert.match(result.report.abortedReason!,/Missing environment variable/);assert.equal(result.report.results.length,1);assert.equal(result.report.results[0].attempts[0].steps.length,0);assert.equal(result.report.unexecuted.length,1);assert.ok(result.report.results[0].attempts[0].trace);assert.match(await fs.readFile(path.join(result.directory,'index.html'),'utf8'),/未执行 1 条/);
  await fs.writeFile(plansFile,JSON.stringify({C1:{...valid('C1'),unexpectedCommand:'run'},C2:valid('C2')}));result=await run(config);assert.match(result.report.abortedReason!,/Unrecognized key/);assert.equal(result.report.results.length,1);
  await fs.writeFile(plansFile,JSON.stringify({C1:{...valid('C1'),blockedReason:'当前登录页，缺少登录凭据',blockedScope:'batch'},C2:valid('C2')}));result=await run(config);assert.match(result.report.abortedReason!,/登录凭据/);assert.equal(result.report.results.length,1);
  // Case scope skips only this case, even when the reason mentions accounts and login (real OCR permission case).
  const caseReason='前置条件“删除OCR菜单权限”无法在当前会话中满足：移除OCR菜单权限需要管理员在权限配置中操作，并以无该权限的账号重新登录；且当前已登录账号的左侧菜单中仍显示“OCR”菜单项。';
  await fs.writeFile(plansFile,JSON.stringify({C1:{...valid('C1'),blockedReason:caseReason,blockedScope:'case'},C2:valid('C2')}));result=await run(config);assert.equal(result.ok,false);assert.equal(result.report.abortedReason,undefined);assert.deepEqual(result.report.results.map(r=>r.status),['blocked','passed']);assert.match(result.report.results[0].error!,/BLOCKED: 前置条件/);assert.equal(result.report.unexecuted.length,0);
  // A block without a declared scope is an invalid plan and stops the batch conservatively.
  await fs.writeFile(plansFile,JSON.stringify({C1:{...valid('C1'),blockedReason:caseReason},C2:valid('C2')}));result=await run(config);assert.match(result.report.abortedReason!,/requires blockedScope/);assert.equal(result.report.results.length,1);
  await fs.writeFile(plansFile,JSON.stringify({C1:{caseId:'C1',steps:[{...valid('C1').steps[0],value:'错误的预期'}]},C2:valid('C2')}));result=await run(config);assert.equal(result.report.abortedReason,undefined);assert.deepEqual(result.report.results.map(r=>r.status),['failed','passed']);assert.equal(result.report.unexecuted.length,0);
 }finally{if(old===undefined)delete process.env[envName];else process.env[envName]=old;await new Promise<void>(resolve=>server.close(()=>resolve()));await fs.rm(dir,{recursive:true,force:true});}
});

test('model block without scope is corrected once; case scope skips only that case and later cases run',{timeout:30000},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'blocked-scope-'));const calls:Record<string,number>={};const corrections:string[]=[];
 const web=http.createServer((_,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<html><body><p>首页</p></body></html>');});
 const gateway=http.createServer(async(req,res)=>{let body='';for await(const b of req)body+=b;const content=JSON.parse(body).messages[1].content;const payload=JSON.parse(content.slice(content.indexOf('\n')+1));const id=payload.test.id;calls[id]=(calls[id]||0)+1;if(payload.correction)corrections.push(payload.correction);
  const plan={caseId:id,steps:[{id:'s1',description:'检查首页',action:'assertText',target:{by:'css',value:'body'},value:'首页',expectationId:'E1'}]};
  // The reason mentions 账号 and 登录 on purpose: wording must not decide whether the batch stops.
  const blocked=id==='C1'?{blockedReason:'需要以无OCR权限的账号重新登录，当前已登录账号仍有该权限',...(calls[id]>1?{blockedScope:'case'}:{})}:{};
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({...plan,...blocked})}}]}));
 });
 for(const server of [web,gateway])await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const saved={MODEL_BASE_URL:process.env.MODEL_BASE_URL,MODEL_NAME:process.env.MODEL_NAME};Object.assign(process.env,{MODEL_BASE_URL:'http://127.0.0.1:'+(gateway.address() as any).port,MODEL_NAME:'fixture'});
 try{
  const casesFile=path.join(dir,'cases.json');await fs.writeFile(casesFile,JSON.stringify([1,2].map(i=>({id:'C'+i,module:'OCR',title:'测试'+i,instructions:'检查首页',expectations:[{id:'E1',text:'首页可见'}],origin:'Sheet:'+i}))));
  const result=await run(configSchema.parse({baseURL:'http://127.0.0.1:'+(web.address() as any).port,casesFile,outputDir:path.join(dir,'runs'),stepTimeoutMs:2000}));
  assert.equal(result.report.abortedReason,undefined);assert.deepEqual(result.report.results.map(r=>r.status),['blocked','passed']);// C1: the block without scope is corrected once, then the case-scoped block is re-checked once on a settled page.
  assert.deepEqual(calls,{C1:3,C2:1});assert.equal(corrections.length,1);assert.match(corrections[0],/requires blockedScope/);
 }finally{for(const[k,v]of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}for(const server of [web,gateway]){server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}await fs.rm(dir,{recursive:true,force:true});}
});
