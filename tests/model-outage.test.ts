import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {run} from '../src/runner.js';
import {configSchema} from '../src/schema.js';
import {askJSON,ModelUnavailableError} from '../src/model.js';

const listen=(server:http.Server)=>new Promise<number>(resolve=>server.listen(0,'127.0.0.1',()=>resolve((server.address() as any).port)));
const close=async(server:http.Server)=>{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));};
const reply=(res:http.ServerResponse,value:unknown)=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(value)}}]}));};
const plan=(id:string)=>({caseId:id,steps:[{id:'s1',description:'检查标题',action:'assertText',target:{by:'css',value:'h1'},value:'OCR',expectationId:'E1'}]});

test('model requests retry once on gateway errors, timeouts and dropped connections, but not on client errors',{timeout:30000},async()=>{
 let calls=0,mode='504-then-ok';
 const gateway=http.createServer(async(req,res)=>{for await(const _ of req);calls++;
  if(mode==='504-then-ok'&&calls===1){res.writeHead(504);res.end('Gateway Timeout');return;}
  if(mode==='always-502'){res.writeHead(502);res.end('Bad Gateway');return;}
  if(mode==='slow-then-ok'&&calls===1){await new Promise(resolve=>setTimeout(resolve,900));if(!res.destroyed)reply(res,{ok:'late'});return;}
  if(mode==='drop-then-ok'&&calls===1){req.socket.destroy();return;}
  if(mode==='raw-newline'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:'{"say":"第一行\n第二行"}'}}]}));return;}
  if(mode==='401'){res.writeHead(401);res.end('Unauthorized');return;}
  reply(res,{ok:true});
 });
 const port=await listen(gateway);const saved=process.env.MODEL_RETRY_DELAY_MS;process.env.MODEL_RETRY_DELAY_MS='0';
 const env={MODEL_BASE_URL:'http://127.0.0.1:'+port,MODEL_NAME:'fixture',MODEL_TIMEOUT_MS:'400'};
 try{
  for(const m of ['504-then-ok','slow-then-ok','drop-then-ok']){mode=m;calls=0;assert.deepEqual(await askJSON('ping',[],env),{ok:true},m);assert.equal(calls,2,m);}
  mode='raw-newline';calls=0;assert.deepEqual(await askJSON('ping',[],env),{say:'第一行 第二行'},'raw line break inside a JSON string');
  mode='always-502';calls=0;await assert.rejects(askJSON('ping',[],env),(e:unknown)=>e instanceof ModelUnavailableError&&/Model gateway HTTP 502，已自动重试 1 次仍失败/.test(String(e)));assert.equal(calls,2);
  mode='401';calls=0;await assert.rejects(askJSON('ping',[],env),(e:unknown)=>!(e instanceof ModelUnavailableError)&&/HTTP 401/.test(String(e)));assert.equal(calls,1);
 }finally{if(saved===undefined)delete process.env.MODEL_RETRY_DELAY_MS;else process.env.MODEL_RETRY_DELAY_MS=saved;await close(gateway);}
});

test('a model outage blocks only that case; two cases in a row stop the batch; waiting on the model is not case time',{timeout:90000},async()=>{
 const failing=new Set<string>();const calls:Record<string,number>={};let slow=false;
 const web=http.createServer((_,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<h1>OCR</h1>');});
 const gateway=http.createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;const content=JSON.parse(body).messages[1].content;const id=JSON.parse(content.slice(content.indexOf('\n')+1)).test.id;calls[id]=(calls[id]||0)+1;
  if(failing.has(id)){res.writeHead(504);res.end('Gateway Timeout');return;}
  // A slow planner: longer than the case time limit, which must not count it.
  if(slow)await new Promise(resolve=>setTimeout(resolve,2500));
  reply(res,plan(id));
 });
 const webPort=await listen(web),modelPort=await listen(gateway);const dir=await fs.mkdtemp(path.join(os.tmpdir(),'model-outage-'));
 const saved={MODEL_BASE_URL:process.env.MODEL_BASE_URL,MODEL_NAME:process.env.MODEL_NAME,MODEL_RETRY_DELAY_MS:process.env.MODEL_RETRY_DELAY_MS};
 Object.assign(process.env,{MODEL_BASE_URL:'http://127.0.0.1:'+modelPort,MODEL_NAME:'fixture',MODEL_RETRY_DELAY_MS:'0'});
 const execute=async(ids:string[],extra:object={})=>{const casesFile=path.join(dir,'cases-'+ids.join('')+'.json');await fs.writeFile(casesFile,JSON.stringify(ids.map(id=>({id,module:'OCR',title:'用例 '+id,instructions:'检查标题',expectations:[{id:'E1',text:'标题为 OCR'}],origin:'Sheet:'+id}))));return run(configSchema.parse({baseURL:'http://127.0.0.1:'+webPort,casesFile,outputDir:path.join(dir,'runs-'+ids.join('')),stepTimeoutMs:1500,...extra}));};
 try{
  // One failing case: retried once, blocked, and the next cases still run.
  failing.add('A2');let r=await execute(['A1','A2','A3']);
  assert.equal(r.report.abortedReason,undefined);assert.deepEqual(r.report.results.map(x=>x.status),['passed','blocked','passed']);
  assert.match(r.report.results[1].error!,/Model gateway HTTP 504，已自动重试 1 次仍失败/);assert.equal(calls.A2,2);
  // Two failing cases in a row: the gateway is treated as down and the batch stops with a clear reason.
  failing.add('B2');failing.add('B3');r=await execute(['B1','B2','B3','B4']);
  assert.deepEqual(r.report.results.map(x=>x.status),['passed','blocked','blocked']);assert.match(r.report.abortedReason!,/模型中转站连续 2 条用例请求失败，整批已停止（B3）/);
  assert.deepEqual(r.report.unexecuted.map(c=>c.id),['B4']);assert.equal(calls.B4,undefined);
  // A success in between resets the count.
  failing.add('C1');failing.add('C3');r=await execute(['C1','C2','C3','C4']);
  assert.equal(r.report.abortedReason,undefined);assert.deepEqual(r.report.results.map(x=>x.status),['blocked','passed','blocked','passed']);
  // A 2.5 s planner call fits a 2 s case limit, because waiting on the model is not case time.
  failing.clear();slow=true;r=await execute(['D1'],{caseTimeoutMs:2000});
  assert.equal(r.report.abortedReason,undefined,String(r.report.abortedReason));assert.deepEqual(r.report.results.map(x=>x.status),['passed']);
 }finally{slow=false;for(const[k,v]of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}for(const server of [web,gateway])await close(server);await fs.rm(dir,{recursive:true,force:true});}
});
