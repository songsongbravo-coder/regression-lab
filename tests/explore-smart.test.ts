import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {explore} from '../src/explore.js';
import {configSchema} from '../src/schema.js';

const listen=(s:http.Server)=>new Promise<number>(r=>s.listen(0,'127.0.0.1',()=>r((s.address() as any).port)));
const shell=(title:string,body:string)=>`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>${title}</title><style>body{display:flex;margin:0}aside{width:160px}main{flex:1;padding:16px}</style>
<aside><nav><ul role="menu"><li role="menuitem"><a href="/emp">员工</a></li><li role="menuitem"><a href="/stats">统计</a></li></ul></nav></aside><main>${body}</main></html>`;

// An employees page whose save is refused by the server (the reply says so, the page shows nothing), a stats page that
// counts employees, and a delete that asks for confirmation a moment after the click.
function site(){
 const emps:string[]=[];
 const server=http.createServer(async(req,res)=>{
  if(req.url==='/api/emp'&&req.method==='POST'){let b='';for await(const c of req)b+=c;const name=JSON.parse(b).name;res.setHeader('Content-Type','application/json');
   if(/超长/.test(name)){res.end(JSON.stringify({code:500,isSuccess:false,msg:'员工名称不能超过 20 个字'}));return;}
   emps.push(name);res.end(JSON.stringify({code:200,isSuccess:true,data:{id:emps.length}}));return;}
  if(req.url==='/api/emp/delete'&&req.method==='POST'){let b='';for await(const c of req)b+=c;const name=JSON.parse(b).name;const i=emps.indexOf(name);if(i>=0)emps.splice(i,1);res.setHeader('Content-Type','application/json');res.end(JSON.stringify({code:200,isSuccess:true}));return;}
  res.setHeader('Content-Type','text/html; charset=utf-8');
  if(req.url==='/stats'){res.end(shell('统计',`<h1>统计</h1><p>员工总数：${emps.length}</p>`));return;}
  if(req.url==='/'){res.end(shell('首页',`<h1>首页</h1><p>欢迎</p>`));return;}
  res.end(shell('员工',`<h1>员工</h1><label>员工名称 <input id="name"></label><button id="add">新增员工</button>
   <table><tbody>${emps.map(n=>`<tr><td>${n}</td><td><button data-del="${n}">删除</button></td></tr>`).join('')}</tbody></table>
   <div id="pop" role="dialog" aria-label="删除确认" hidden style="position:fixed;top:40px;left:40px;background:#fff">是否确定删除？<button id="ok">确 认</button></div>
   <script>
    document.getElementById('add').onclick=async()=>{const name=document.getElementById('name').value;await fetch('/api/emp',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name})});location.reload();};
    let target='';for(const b of document.querySelectorAll('[data-del]'))b.onclick=()=>{target=b.dataset.del;setTimeout(()=>{document.getElementById('pop').hidden=false;},300);};
    document.getElementById('ok').onclick=async()=>{await fetch('/api/emp/delete',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:target})});location.reload();};
   </script>`));});
 return {server,emps};
}

