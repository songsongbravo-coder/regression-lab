import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {explore} from '../src/explore.js';
import {configSchema} from '../src/schema.js';

// Checks that need no model: a field that does not keep what was typed, images that failed to load, and different
// items that all show the same image are reported as defects.
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=','base64');
const listen=(s:http.Server)=>new Promise<number>(r=>s.listen(0,'127.0.0.1',()=>r((s.address() as any).port)));
test('exploration reports a lost input value, broken images and one image for different items',{timeout:90000},async()=>{
 const site=http.createServer((req,res)=>{
  if(req.url==='/a.png'){res.setHeader('Content-Type','image/png');res.end(png);return;}
  if(req.url==='/missing.png'){res.statusCode=404;res.end();return;}
  res.setHeader('Content-Type','text/html; charset=utf-8');
  res.end(`<!doctype html><meta charset="utf-8"><title>商品</title><main><h1>商品</h1>
   <img src="/a.png" alt="背包" width="60" height="60"><img src="/a.png" alt="外套" width="60" height="60"><img src="/a.png" alt="T恤" width="60" height="60">
   <img src="/missing.png" alt="坏图" width="60" height="60">
   <label>姓 <input id="last"></label><script>document.getElementById('last').addEventListener('input',e=>{e.target.value='';});</script></main>`);
 });
 const script=[{scenario:'填写姓',kind:'read',action:{action:'fill',target:{by:'label',value:'姓'},value:'张三'}},{verify:[{action:'assertVisible',target:{by:'label',value:'姓'},check:'输入框还在'}]},{finished:true}];let turn=0;
 const gateway=http.createServer(async(req,res)=>{let body='';for await(const c of req)body+=c;const text=String(JSON.parse(body).messages[1].content);
  const answer=text.startsWith('You are about to test one page')?{flows:[]}:script[Math.min(turn++,script.length-1)];
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(answer)}}]}));});
 const sp=await listen(site),gp=await listen(gateway);const dir=await fs.mkdtemp(path.join(os.tmpdir(),'explore-checks-'));
 const saved={MODEL_BASE_URL:process.env.MODEL_BASE_URL,MODEL_NAME:process.env.MODEL_NAME};Object.assign(process.env,{MODEL_BASE_URL:'http://127.0.0.1:'+gp,MODEL_NAME:'fixture'});
 try{
  const r=await explore(configSchema.parse({baseURL:'http://127.0.0.1:'+sp+'/',casesFile:'x',stepTimeoutMs:2000}),{maxPages:3,maxScenariosPerPage:2,maxSteps:4,tokenBudget:100000,writes:false,cleanup:false,aiQuota:0,parallel:1},{pages:[],scenarios:[]},dir,()=>{},async()=>{});
  const texts=r.problems.filter(p=>p.kind==='defect').map(p=>p.text);
  assert.ok(texts.some(t=>/填入「张三」后，输入框里是「空」/.test(t)),JSON.stringify(texts));
  assert.ok(texts.some(t=>/1 张图片加载失败/.test(t)),JSON.stringify(texts));
  assert.ok(r.problems.some(p=>p.kind==='observation'&&/3 张说明各不相同的图片.*用的是同一张图/.test(p.text)),JSON.stringify(r.problems));
  assert.equal(r.pages[0].scenarios[0].status,'failed');
 }finally{for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}site.close();gateway.close();await fs.rm(dir,{recursive:true,force:true});}
});

