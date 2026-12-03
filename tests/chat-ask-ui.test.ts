import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import {chromium,expect} from '@playwright/test';

test('in-chat ask: pending, secrets, submit, errors, conflict, skip and responsive layout',{timeout:45000},async()=>{
 const server=http.createServer(async(req,res)=>{
  const name=req.url==='/'?'index.html':req.url!.slice(1);
  if(!['index.html','theme.js','app.js','chat.js','style.css','workbench.js','explore.js','report.js','run-live.js','favicon.svg'].includes(name)){res.writeHead(404).end();return;}
  res.setHeader('Content-Type',name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':'text/html');res.end(await fs.readFile(path.resolve('web',name)));
 });
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const browser=await chromium.launch({channel:'chromium'});
 try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors:string[]=[];
  page.on('pageerror',e=>errors.push(e.message));
  const at=new Date().toISOString();
  const fields=[{key:'url',label:'测试地址',type:'url'},{key:'loginUrl',label:'登录页地址',type:'url'},{key:'username',label:'账号',type:'text'},{key:'password',label:'密码',type:'password'},{key:'code',label:'验证码',type:'code'},{key:'team',label:'团队名称',type:'text'}];
  const ask:any={kind:'ask',at,id:'ask-1',question:'需要登录才能继续检查任务管理。请提供测试地址和登录信息。',fields,status:'pending'};
  const session:any={id:'s1',projectId:'_free',title:'检查任务管理的新增流程',status:'waiting',mode:'chat',skills:[],steps:1,tokens:120,files:[],candidates:[],entries:[{kind:'user',at,text:'帮我测试任务管理的新增流程。'},ask]};
  const posts:any[]=[];let status=200,reads=0,release:(()=>void)|undefined,hold=false;
  await page.route('**/api/**',async route=>{
   const p=new URL(route.request().url()).pathname;let data:any={};
   if(p==='/api/state')data={projects:[],jobs:[],model:{planner:true,vision:true}};
   else if(p==='/api/projects')data={projects:[]};
   else if(p==='/api/chat')data={sessions:[{...session,updatedAt:at,candidates:0}]};
   else if(p.endsWith('/skills'))data={skills:[]};
   else if(p.endsWith('/tools'))data={groups:{chat:[],pw:[]}};
   else if(p.endsWith('/scripts'))data={plans:[],scripts:[]};
   else if(p.endsWith('/ask')){
    const body=route.request().postDataJSON();posts.push(body);
    if(hold)await new Promise<void>(r=>{release=r;});
    if(status===400){await route.fulfill({status,json:{error:'缺少账号',field:'username'}});return;}
    ask.status=body.cancel?'cancelled':'answered';ask.answer={url:'https://example.test',username:'zhangsan',password:'已提供',code:'已提供'};session.status='idle';
    if(status===409){await route.fulfill({status,json:{error:'already answered'}});return;}
    data=session;
   }else if(p==='/api/chat/s1'){reads++;data=session;}
   else if(p.endsWith('/messages'))assert.fail('waiting ask must block sending new messages');
   await route.fulfill({json:data});
  });
  const url=`http://127.0.0.1:${(server.address() as any).port}/#/chat`;
  await page.goto(url);
  const card=page.locator('.ch-ask-card');
  await expect(card).toBeVisible({timeout:15000});await expect(page.locator('#ch-top')).toContainText('等你补充');
  await expect(card.locator('[name=url]')).toBeFocused();await expect(card.locator('[name=url]')).toHaveAttribute('type','url');
  for(const key of ['password','code'])await expect(card.locator(`[name=${key}]`)).toHaveAttribute('type','password');
  await expect(page.getByRole('button',{name:'补充信息',exact:true})).toHaveCount(0);
  await expect(page.locator('#ch-input')).toBeEnabled();await page.locator('#ch-input').fill('继续检查');await page.locator('#ch-send').click();await expect(page.locator('#toast')).toContainText('请先回答上面的问题');
  await fs.mkdir('/tmp/rl-ask-shots',{recursive:true});await page.screenshot({path:'/tmp/rl-ask-shots/ask-pending.png',fullPage:true});
  const values={url:'https://example.test',loginUrl:'https://example.test/login',username:'zhangsan',password:'fixture-secret',code:'4729',team:'测试团队'};
  const fill=async()=>{for(const [key,value] of Object.entries(values))await card.locator(`[name=${key}]`).fill(value);};
  await fill();await page.waitForTimeout(1700);await expect(card.locator('[name=password]')).toHaveValue('fixture-secret');
  hold=true;await card.locator('[name=team]').press('Enter');await expect(card.locator('[type=submit]')).toBeDisabled();
  await expect(card.locator('[name=password]')).toHaveValue('');await expect(card.locator('[name=code]')).toHaveValue('');
  await card.evaluate((f:HTMLFormElement)=>f.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
  assert.equal(posts.length,1);assert.deepEqual(posts[0],{id:'ask-1',values});release!();hold=false;
  await expect(page.locator('.ch-ask-summary')).toContainText('账号 zhangsan、密码 已提供、验证码 已提供');await expect(card).toHaveCount(0);
  await page.screenshot({path:'/tmp/rl-ask-shots/ask-answered.png',fullPage:true});
  const stored=await page.evaluate(()=>JSON.stringify({local:{...localStorage},session:{...sessionStorage}}));assert.ok(!stored.includes('fixture-secret'));assert.ok(!stored.includes('4729'));assert.ok(!page.url().includes('4729'));
  ask.status='pending';session.status='waiting';status=400;await page.reload();await expect(card).toBeVisible({timeout:15000});
  await fill();await card.locator('[type=submit]').click();await expect(card.locator('[name=username]')).toHaveAttribute('aria-invalid','true');await expect(card).toContainText('缺少账号');await expect(card.locator('[type=submit]')).toBeEnabled();
  status=409;const before=reads;await fill();await card.locator('[type=submit]').click();await expect(page.locator('#toast')).toContainText('这个问题已经回答过了');await expect(card).toHaveCount(0);assert.ok(reads>before);
  ask.status='pending';session.status='waiting';status=200;await page.reload();await expect(card).toBeVisible({timeout:15000});await card.getByRole('button',{name:'跳过'}).click();await expect(page.locator('.ch-ask-summary')).toHaveText('已跳过');assert.deepEqual(posts.at(-1),{id:'ask-1',cancel:true});
  ask.status='pending';session.status='waiting';await page.setViewportSize({width:390,height:844});await page.reload();await expect(card).toBeVisible({timeout:15000});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await expect(card.locator('[type=submit]')).toBeInViewport();
  await page.locator('#nav-toggle').click();await page.locator('#ch-new').click();await expect(page.getByRole('button',{name:'补充信息',exact:true})).toHaveCount(0);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();await new Promise<void>(r=>server.close(()=>r()));}
});
