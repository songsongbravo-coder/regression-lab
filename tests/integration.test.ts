import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {run} from '../src/runner.js';
import {configSchema} from '../src/schema.js';
import {sample} from '../src/sample.js';
test('mock gateway generation, module filtering, defect detection and evidence',{timeout:60000},async()=>{
 await sample();const dir=await fs.mkdtemp(path.join(os.tmpdir(),'regression-check-'));let calls=0;
 const plans=JSON.parse(await fs.readFile('examples/demo-plans.json','utf8'));
 const html=await fs.readFile('examples/source/index.html','utf8');
 const web=http.createServer((_,res)=>{res.setHeader('content-type','text/html;charset=utf-8');res.end(html.replace("li.textContent=input.value","li.textContent='错误内容'"));});
 const gateway=http.createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;const payload=JSON.parse(body);const raw=payload.messages[1].content;const data=JSON.parse(raw.slice(raw.indexOf('\n')+1));calls++;res.setHeader('content-type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(plans[data.test.id])}}]}));});
 const listen=(s:http.Server)=>new Promise<number>(resolve=>s.listen(0,'127.0.0.1',()=>resolve((s.address() as any).port)));
 const port=await listen(web);const modelPort=await listen(gateway);const previous={MODEL_BASE_URL:process.env.MODEL_BASE_URL,MODEL_NAME:process.env.MODEL_NAME};process.env.MODEL_BASE_URL='http://127.0.0.1:'+modelPort+'/v1';process.env.MODEL_NAME='mock-not-real-model';
 try{const r=await run(configSchema.parse({baseURL:'http://127.0.0.1:'+port,casesFile:'examples/cases.xlsx',modules:['任务'],outputDir:dir,stepTimeoutMs:1000}));assert.equal(calls,1);assert.equal(r.report.demo,false);assert.equal(r.ok,false);assert.equal(r.report.results.length,1);assert.equal(r.report.results[0].status,'failed');assert.equal(r.report.results[0].attempts[0].steps.at(-1)?.expectationId,'E1');assert.ok(r.report.results[0].attempts[0].trace);const images=r.report.results[0].attempts[0].steps.filter(s=>s.screenshot);assert.equal(images.length,4);await fs.access(path.join(r.directory,'index.html'));await fs.access(path.join(r.directory,'allure-results','0-result.json'));}
 finally{for(const[k,v]of Object.entries(previous)){if(v===undefined)delete process.env[k];else process.env[k]=v;}web.close();gateway.close();await fs.rm(dir,{recursive:true,force:true});}
});
