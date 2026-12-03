import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {chromium,expect} from '@playwright/test';
import {createPlatform} from '../src/platform.js';
import {discoverSkills} from '../src/chat-agent.js';
import {reply} from './fixtures/openai-reply.js';

// A small task page: add a task (name required), delete a row, and a logout button the agent must never press.
const page=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>任务管理</title><body><h1>任务管理</h1>
<label>任务名称 <input id="name"></label><button id="add">新增</button><button id="out">退出登录</button><p id="msg" role="status"></p>
<ul id="list"><li>示例任务 <button>删除</button></li></ul><a href="https://example.invalid/">外部帮助</a>
<script>document.getElementById('add').onclick=()=>{const v=document.getElementById('name').value.trim();const m=document.getElementById('msg');
if(!v){m.textContent='请输入任务名称';return;}const li=document.createElement('li');li.textContent=v;document.getElementById('list').append(li);m.textContent='新增成功';fetch('/api/tasks?token=url-secret-1',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer hdr-secret-2'},body:JSON.stringify({name:v,password:'body-secret-3'})});};
document.getElementById('out').onclick=()=>{document.body.textContent='已退出';};</script></body></html>`;

// Scripted OpenAI-compatible gateway. Each user message picks a script; each step answers with the next tool call.
type Call={name:string;args:(snap:string,last:any)=>any}|{text:string}|{hang:true};
const ref=(snap:string,role:string,name:string)=>new RegExp('- '+role+' "'+name+'"[^\\n]*\\[ref=(e\\d+)\\]').exec(snap)?.[1]||'missing';
const scripts:Record<string,Call[]>={
 '测试新增':[
  {name:'snapshot',args:()=>({})},
  {name:'fill',args:s=>({ref:ref(s,'textbox','任务名称'),element:'任务名称',text:'RL-任务'})},
  {name:'click',args:s=>({ref:ref(s,'button','新增'),element:'新增'})},
  {name:'network_requests',args:()=>({contains:'/api/'})},
  {name:'network_request',args:(_,last)=>({id:last.requests.at(-1).id})},
  {name:'snapshot',args:()=>({})},
  {name:'screenshot',args:s=>({caption:'新增成功提示',highlight:[ref(s,'button','新增')]})},
  {name:'record_case',args:()=>({title:'新增任务成功',module:'任务',steps:['填写任务名称','点击「新增」'],expected:['提示「新增成功」','列表出现该任务'],verified:true,evidence:'页面显示新增成功，列表出现 RL-任务'})},
  {text:'测试完成：新增任务成功，已记录 1 条用例。\n\n## 3. 页面加载期间的请求（9 条）\n\n| # | 方法 | 地址 | 状态 | 耗时 |\n|---|---|---|---|---|\n| 27 | GET | `/copilot-web-app/ocr` | 200 | 9ms |\n| 34 | GET | `/gateway/license/expire-reminder` | 404 | 256ms |\n\n## 4. 结论\n\n- **新增**：提示「新增成功」\n- 发现 1 个问题：\n  - 接口返回 404\n\n> 未测：删除\n\n<script>window.__x=1</script>[外链](javascript:alert(1))'}],
 '删除示例':[
  {name:'snapshot',args:()=>({})},
  {name:'click',args:s=>({ref:ref(s,'button','删除'),element:'删除'})},
  {name:'click',args:s=>({ref:ref(s,'button','退出登录'),element:'退出登录'})},
  {name:'open',args:()=>({url:'https://example.invalid/'})},
  {text:'删除被拒绝，退出登录被安全规则禁止。'}],
 '一直等':[{name:'snapshot',args:()=>({})},{hang:true}],
};
test('AI 助手: tool loop, approval, refusal, forbidden buttons, stop and candidate cases',{timeout:90000},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'chat-agent-'));const saved=process.env.PLATFORM_TOKEN;delete process.env.PLATFORM_TOKEN;
 const evidence=path.resolve('work/chat-verification');await fs.mkdir(evidence,{recursive:true});
 const site=http.createServer(async(req,res)=>{if(req.url!.startsWith('/api/tasks')){for await(const _ of req);res.setHeader('Content-Type','application/json');res.end(JSON.stringify({ok:true,id:7,accessToken:'resp-secret-4'}));return;}res.setHeader('Content-Type','text/html; charset=utf-8');res.end(page);});
 const requests:any[]=[];let hung=0,aborted=0;
 const gateway=http.createServer(async(req,res)=>{let body='';for await(const c of req)body+=c;const b=JSON.parse(body);requests.push(b);
  const users=b.messages.filter((m:any)=>m.role==='user');const last=String(users.at(-1).content);const key=Object.keys(scripts).find(k=>last.includes(k))!;
  const after=b.messages.slice(b.messages.lastIndexOf(users.at(-1))+1);const tools=after.filter((m:any)=>m.role==='tool');
  const parse=(t:string)=>{try{return JSON.parse(t);}catch{return {};}};const snap=[...tools].reverse().map((m:any)=>parse(String(m.content))).find((v:any)=>typeof v.snapshot==='string')?.snapshot||'';const lastTool=tools.length?parse(String(tools.at(-1).content)):{};const step=scripts[key][after.filter((m:any)=>m.role==='assistant').length];
  const usage={prompt_tokens:100,completion_tokens:20,total_tokens:120};
  if('hang' in step){hung++;res.on('close',()=>{if(!res.writableEnded)aborted++;});return;}
  if('text' in step){await reply(res,b,{role:'assistant',content:step.text},'stop',usage);return;}
  // The first step of 测试新增 streams its reasoning slowly (about 2.4 s), so the page can show it while it arrives.
  const first=key==='测试新增'&&after.length===0;
  await reply(res,b,{role:'assistant',content:null,...(key==='测试新增'&&after.length===0?{reasoning_content:'先看页面结构。\n**任务名称**输入框和「新增」按钮应该都在首页。\n然后填写名称再点新增。'}:{}),tool_calls:[{id:'c'+requests.length,type:'function',function:{name:step.name,arguments:JSON.stringify(step.args(snap,lastTool))}}]},'tool_calls',usage,first?{reasoningPieces:8,reasoningDelayMs:300}:{});
 });
 for(const s of [site,gateway])await new Promise<void>(r=>s.listen(0,'127.0.0.1',r));
 const siteURL='http://127.0.0.1:'+(site.address() as any).port+'/';
 // A text skill plus a folder without SKILL.md; scripts in a skill are never run.
 await fs.mkdir(path.join(dir,'skills/web-checklist'),{recursive:true});await fs.writeFile(path.join(dir,'skills/web-checklist/SKILL.md'),'---\nname: web-checklist\ndescription: 表单测试检查清单\n---\n必填项、长度、重复提交。');
 await fs.mkdir(path.join(dir,'skills/empty'),{recursive:true});
 let app=await createPlatform({dataDir:dir,port:0});const browser=await chromium.launch({headless:true,channel:'chromium'});
 const headers={'Content-Type':'application/json'};
 const call=async(route:string,body?:any,method=body===undefined?'GET':'POST')=>{const r=await fetch(app.url+route,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,body:await r.json() as any};};
 try{
  assert.deepEqual((await discoverSkills([path.join(dir,'skills')])).map(s=>s.name),['web-checklist']);
  assert.equal((await call('/api/model-settings',{planner:{baseURL:'http://127.0.0.1:'+(gateway.address() as any).port+'/v1',model:'fixture',apiKey:'chat-secret-key-123'},vision:{baseURL:'',model:''}},'PUT')).status,200);
  const p=(await call('/api/projects',{name:'对话测试验证',baseURL:siteURL})).body;const base='/api/projects/'+p.id+'/chat';
  assert.deepEqual((await call(base+'/skills')).body.skills.map((s:any)=>s.name),['web-checklist']);

  // UI: start from the welcome screen, tick the skill, send, approve the 新增 click on the page.
  const ui=await browser.newPage({viewport:{width:1440,height:1000}});const errors:string[]=[];ui.on('pageerror',e=>errors.push(e.message));
  await ui.goto(app.url+'/#/p/'+p.id+'/chat');await expect(ui.locator('.ch-welcome')).toBeVisible();await expect(ui.locator('[data-view=chat]')).toBeVisible();await expect(ui.locator('#tabs')).toBeHidden();
  await ui.locator('[data-skill=web-checklist]').check();
  await ui.locator('#ch-input').fill('测试新增任务');await ui.locator('#ch-input').press('Enter');
  // Live reasoning: while the first step streams, the bottom row shows it folded; opening it shows the text as it grows.
  const live=ui.locator('#ch-live.ch-live');await expect(live).toBeVisible({timeout:10000});await expect(live.locator('summary b')).toHaveText('正在思考');
  await expect(live.locator('.ch-tt')).toBeHidden();await live.locator('summary').click();await expect(live.locator('.ch-tt')).toContainText('先看页面结构');
  const grown=await live.locator('.ch-tt').innerText();await expect.poll(async()=>(await live.locator('.ch-tt').innerText().catch(()=>grown+'x')).length,{timeout:5000}).toBeGreaterThan(grown.length);
  await ui.screenshot({path:path.join(evidence,'chat-live-think-1440.png')});
  await live.locator('summary').click().catch(()=>{});
  const card=ui.locator('.ch-approve.pending');await expect(card).toBeVisible({timeout:20000});await expect(card).toContainText('点击「新增」');await expect(card).toContainText('可能提交或修改数据');
  await expect(ui.locator('#ch-input')).toBeDisabled();if(await ui.locator('.ch-artifacts:not([open]) > summary').count())await ui.locator('.ch-artifacts > summary').click();await expect(ui.locator('.ch-img img')).toBeVisible();await ui.locator('.ch-artifacts > summary').click();
  await ui.screenshot({path:path.join(evidence,'chat-approval-1440.png')});
  await card.getByRole('button',{name:'同意执行'}).click();
  await expect(ui.locator('.ch-say').last()).toContainText('测试完成',{timeout:20000});
  // Markdown: headings and tables render, status codes are coloured, raw HTML and javascript: links stay inert.
  const md=ui.locator('.ch-say.md').last();await expect(md.locator('h4')).toHaveText(['3. 页面加载期间的请求（9 条）','4. 结论']);
  await expect(md.locator('table tbody tr')).toHaveCount(2);await expect(md.locator('.ch-st.s4')).toHaveText('404');await expect(md.locator('td code').first()).toHaveText('/copilot-web-app/ocr');
  await expect(md.locator('ul ul li')).toHaveText('接口返回 404');await expect(md.locator('blockquote')).toContainText('未测');
  assert.equal(await md.locator('script,a[href^=javascript]').count(),0);assert.equal(await ui.evaluate(()=>(window as any).__x),undefined);await expect(md).toContainText('<script>');
  await md.scrollIntoViewIfNeeded();await md.screenshot({path:path.join(evidence,'chat-markdown-1440.png')});
  await expect(ui.locator('#ch-clist')).toContainText('新增任务成功');await expect(ui.locator('#ch-ccount')).toHaveText('1 / 1 已验证');
  await expect(ui.locator('.ch-approve')).toContainText('已同意');await expect(ui.locator('#ch-input')).toBeEnabled();
  // Reasoning: one folded block before the first tool step, opens on click, the header switch opens all of them.
  await ui.locator('.ch-execution').evaluateAll(els=>els.forEach(e=>(e as HTMLDetailsElement).open=true));
  const think=ui.locator('.ch-think-blk');await expect(think).toHaveCount(1);await expect(think).not.toHaveAttribute('open','');
  await expect(think.locator('.ch-tp')).toHaveText('先看页面结构。');await expect(think.locator('.ch-tt')).toBeHidden();
  await think.locator('summary').click();await expect(think.locator('.ch-tt b')).toHaveText('任务名称');
  await think.locator('summary').click();await expect(think.locator('.ch-tt')).toBeHidden();
  await ui.locator('[data-think-all]').check();await expect(ui.locator('.ch-think-blk')).toHaveAttribute('open','');
  const order=await ui.locator('#ch-feed .ch-e').evaluateAll(els=>els.map(e=>e.className));assert.ok(order.findIndex(c=>c.includes('ch-think-blk'))<order.findIndex(c=>c.includes('ch-tool')),'reasoning shown before the step it led to');
  await think.screenshot({path:path.join(evidence,'chat-think-open.png')});await ui.locator('[data-think-all]').uncheck();await expect(ui.locator('.ch-think-blk')).not.toHaveAttribute('open','');
  if(await ui.locator('.ch-artifacts:not([open]) > summary').count())await ui.locator('.ch-artifacts > summary').click();await ui.locator('[data-artifact="2"]').click();await ui.locator('#ch-clist summary').first().click();await ui.screenshot({path:path.join(evidence,'chat-done-1440.png')});await ui.locator('.ch-artifacts > summary').click();
  const sid=(await call(base)).body.sessions[0].id;let s=(await call(base+'/'+sid)).body;
  assert.equal(s.status,'idle');assert.deepEqual(s.skills,['web-checklist']);assert.equal(s.messages,undefined,'model messages stay on the server');
  assert.ok(s.entries.some((e:any)=>e.kind==='tool'&&e.name==='click'&&e.status==='ok'),'approved click ran');
  // Native tool calling with toolChoice auto, the skill in the instructions, and the key never sent back or stored in the session.
  assert.ok(requests.every(r=>r.tool_choice==='auto'&&r.tools?.some((t:any)=>t.function.name==='load_skill')));assert.ok(String(requests[0].messages[0].content).includes('web-checklist'));
  assert.ok(!JSON.stringify(s).includes('chat-secret-key-123'));
  // Network tools: the request is listed and its details reach the model with every credential masked.
  const netResults=requests.flatMap(r=>r.messages.filter((m:any)=>m.role==='tool').map((m:any)=>String(m.content))).filter(t=>t.includes('/api/tasks'));
  assert.ok(netResults.some(t=>t.includes('"status":200')&&t.includes('POST')),'request listed');
  const detail=netResults.find(t=>t.includes('responseBody'))!;assert.ok(detail&&detail.includes('\\"id\\":7'),'response body read');
  for(const secret of ['url-secret-1','hdr-secret-2','body-secret-3','resp-secret-4'])assert.ok(!requests.some(r=>JSON.stringify(r).includes(secret)),secret+' masked');
  assert.ok(s.entries.some((e:any)=>e.name==='network_request'&&e.label.includes('/api/tasks')));
  // Screenshot tool: shown as a card in the conversation with download and copy, the highlight is removed afterwards.
  const pic=s.entries.find((e:any)=>e.kind==='shot');assert.equal(pic.caption,'新增成功提示');
  await ui.locator('.ch-execution').evaluateAll(els=>els.forEach(e=>(e as HTMLDetailsElement).open=true));
  await expect(ui.locator('.ch-pic')).toContainText('新增成功提示');await expect(ui.locator('.ch-pic img')).toHaveJSProperty('complete',true);
  assert.ok(await ui.locator('.ch-pic img').evaluate((i:any)=>i.naturalWidth>100));
  await ui.locator('.ch-pic').scrollIntoViewIfNeeded();await ui.locator('.ch-pic').screenshot({path:path.join(evidence,'chat-shot-card.png')});
  assert.equal(await ui.locator('.ch-pic a[download]').getAttribute('download'),'新增成功提示.png');
  assert.equal(await ui.evaluate(()=>0),0);const shotFile=path.join(dir,'chat',p.id,sid,pic.shot);const png=await fs.readFile(shotFile);
  const probe=await browser.newPage();await probe.setContent('<canvas></canvas>');const red=await probe.evaluate(async(b64:string)=>{const img=new Image();img.src='data:image/png;base64,'+b64;await img.decode();const c=document.querySelector('canvas')!;c.width=img.width;c.height=img.height;const x=c.getContext('2d')!;x.drawImage(img,0,0);const d=x.getImageData(0,0,img.width,200).data;let n=0;for(let i=0;i<d.length;i+=4)if(d[i]>200&&d[i+1]<100&&d[i+2]<100)n++;return n;},png.toString('base64'));await probe.close();
  assert.ok(red>50,'highlight drawn in the screenshot ('+red+' red pixels)');
  const shotNames=s.entries.filter((e:any)=>e.shot).map((e:any)=>e.shot);assert.equal(new Set(shotNames).size,shotNames.length,'screenshot names never collide');
  const shot=s.entries.find((e:any)=>e.shot).shot;assert.equal((await fetch(app.url+base+'/'+sid+'/shot/'+shot)).status,200);assert.equal((await fetch(app.url+base+'/'+sid+'/shot/..%2Fsession.json')).status,403);

  // Deny the delete; the forbidden logout and the external site are refused without asking.
  await ui.locator('#ch-input').fill('删除示例任务');await ui.locator('#ch-send').click();
  const del=ui.locator('.ch-approve.pending');await expect(del).toContainText('可能删除或撤销数据',{timeout:20000});await del.getByRole('button',{name:'拒绝'}).click();
  await expect(ui.locator('.ch-say').last()).toContainText('安全规则禁止',{timeout:20000});
  s=(await call(base+'/'+sid)).body;const tools=s.entries.filter((e:any)=>e.kind==='tool');
  assert.equal(tools.find((e:any)=>e.label.includes('删除')).status,'denied');assert.equal(tools.find((e:any)=>e.label.includes('退出登录')).status,'blocked');
  assert.equal(s.entries.filter((e:any)=>e.kind==='approval').length,2,'logout never asked');
  const second=requests.slice(-4).flatMap(r=>r.messages.filter((m:any)=>m.role==='tool').map((m:any)=>String(m.content)));assert.ok(second.some(t=>t.includes('只能打开被测系统内的地址')));

  // Stop while the model request hangs: the request is aborted, the session goes back to idle and keeps its history.
  await ui.locator('#ch-input').fill('一直等');await ui.locator('#ch-send').click();
  await expect.poll(()=>hung,{timeout:15000}).toBe(1);await ui.locator('[data-stop-chat]').click();
  await expect(ui.locator('.ch-note').last()).toHaveText('已停止',{timeout:15000});await expect.poll(()=>aborted).toBe(1);
  s=(await call(base+'/'+sid)).body;assert.equal(s.status,'idle');assert.equal(s.candidates.length,1);
  assert.equal((await call(base+'/'+sid+'/approve',{id:'nope',approved:true})).status,409);

  // Narrow screen: no horizontal overflow.
  await ui.setViewportSize({width:390,height:900});await ui.waitForTimeout(200);
  assert.ok(await ui.evaluate('document.documentElement.scrollWidth<=window.innerWidth+1'),'no horizontal overflow at 390px');
  await ui.screenshot({path:path.join(evidence,'chat-390.png'),fullPage:true});
  await ui.locator('.ch-say.md h4').first().scrollIntoViewIfNeeded();await ui.locator('.ch-say.md').filter({has:ui.locator('table')}).screenshot({path:path.join(evidence,'chat-markdown-390.png')});
  assert.deepEqual(errors,[]);

  // Restart keeps the conversation readable.
  await app.close();app=await createPlatform({dataDir:dir,port:0});
  const after=(await call(base+'/'+sid)).body;assert.equal(after.candidates[0].title,'新增任务成功');assert.equal(after.status,'idle');
 }finally{await browser.close();await app.close();site.close();gateway.closeAllConnections();gateway.close();if(saved===undefined)delete process.env.PLATFORM_TOKEN;else process.env.PLATFORM_TOKEN=saved;}
});
