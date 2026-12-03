import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {chromium,expect} from '@playwright/test';
import {createPlatform} from '../src/platform.js';
import {reply} from './fixtures/openai-reply.js';

// A site with a login form (captcha "4729" in a PNG), a home page with a delete button and a file upload.
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const loginPage=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>登录</title><body><h1>登录</h1>
<form id="f"><label>账号 <input name="username" placeholder="请输入账号"></label><label>密码 <input type="password" name="password"></label>
<label>验证码 <input name="captcha" placeholder="请输入验证码"></label><img alt="验证码" src="data:image/png;base64,${png}" width="80" height="30"><button type="submit">登录</button><p id="err" role="alert"></p></form>
<script>document.getElementById('f').onsubmit=async e=>{e.preventDefault();const d=Object.fromEntries(new FormData(e.target));const r=await fetch('/api/login',{method:'POST',body:JSON.stringify(d)});
if(r.ok)location.href='/home';else document.getElementById('err').textContent='验证码错误';};</script></body></html>`;
const home=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>首页</title><body><h1>首页</h1><ul><li>示例数据 <button>删除</button></li></ul>
<label>附件 <input type="file" id="up"></label><p id="got" role="status"></p>
<script>document.getElementById('up').onchange=e=>{document.getElementById('got').textContent='已选择 '+[...e.target.files].map(f=>f.name+' '+f.size).join(',');};
document.querySelector('li button').onclick=()=>{document.querySelector('li').remove();};</script></body></html>`;

