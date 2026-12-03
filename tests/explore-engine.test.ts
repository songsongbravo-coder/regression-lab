import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {chromium} from '@playwright/test';
import {explore,pageActions,mainSnapshot} from '../src/explore.js';
import {compactExploreSnapshot,capturePageState,diffPageState,execModelEnv} from '../src/explore-engine.js';
import {configSchema} from '../src/schema.js';

const listen=(s:http.Server)=>new Promise<number>(r=>s.listen(0,'127.0.0.1',()=>r((s.address() as any).port)));

test('compactExploreSnapshot folds global nav/footer/menus while keeping main and header toolbar controls',()=>{
 const snap=[
  '- banner:',
  '  - button "Open Menu" [ref=e1]',
  '  - navigation:',
  '    - link "首页" [ref=e2]',
  '    - link "系统管理" [ref=e3]',
  '  - combobox "排序" [ref=e4]:',
  '    - option "Name (A to Z)" [selected]',
  '  - link "Shopping cart" [ref=e5]',
  '- complementary:',
  '  - menu:',
  '    - menuitem "用户管理" [ref=e6]',
  '- main:',
  '  - heading "Products" [ref=e7]',
  '  - navigation:',
  '    - button "下一页" [ref=e8]',
  '- contentinfo:',
  '  - text: Copyright 2026',
 ].join('\n');
 const compact=compactExploreSnapshot(snap,5000);
 assert.match(compact,/combobox "排序" \[ref=e4\]/);
 assert.match(compact,/link "Shopping cart" \[ref=e5\]/);
 assert.match(compact,/heading "Products" \[ref=e7\]/);
 assert.match(compact,/button "下一页" \[ref=e8\]/);
 assert.match(compact,/- navigation \(omitted\)/);
 assert.match(compact,/- complementary \(omitted\)/);
 assert.match(compact,/- contentinfo \(omitted\)/);
 assert.ok(!compact.includes('ref=e2')&&!compact.includes('ref=e6'));
});

test('pageActions and mainSnapshot capture secondary header sort/cart/back controls outside <main>',async()=>{
 const browser=await chromium.launch({channel:'chromium'});
 const page=await browser.newPage();
 try{
  await page.setContent(`<!doctype html><meta charset="utf-8"><title>商城</title>
   <header>
    <button>Open Menu</button>
    <a class="shopping_cart_link" data-test="shopping-cart-link">1</a>
    <nav><a href="/home">导航链接</a></nav>
   </header>
   <div class="header_secondary_container">
    <button id="back">Back to products</button>
    <select class="product_sort_container" aria-label="商品排序">
     <option value="az">Name (A to Z)</option>
     <option value="za">Name (Z to A)</option>
    </select>
   </div>
   <main><h1>Products</h1><button>Add to cart</button></main>`);
  const actions=await pageActions(page);
  const labels=actions.map(a=>a.role+':'+a.label);
  assert.ok(labels.some(x=>x==='combobox:商品排序'),JSON.stringify(labels));
  assert.ok(labels.some(x=>x==='link:shopping cart link'),JSON.stringify(labels));
  assert.ok(labels.some(x=>x==='button:Back to products'),JSON.stringify(labels));
  assert.ok(!labels.some(x=>x.includes('Open Menu')||x.includes('导航链接')),JSON.stringify(labels));
  const snap=await mainSnapshot(page);
  assert.match(snap,/combobox "商品排序"/);
  assert.match(snap,/button "Back to products"/);
  assert.ok(!snap.includes('导航链接'));
 }finally{await browser.close();}
});

