import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {chromium,expect} from '@playwright/test';
import {createPlatform} from '../src/platform.js';

test('explore origin badges and source filter include later pages',{timeout:45000},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'rl-explore-badge-'));
 const app=await createPlatform({dataDir:dir,port:0}),browser=await chromium.launch({channel:'chromium'});
 try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),queries:URL[]=[];
  const item=(id:string,origin:string)=>({id,origin,source:'ai',projectId:'mock',projectName:'协作平台',module:'任务管理',title:id==='explored'?'探索发现：搜索空结果':'普通助手用例 '+id,status:'pending',preconditions:'已登录',instructions:'搜索任务',expectations:[{id:'E1',text:'显示空状态'}]});
  const explored=item('explored','explore'),ordinary=item('ordinary','AI 助手保存（已验证）');
  await page.route('**/api/cases?*',r=>{
   const url=new URL(r.request().url());queries.push(url);
   const items=url.searchParams.get('size')==='200'?(url.searchParams.get('page')==='1'?Array.from({length:200},(_,i)=>item(String(i),'Sheet:'+i)):[explored]):[ordinary,explored];
   return r.fulfill({json:{cases:items,total:201}});
  });
  await page.route('**/cases/assets/*',r=>r.fulfill({json:{case:r.request().url().endsWith('/explored')?explored:ordinary,script:null}}));
  await page.goto(app.url+'/#/library');
  const rows=page.locator('.workspace-table tbody tr');
  await expect(rows).toHaveCount(2);await expect(rows.nth(0).locator('.case-explore')).toHaveCount(0);await expect(rows.nth(1).locator('.case-explore')).toHaveText('探索补充');
  await rows.nth(0).getByRole('button',{name:'查看详情'}).click();await expect(page.locator('.case-origin')).toHaveText('来源：AI 助手用例');await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'探索补充',exact:true}).click();
  await expect(rows).toHaveCount(1);await expect(rows).toContainText('探索发现：搜索空结果');await expect(page.locator('.workspace-pagination')).toContainText('1 条 · 第 1 页');
  assert.equal(queries.at(-1)?.searchParams.get('source'),'ai');assert.equal(queries.at(-1)?.searchParams.get('page'),'2');
  await rows.getByRole('button',{name:'查看详情'}).click();
  const drawer=page.locator('.workspace-case-drawer');await expect(drawer.locator('.case-explore')).toHaveText('探索补充');await expect(drawer.locator('.case-origin')).not.toContainText('explore');
  await fs.mkdir('/tmp/rl-t4b-shots',{recursive:true});await page.screenshot({path:'/tmp/rl-t4b-shots/t4b.png',fullPage:true,animations:'disabled'});
  await page.setViewportSize({width:390,height:844});assert.equal(await drawer.evaluate(el=>el.scrollWidth<=el.clientWidth),true);
 }finally{await browser.close();await app.close();}
});