type Call={name:string;args:(snap:string,last:any)=>any}|{text:string};
const ref=(snap:string,role:string,name:string)=>new RegExp('- '+role+' "'+name+'"[^\\n]*\\[ref=(\\w+)\\]').exec(snap)?.[1]||'missing';
const scripts:Record<string,Call[]>={
 '登录测试':[{name:'open',args:()=>({url:'/login'})},{name:'login',args:()=>({})},{name:'snapshot',args:()=>({})},{text:'已登录，看到首页。'}],
 '上传测试':[{name:'read_file',args:()=>({name:'需求.md'})},{name:'snapshot',args:()=>({})},{name:'upload_file',args:s=>({ref:ref(s,'button','附件'),element:'附件',names:['需求.md']})},{name:'snapshot',args:()=>({})},{name:'click',args:s=>({ref:ref(s,'button','删除'),element:'删除'})},{text:'上传和删除都完成了。'}],
 '重新进入':[{name:'snapshot',args:()=>({})},{text:'已登录，看到首页。'}],
 '保持':[{text:'好的。'}],
};
test('AI 助手 without a project: API-preset login with captcha, uploads, auto approval, model choice, tools always on, save as project',{timeout:120000},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'chat-free-'));const saved=process.env.PLATFORM_TOKEN;delete process.env.PLATFORM_TOKEN;
 const evidence=path.resolve('work/chat-verification');await fs.mkdir(evidence,{recursive:true});
 let logins=0;const site=http.createServer(async(req,res)=>{
  if(req.url==='/api/login'){let b='';for await(const c of req)b+=c;const d=JSON.parse(b);logins++;const ok=d.username==='tester'&&d.password==='pw-secret-9'&&d.captcha==='4729';res.statusCode=ok?200:400;res.end(ok?'{}':'{"message":"验证码错误"}');return;}
  res.setHeader('Content-Type','text/html; charset=utf-8');res.end(req.url==='/home'?home:loginPage);});
 const requests:any[]=[];let visionCalls=0,visionAnswer='4729';
 const gateway=http.createServer(async(req,res)=>{
  if(req.url!.endsWith('/models')){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({data:[{id:'fixture'},{id:'fixture-pro'}]}));return;}
  let body='';for await(const c of req)body+=c;const b=JSON.parse(body);
  // The vision model reads the captcha (plain JSON reply).
  if(b.model==='vision-fixture'){visionCalls++;res.setHeader('Content-Type','application/json');res.end(JSON.stringify({id:'v',choices:[{index:0,message:{role:'assistant',content:visionAnswer==='refuse'?"I can't help solve CAPTCHAs.":JSON.stringify({text:visionAnswer,arithmetic:false})},finish_reason:'stop'}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}}));return;}
  requests.push(b);
  const users=b.messages.filter((m:any)=>m.role==='user');const last=String(users.at(-1).content);const key=Object.keys(scripts).find(k=>last.includes(k))||'保持';
  const after=b.messages.slice(b.messages.lastIndexOf(users.at(-1))+1);const tools=after.filter((m:any)=>m.role==='tool');
  const parse=(t:string)=>{try{return JSON.parse(t);}catch{return {};}};const snap=[...tools].reverse().map((m:any)=>parse(String(m.content))).find((v:any)=>typeof v.snapshot==='string')?.snapshot||'';
  const step=scripts[key][after.filter((m:any)=>m.role==='assistant').length]||{text:'完成'};const usage={prompt_tokens:10,completion_tokens:2,total_tokens:12};
  if('text' in step){await reply(res,b,{role:'assistant',content:step.text},'stop',usage);return;}
  await reply(res,b,{role:'assistant',content:null,tool_calls:[{id:'c'+requests.length,type:'function',function:{name:step.name,arguments:JSON.stringify(step.args(snap,null))}}]},'tool_calls',usage);
 });
 for(const s of [site,gateway])await new Promise<void>(r=>s.listen(0,'127.0.0.1',r));
 const siteURL='http://127.0.0.1:'+(site.address() as any).port;const gw='http://127.0.0.1:'+(gateway.address() as any).port+'/v1';
 let app=await createPlatform({dataDir:dir,port:0});const browser=await chromium.launch({headless:true,channel:'chromium'});
 const call=async(route:string,body?:any,method=body===undefined?'GET':'POST')=>{const r=await fetch(app.url+route,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,body:await r.json() as any};};
 try{
  assert.equal((await call('/api/model-settings',{planner:{baseURL:gw,model:'fixture',apiKey:'free-secret-key-1'},vision:{baseURL:gw,model:'vision-fixture',family:'qwen2.5-vl',apiKey:'free-secret-key-1'}},'PUT')).status,200);
  const ui=await browser.newPage({viewport:{width:1440,height:1000}});const errors:string[]=[];ui.on('pageerror',e=>errors.push(e.message));
  // The sidebar entry opens the page without a project; no project is picked by default.
  await ui.goto(app.url+'/');await ui.locator('#platform-nav a[href="#/chat"]').click();await expect(ui).toHaveURL(/#\/chat$/);await expect(ui.locator('#heading')).toHaveText('AI 助手');
  await expect(ui.locator('#ch-pick')).toHaveValue('');await expect(ui.locator('.ch-welcome')).toContainText('不绑定项目');await expect(ui.locator('#tabs')).toBeHidden();

  // The manual entry was removed. Keep legacy backend login coverage via its retained API;
  // the new ask-card UI is covered with mocks in chat-ask-ui.test.ts.
  await expect(ui.locator('[data-target]')).toHaveCount(0);
  const preset=(await call('/api/chat',{skills:[],mode:'chat'})).body;
  await call('/api/chat/'+preset.id+'/target',{url:siteURL+'/home',login:{url:siteURL+'/login',username:'tester',password:'pw-secret-9',captcha:'auto'}},'PUT');
  await ui.reload();
  // Open the preset session explicitly; after a reload the page may still show the welcome header under load.
  await ui.locator('[data-open="'+preset.id+'"]').click({timeout:15000});
  await expect(ui.locator('.ch-turl')).toHaveText(new URL(siteURL).host,{timeout:15000});await expect(ui.locator('.ch-tlog')).toContainText('tester');
  let sid=(await call('/api/chat')).body.sessions[0].id;let s=(await call('/api/chat/'+sid)).body;
  assert.equal(s.projectId,'_free');assert.equal(s.target.login.username,'tester');assert.ok(!JSON.stringify(s).includes('pw-secret-9'),'password not in the session view');

  // Login: the browser logs in with 补充信息 when it starts (vision model reads the captcha); the login tool logs in again on request.
  await ui.locator('#ch-input').fill('登录测试');await ui.locator('#ch-input').press('Enter');
  await expect(ui.locator('.ch-say').last()).toContainText('已登录',{timeout:30000});
  s=(await call('/api/chat/'+sid)).body;assert.equal(s.entries.find((e:any)=>e.name==='login').status,'ok');assert.equal(visionCalls,2);assert.equal(logins,2);
  const tools0=requests.at(-1).tools.map((t:any)=>t.function.name);assert.ok(tools0.includes('login'));
  assert.ok(!JSON.stringify(requests).includes('pw-secret-9'),'password never sent to the model');assert.match(String(requests[0].messages[0].content),/登录账号 tester/);
  for(const f of await fs.readdir(path.join(dir,'chat','_free',sid)))if(f.endsWith('.json')&&f!=='login.json')assert.ok(!(await fs.readFile(path.join(dir,'chat','_free',sid,f),'utf8')).includes('pw-secret-9'),f);

  // A refusal from the vision model: the captcha picture is shown, the user types the code.
  // A changed address restarts the browser, which logs in again.
  visionAnswer='refuse';await call('/api/chat/'+sid+'/target',{url:siteURL+'/home?again=1',login:{url:siteURL+'/login',username:'tester',captcha:'auto'}},'PUT');
  await ui.locator('#ch-input').fill('重新进入');await ui.locator('#ch-send').click();
  const cap=ui.locator('.ch-captcha.pending');await expect(cap).toBeVisible({timeout:30000});await expect(cap.locator('img')).toHaveJSProperty('complete',true);await expect(cap).toContainText('模型没有读出验证码');
  await expect(ui.locator('#ch-input')).toHaveAttribute('placeholder',/输入验证码/);await cap.screenshot({path:path.join(evidence,'chat-free-captcha.png')});
  await cap.locator('.ch-cin').fill('4729');await cap.locator('.ch-cin').press('Enter');
  await expect(ui.locator('.ch-say').last()).toContainText('已登录',{timeout:30000});await expect(ui.locator('.ch-captcha.done')).toHaveCount(1);

  // Uploads: drop a file, the model reads it, puts it into the page's file input (approval card), then deletes with 自动批准.
  await expect(ui.locator('#ch-attach')).toBeEnabled({timeout:10000});
  await ui.locator('#ch-file-input').setInputFiles({name:'需求.md',mimeType:'text/markdown',buffer:Buffer.from('# 需求\n名称必填，最长 20 字。\n')});
  await expect(ui.locator('.ch-att')).toContainText('需求.md');
  await ui.locator('#ch-input').fill('上传测试');await ui.locator('#ch-send').click();
  const up=ui.locator('.ch-approve.pending');await expect(up).toContainText('会把文件传到被测系统',{timeout:30000});
  // Switching to 自动批准 approves the waiting card and the delete runs without asking.
  await ui.locator('#ch-appr-btn').click();await expect(ui.locator('#ch-appr-pop')).toBeVisible();await ui.locator('#ch-appr-pop').screenshot({path:path.join(evidence,'chat-free-approval-menu.png')});
  await ui.locator('[data-appr=auto]').click();await expect(ui.locator('#ch-appr-btn')).toHaveText(/自动批准/);
  await expect(ui.locator('.ch-say').last()).toContainText('上传和删除都完成了',{timeout:30000});
  s=(await call('/api/chat/'+sid)).body;assert.equal(s.approval,'auto');
  const rf=s.entries.find((e:any)=>e.name==='read_file');assert.equal(rf.status,'ok');
  const readResult=requests.flatMap(r=>r.messages.filter((m:any)=>m.role==='tool').map((m:any)=>String(m.content))).find((t:string)=>t.includes('名称必填'));assert.ok(readResult,'file text reached the model');
  assert.equal(s.entries.find((e:any)=>e.name==='upload_file').status,'ok');assert.equal(s.entries.find((e:any)=>e.name==='click').status,'ok');
  assert.ok(s.entries.some((e:any)=>e.kind==='note'&&/已自动批准：点击「删除」/.test(e.text)),'auto approval is noted');
  assert.equal(s.entries.filter((e:any)=>e.kind==='approval').length,1,'only the upload asked before switching');
  assert.ok(s.entries.some((e:any)=>e.kind==='tool'&&e.name==='upload_file'&&e.shot),'upload step has a screenshot');

  // Model: a model from the gateway list reaches the next request; every tool group stays on.
  await ui.locator('#ch-model-btn').click();await expect(ui.locator('#ch-model-pop [data-model="fixture-pro"]')).toBeVisible();await ui.locator('#ch-model-pop').screenshot({path:path.join(evidence,'chat-free-model-menu.png')});
  await ui.locator('#ch-model-pop [data-model="fixture-pro"]').click();await expect(ui.locator('#ch-model-btn')).toContainText('fixture-pro');
  // Tools are built in and always on: no tools picker in the composer.
  await expect(ui.locator('#ch-tools-btn')).toHaveCount(0);
  await ui.keyboard.press('Escape');
  await ui.locator('#ch-input').fill('保持');await ui.locator('#ch-send').click();await expect(ui.locator('.ch-say').last()).toContainText('好的',{timeout:20000});
  const lastReq=requests.at(-1);assert.equal(lastReq.model,'fixture-pro');const names=lastReq.tools.map((t:any)=>t.function.name);
  assert.ok(names.includes('network_requests')&&names.includes('network_request'),'tools are always on');assert.ok(names.includes('snapshot')&&names.includes('read_file'));
  s=(await call('/api/chat/'+sid)).body;assert.equal(s.model,'fixture-pro');assert.deepEqual(s.off||[],[]);
  await ui.screenshot({path:path.join(evidence,'chat-free-1440.png')});

  // 保存为项目: address and login carried over (password stays on the server), the conversation links to it.
  await expect(ui.locator('[data-save-project]')).toBeEnabled({timeout:10000});
  await ui.locator('[data-save-project]').click();await ui.getByRole('textbox',{name:'项目名称',exact:true}).fill('对话里的系统');await ui.getByRole('button',{name:'新建并保存',exact:true}).click();await expect(ui.locator('[data-open-project]')).toBeVisible();
  const proj=(await call('/api/state')).body.projects.find((p:any)=>p.name==='对话里的系统');assert.equal(proj.baseURL,siteURL+'/');assert.ok(!proj.login?.username,'登录信息不复制到新项目');
  assert.ok(!JSON.stringify(proj).includes('pw-secret-9'));await expect(ui.locator('#projects')).toContainText('对话里的系统');

  // The free list shows conversations of every project with a tag, and a project's own page still works.
  const p2=(await call('/api/projects',{name:'另一个项目',baseURL:siteURL+'/'})).body;
  const viaProject=(await call('/api/projects/'+p2.id+'/chat',{skills:[],mode:'chat'})).body;
  const all=(await call('/api/chat')).body.sessions;assert.ok(all.some((x:any)=>x.id===viaProject.id&&x.projectId===p2.id));assert.ok(all.some((x:any)=>x.id===sid&&x.projectId==='_free'));
  assert.equal((await call('/api/projects/'+p2.id+'/chat/'+sid)).status,404,'a project route never reaches a free conversation');
  // Picking a project on the free page creates the conversation under that project.
  await ui.locator('#ch-new').click();await ui.locator('#ch-pick').selectOption(p2.id);await expect(ui.locator('.ch-welcome')).toContainText('另一个项目');
  await ui.locator('#ch-input').fill('保持');await ui.locator('#ch-send').click();await expect(ui.locator('.ch-say').last()).toContainText('好的',{timeout:20000});
  const picked=(await call('/api/chat')).body.sessions[0];assert.equal(picked.projectId,p2.id);await expect(ui.locator('[data-project="'+p2.id+'"]')).toContainText('另一个项目');
  await expect(ui.locator('#folder-'+p2.id+' .ch-sess li')).toHaveCount(2);await expect(ui.locator('#folder-'+p2.id+' li.on')).toBeVisible();

  // Uploads are limited to the conversation: no path tricks, no other names.
  assert.equal((await fetch(app.url+'/api/chat/'+sid+'/files/..%2Flogin.json')).status,404);
  assert.equal((await fetch(app.url+'/api/chat/'+sid+'/files',{method:'POST',headers:{'X-Filename':encodeURIComponent('../../evil.md')},body:'x'})).status,200);
  assert.ok((await call('/api/chat/'+sid)).body.files.some((f:any)=>f.name==='evil.md'));await fs.access(path.join(dir,'chat','_free',sid,'files','evil.md'));

  await ui.setViewportSize({width:390,height:900});await ui.waitForTimeout(200);
  assert.ok(await ui.evaluate('document.documentElement.scrollWidth<=window.innerWidth+1'),'no horizontal overflow at 390px');
  await ui.locator('.ch-compose').screenshot({path:path.join(evidence,'chat-free-compose-390.png')});
  assert.deepEqual(errors,[]);

  // Restart: the free conversation is readable, its settings kept.
  await app.close();app=await createPlatform({dataDir:dir,port:0});
  const after=(await call('/api/chat/'+sid)).body;assert.equal(after.approval,'auto');assert.equal(after.model,'fixture-pro');assert.equal(after.target.login.username,'tester');
 }finally{await browser.close();await Promise.race([app.close(),new Promise(r=>setTimeout(r,8000))]);site.close();gateway.closeAllConnections();gateway.close();if(saved===undefined)delete process.env.PLATFORM_TOKEN;else process.env.PLATFORM_TOKEN=saved;}
});
