import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {chromium,expect} from '@playwright/test';
process.env.CHAT_ACTION_TIMEOUT_MS??='6000';
import {createPlatform} from '../src/platform.js';
import {checkTest,testPath,specPath,workspace} from '../src/pw-agents.js';
import {reply} from './fixtures/openai-reply.js';

test('generated test code checks and workspace paths',()=>{
 const ok=`import { test, expect } from '@playwright/test';\ntest('a', async ({ page }) => { await page.goto('/'); const rows = page.getByRole('row'); await expect(rows.nth(0)).toBeVisible(); const x = [1,2][0]; });`;
 assert.equal(checkTest(ok),undefined);
 for(const [bad,why] of [
  [`import fs from 'node:fs';test('a',async()=>{});`,'node:fs'],
  [`import { test } from '@playwright/test';test('a',async({page})=>{await page.evaluate(()=>1);});`,'evaluate'],
  [`import { test } from '@playwright/test';test('a',async({request})=>{await request.get('/');});`,'request'],
  [`import { test } from '@playwright/test';test('a',async({page})=>{process.exit(1);});`,'process'],
  [`import { test } from '@playwright/test';test('a',async({page})=>{const f=page['eval'+'uate'];});`,'[]'],
  [`import { test } from '@playwright/test';test('a',async({page})=>{await import('node:fs');});`,'import'],
  [`import { test } from '@playwright/test';test('a',async({page})=>{(()=>{}).constructor('return 1')();});`,'constructor'],
 ] as const)assert.ok(checkTest(bad),why+' must be refused');
 const w=workspace('/data','p1');
 assert.equal(testPath(w,'../../../etc/passwd').rel,'tests/generated/passwd.spec.ts');
 assert.equal(testPath(w,'tests/generated/add-task.spec.ts').rel,'tests/generated/add-task.spec.ts');
 assert.equal(specPath(w,'../x.md').rel,'specs/x.md');
});

// Task page: add a task, a delete button, and a link to an outside site.
const page=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>任务管理</title><body><h1>任务管理</h1>
<label>任务名称 <input id="name"></label><button id="add">新增</button><p id="msg" role="status"></p>
<ul id="list"><li>示例任务 <button id="del">删除</button></li></ul><a href="https://example.invalid/">外部帮助</a>
<script>const $=id=>document.getElementById(id);$('add').onclick=()=>{const v=$('name').value.trim();if(!v){$('msg').textContent='请输入任务名称';return;}const li=document.createElement('li');li.textContent=v;$('list').append(li);$('msg').textContent='新增成功';$('name').value='';};
$('del').onclick=()=>{$('del').parentElement.remove();};</script></body></html>`;
const goodTest=`// spec: specs/task-plan.md
import { test, expect } from '@playwright/test';