test('library source tabs, unified steps and legacy fallback',{timeout:45000},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'rl-library-'));
 const token=process.env.PLATFORM_TOKEN;delete process.env.PLATFORM_TOKEN;
 const app=await createPlatform({dataDir:dir,port:0}),browser=await chromium.launch({channel:'chromium'});
 try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors:string[]=[],queries:URL[]=[];
  page.on('pageerror',e=>errors.push(e.message));
  const steps=[{id:'s1',kind:'operation',text:'打开任务列表。'},{id:'s2',kind:'operation',text:'输入任务名称并搜索。'},{id:'s3',kind:'assertion',text:'列表只显示匹配的任务。'}];
  const item=(source:string)=>({id:'case-1',projectId:'mock',projectName:'协作平台',title:source==='ai'?'搜索任务后列表正确更新':'按名称查询任务',module:'任务管理',source,status:'confirmed',preconditions:'已登录，且存在可查询的任务。',steps,stepsSource:source==='ai'?'case':'script',readiness:{eligible:source==='import',reason:source==='ai'?'待生成自动化':''}});
  let source='import',legacy=false,withShots=true;
  await page.route('**/api/cases?*',r=>{const url=new URL(r.request().url());queries.push(url);source=url.searchParams.get('source')||'';return r.fulfill({json:{items:[item(source)],total:51,filters:{modules:['任务管理'],projects:[{id:'mock',name:'协作平台'}]}}});});
  const shot='/mock-step-shot.png';
  await page.route('**/mock-step-shot.png',r=>r.fulfill({contentType:'image/png',path:path.resolve('web/model-probe.png')}));
  await page.route('**/cases/assets/case-1',r=>r.fulfill({json:{case:legacy?{...item(source),steps:undefined,stepsSource:undefined,instructions:'进入任务页面。',observation:'已显示任务列表。',expectations:[{text:'列表加载成功。'}]}:item(source),script:null,...(withShots?{stepShots:{s1:shot,s2:'/must-not-render.png'},staleShots:['s2']}:{})}}));
  const shots=process.env.RL_LIBRARY_SHOTS;if(shots)await fs.mkdir(shots,{recursive:true});
  const capture=async(name:string)=>{if(shots)await page.screenshot({path:path.join(shots,name+'.png'),fullPage:true,animations:'disabled'});};
  await page.goto(app.url+'/#/library');
  await expect(page.locator('[data-workspace-source="import"]')).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('.case-step-count')).toHaveText('3 步 · 1 个断言');
  await expect(page.locator('#platform-workspace')).toContainText('可回归');await capture('uploaded-cases');
  await page.getByRole('button',{name:'下一页',exact:true}).click();await expect(page.locator('.workspace-pagination')).toContainText('第 2 页');
  await page.getByRole('button',{name:'AI 助手用例',exact:true}).click();await expect(page.locator('.workspace-pagination')).toContainText('第 1 页');
  assert.equal(queries.at(-1)?.searchParams.get('source'),'ai');
  await expect(page.locator('#platform-workspace')).toContainText('待生成自动化');await capture('ai-assistant-cases');
  await page.locator('select[name=module]').selectOption('任务管理');await page.getByRole('searchbox').fill('任务');await page.getByRole('button',{name:'筛选',exact:true}).click();
  await expect(page.getByRole('searchbox')).toHaveValue('任务');assert.equal(queries.at(-1)?.searchParams.get('module'),'任务管理');assert.equal(queries.at(-1)?.searchParams.get('source'),'ai');
  await page.getByRole('button',{name:'查看详情',exact:true}).click();
  const drawer=page.locator('.workspace-case-drawer');await expect(drawer).toContainText('从用例内容拆分');await expect(drawer).toContainText('前置条件');await expect(drawer).toContainText('来源：AI 助手用例');
  await expect(drawer.locator('.reader-step')).toHaveCount(3);await expect(drawer.locator('.is-assert')).toContainText('列表只显示匹配的任务。');await capture('case-detail');
  const stepRows=drawer.locator('.reader-step');
  await expect(stepRows.nth(0).locator('img')).toHaveAttribute('src',shot);
  await expect.poll(()=>stepRows.nth(0).locator('img').evaluate((el:HTMLImageElement)=>el.complete&&el.naturalWidth>0)).toBe(true);
  await expect(stepRows.nth(1)).toContainText('步骤已修改，旧截图不显示');await expect(stepRows.nth(1).locator('img,a')).toHaveCount(0);
  await expect(stepRows.nth(2).locator('img,a')).toHaveCount(0);await expect(stepRows.nth(2)).not.toContainText('步骤已修改');
  await fs.mkdir('/tmp/rl-t7fe-shots',{recursive:true});await page.screenshot({path:'/tmp/rl-t7fe-shots/case-step-shots-stale.png',fullPage:true,animations:'disabled'});
  const popup=page.waitForEvent('popup');await stepRows.nth(0).getByRole('link',{name:'查看第 1 步截图'}).click();const imagePage=await popup;await imagePage.waitForLoadState();assert.equal(new URL(imagePage.url()).pathname,shot);await imagePage.close();
  await page.keyboard.press('Escape');await page.getByRole('button',{name:'Excel 导入',exact:true}).click();await expect(page.getByRole('searchbox')).toHaveValue('任务');
  await page.getByRole('button',{name:'查看详情',exact:true}).click();await expect(drawer).toContainText('来自已确认的脚本');
  await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await expect(drawer.locator('.reader-step')).toHaveCount(3);
  await expect(stepRows.nth(1)).toContainText('步骤已修改，旧截图不显示');
  await page.keyboard.press('Escape');withShots=false;await page.getByRole('button',{name:'查看详情',exact:true}).click();await expect(drawer.locator('.reader-step')).toHaveCount(3);await expect(drawer.locator('.case-step-shot')).toHaveCount(0);await expect(drawer).not.toContainText('步骤已修改，旧截图不显示');
  await page.keyboard.press('Escape');legacy=true;await page.getByRole('button',{name:'查看详情',exact:true}).click();await expect(drawer.locator('.case-legacy')).toContainText('列表加载成功。');await expect(drawer.locator('.case-legacy')).toContainText('已显示任务列表。');await expect(drawer.locator('.reader-step')).toHaveCount(0);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();await app.close();await fs.rm(dir,{recursive:true,force:true});if(token===undefined)delete process.env.PLATFORM_TOKEN;else process.env.PLATFORM_TOKEN=token;}
});

