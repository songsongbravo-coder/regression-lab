import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {chromium,expect} from '@playwright/test';
import http from 'node:http';

test('unified project and regression pages with mock records and evidence',{timeout:45000},async(t)=>{
 const root=path.resolve('web');
 const project={id:'orders',name:'订单管理系统',baseURL:'https://orders.example.test',caseCount:12,modules:['订单'],login:{enabled:false},exploreAfterCases:false};
 const empty={...project,id:'empty',name:'空项目',caseCount:0,modules:[]};
 const demo={...project,id:'demo',name:'演示项目',demo:true};const saves:any[]=[],runs:any[]=[];
 const explorations:unknown[]=[];
 const job={id:'run-1',projectId:project.id,number:8,status:'failed',kind:'cases',modules:['订单'],createdAt:'2026-11-21T02:00:00Z',summary:{total:3,passed:1,failed:1,blocked:1},reportURL:'/reports/run-1/index.html'};
 const server=http.createServer(async(req,res)=>{
  try{const url=new URL(req.url||'/', 'http://localhost');
   if(url.pathname==='/reports/run-1/evidence.png'){res.setHeader('Content-Type','image/png');res.end(await fs.readFile(path.join(root,'model-probe.png')));return;}
   if(url.pathname.startsWith('/api/')){res.setHeader('Content-Type','application/json');
    if(url.pathname==='/api/cases'){res.end(JSON.stringify({items:[{id:'ORD-1',projectId:project.id,projectName:project.name,title:'创建订单并验证库存和付款状态',module:'订单',source:'import',status:'confirmed',script:{status:'ready'},readiness:{eligible:true},relatedCount:1}],page:1,size:50,total:1}));return;}
    if(req.method==='PATCH'&&url.pathname==='/api/projects/orders'){let body='';for await(const chunk of req)body+=chunk;const input=JSON.parse(body);saves.push(input);const {configuration,...fields}=input;Object.assign(project,fields,configuration);res.end(JSON.stringify(project));return;}
    if(req.method==='POST'&&url.pathname==='/api/projects/orders/run'){let body='';for await(const chunk of req)body+=chunk;runs.push(JSON.parse(body));res.end(JSON.stringify(job));return;}
    if(req.method==='POST'&&url.pathname==='/api/projects/empty/explore/run'){let body='';for await(const chunk of req)body+=chunk;explorations.push(JSON.parse(body));res.end(JSON.stringify({id:'explore-1',kind:'explore',status:'queued'}));return;}
    if(url.pathname==='/api/projects/orders/scripts'){res.end(JSON.stringify({cases:Array.from({length:12},(_,i)=>({id:'ORD-'+(i+1),module:'订单',title:'订单用例'})),modules:[{name:'订单',versions:[]}]}));return;}
    const result=url.pathname==='/api/state'?{projects:[project,empty,demo],jobs:[job],model:{}}:url.pathname.endsWith('/overview')?{passRate:33.3,review:{}}:url.pathname==='/api/regression'?{items:[{projectId:project.id,...project,counts:{eligible:12},suites:[]}]}:url.pathname==='/api/records'?{items:[{...job,title:'订单管理 · 冒烟回归',projectName:project.name,at:job.createdAt,scopeLabel:'订单 · 3 条用例'}]}:url.pathname.endsWith('/detail')?{job,report:{baseURL:project.baseURL,results:['passed','failed','blocked'].map((status,i)=>({test:{id:'ORD-'+(i+1),title:['创建订单','取消订单','退款审核'][i],module:'订单'},status,error:status==='failed'?'订单状态未更新':'',attempts:[{steps:[]}]})),unexecuted:[]}}:{cases:[],items:[],modules:[],menus:[],problems:[]};
    if(url.pathname.endsWith('/detail')){
     (result as any).report.results[0].attempts[0].steps=[{id:'open',action:'goto',description:'打开订单',status:'passed'}];
     (result as any).report.results[1].attempts=[{index:0,steps:[{id:'old',action:'click',description:'旧尝试不能混入最新截图',status:'failed',screenshot:'old-attempt.png'}]},{index:1,steps:[
      {id:'create',action:'click',description:'创建订单',status:'passed',screenshot:'evidence.png'},
      {id:'check',action:'assertText',description:'检查订单状态',status:'failed',error:'订单状态未更新',screenshot:'evidence.png'},
      {id:'next',action:'aiAssert',description:'检查付款状态'+ 'LongStepText'.repeat(20),status:'skipped'}]}];
    }
    res.end(JSON.stringify({scenarios:[],sessions:[],skills:[],groups:[],...result}));return;
   }
   const file=path.join(root,url.pathname==='/'?'index.html':url.pathname.slice(1));
   if(!file.startsWith(root+path.sep)){res.writeHead(404).end();return;}
   res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.svg')?'image/svg+xml':'text/html');res.end(await fs.readFile(file));
  }catch{res.writeHead(404).end();}
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const url='http://127.0.0.1:'+(server.address() as any).port;
 const browser=await chromium.launch({channel:'chromium'});
 try{const page=await browser.newPage({viewport:{width:1440,height:1000}});const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  const shots=process.env.RL_PROJECT_REGRESSION_SHOTS;const capture=async(name:string)=>{if(shots){await fs.mkdir(shots,{recursive:true});await page.screenshot({path:path.join(shots,name+'.png'),fullPage:true,animations:'disabled'});}};
  await page.goto(url+'/#/system');await expect(page.locator('.project-row').first()).toContainText('33.3%');await capture('project-list');
  await page.getByRole('link',{name:'项目详情',exact:true}).first().click();
  await expect(page.locator('.project-tools button')).toHaveCount(1);
  await expect(page.locator('[data-view=overview] input[name=exploreAfterCases]')).toHaveCount(0);
  await expect(page.locator('#tabs').getByText('项目设置')).toHaveCount(0);
  await page.locator('#head-actions').getByRole('button',{name:'项目设置',exact:true}).click();
  const settings=page.getByRole('dialog',{name:'项目设置'});
  await expect(settings).toBeVisible();
  await expect(page.locator('[data-view=overview]')).toBeVisible();
  await expect(settings.getByText('登录配置', {exact:true})).toBeVisible();
  await settings.getByText('插件与源码目录').click();
  await settings.getByLabel('授权源码目录').fill('/test/sources');
  await settings.getByText('定时执行',{exact:false}).click();
  await settings.getByLabel('启用定时任务').check();
  await settings.getByLabel('Cron 表达式').fill('0 2 * * *');
  await settings.getByLabel('项目名称').fill('订单管理系统（更新）');
  await settings.getByLabel('系统地址').fill('https://orders.example.test/updated');
  await settings.getByRole('button',{name:'保存项目'}).click();
  await expect(settings).toBeHidden();
  assert.equal(saves.length,1);
  assert.equal(saves[0].name,'订单管理系统（更新）');
  assert.equal(saves[0].baseURL,'https://orders.example.test/updated');
  assert.equal(saves[0].configuration.sourceDir,'/test/sources');
  assert.equal(saves[0].configuration.scheduleEnabled,true);
  assert.equal(saves[0].configuration.cron,'0 2 * * *');
  await page.locator('[data-head=run]').click();
  const run=page.getByRole('dialog',{name:'开始执行'});
  await expect(run).toBeVisible();
  const toggle=run.getByRole('checkbox',{name:'跑完用例后继续探索'});
  await expect(toggle).not.toBeChecked();
  await expect(run.locator('#run-selection')).toHaveText('已选 1 个模块 · 12 条用例');
  await run.getByRole('checkbox',{name:'订单',exact:true}).uncheck();
  await expect(run.getByRole('button',{name:'开始执行'})).toBeDisabled();
  await run.getByRole('checkbox',{name:'订单',exact:true}).check();
  await toggle.check();
  await run.getByRole('button',{name:'开始执行'}).click();
  await expect(run).toBeHidden();
  assert.deepEqual(runs,[{modules:[],exploreAfterCases:true}]);
  await page.locator('[data-head=run]').click();
  await expect(toggle).not.toBeChecked();
  await page.keyboard.press('Escape');
  await expect(run).toBeHidden();
  await page.setViewportSize({width:390,height:844});
  await page.locator('[data-head=run]').click();
  const bounds=await run.boundingBox();
  assert.ok(bounds&&bounds.x>=0&&bounds.x+bounds.width<=390);
  await run.getByRole('button',{name:'取消',exact:true}).click();
  await page.setViewportSize({width:1440,height:1000});
  await page.goto(url+'/#/p/empty/overview');
  await page.locator('[data-head=run]').click();
  const explore=page.getByRole('dialog',{name:'仅 AI 探索'});
  await expect(explore).toBeVisible();
  await expect(explore.getByRole('checkbox',{name:'跑完用例后继续探索'})).toHaveCount(0);
  await expect(explore.locator('#run-selection')).toHaveText('范围：整个系统');
  await explore.getByRole('button',{name:'开始探索',exact:true}).click();
  await expect(page).toHaveURL(/#\/p\/empty\/explore$/);
  assert.deepEqual(explorations,[{modules:[]}]);
  await page.goto(url+'/#/projects/orders/overview');await expect(page.locator('[data-view=overview]')).toBeVisible();await expect(page.locator('#demo')).toHaveCount(0);await capture('project-detail');await capture('t4');
  await page.getByRole('link',{name:'用例库',exact:true}).click();
  await expect(page).toHaveURL(new RegExp('project='+project.id));
  await expect(page.locator('#projects a[aria-current=page]')).toContainText(project.name);
  await capture('library');
  await page.locator('#platform-nav a[href="#/regression"]').click();await expect(page.locator('.regression-history')).toContainText('1 / 1 / 1');await capture('regression');
  await page.getByRole('link',{name:'运行详情',exact:true}).click();await expect(page.locator('#rp')).toContainText('取消订单');await expect(page.locator('#rp')).toContainText('退款审核');await expect(page.locator('#rp .ev .img img')).toBeVisible();await expect(page.locator('#rp .ev .img img')).toHaveJSProperty('naturalWidth',192);await capture('regression-run-detail');
  const detail=page.locator('.rp-detail').filter({has:page.locator('[data-step-id="check"]')});const steps=detail.locator('.rp-case-steps li');
  await expect(steps).toHaveCount(3);await expect(steps.nth(0)).toContainText('1 · 操作');await expect(steps.nth(0)).toContainText('通过');
  await expect(steps.nth(1)).toContainText('2 · 断言');await expect(steps.nth(1)).toContainText('失败');await expect(steps.nth(1)).toContainText('订单状态未更新');await expect(page.locator('.rp-case-steps .st-failed').first()).toBeFocused();
  await expect(steps.nth(2)).toContainText('3 · 断言');await expect(steps.nth(2)).toContainText('跳过');await expect(steps.nth(2)).toContainText('无截图');
  await expect(page.locator('#rp')).not.toContainText('旧尝试不能混入最新截图');await expect(steps.nth(1).locator('a')).toHaveAttribute('href','/reports/run-1/evidence.png');
  const popupPromise=page.waitForEvent('popup');await steps.nth(1).getByRole('link').click();const popup=await popupPromise;await popup.waitForLoadState();assert.ok(popup.url().endsWith('/reports/run-1/evidence.png'));await popup.close();
  await page.locator('[data-rp-open="r:ORD-1"]').click();await expect(page.locator('.rp-detail').first()).toContainText('打开订单');await expect(page.locator('.rp-detail').first()).toContainText('无截图');
  await page.locator('[data-rp-open="r:ORD-3"]').click();await expect(page.locator('.rp-detail').last()).toContainText('本次没有执行步骤');
  const captureSteps=async(name:string)=>{if(shots)await detail.locator('.rp-case-steps').screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});};
  await captureSteps('t6-step-results-desktop');
  await page.setViewportSize({width:390,height:844});await expect(steps.nth(1)).toBeVisible();assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'step report must not overflow');await captureSteps('t6-step-results-mobile');await page.setViewportSize({width:1440,height:1000});
  for(const hash of ['#/chat','#/system','#/library','#/regression']){await page.goto(url+'/'+hash);await expect(page.locator('#platform-nav')).toBeVisible();await expect(page.locator('#projects')).toBeVisible();if(['#/library','#/regression'].includes(hash)){await expect(page.locator('#ch-new')).toBeHidden();await expect(page.locator('#projects [data-open]')).toHaveCount(0);}else await expect(page.locator('#ch-new')).toBeVisible();}
  await t.test('390px project/library/regression contain horizontal overflow',async()=>{
   project.name='订单管理系统-'+ 'LongProjectName'.repeat(8);
   for(const width of [1440,390]){
    await page.setViewportSize({width,height:width===390?844:1000});
    for(const hash of ['system','library','regression']){
     await page.goto(url+'/#/'+hash);await expect(page.locator('#platform-workspace')).not.toHaveAttribute('aria-busy','true');
     await expect(page.locator('#heading')).toHaveText({system:'项目',library:'用例库',regression:'回归'}[hash]!);
     const workspace=page.locator('#platform-workspace');
     await expect(workspace.locator(hash==='system'?'.project-row':'.workspace-table tbody tr').first()).toBeVisible();
     assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,hash+' must not overflow at '+width);
     if(width===390&&hash!=='system'){
      const scroll=await workspace.locator('.workspace-table').first().evaluate(el=>{el.scrollLeft=100;return {width:el.clientWidth,content:el.scrollWidth,left:el.scrollLeft,overflow:getComputedStyle(el).overflowX};});
      assert.ok(scroll.content>scroll.width,hash+' table must be wider than its container');assert.ok(scroll.left>0,hash+' table must scroll inside its container');assert.equal(scroll.overflow,'auto');
      await workspace.locator('.workspace-table').first().evaluate(el=>{el.scrollLeft=0;});
     }
     await capture(hash+'-'+(width===390?'mobile':'desktop'));
    }
   }
  });
  assert.deepEqual(errors,[]);
 }finally{await browser.close();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