// "扫描菜单": the menus are walked and saved as the map; no page is tested and the model is not called.
test('a menu scan only maps the system',{timeout:60000},async()=>{
 const site=http.createServer((req,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');
  const body=req.url==='/b'?'<h1>知识库</h1>':'<h1>聊天</h1>';
  const cur=(u:string)=>(req.url===u?' aria-current="page"':'');
  res.end(`<!doctype html><meta charset="utf-8"><nav><a href="/a"${cur('/a')}>聊天</a><a href="/b"${cur('/b')}>知识库</a></nav><main>${body}</main>`);});
 let calls=0;const gateway=http.createServer(async(req,res)=>{for await(const _ of req);calls++;res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:'{}'}}]}));});
 const sp=await listen(site),gp=await listen(gateway);const dir=await fs.mkdtemp(path.join(os.tmpdir(),'explore-map-'));
 const saved=process.env.MODEL_BASE_URL;process.env.MODEL_BASE_URL='http://127.0.0.1:'+gp;process.env.MODEL_NAME??='fixture';
 try{
  const r=await explore(configSchema.parse({baseURL:'http://127.0.0.1:'+sp+'/a',casesFile:'x',stepTimeoutMs:2000}),{maxPages:10,maxScenariosPerPage:3,maxSteps:4,tokenBudget:100000,writes:false,cleanup:false,aiQuota:0,mapOnly:true},{pages:[],scenarios:[]},dir,()=>{},async()=>{});
  assert.equal(r.mapOnly,true);assert.deepEqual(r.map.map(m=>m.title).sort(),['知识库','聊天']);assert.equal(r.pages.length,0);assert.equal(calls,0,'no model call');
 }finally{if(saved===undefined)delete process.env.MODEL_BASE_URL;else process.env.MODEL_BASE_URL=saved;site.close();gateway.close();await fs.rm(dir,{recursive:true,force:true});}
});

// A scoped run tests the page's own content: header controls are refused, and a step that lands on another menu page
// outside the scope ends the scenario.
test('a scoped run stays on its pages',{timeout:90000},async()=>{
 const site=http.createServer((req,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');const cur=(u:string)=>req.url===u?' aria-current="page"':'';
  const main=req.url==='/b'?'<h1>知识库</h1>':'<h1>OCR</h1><a href="/b">去知识库看看</a>';
  res.end(`<!doctype html><meta charset="utf-8"><header><button>English</button></header><nav><a href="/a"${cur('/a')}>OCR</a><a href="/b"${cur('/b')}>知识库</a></nav><main>${main}</main>`);});
 const script=[{flows:[]},{scenario:'切换语言',kind:'read',action:{action:'click',target:{by:'role',value:'button',name:'English'}}},
  {scenario:'跳到知识库',kind:'read',action:{action:'click',target:{by:'role',value:'link',name:'去知识库看看'}}},{finished:true}];let turn=0;
 const gateway=http.createServer(async(req,res)=>{for await(const _ of req);res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(script[Math.min(turn++,script.length-1)])}}]}));});
 const sp=await listen(site),gp=await listen(gateway);const dir=await fs.mkdtemp(path.join(os.tmpdir(),'explore-scope-'));
 const saved=process.env.MODEL_BASE_URL;process.env.MODEL_BASE_URL='http://127.0.0.1:'+gp;process.env.MODEL_NAME??='fixture';
 try{
  const r=await explore(configSchema.parse({baseURL:'http://127.0.0.1:'+sp+'/a',casesFile:'x',stepTimeoutMs:2000}),{maxPages:5,maxScenariosPerPage:2,maxSteps:4,tokenBudget:100000,writes:false,cleanup:false,aiQuota:0,parallel:1,scope:['OCR']},{pages:[],scenarios:[]},dir,()=>{},async()=>{});
  assert.deepEqual(r.pages.map(p=>p.title),['OCR']);const sc=r.pages[0].scenarios;
  assert.equal(sc[0].status,'blocked');assert.match(sc[0].steps[0].error||'',/全局区域/);
  assert.equal(sc[1].status,'blocked');assert.match(sc[1].error||'',/离开了本次测试范围（进入「知识库」）/);
 }finally{if(saved===undefined)delete process.env.MODEL_BASE_URL;else process.env.MODEL_BASE_URL=saved;site.close();gateway.close();await fs.rm(dir,{recursive:true,force:true});}
});