test('library step editor saves unified payload, validates locally and preserves rejected edits',{timeout:45000},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'rl-edit-steps-'));
 const token=process.env.PLATFORM_TOKEN;delete process.env.PLATFORM_TOKEN;
 const app=await createPlatform({dataDir:dir,port:0}),browser=await chromium.launch({channel:'chromium'});
 try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors:string[]=[],patches:unknown[]=[];
  page.on('pageerror',e=>errors.push(e.message));
  let steps=[{id:'op-1',kind:'operation',text:'打开任务列表。'},{id:'exp-1',kind:'assertion',text:'列表显示任务。'}],reject=false,listReads=0,detailReads=0,saved=false;
  const item=()=>({id:'case-1',projectId:'mock',projectName:'协作平台',title:'按名称查询任务',module:'任务管理',source:'import',status:'confirmed',preconditions:'已登录，且存在可查询的任务。',steps,stepsSource:saved?'case':'script'});
  await page.route('**/api/cases?*',r=>{listReads++;return r.fulfill({json:{items:[item()],total:1}});});
  await page.route('**/cases/assets/case-1',r=>{
   if(r.request().method()==='PATCH'){
    const body=r.request().postDataJSON();patches.push(body);
    if(reject)return r.fulfill({status:400,json:{error:'步骤更新被拒绝，请检查内容'}});
    steps=body.steps;saved=true;return r.fulfill({json:{ok:true}});
   }
   detailReads++;return r.fulfill({json:{case:item(),script:null}});
  });
  await page.goto(app.url+'/#/library');await page.getByRole('button',{name:'查看详情',exact:true}).click();
  const drawer=page.locator('.workspace-case-drawer');
  await drawer.getByRole('button',{name:'编辑步骤',exact:true}).click();
  await drawer.getByLabel('第 1 步内容').fill('  搜索指定任务。  ');
  await drawer.getByRole('button',{name:'添加操作',exact:true}).click();await drawer.getByLabel('第 3 步内容').fill('打开任务详情。');
  await drawer.getByRole('button',{name:'上移第 3 步',exact:true}).click();
  await drawer.getByRole('button',{name:'添加断言',exact:true}).click();await drawer.getByLabel('第 4 步内容').fill('显示任务标题。');
  await fs.mkdir('/tmp/rl-edit-steps-shots',{recursive:true});
  await page.screenshot({path:'/tmp/rl-edit-steps-shots/edit-steps.png',fullPage:true,animations:'disabled'});
  const beforeList=listReads,beforeDetail=detailReads;
  await drawer.getByRole('button',{name:'保存',exact:true}).click();
  await expect(drawer).toContainText('从用例内容拆分');await expect(page.locator('#toast')).toContainText('步骤已保存');
  assert.deepEqual(patches,[{steps:[{id:'op-1',kind:'operation',text:'搜索指定任务。'},{id:'op-2',kind:'operation',text:'打开任务详情。'},{id:'exp-1',kind:'assertion',text:'列表显示任务。'},{id:'exp-2',kind:'assertion',text:'显示任务标题。'}]}]);
  assert.ok(listReads>beforeList);assert.ok(detailReads>beforeDetail);
  await drawer.getByRole('button',{name:'编辑步骤',exact:true}).click();
  await drawer.getByLabel('第 1 步内容').fill('   ');await drawer.getByRole('button',{name:'保存',exact:true}).click();await expect(drawer.getByRole('alert')).toContainText('不能为空');assert.equal(patches.length,1);
  await drawer.getByLabel('第 1 步内容').fill('新的操作');
  await drawer.getByLabel('第 3 步类型').selectOption('operation');await drawer.getByLabel('第 4 步类型').selectOption('operation');
  await drawer.getByRole('button',{name:'保存',exact:true}).click();await expect(drawer.getByRole('alert')).toContainText('至少要有一个操作和一个断言');assert.equal(patches.length,1);
  await drawer.getByLabel('第 4 步类型').selectOption('assertion');
  await drawer.getByLabel('第 1 步内容').fill('字'.repeat(1001));await drawer.getByRole('button',{name:'保存',exact:true}).click();await expect(drawer.getByRole('alert')).toContainText('不能超过 1000 字');assert.equal(patches.length,1);
  await drawer.getByLabel('第 1 步内容').fill('保留未保存内容');reject=true;
  await drawer.getByRole('button',{name:'保存',exact:true}).click();await expect(drawer.getByRole('alert')).toHaveText('步骤更新被拒绝，请检查内容');
  await expect(drawer.getByLabel('第 1 步内容')).toHaveValue('保留未保存内容');await expect(drawer.getByLabel('第 4 步类型')).toHaveValue('assertion');await expect(drawer.getByRole('button',{name:'保存',exact:true})).toBeEnabled();
  await page.setViewportSize({width:390,height:844});assert.equal(await drawer.evaluate(el=>el.scrollWidth<=el.clientWidth),true);
  await drawer.getByRole('button',{name:'取消',exact:true}).click();await expect(drawer.getByRole('button',{name:'编辑步骤',exact:true})).toBeVisible();await expect(drawer).toContainText('搜索指定任务。');
  assert.deepEqual(errors,[]);
 }finally{await browser.close();await app.close();await fs.rm(dir,{recursive:true,force:true});if(token===undefined)delete process.env.PLATFORM_TOKEN;else process.env.PLATFORM_TOKEN=token;}
});