test('exploration works out the system first, sees API replies, and reviews a scenario before reporting it',{timeout:180000},async()=>{
 const s=site();const sp=await listen(s.server);const base='http://127.0.0.1:'+sp;
 const prompts:{kind:string;text:string}[]=[];let tag='';let step=0;let reviews=0;
 const ref=(snap:string,name:string)=>{const m=new RegExp('button \\\\?"'+name+'\\\\?" \\[ref=([^\\]]+)\\]').exec(snap);return m?.[1]||'missing';};
 const plan=(text:string)=>{const at=text.indexOf('"snapshot":"');const snap=at<0?'':text.slice(at+12);const empURL=base+'/emp',statsURL=base+'/stats';return [
  // 1. The system's flow: add an employee, then check the count on the stats page.
  ()=>({scenario:'新增员工后统计数增加',kind:'write',covers:['业务流程：新增员工后统计增加：在员工页新增员工（核对：统计页员工总数加 1）'],actions:[{action:'fill',target:{by:'label',value:'员工名称'},value:tag+' 测试员工'},{action:'click',target:{by:'role',value:'button',name:'新增员工'}}]}),
  ()=>({action:{action:'goto',value:statsURL}}),
  ()=>({verify:[{action:'assertText',target:{by:'text',value:'员工总数：1'},check:'统计页员工总数为 1',effect:true}],done:true}),
  // 2. A save the server refuses: the page shows nothing, the reply says why.
  ()=>({scenario:'员工名称超长',kind:'write',actions:[{action:'fill',target:{by:'label',value:'员工名称'},value:tag+' 超长名称超长名称超长名称超长名称'},{action:'click',target:{by:'role',value:'button',name:'新增员工'}}]}),
  ()=>({verify:[{action:'assertVisible',target:{by:'role',value:'heading',name:'员工'},check:'页面还在',effect:false}],done:true,defects:['保存超长名称时接口返回失败「员工名称不能超过 20 个字」，页面却没有任何提示']}),
  // 3. Delete, checked too early (the confirmation appears later): looks like "no effect"; reviewed and run again.
  ()=>({scenario:'删除本次新增的员工',kind:'write',action:{action:'click',target:{by:'role',value:'button',name:'删除'}}}),
  ()=>({verify:[{action:'assertText',target:{by:'text',value:tag+' 测试员工'},check:'员工还在列表里',effect:false}],done:true,defects:['点击删除后没有任何反应，员工仍在列表里']}),
  ()=>({scenario:'删除本次新增的员工',kind:'write',action:{action:'click',target:{by:'role',value:'button',name:'删除'}}}),
  ()=>({action:{action:'click',target:{by:'ref',value:ref(snap,'确 认')}}}),
  ()=>({action:{action:'goto',value:statsURL}}),
  ()=>({verify:[{action:'assertText',target:{by:'text',value:'员工总数：0'},check:'删除后统计页员工总数为 0',effect:true}],done:true}),
  ()=>({finished:true})];};
 const gateway=http.createServer(async(req,res)=>{let body='';for await(const c of req)body+=c;const text=String(JSON.parse(body).messages[1].content);
  let answer:unknown;
  if(text.startsWith('You are a QA lead')){prompts.push({kind:'system',text});answer={summary:'员工管理系统，管理员维护员工并查看统计。',entities:[{name:'员工',pages:['P1','P2']}],flows:[{name:'新增员工后统计增加',start:'P1',pages:['P1','P2'],steps:'在员工页新增员工',check:'统计页员工总数加 1'},{name:'不存在的页面',start:'P9',steps:'x',check:'y'}]};}
  else if(text.startsWith('You are a senior QA engineer')){prompts.push({kind:'review',text});reviews++;
   answer=text.includes('超长')?{verdict:'defect',reason:'接口 POST /api/emp 返回 isSuccess:false「员工名称不能超过 20 个字」，页面没有提示'}:{verdict:'platform',reason:'截图里删除确认框已经弹出，但没有点确认就去核对了'};}
  else if(text.startsWith('You are about to test one page'))answer={flows:[]};
  else{prompts.push({kind:'decide',text});tag||=(/"runTag":"([^"]+)"/.exec(text)?.[1]||'');const p=plan(text);answer=p[Math.min(step++,p.length-1)]();}
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(answer)}}]}));});
 const gp=await listen(gateway);const dir=await fs.mkdtemp(path.join(os.tmpdir(),'explore-smart-'));
 const saved={MODEL_BASE_URL:process.env.MODEL_BASE_URL,MODEL_NAME:process.env.MODEL_NAME,MIDSCENE_MODEL_BASE_URL:process.env.MIDSCENE_MODEL_BASE_URL,MIDSCENE_MODEL_NAME:process.env.MIDSCENE_MODEL_NAME};
 Object.assign(process.env,{MODEL_BASE_URL:'http://127.0.0.1:'+gp,MODEL_NAME:'fixture'});delete process.env.MIDSCENE_MODEL_BASE_URL;delete process.env.MIDSCENE_MODEL_NAME;
 const logs:{e:string;d:any}[]=[];
 try{
  const r=await explore(configSchema.parse({baseURL:base+'/',casesFile:'x',stepTimeoutMs:3000}),{maxPages:3,maxScenariosPerPage:5,maxSteps:6,tokenBudget:2000000,writes:true,cleanup:true,aiQuota:0,parallel:1,understand:true,review:true,scope:['员工','统计']},{pages:[],scenarios:[]},dir,(e,d)=>logs.push({e,d}),async()=>{});
  // The system was worked out once, before any page; a flow on an unknown page is dropped.
  assert.equal(prompts.filter(p=>p.kind==='system').length,1);
  assert.deepEqual(r.system?.flows.map(f=>f.name),['新增员工后统计增加']);assert.deepEqual(r.system?.entities.map(e=>e.name),['员工']);
  const empPage=r.pages.find(p=>p.title==='员工')!;
  // The flow is the page's first untested point, and the model was told the system and every page's address.
  const first=prompts.find(p=>p.kind==='decide')!.text;
  assert.match(first,/"untested":\["业务流程：新增员工后统计增加：在员工页新增员工（核对：统计页员工总数加 1）"/);
  assert.match(first,/"system":\{"summary":"员工管理系统/);assert.ok(first.includes(base+'/stats'));
  // The reply of a refused save reached the model while the scenario ran.
  assert.ok(prompts.some(p=>p.kind==='decide'&&/POST \/api\/emp → 200 \{\\"code\\":500,\\"isSuccess\\":false/.test(p.text)),'the model saw the refused reply');
  const byTitle=(t:string)=>empPage.scenarios.filter(x=>x.title===t);
  assert.deepEqual(byTitle('新增员工后统计数增加').map(x=>x.status),['passed']);
  // The refused save is a defect, confirmed by the review.
  const long=byTitle('员工名称超长')[0];assert.equal(long.status,'failed');assert.match(long.review||'',/复核确认/);
  assert.ok(r.problems.some(p=>p.kind==='defect'&&/员工名称超长/.test(p.text)&&/复核/.test(p.text)),JSON.stringify(r.problems));
  // The early check of the delete was the test's fault: no defect, the scenario ran again and passed.
  assert.deepEqual(byTitle('删除本次新增的员工').map(x=>x.status),['passed'],JSON.stringify(empPage.scenarios.map(x=>[x.title,x.status,x.error])));
  assert.ok(!r.problems.some(p=>p.kind==='defect'&&/删除/.test(p.text)),JSON.stringify(r.problems));
  assert.ok(logs.some(l=>l.e==='scenario-retry'));assert.ok(prompts.some(p=>p.kind==='decide'&&p.text.includes('"retry":{"scenario":"删除本次新增的员工"')));
  assert.equal(reviews,2);
  // The review saw the full step log and the API replies.
  assert.ok(prompts.filter(p=>p.kind==='review').every(p=>p.text.includes('"apiCalls"')&&p.text.includes('"steps"')));
  assert.ok(empPage.points!.covered>=1);
  assert.deepEqual(s.emps,[],'data of the run was cleaned up');
 }finally{for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}s.server.close();gateway.close();await fs.rm(dir,{recursive:true,force:true});}
});