test('0-token probes detect cross-field overwrite, broken sort, detail mismatch and partial broken toggle buttons without false alarms',{timeout:120000},async()=>{
 // 1) Unit check on diffPageState for healthy vs faulty transitions
 const browser=await chromium.launch({channel:'chromium'});
 const page=await browser.newPage();
 try{
  // Healthy sort: list actually reorders -> 0 defect
  await page.setContent(`<!doctype html><meta charset="utf-8">
   <select id="sort"><option value="az">Name (A to Z)</option><option value="lohi">Price (low to high)</option></select>
   <main><div class="list">
    <div class="card"><a href="#">Backpack</a><span>$29.99</span></div>
    <div class="card"><a href="#">Bike Light</a><span>$9.99</span></div>
    <div class="card"><a href="#">Fleece Jacket</a><span>$49.99</span></div>
   </div></main>`);
  const b0=await capturePageState(page);
  await page.evaluate(()=>{
   const s=document.getElementById('sort') as HTMLSelectElement;s.value='lohi';
   document.querySelector('.list')!.innerHTML='<div class="card"><a href="#">Bike Light</a><span>$9.99</span></div><div class="card"><a href="#">Backpack</a><span>$29.99</span></div><div class="card"><a href="#">Fleece Jacket</a><span>$49.99</span></div>';
  });
  const a0=await capturePageState(page);
  const d0=diffPageState(b0,a0,{action:'select',beforeSelectValue:'az',beforeSelectText:'Name (A to Z)',afterSelectValue:'lohi',afterSelectText:'Price (low to high)',value:'lohi',apiCountDelta:0});
  assert.equal(d0.defect,undefined);
  assert.equal(d0.noEffect,false);

  // Broken sort: selected text changed to Price (low to high) on unsorted list, order stayed identical -> defect
  const dBroken=diffPageState(b0,b0,{action:'select',beforeSelectValue:'az',beforeSelectText:'Name (A to Z)',afterSelectValue:'lohi',afterSelectText:'Price (low to high)',value:'lohi',apiCountDelta:0});
  assert.match(dBroken.defect||'',/排序.*没有任何变化/);
 }finally{await browser.close();}

 // 2) Full explore run on a buggy vs healthy site with Plan-then-Execute + 0-token probes + Zod empty target resilience
 const site=http.createServer((req,res)=>{
  res.setHeader('Content-Type','text/html; charset=utf-8');
  if((req.url||'').startsWith('/detail')){
   res.end('<!doctype html><meta charset="utf-8"><title>详情</title><main><h1 class="details_name">Sauce Labs Bike Light</h1><p>$9.99</p></main>');return;
  }
  if(req.url==='/checkout'){
   res.end(`<!doctype html><meta charset="utf-8"><title>结账</title><main><h1>Checkout</h1>
    <input id="fn" placeholder="First Name"><input id="ln" placeholder="Last Name">
    <script>document.getElementById('ln').addEventListener('input',e=>{const v=e.target.value;document.getElementById('fn').value=v;e.target.value='';});</script>
   </main>`);return;
  }
  res.end(`<!doctype html><meta charset="utf-8"><title>商城</title>
   <div class="toolbar">
    <select id="sort" aria-label="排序"><option value="az">Name (A to Z)</option><option value="za">Name (Z to A)</option></select>
    <a href="/checkout">去结账</a>
   </div>
   <main>
    <h1>Products</h1>
    <div class="grid">
     <div class="card"><a href="/detail?id=1">Sauce Labs Backpack</a><span>$29.99</span><button class="cartbtn" data-id="0">Add to cart</button></div>
     <div class="card"><a href="/detail?id=2">Sauce Labs Bike Light</a><span>$9.99</span><button class="cartbtn" data-id="1">Add to cart</button></div>
     <div class="card"><a href="/detail?id=3">Sauce Labs Bolt T-Shirt</a><span>$15.99</span><button class="cartbtn" data-id="2">Add to cart</button></div>
     <div class="card"><a href="/detail?id=4">Sauce Labs Fleece Jacket</a><span>$49.99</span><button class="cartbtn" data-id="3">Add to cart</button></div>
    </div>
    <script>
     for(const b of document.querySelectorAll('.cartbtn')){
      b.onclick=()=>{if(b.getAttribute('data-id')==='2'||b.getAttribute('data-id')==='3')return;b.textContent='Remove';};
     }
    </script>
   </main>`);
 });
 let planCalls=0,decideCalls=0,retriedBadTarget=false;
 const gateway=http.createServer(async(req,res)=>{
  let body='';for await(const c of req)body+=c;
  const text=String(JSON.parse(body).messages[1].content);
  let ans:any={finished:true};
  if(text.startsWith('You are a QA lead'))ans={summary:'商城',entities:[],flows:[]};
  else if(text.startsWith('You are a senior QA engineer'))ans={verdict:'defect',reason:'实测页面与状态差确认存在该缺陷'};
  else if(text.startsWith('You are about to test one page')){
   planCalls++;
   if(planCalls===1){
    ans={
     flows:['商品排序','加购并结账'],
     plans:[
      {title:'测试排序是否生效',kind:'read',actions:[{action:'select',target:{by:'label',value:'排序'},value:'za'}],expect:'顺序反转为倒序'},
      {title:'点击商品进详情',kind:'read',actions:[{action:'click',target:{by:'text',value:'Sauce Labs Bolt T-Shirt'}}],expect:'进入Bolt T-Shirt详情'},
      {title:'验证去结账并恢复空目标',kind:'read',actions:[{action:'click',target:{by:'text',value:'去结账'}}],expect:'打开结账页'},
     ],
    };
   }else{
    ans={
     flows:['填表校验'],
     plans:[{title:'填写结账姓氏',kind:'read',actions:[{action:'fill',target:{by:'css',value:'#ln'},value:'Smith'}],expect:'Last Name保留输入'}],
    };
   }
  }else if(text.startsWith('You are exploring')){
   decideCalls++;
   if(text.includes('YOUR PREVIOUS REPLY COULD NOT BE USED')){
    retriedBadTarget=true;
    ans={verify:[{action:'assertURL',target:{by:'text',value:''},value:'checkout',check:'进入结账页',effect:true}],done:true};
   }else if(text.includes('"scenario":"验证去结账并恢复空目标"')){
    // First send an invalid empty target.value on assertVisible -> decide() asks again instead of crashing with uncaught Zod error.
    ans={verify:[{action:'assertVisible',target:{by:'text',value:''},check:'无效检查',effect:true}],done:true};
   }else if(text.includes('"scenario":"测试排序是否生效"')||text.includes('"scenario":"填写结账姓氏"')||text.includes('"scenario":"点击商品进详情"')){
    ans={verify:[{action:'assertVisible',target:{by:'role',value:'heading',name:'Products'},check:'列表可见',effect:true}],done:true};
   }else{
    ans={finished:true};
   }
  }
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(ans)}}]}));
 });
 const sp=await listen(site),gp=await listen(gateway);
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'explore-engine-'));
 const saved={MODEL_BASE_URL:process.env.MODEL_BASE_URL,MODEL_NAME:process.env.MODEL_NAME};
 Object.assign(process.env,{MODEL_BASE_URL:'http://127.0.0.1:'+gp,MODEL_NAME:'fixture'});
 try{
  const r=await explore(configSchema.parse({baseURL:'http://127.0.0.1:'+sp+'/',casesFile:'x',stepTimeoutMs:2500}),{maxPages:5,maxScenariosPerPage:4,maxSteps:6,tokenBudget:200000,writes:true,cleanup:false,aiQuota:0,parallel:1,review:true},{pages:[],scenarios:[]},dir,()=>{},async()=>{});
  const defects=r.problems.filter(p=>p.kind==='defect').map(p=>p.text);
  assert.ok(defects.some(t=>/排序.*没有任何变化/.test(t)),JSON.stringify(defects));
  assert.ok(defects.some(t=>/另一个商品\/条目「Sauce Labs Bike Light」/.test(t)),JSON.stringify(defects));
  assert.ok(defects.some(t=>/填入「Smith」后.*没有保留/.test(t)&&/「(Last Name|ln)」被意外改写|「First Name」被意外改写/.test(t)),JSON.stringify(defects));
  assert.equal(retriedBadTarget,true,'empty target.value triggers graceful decide retry instead of crash');
  assert.ok(decideCalls<=6,'Plan-then-Execute keeps decide() calls minimal: '+decideCalls);
 }finally{
  for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
  site.close();gateway.close();await fs.rm(dir,{recursive:true,force:true});
 }
});