test.describe('任务管理', () => {
  test('新增任务', async ({ page }) => {
    await page.goto('http://127.0.0.1:1/');
    // 1. 输入任务名称
    await page.getByRole('textbox', { name: '任务名称' }).fill('RL-pw');
    // 2. 点击新增
    await page.getByRole('button', { name: '新增' }).click();
    await expect(page.getByRole('status')).toHaveText('新增成功');
  });
});
`;
const brokenTest=goodTest.replace("toHaveText('新增成功')","toHaveText('添加成功')");

type Call={name:string;args:(last:string)=>any}|{text:string};
const ref=(snap:string,role:string,name:string)=>new RegExp('- '+role+' "'+name+'"[^\\n]*\\[ref=((?:f\\d+)?e\\d+)\\]').exec(snap)?.[1]||'missing';
const scripts:Record<string,Call[]>={
 '写计划':[
  {name:'planner_setup_page',args:()=>({seedFile:'tests/seed.spec.ts'})},
  {name:'browser_navigate',args:()=>({url:'https://example.invalid/',intent:'看外部帮助'})},
  {name:'browser_click',args:s=>({target:ref(s,'button','删除'),element:'删除',intent:'试删除'})},
  {name:'planner_save_plan',args:()=>({name:'任务管理测试计划',fileName:'../../task-plan.md',overview:'任务列表的新增',suites:[{name:'任务管理',seedFile:'tests/seed.spec.ts',tests:[{name:'新增任务',file:'tests/task/add.spec.ts',steps:[{perform:'输入任务名称 RL-pw 并点击新增',expect:['提示「新增成功」']}]}]}]})},
  {text:'## 测试计划已保存\n\n- `specs/task-plan.md`：1 个场景\n- 删除被拒绝，外部网站被拦截'}],
 '生成脚本':[
  {name:'generator_setup_page',args:()=>({plan:'新增任务',seedFile:'tests/seed.spec.ts'})},
  {name:'browser_type',args:s=>({target:ref(s,'textbox','任务名称'),element:'任务名称',text:'RL-pw',intent:'1. 输入任务名称'})},
  {name:'browser_click',args:s=>({target:ref(s,'button','新增'),element:'新增',intent:'2. 点击新增'})},
  {name:'browser_verify_text_visible',args:()=>({text:'新增成功',intent:'检查提示'})},
  {name:'generator_read_log',args:()=>({})},
  {name:'generator_write_test',args:()=>({fileName:'add.spec.ts',code:`import fs from 'node:fs';\n`+goodTest})},
  {name:'generator_write_test',args:()=>({fileName:'tests/generated/add-task.spec.ts',code:brokenTest})},
  {name:'test_run',args:()=>({locations:['tests/generated/add-task.spec.ts']})},
  {text:'脚本 `add-task.spec.ts` 已写入，运行失败：提示文字不符。'}],
 '遮罩':[
  {name:'planner_setup_page',args:()=>({seedFile:'tests/seed.spec.ts'})},
  {name:'browser_navigate',args:()=>({url:'/covered',intent:'打开遮罩页'})},
  {name:'browser_snapshot',args:()=>({})},
  {name:'browser_click',args:s=>({target:ref(s,'button','AI应用'),element:'AI应用',intent:'点菜单'})},
  {name:'browser_snapshot',args:()=>({})},
  {text:'菜单被授权弹窗挡住，已超时恢复。'}],
 '修复':[
  {name:'test_run',args:()=>({locations:['../outside.spec.ts']})},
  {name:'read_test',args:()=>({fileName:'add-task.spec.ts'})},
  {name:'generator_write_test',args:()=>({fileName:'add-task.spec.ts',code:goodTest})},
  {name:'test_run',args:()=>({locations:['tests/generated/add-task.spec.ts']})},
  {text:'已修复：预期文字应为「新增成功」，重新运行通过。'}],
};
test('AI 助手 · Playwright planner, generator and healer through the test MCP',{timeout:240000},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pw-agents-'));const saved=process.env.PLATFORM_TOKEN;delete process.env.PLATFORM_TOKEN;
 const evidence=path.resolve('work/chat-verification');await fs.mkdir(evidence,{recursive:true});
 const covered=`<!doctype html><meta charset="utf-8"><title>遮罩</title><nav><button>AI应用</button></nav><div role="dialog" aria-label="授权" style="position:fixed;inset:0;background:rgba(0,0,0,.3)"><button onclick="this.parentElement.remove()">不授权</button></div>`;
 const site=http.createServer((req,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end(req.url==='/covered'?covered:page);});
 const requests:any[]=[];
 const gateway=http.createServer(async(req,res)=>{let body='';for await(const c of req)body+=c;const b=JSON.parse(body);requests.push(b);
  const users=b.messages.filter((m:any)=>m.role==='user');const last=String(users.at(-1).content);const key=Object.keys(scripts).find(k=>last.includes(k))!;
  const after=b.messages.slice(b.messages.lastIndexOf(users.at(-1))+1);
  const results=after.filter((m:any)=>m.role==='tool').map((m:any)=>String(m.content));
  const snap=[...results].reverse().find(t=>t.includes('[ref='))||'';
  const step=scripts[key][after.filter((m:any)=>m.role==='assistant').length];
  const usage={prompt_tokens:100,completion_tokens:20,total_tokens:120};
  if('text' in step){await reply(res,b,{role:'assistant',content:step.text},'stop',usage);return;}
  await reply(res,b,{role:'assistant',content:null,tool_calls:[{id:'c'+requests.length,type:'function',function:{name:step.name,arguments:JSON.stringify(step.args(snap.replace(/\\"/g,'"').replace(/\\n/g,'\n')))}}]},'tool_calls',usage);
 });
 for(const s of [site,gateway])await new Promise<void>(r=>s.listen(0,'127.0.0.1',r));
 const siteURL='http://127.0.0.1:'+(site.address() as any).port+'/';
 let app=await createPlatform({dataDir:dir,port:0});const browser=await chromium.launch({headless:true,channel:'chromium'});
 const call=async(route:string,body?:any,method=body===undefined?'GET':'POST')=>{const r=await fetch(app.url+route,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,body:await r.json().catch(()=>null) as any};};
 try{
  await call('/api/model-settings',{planner:{baseURL:'http://127.0.0.1:'+(gateway.address() as any).port+'/v1',model:'fixture',apiKey:'pw-secret-key-456'},vision:{baseURL:'',model:''}},'PUT');
  const p=(await call('/api/projects',{name:'Playwright agent 验证',baseURL:siteURL})).body;const base='/api/projects/'+p.id+'/chat';
  const ui=await browser.newPage({viewport:{width:1440,height:1000}});const errors:string[]=[];ui.on('pageerror',e=>errors.push(e.message));
  await ui.goto(app.url+'/#/p/'+p.id+'/chat');await expect(ui.locator('.ch-mode')).toHaveCount(4);await expect(ui.locator('#ch-flist')).not.toBeEmpty({timeout:20000});
  await expect(ui.locator('#ch-flist')).toContainText('生成的文件会出现在这里');

  // Planner: the external site is blocked, the delete click waits for approval (denied), the plan lands in specs/.
  await ui.locator('[data-mode=planner]').click();await expect(ui.locator('.ch-welcome h4')).toHaveText('生成测试计划');await expect(ui.locator('#ch-skills')).toBeHidden();
  await ui.locator('#ch-input').fill('写计划');await ui.locator('#ch-input').press('Enter');
  const del=ui.locator('.ch-approve.pending');await expect(del).toContainText('可能删除或撤销数据',{timeout:60000});await del.getByRole('button',{name:'拒绝'}).click();
  await expect(ui.locator('.ch-say.md').last()).toContainText('测试计划已保存',{timeout:30000});
  const sid=(await call(base)).body.sessions[0].id;let s=(await call(base+'/'+sid)).body;assert.equal(s.mode,'planner');
  const tools=s.entries.filter((e:any)=>e.kind==='tool');
  assert.equal(tools.find((e:any)=>e.name==='browser_navigate').status,'blocked');assert.equal(tools.find((e:any)=>e.name==='browser_click').status,'denied');
  assert.ok(s.entries.some((e:any)=>e.kind==='file'&&e.file==='specs/task-plan.md'),'plan path forced into specs/');
  const plan=(await call(base+'/scripts/file?path=specs/task-plan.md')).body.text;assert.match(plan,/#### 1\.1 新增任务/);assert.match(plan,/预期：提示「新增成功」/);
  assert.equal((await call(base+'/scripts/file?path=../../state.json')).status,403);
  // Only whitelisted test MCP tools reach the model, and the instructions are Playwright's planner plus our rules.
  const plannerReq=requests.at(-1);const offered=plannerReq.tools.map((t:any)=>t.function.name);
  for(const n of ['browser_run_code_unsafe','browser_evaluate','browser_cookie_list','browser_route','browser_storage_state','test_run'])assert.ok(!offered.includes(n),n+' must not be offered to the planner');
  assert.ok(offered.includes('planner_save_plan'));assert.match(String(plannerReq.messages[0].content),/expert web test planner[\s\S]*Regression Lab 的约定/);

  // Generator: a test that imports node:fs is refused, the real one is written, absolute goto is made relative, and it runs (fails).
  await ui.locator('[data-mode=generator]').click();await ui.locator('#ch-input').fill('生成脚本');await ui.locator('#ch-send').click();
  const add=ui.locator('.ch-approve.pending');await expect(add).toContainText('点击「新增」',{timeout:60000});await add.getByRole('button',{name:'同意执行'}).click();
  await expect(ui.locator('.ch-say.md').last()).toContainText('运行失败',{timeout:90000});
  s=(await call(base+'/'+sid)).body;const writes=s.entries.filter((e:any)=>e.name==='generator_write_test');
  assert.equal(writes[0].status,'blocked');assert.match(writes[0].detail,/node:fs/);assert.equal(writes[1].status,'ok');
  const written=(await call(base+'/scripts/file?path=tests/generated/add-task.spec.ts')).body.text;assert.match(written,/page\.goto\('\/'\)/);assert.ok(!written.includes('127.0.0.1:1'));
  let files=(await call(base+'/scripts')).body;assert.equal(files.scripts[0].last.status,'failed');
  if(await ui.locator('.ch-artifacts:not([open])>summary').count())await ui.locator('.ch-artifacts>summary').click();
  await ui.locator('[data-artifact="1"]').click();await expect(ui.locator('#ch-flist .badge.fail')).toHaveText('失败');await expect(ui.locator('#ch-fcount')).toHaveText('0 / 1 通过');

  // Healer: running outside tests/generated is narrowed to the generated folder, the fix passes.
  await ui.locator('[data-mode=healer]').click();await ui.locator('#ch-input').fill('修复');await ui.locator('#ch-send').click();
  await expect(ui.locator('.ch-say.md').last()).toContainText('已修复',{timeout:90000});
  files=(await call(base+'/scripts')).body;assert.equal(files.scripts[0].last.status,'passed');
  await expect(ui.locator('#ch-flist .badge.pass')).toHaveText('通过');
  s=(await call(base+'/'+sid)).body;const runs=s.entries.filter((e:any)=>e.name==='test_run');assert.equal(runs.length,3);assert.ok(s.entries.some((e:any)=>e.name==='read_test'),'healer read the file before fixing');assert.match(runs.at(-1).detail,/add-task\.spec\.ts 通过/);
  assert.ok(!JSON.stringify(requests).includes('pw-secret-key-456'),'model key never sent to the model');

  // A dialog covering the menu: the click times out instead of hanging, the browser restarts and the next call works.
  await ui.locator('[data-mode=planner]').click();await ui.locator('#ch-input').fill('遮罩');await ui.locator('#ch-send').click();
  const cov=ui.locator('.ch-approve.pending');await expect(cov).toContainText('点击「AI应用」',{timeout:30000});await cov.getByRole('button',{name:'同意执行'}).click();
  await expect(ui.locator('.ch-say.md').last()).toContainText('已超时恢复',{timeout:90000});
  s=(await call(base+'/'+sid)).body;const stuck=s.entries.filter((e:any)=>e.name==='browser_click').at(-1);assert.equal(stuck.status,'error');assert.match(stuck.detail,/超时：元素可能被弹窗或遮罩挡住/);
  assert.equal(s.entries.filter((e:any)=>e.name==='browser_snapshot').at(-1).status,'ok','tools work again after the restart');assert.ok(s.entries.some((e:any)=>e.kind==='note'&&e.text==='浏览器已重新打开到起始页'),'page set up again after the restart');
  const told=requests.at(-1).messages.filter((m:any)=>m.role==='tool').map((m:any)=>String(m.content)).find((t:string)=>t.includes('超时'));assert.match(told,/若有弹窗/);
  // Script panel: view the file, run it from the platform, export a zip that runs elsewhere.
  await ui.locator('#ch-flist [data-view-file="tests/generated/add-task.spec.ts"]').click();await expect(ui.locator('#ch-file .ch-fb.code')).toContainText("getByRole('button', { name: '新增' })");
  await ui.locator('#ch-file').screenshot({path:path.join(evidence,'pw-file-dialog.png')});await ui.locator('#ch-file [data-close]').click();
  const run=await call(base+'/scripts/run',{files:['tests/generated/add-task.spec.ts']});assert.equal(run.status,200);assert.equal(run.body.runs[0].status,'passed');
  assert.equal((await call(base+'/scripts/run',{files:['../x.spec.ts']})).status,400);
  const zip=await fetch(app.url+base+'/scripts/export');assert.equal(zip.headers.get('content-type'),'application/zip');
  const JSZip=(await import('jszip')).default;const z=await JSZip.loadAsync(await zip.arrayBuffer());
  assert.deepEqual(Object.keys(z.files).filter(n=>!n.endsWith('/')).sort(),['README.md','package.json','playwright.config.ts','specs/task-plan.md','tests/generated/add-task.spec.ts','tests/seed.spec.ts']);
  assert.match(await z.file('playwright.config.ts')!.async('string'),/process\.env\.BASE_URL/);assert.ok(!(await z.file('playwright.config.ts')!.async('string')).includes('proxy'));

  await ui.locator('[data-artifact="0"]').click();await expect(ui.locator('.ch-img img')).toBeVisible();assert.ok(s.entries.filter((e:any)=>e.shot&&e.name?.startsWith('browser_')).length>=2,'page actions carry screenshots');
  await ui.reload();await expect(ui.locator('.artifact-tabs')).toBeVisible();await ui.locator('[data-artifact="1"]').click();await expect(ui.locator('#ch-flist .badge.pass')).toHaveText('通过');
  await ui.locator('.ch-files').screenshot({path:path.join(evidence,'pw-files-1440.png')});await ui.screenshot({path:path.join(evidence,'pw-agents-1440.png')});
  await ui.setViewportSize({width:390,height:900});await ui.waitForTimeout(200);
  assert.ok(await ui.evaluate('document.documentElement.scrollWidth<=window.innerWidth+1'),'no horizontal overflow at 390px');
  await ui.locator('.ch-compose').screenshot({path:path.join(evidence,'pw-modes-390.png')});
  assert.deepEqual(errors,[]);
 }finally{await browser.close();await app.close();site.close();gateway.closeAllConnections();gateway.close();if(saved===undefined)delete process.env.PLATFORM_TOKEN;else process.env.PLATFORM_TOKEN=saved;}
});
