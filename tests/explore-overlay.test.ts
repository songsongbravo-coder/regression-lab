import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {explore} from '../src/explore.js';
import {configSchema} from '../src/schema.js';

const listen=(s:http.Server)=>new Promise<number>(r=>s.listen(0,'127.0.0.1',()=>r((s.address() as any).port)));

// A confirmation rendered at the end of a long page is shown to the model first (not cut off with the page), and a
// dialog one scenario leaves open is closed before the next scenario starts.
test('exploration sees a dialog at the end of a long page and clears a dialog left open',{timeout:120000},async()=>{
 const rows=Array.from({length:400},(_,i)=>`<tr><td>员工${i}</td><td>在职</td><td>长期用户</td><td>启用</td></tr>`).join('');
 const site=http.createServer((_req,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');
  res.end(`<!doctype html><meta charset="utf-8"><title>员工</title><header style="position:fixed;top:0;left:0;right:0;height:40px;background:#fff"><ul role="menu"><li role="menuitem">基础平台</li><li role="menuitem">开发运营系统</li></ul></header><main style="margin-top:50px"><h1>员工</h1><button id="off">禁用</button><button id="stuck">打开说明</button><p id="state">状态：启用</p><table>${rows}</table></main>
  <script>
   const dialog=(text,buttons)=>{const d=document.createElement('div');d.setAttribute('role','dialog');d.setAttribute('aria-label',text);d.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.3)';
    d.innerHTML='<div style="background:#fff;margin:100px auto;width:300px;padding:20px"><p>'+text+'</p>'+buttons+'</div>';document.body.appendChild(d);return d;};
   document.getElementById('off').onclick=()=>{const d=dialog('确定要禁用吗？','<button>取 消</button><button id="ok">确 定</button>');d.querySelector('#ok').onclick=()=>{document.getElementById('state').textContent='状态：停用';d.remove();};d.querySelector('button').onclick=()=>d.remove();};
   document.getElementById('stuck').onclick=()=>dialog('这是一段说明，没有关闭按钮','');
  </script>`);});
 const seen:string[]=[];let step=0;
 // The prompt carries the snapshot JSON-encoded: quotes inside it are escaped.
 const ref=(snap:string,name:string)=>{const m=new RegExp('button \\\\?"'+name+'\\\\?" \\[ref=([^\\]]+)\\]').exec(snap);return m?.[1]||'missing';};
 const gateway=http.createServer(async(req,res)=>{let body='';for await(const c of req)body+=c;const text=String(JSON.parse(body).messages[1].content);
  let answer:unknown;
  if(text.startsWith('You are about to test one page'))answer={flows:['禁用员工并确认','查看说明','查询员工']};
  else{const at=text.indexOf('"snapshot":"');const snap=at<0?'':text.slice(at+12);seen.push(snap);
   const plan=[
    ()=>({scenario:'禁用员工',kind:'write',action:{action:'click',target:{by:'role',value:'button',name:'禁用'}}}),
    // The dialog is at the end of a page far longer than what the model is shown: it must be in view, first.
    ()=>({action:{action:'click',target:{by:'ref',value:ref(snap,'确 定')}}}),
    ()=>({verify:[{action:'assertText',target:{by:'text',value:'状态：停用'},check:'状态变成停用',effect:true}],done:true}),
    ()=>({scenario:'查看说明',kind:'read',action:{action:'click',target:{by:'role',value:'button',name:'打开说明'}}}),
    ()=>({verify:[{action:'assertText',target:{by:'text',value:'这是一段说明，没有关闭按钮'},check:'说明出现',effect:true}],done:true}),
    // The next scenario starts on the page, not under the dialog that could not be closed.
    ()=>({scenario:'再次禁用',kind:'write',action:{action:'click',target:{by:'role',value:'button',name:'禁用'}}}),
    ()=>({action:{action:'click',target:{by:'ref',value:ref(snap,'确 定')}}}),
    ()=>({verify:[{action:'assertText',target:{by:'text',value:'状态：停用'},check:'状态变成停用',effect:true}],done:true}),
    ()=>({finished:true})];
   answer=plan[Math.min(step++,plan.length-1)]();}
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(answer)}}]}));});
 const sp=await listen(site),gp=await listen(gateway);const dir=await fs.mkdtemp(path.join(os.tmpdir(),'explore-overlay-'));
 const saved={MODEL_BASE_URL:process.env.MODEL_BASE_URL,MODEL_NAME:process.env.MODEL_NAME};Object.assign(process.env,{MODEL_BASE_URL:'http://127.0.0.1:'+gp,MODEL_NAME:'fixture'});
 const logs:{e:string;d:any}[]=[];
 try{
  const r=await explore(configSchema.parse({baseURL:'http://127.0.0.1:'+sp+'/',casesFile:'x',stepTimeoutMs:3000}),{maxPages:1,maxScenariosPerPage:5,maxSteps:6,tokenBudget:1000000,writes:true,cleanup:false,aiQuota:0,parallel:1},{pages:[],scenarios:[]},dir,(e,d)=>logs.push({e,d}),async()=>{});
  const withDialog=seen.find(s=>s.includes('确定要禁用吗'))||'';
  assert.ok(withDialog.startsWith('- OPEN DIALOG'),withDialog.slice(0,200));assert.notEqual(ref(withDialog,'确 定'),'missing');
  assert.deepEqual(r.pages[0].scenarios.map(s=>[s.title,s.status]),[['禁用员工','passed'],['查看说明','passed'],['再次禁用','passed']],JSON.stringify(r.pages[0].scenarios.map(s=>[s.title,s.status,s.error?.slice(0,200)])));
  // Only the dialog with no way to close it is cleared; the header menu is not a dialog.
  assert.equal(logs.filter(l=>l.e==='overlay-left-open').length,1,JSON.stringify(logs.map(l=>l.e)));
  assert.ok(!seen[0].startsWith('- OPEN DIALOG'),seen[0].slice(0,200));
 }finally{for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}site.close();gateway.close();await fs.rm(dir,{recursive:true,force:true});}
});