test('probeSimilarToggleButtons expands when one repeated Add to cart fails and finds all broken items',{timeout:120000},async()=>{
 const site=http.createServer((_req,res)=>{
  res.setHeader('Content-Type','text/html; charset=utf-8');
  res.end(`<!doctype html><meta charset="utf-8"><title>商品</title><main><h1>Products</h1>
   <div class="list">
    <div class="card"><a>Item A</a><button class="btn" data-id="a">Add to cart</button></div>
    <div class="card"><a>Item B</a><button class="btn" data-id="b">Add to cart</button></div>
    <div class="card"><a>Item C (Broken)</a><button class="btn" data-id="c">Add to cart</button></div>
    <div class="card"><a>Item D (Broken)</a><button class="btn" data-id="d">Add to cart</button></div>
   </div>
   <script>for(const b of document.querySelectorAll('.btn'))b.onclick=()=>{if(b.dataset.id==='c'||b.dataset.id==='d')return;b.textContent='Remove';};</script>
  </main>`);
 });
 const gateway=http.createServer(async(req,res)=>{
  let body='';for await(const c of req)body+=c;
  const text=String(JSON.parse(body).messages[1].content);
  let ans:any={finished:true};
  if(text.startsWith('You are a QA lead'))ans={summary:'商城',entities:[],flows:[]};
  else if(text.startsWith('You are a senior QA engineer'))ans={verdict:'defect',reason:'多个同类按钮行为不一致'};
  else if(text.startsWith('You are about to test one page')){
   ans={flows:['加购测试'],plans:[{title:'点击 Item C 加购按钮',kind:'write',actions:[{action:'click',target:{by:'locator',value:'button[data-id="c"]'}}]}]};
  }
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(ans)}}]}));
 });
 const sp=await listen(site),gp=await listen(gateway);
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'explore-probe-'));
 const saved={MODEL_BASE_URL:process.env.MODEL_BASE_URL,MODEL_NAME:process.env.MODEL_NAME};
 Object.assign(process.env,{MODEL_BASE_URL:'http://127.0.0.1:'+gp,MODEL_NAME:'fixture'});
 try{
  const r=await explore(configSchema.parse({baseURL:'http://127.0.0.1:'+sp+'/',casesFile:'x',stepTimeoutMs:2500}),{maxPages:1,maxScenariosPerPage:2,maxSteps:4,tokenBudget:100000,writes:true,cleanup:false,aiQuota:0,parallel:1,review:true},{pages:[],scenarios:[]},dir,()=>{},async()=>{});
  const defects=r.problems.filter(p=>p.kind==='defect').map(p=>p.text);
  assert.ok(defects.some(t=>/同类「Add to cart」按钮存在局部失效/.test(t)&&t.includes('Item C (Broken)')&&t.includes('Item D (Broken)')),JSON.stringify(defects));
 }finally{
  for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
  site.close();gateway.close();await fs.rm(dir,{recursive:true,force:true});
 }
});

