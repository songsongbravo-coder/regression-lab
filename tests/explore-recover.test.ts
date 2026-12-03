import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {explore} from '../src/explore.js';
import {configSchema} from '../src/schema.js';

const listen=(s:http.Server)=>new Promise<number>(r=>s.listen(0,'127.0.0.1',()=>r((s.address() as any).port)));

// The platform failing an action (a read-only date box) is not a failed scenario: the model hears why and tries another
// way. A radio button whose text catches the click still switches.
test('exploration recovers from an action it could not do and clicks a radio button through its label text',{timeout:120000},async()=>{
 const site=http.createServer((_req,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');
  res.end(`<!doctype html><meta charset="utf-8"><title>员工</title><style>.rb{position:relative;display:inline-block;width:80px;height:30px}.rb input{position:absolute;inset:0;opacity:0}.rb .box{position:absolute;inset:0}.rb .txt{position:relative}</style>
  <main><h1>员工</h1>
   <div role="radiogroup"><label class="rb"><span class="box"><input type="radio" name="t" value="human" checked></span><span class="txt">真人员工</span></label><label class="rb" id="ai"><span class="box" id="aibox"><input type="radio" name="t" value="ai"></span><span class="txt">AI员工</span></label></div>
   <p id="kind">列表：真人员工</p>
   <label>开始日期 <input id="d" readonly placeholder="开始日期"></label><div id="panel" hidden><button id="day">15</button></div><p id="picked"></p>
  </main><script>
   for(const r of document.querySelectorAll('input[name=t]'))r.onchange=()=>{document.getElementById('kind').textContent='列表：'+(r.value==='ai'?'AI员工':'真人员工');};
   document.getElementById('d').onclick=()=>{document.getElementById('panel').hidden=false;};
   document.getElementById('day').onclick=()=>{document.getElementById('d').value='2026-11-15';document.getElementById('panel').hidden=true;document.getElementById('picked').textContent='已选：2026-11-15';};
  </script>`);});
 const plan=[
  {scenario:'切换到 AI员工',kind:'read',action:{action:'click',target:{by:'css',value:'#aibox'}}},
  {verify:[{action:'assertText',target:{by:'text',value:'列表：AI员工'},check:'列表切换为 AI员工',effect:true}],done:true},
  {scenario:'按开始日期筛选',kind:'read',action:{action:'fill',target:{by:'placeholder',value:'开始日期'},value:'2026-11-15'}},
  // Told that the box is read-only, the model opens it and picks a day.
  {actions:[{action:'click',target:{by:'placeholder',value:'开始日期'}},{action:'click',target:{by:'role',value:'button',name:'15'}}]},
  {verify:[{action:'assertText',target:{by:'text',value:'已选：2026-11-15'},check:'日期已选上',effect:true}],done:true},
  {finished:true}];
 let step=0;const prompts:string[]=[];
 const gateway=http.createServer(async(req,res)=>{let body='';for await(const c of req)body+=c;const text=String(JSON.parse(body).messages[1].content);
  const answer=text.startsWith('You are about to test one page')?{flows:['切换员工类型','按日期筛选']}:(prompts.push(text),plan[Math.min(step++,plan.length-1)]);
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(answer)}}]}));});
 const sp=await listen(site),gp=await listen(gateway);const dir=await fs.mkdtemp(path.join(os.tmpdir(),'explore-recover-'));
 const saved={MODEL_BASE_URL:process.env.MODEL_BASE_URL,MODEL_NAME:process.env.MODEL_NAME};Object.assign(process.env,{MODEL_BASE_URL:'http://127.0.0.1:'+gp,MODEL_NAME:'fixture'});
 const logs:{e:string;d:any}[]=[];
 try{
  const started=Date.now();
  const r=await explore(configSchema.parse({baseURL:'http://127.0.0.1:'+sp+'/',casesFile:'x',stepTimeoutMs:3000}),{maxPages:1,maxScenariosPerPage:4,maxSteps:6,tokenBudget:1000000,writes:false,cleanup:false,aiQuota:0,parallel:1},{pages:[],scenarios:[]},dir,(e,d)=>logs.push({e,d}),async()=>{});
  const scenarios=r.pages[0].scenarios;
  assert.deepEqual(scenarios.map(s=>[s.title,s.status]),[['切换到 AI员工','passed'],['按开始日期筛选','passed']],JSON.stringify(scenarios.map(s=>[s.title,s.status,s.error?.slice(0,200)])));
  assert.ok(!r.problems.some(p=>p.kind==='scenario-failed'),JSON.stringify(r.problems));
  // The read-only box is refused at once (not after waiting out the timeout), and the model is told why.
  const failed=logs.find(l=>l.e==='action-failed');assert.match(failed?.d.error||'',/只读输入框/);
  assert.ok(prompts.some(t=>t.includes('只读输入框')),'the model saw the failed step');
  assert.ok(Date.now()-started<60000);
 }finally{for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}site.close();gateway.close();await fs.rm(dir,{recursive:true,force:true});}
});
