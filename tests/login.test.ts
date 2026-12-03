import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {chromium,expect} from '@playwright/test';
import {createPlatform} from '../src/platform.js';
import ExcelJS from 'exceljs';

test('project login UI saves private credentials and workers use fixed or model captcha before testing',{timeout:120000},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'project-login-'));const old=process.env.PLATFORM_TOKEN;delete process.env.PLATFORM_TOKEN;
 const password='test-private-password-93';const code='AB12';let logins=0,images=0,plans=0;const png=await fs.readFile('web/model-probe.png');
 const html='<meta charset="utf-8"><form method="post" action="/session"><input name="username" placeholder="账号"><input name="password" type="password"><input name="captcha" placeholder="验证码"><img alt="验证码" src="/captcha.png"><button type="submit">登录</button></form>';
 const target=http.createServer(async(req,res)=>{
  if(req.url==='/captcha.png'){res.setHeader('Content-Type','image/png');res.end(png);return;}
  if(req.url==='/session'){let body='';for await(const b of req)body+=b;const v=new URLSearchParams(body);assert.equal(v.get('username'),'tester');assert.equal(v.get('password'),password);assert.equal(v.get('captcha'),code);logins++;res.writeHead(302,{'Set-Cookie':'session=valid; Path=/','Location':'/home'});res.end();return;}
  res.setHeader('Content-Type','text/html; charset=utf-8');res.end(req.url==='/home'&&req.headers.cookie?.includes('session=valid')?'<h1>工作台</h1>':html);
 });
 const gateway=http.createServer(async(req,res)=>{let body='';for await(const b of req)body+=b;assert.ok(!body.includes(password));const input=JSON.parse(body).messages[1].content;let answer:any;
  if(Array.isArray(input)){images++;assert.ok(input[1].image_url.url.startsWith('data:image/png;base64,'));answer={text:code};}
  else{plans++;const payload=JSON.parse(input.slice(input.indexOf('\n')+1));assert.equal(payload.login.completed,true);assert.ok(payload.observation.text.includes('工作台'));answer={caseId:payload.test.id,steps:[{id:'s1',action:'assertText',description:'检查工作台',target:{by:'css',value:'body'},value:'工作台',expectationId:'E1'}]};}
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(answer)}}]}));
 });
 for(const server of [target,gateway])await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const baseURL='http://127.0.0.1:'+(target.address() as any).port,modelURL='http://127.0.0.1:'+(gateway.address() as any).port+'/v1';
 let app=await createPlatform({dataDir:dir,port:0});const browser=await chromium.launch({headless:true,channel:'chromium'});
 const json=async(route:string,body:any,method='POST')=>fetch(app.url+route,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 // This test covers the step runner: its project is switched to it (settings PUT with every saved field).
 const useSteps=async(id:string)=>{const p=(await (await fetch(app.url+'/api/state')).json() as any).projects.find((x:any)=>x.id===id);const {hasPassword:_a,hasFixedCode:_b,...login}=p.login||{};
  const r=await json('/api/projects/'+id,{name:p.name,baseURL:p.baseURL,mode:p.mode,login:p.login?login:undefined,scriptEngine:'steps',executor:'steps'},'PUT');assert.equal(r.status,200,await r.text());};
 const state=async()=>await (await fetch(app.url+'/api/state')).json() as any;
 try{
  assert.equal((await json('/api/model-settings',{planner:{baseURL:modelURL,model:'planner'},vision:{baseURL:modelURL,model:'vision',family:'gpt-5'}},'PUT')).status,200);
  const page=await browser.newPage({viewport:{width:1280,height:1000}});const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));await page.goto(app.url+'/#/new');
  await page.locator('[name=name]').fill('自动登录验证');await page.locator('[name=baseURL]').fill(baseURL);
  const openSettings=()=>page.getByRole('button',{name:'项目设置',exact:true}).click();
  const saveSettings=async()=>{
   await page.getByRole('button',{name:'保存项目',exact:true}).click();
   await expect(page.locator('#project-dialog')).toBeHidden();
  };
  await page.locator('[name=loginEnabled]').check();await expect(page.locator('#login-fields')).toBeVisible();await expect(page.locator('#captcha-model-note')).toBeHidden();
  await page.locator('[name=loginUsername]').fill('tester');await page.locator('[name=loginPassword]').fill(password);await page.locator('[name=loginFixedCode]').fill(code);await saveSettings();await openSettings();await expect(page.locator('[name=loginPassword]')).toHaveValue('');await expect(page.locator('[name=loginFixedCode]')).toHaveValue('');
  let s=await state();const id=s.projects[0].id;await useSteps(id);assert.equal(s.projects[0].login.hasPassword,true);assert.equal(s.projects[0].login.hasFixedCode,true);assert.ok(!JSON.stringify(s).includes(password));assert.ok(!JSON.stringify(s).includes(code));assert.equal((await fs.stat(path.join(dir,'login-secrets.json'))).mode&0o777,0o600);assert.ok(!(await fs.readFile(path.join(dir,'state.json'),'utf8')).includes(password));
  const workbook=new ExcelJS.Workbook();workbook.addWorksheet('回归').addRows([['编号','模块','标题','步骤','预期'],['C1','回归','检查工作台','查看首页','工作台']]);
  assert.equal((await fetch(app.url+'/api/projects/'+id+'/cases',{method:'POST',body:Buffer.from(await workbook.xlsx.writeBuffer())})).status,200);
  const run=async()=>{const r=await json('/api/projects/'+id+'/run',{});assert.equal(r.status,202);const job=await r.json() as any;await expect.poll(async()=>(await state()).jobs.find((j:any)=>j.id===job.id).status,{timeout:25000}).not.toMatch(/queued|running/);return await (await fetch(app.url+'/api/jobs/'+job.id+'/detail')).json() as any;};
  let detail=await run();assert.equal(detail.job.status,'passed');assert.equal(logins,1);assert.equal(images,0);assert.equal(detail.report.results[0].attempts[0].loginScreenshots.length,2);assert.ok(!JSON.stringify(detail).includes(password));
  await page.locator('label:has(> input[name=captchaMode][value=model])').click();await expect(page.locator('#fixed-code-field')).toBeHidden();await expect(page.locator('#captcha-model-note')).toBeVisible();await saveSettings();await openSettings();
  detail=await run();assert.equal(detail.job.status,'passed');assert.equal(logins,2);assert.equal(images,1);assert.ok(detail.report.results[0].attempts[0].loginScreenshots.some((s:string)=>s.includes('captcha-original')));assert.equal(plans,1); // Verified plan cache can be reused after authenticated login.
  // A bad locator is a login prerequisite failure and stops before test actions.
  s=await state();const project=s.projects[0];const {hasPassword,hasFixedCode,...login}=project.login;
  const settings={name:project.name,baseURL:project.baseURL,scriptEngine:'steps',executor:'steps',login:{...login,passwordSelector:'#missing-password'}};
  assert.equal((await json('/api/projects/'+id,settings,'PUT')).status,200);detail=await run();assert.equal(detail.job.status,'failed');assert.match(detail.job.error,/自动登录失败/);assert.equal(detail.report.results[0].attempts[0].steps.length,0);assert.ok(detail.report.results[0].attempts[0].loginScreenshots.some((s:string)=>s.includes('failed')));
  await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);assert.deepEqual(errors,[]);
  await page.close();await app.close();app=await createPlatform({dataDir:dir,port:0});s=await state();assert.equal(s.projects[0].login.hasPassword,true);assert.ok(!JSON.stringify(s).includes(password));
 }finally{await browser.close();await app.close();for(const server of [target,gateway]){server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}await fs.rm(dir,{recursive:true,force:true});if(old===undefined)delete process.env.PLATFORM_TOKEN;else process.env.PLATFORM_TOKEN=old;}
});