test('session locking prevents account switching on login page and skips queuing login URL',{timeout:120000},async()=>{
 let loggedInCookie=false;
 const site=http.createServer((req,res)=>{
  res.setHeader('Content-Type','text/html; charset=utf-8');
  if(req.url==='/do-login'){loggedInCookie=true;res.setHeader('Set-Cookie','sid=ok; Path=/');res.end('ok');return;}
  if(req.url==='/do-logout'){loggedInCookie=false;res.setHeader('Set-Cookie','sid=; Path=/');res.end('out');return;}
  const hasSession=(req.headers.cookie||'').includes('sid=ok')&&loggedInCookie;
  if(!hasSession||req.url==='/login'){
   res.end(`<!doctype html><meta charset="utf-8"><title>登录</title><main><h1>Sign in</h1>
    <input id="user" placeholder="Username"><input id="pw" type="password" placeholder="Password">
    <button id="login-btn" onclick="fetch('/do-login').then(()=>location.href='/app')">Login</button></main>`);return;
  }
  res.end(`<!doctype html><meta charset="utf-8"><title>应用首页</title><main><h1>Dashboard</h1>
   <button id="drop" onclick="fetch('/do-logout').then(()=>location.href='/login')">回登录页</button></main>`);
 });
 const logs:{e:string;d:any}[]=[];
 const gateway=http.createServer(async(req,res)=>{
  let body='';for await(const c of req)body+=c;
  const text=String(JSON.parse(body).messages[1].content);
  let ans:any={finished:true};
  if(text.startsWith('You are about to test one page')){
   ans={flows:['会话保护'],plans:[{title:'触发跳转登录页后自动恢复',kind:'read',actions:[{action:'click',target:{by:'role',value:'button',name:'回登录页'}}]}]};
  }else if(text.startsWith('You are exploring')){
   ans={finished:true};
  }
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(ans)}}]}));
 });
 const sp=await listen(site),gp=await listen(gateway);
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'explore-session-'));
 const saved={MODEL_BASE_URL:process.env.MODEL_BASE_URL,MODEL_NAME:process.env.MODEL_NAME,REGRESSION_LOGIN_PASSWORD:process.env.REGRESSION_LOGIN_PASSWORD};
 Object.assign(process.env,{MODEL_BASE_URL:'http://127.0.0.1:'+gp,MODEL_NAME:'fixture',REGRESSION_LOGIN_PASSWORD:'secret'});
 try{
  const r=await explore(configSchema.parse({baseURL:'http://127.0.0.1:'+sp+'/',casesFile:'x',stepTimeoutMs:3000,login:{enabled:true,username:'alice',captchaMode:'none'}}),{maxPages:5,maxScenariosPerPage:2,maxSteps:4,tokenBudget:100000,writes:false,cleanup:false,aiQuota:0,parallel:1,review:false},{pages:[],scenarios:[]},dir,(e,d)=>logs.push({e,d}),async()=>{});
  assert.ok(logs.some(l=>l.e==='session-relogin'),JSON.stringify(logs));
  assert.ok(!r.pages.some(p=>/\/login/.test(p.url)),'login page is never queued as a page to test');
  assert.equal(r.pages[0].scenarios[0].status,'blocked');
 }finally{
  for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
  site.close();gateway.close();await fs.rm(dir,{recursive:true,force:true});
 }
});

test('execModelEnv selects EXPLORE_EXEC_MODEL_* overrides when configured',()=>{
 const base={MODEL_BASE_URL:'https://main/v1',MODEL_NAME:'gpt-5',MODEL_API_KEY:'k1'} as NodeJS.ProcessEnv;
 assert.equal(execModelEnv(base).MODEL_NAME,'gpt-5');
 const tiered=execModelEnv({...base,EXPLORE_EXEC_MODEL_NAME:'gpt-4.1-mini',EXPLORE_EXEC_MODEL_BASE_URL:'https://fast/v1'});
 assert.equal(tiered.MODEL_NAME,'gpt-4.1-mini');
 assert.equal(tiered.MODEL_BASE_URL,'https://fast/v1');
 assert.equal(tiered.MODEL_API_KEY,'k1');
});
