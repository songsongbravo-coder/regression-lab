import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {explore} from '../src/explore.js';
import {configSchema} from '../src/schema.js';

const listen=(s:http.Server)=>new Promise<number>(r=>s.listen(0,'127.0.0.1',()=>r((s.address() as any).port)));

// A reply the platform cannot use is asked again with what was wrong; one bad reply does not end the page.
test('exploration asks again after an unusable reply and keeps testing the page',{timeout:90000},async()=>{
 const site=http.createServer((_req,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');
  res.end(`<!doctype html><meta charset="utf-8"><title>员工</title><main><h1>员工</h1><label>姓名 <input id="q"></label><button onclick="document.getElementById('out').textContent='已查询：'+document.getElementById('q').value">查询</button><p id="out"></p></main>`);});
 const fill={action:'fill',target:{by:'label',value:'姓名'},value:'张三'},click={action:'click',target:{by:'role',value:'button',name:'查询'}};
 // Every decision begins with a broken reply; the second answer to the same question is usable.
 const good=[
  {scenario:'按姓名查询',kind:'read',actions:[fill,fill,fill,fill,click,fill,fill]},
  {verify:[{action:'assertText',target:{by:'text',value:'已查询：张三'},check:'显示查询结果',effect:true}],done:true},
  {scenario:'再次查询',kind:'read',actions:[fill,click]},
  {verify:[{action:'assertText',target:{by:'text',value:'已查询：张三'},check:'显示查询结果',effect:true}],done:true},
  {finished:true}];
 const bad=[{scenario:'坏的',action:{action:'hover',target:{by:'text',value:'员工'}}},'这不是 JSON'];
 let decisions=0,retried=0,asked=0;
 const gateway=http.createServer(async(req,res)=>{let body='';for await(const c of req)body+=c;const text=String(JSON.parse(body).messages[1].content);
  let content:string;
  if(text.startsWith('You are about to test one page'))content=JSON.stringify({flows:['按姓名查询员工','再次查询员工','清空姓名后查询','查询后翻页']});
  else if(text.includes('YOUR PREVIOUS REPLY COULD NOT BE USED')){retried++;content=JSON.stringify(good[Math.min(decisions++,good.length-1)]);}
  else{const b=bad[asked++%bad.length];content=typeof b==='string'?b:JSON.stringify(b);}
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content}}]}));});
 const sp=await listen(site),gp=await listen(gateway);const dir=await fs.mkdtemp(path.join(os.tmpdir(),'explore-retry-'));
 const saved={MODEL_BASE_URL:process.env.MODEL_BASE_URL,MODEL_NAME:process.env.MODEL_NAME};Object.assign(process.env,{MODEL_BASE_URL:'http://127.0.0.1:'+gp,MODEL_NAME:'fixture'});
 const logs:{e:string;d:any}[]=[];
 try{
  const r=await explore(configSchema.parse({baseURL:'http://127.0.0.1:'+sp+'/',casesFile:'x',stepTimeoutMs:2000}),{maxPages:1,maxScenariosPerPage:5,maxSteps:8,tokenBudget:1000000,writes:false,cleanup:false,aiQuota:0,parallel:1},{pages:[],scenarios:[]},dir,(e,d)=>logs.push({e,d}),async()=>{});
  const scenarios=r.pages[0].scenarios;
  assert.deepEqual(scenarios.map(s=>[s.title,s.status]),[['按姓名查询','passed'],['再次查询','passed']],JSON.stringify(scenarios.map(s=>[s.title,s.status,s.error])));
  // Seven actions are cut to the five allowed, not refused: the first scenario ran four fills and the click.
  assert.deepEqual(scenarios[0].steps.map((s:any)=>s.description),["fill","fill","fill","fill","click","显示查询结果"],JSON.stringify(scenarios[0].steps));
  assert.ok(retried>=5);
  const bads=logs.filter(l=>l.e==='explore-bad-decision');assert.ok(bads.length>=5);assert.ok(bads.every(l=>l.d.recovered===true&&l.d.retried===true));
  assert.ok(bads.some(l=>/action/.test(l.d.reason)),JSON.stringify(bads[0]));assert.ok(bads.some(l=>/not valid JSON/.test(l.d.reason)),JSON.stringify(bads.map(b=>b.d.reason)));
 }finally{for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}site.close();gateway.close();await fs.rm(dir,{recursive:true,force:true});}
});
