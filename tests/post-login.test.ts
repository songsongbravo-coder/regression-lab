import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {run} from '../src/runner.js';
import {configSchema,validatePlan} from '../src/schema.js';
import {normalizeGeneratedPlan} from '../src/model.js';

test('tenant authorization selects first; planner waits for loaded app and corrects format and missing navigation',{timeout:30000},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tenant-login-'));let selected='',calls=0,clicked=0;
 const web=http.createServer(async(req,res)=>{
  res.setHeader('Content-Type','text/html; charset=utf-8');
  if(req.url==='/login'){res.end('<form method="post" action="/authorize"><input placeholder="账号"><input type="password"><input placeholder="验证码"><button>登录</button></form>');return;}
  if(req.url==='/authorize'){res.end(`<script>setTimeout(()=>{document.body.innerHTML='<div class="authorization-modal"><h2>授权</h2>是否授权登录？<div class="auth-card" data-id="first">第一个租户</div><div class="auth-card selected-card" data-id="second">第二个租户</div><button id="authorize">授 权</button></div>';let selected='second';document.querySelectorAll('.auth-card').forEach(card=>card.onclick=()=>selected=card.dataset.id);document.querySelector('#authorize').onclick=()=>location.href='/app?tenant='+selected;},400)</script>`);return;}
  if(req.url?.startsWith('/app')){selected=new URL(req.url,'http://test').searchParams.get('tenant')||'';res.end(`<div class="ant-skeleton">加载中</div><script>setTimeout(()=>{document.body.innerHTML='<nav><button id="writing">写作</button></nav><h1>工作台</h1><div class="ant-skeleton">聊天区仍在加载</div>';document.querySelector('#writing').onclick=()=>{document.querySelector('h1').textContent='写作页面';document.querySelector('.ant-skeleton')?.remove();fetch('/clicked');};},1300)</script>`);return;}
  if(req.url==='/clicked'){clicked++;res.end('ok');return;}res.end('未知页面');
 });
 const gateway=http.createServer(async(req,res)=>{let body='';for await(const b of req)body+=b;calls++;const content=JSON.parse(body).messages[1].content;const payload=JSON.parse(content.slice(content.indexOf('\n')+1));assert.ok(payload.observation.text.includes('写作'));assert.ok(!payload.observation.text.includes('是否授权'));assert.ok(!body.includes('private-pass'));
  const assertion={id:'assert',action:'assertText',description:'验证写作页面',target:{by:'css',value:'h1'},value:'写作页面',expectationId:'E1'};
  const action={id:'navigate',action:'click',description:'进入写作',target:{by:'text',value:calls<3?'ellipsis':'写作'}};
  const plan=calls===1?{caseId:'C1',steps:[{id:'bad',description:'打开页面',action:'goto'},assertion]}:{caseId:'C1',prerequisites:['已经登录并授权'],notes:'从实际可见导航进入',steps:[action,assertion]};
  if(calls===2)assert.match(payload.correction,/Value missing/);if(calls===3)assert.ok(payload.observation.previousPlanIssue);
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(plan)}}]}));
 });
 for(const server of [web,gateway])await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const saved={MODEL_BASE_URL:process.env.MODEL_BASE_URL,MODEL_NAME:process.env.MODEL_NAME,REGRESSION_LOGIN_PASSWORD:process.env.REGRESSION_LOGIN_PASSWORD,REGRESSION_LOGIN_CODE:process.env.REGRESSION_LOGIN_CODE};
 Object.assign(process.env,{MODEL_BASE_URL:'http://127.0.0.1:'+(gateway.address() as any).port,MODEL_NAME:'fixture',REGRESSION_LOGIN_PASSWORD:'private-pass',REGRESSION_LOGIN_CODE:'1234'});
 try{const file=path.join(dir,'cases.json');await fs.writeFile(file,JSON.stringify([{id:'C1',module:'写作',title:'打开写作',instructions:'点击写作',expectations:[{id:'E1',text:'写作页面'}],origin:'Sheet:2'}]));const result=await run(configSchema.parse({baseURL:'http://127.0.0.1:'+(web.address() as any).port+'/login',casesFile:file,outputDir:path.join(dir,'runs'),login:{enabled:true,username:'tester',captchaMode:'fixed'}}));assert.equal(result.ok,true,JSON.stringify(result.report.results));assert.equal(selected,'first');assert.equal(calls,3);assert.equal(clicked,1);assert.ok(result.report.results[0].attempts[0].loginScreenshots?.some(p=>p.includes('tenant-first-selected')));assert.ok(result.report.results[0].attempts[0].trace);const metadata=JSON.parse(await fs.readFile(path.join(result.directory,'001/attempt-0/plan-revision-1.json'),'utf8')).metadata;assert.deepEqual(metadata.prerequisites,['已经登录并授权']);
  // A later missing target must not replay an action that already happened.
  const fixture=path.join(dir,'fixture-plans.json');await fs.writeFile(fixture,JSON.stringify({C1:{caseId:'C1',steps:[{id:'click',action:'click',description:'进入写作',target:{by:'text',value:'写作'}},{id:'missing',action:'click',description:'不存在按钮',target:{by:'text',value:'missing'}},{id:'assert',action:'assertText',description:'检查',target:{by:'css',value:'h1'},value:'写作页面',expectationId:'E1'}]}}));
  const failed=await run(configSchema.parse({baseURL:'http://127.0.0.1:'+(web.address() as any).port+'/login',casesFile:file,outputDir:path.join(dir,'runs'),demoPlansFile:fixture,stepTimeoutMs:500,login:{enabled:true,username:'tester',captchaMode:'fixed'}}));assert.equal(failed.ok,false);assert.equal(clicked,2);assert.equal(calls,3);assert.equal(failed.report.results[0].attempts.length,1);
 }
 finally{for(const[k,v]of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}for(const server of [web,gateway]){server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}await fs.rm(dir,{recursive:true,force:true});}
});

test('only recognized informational metadata is accepted; assertions remain strictly required',()=>{
 const c={preconditions:'',id:'C',module:'模块',title:'用例',instructions:'检查',expectations:[{id:'E1',text:'预期'}],origin:'Sheet:2'};
 const p={caseId:'C',prerequisites:['准备条件'],notes:'说明',steps:[{id:'1',description:'检查',action:'assertVisible',target:{by:'css',value:'h1'},expectationId:'E1'}]};
 const normalized=normalizeGeneratedPlan(p) as any;assert.deepEqual(normalized.metadata.prerequisites,['准备条件']);assert.equal(validatePlan(c,normalized).caseId,'C');// A plan that still declares the retired A/B mode is accepted; the field is dropped.
 assert.equal((normalizeGeneratedPlan({...p,mode:'B'}) as any).mode,undefined);assert.throws(()=>validatePlan(c,normalizeGeneratedPlan({...p,unexpectedCommand:'run'})),/Unrecognized key/);assert.throws(()=>validatePlan(c,normalizeGeneratedPlan({...p,steps:[]})));
});
