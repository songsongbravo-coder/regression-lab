import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import {chromium,expect} from '@playwright/test';

test('unified list states: loading, empty actions, error retry and narrow layout',{timeout:45000},async()=>{
 const server=http.createServer(async(req,res)=>{
  const name=req.url==='/'?'index.html':req.url!.slice(1);
  if(!/^(index\.html|[a-z-]+\.js|style\.css|favicon\.svg)$/.test(name)){res.writeHead(404).end();return;}
  res.setHeader('Content-Type',name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':'text/html');
  res.end(await fs.readFile(path.resolve('web',name)));
 });
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const browser=await chromium.launch({channel:'chromium'});
 try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}});
  const projects:any[]=[];let failLibrary=true,failChat=true,release:(()=>void)|undefined;
  await page.route('**/api/**',async r=>{
   const p=new URL(r.request().url()).pathname;
   if(p==='/api/cases'&&failLibrary){await new Promise<void>(resolve=>{release=resolve;});await r.fulfill({status:503,json:{error:'用例读取失败'}});return;}
   if(p==='/api/chat'&&failChat){await r.fulfill({status:503,json:{error:'历史读取失败'}});return;}
   const data=p==='/api/state'?{projects,jobs:[],model:{}}:p==='/api/chat'?{sessions:[]}:p.endsWith('/skills')?{skills:[]}:p.endsWith('/tools')?{groups:{chat:[],pw:[]}}:p.endsWith('/scripts')?{plans:[],scripts:[],modules:[],cases:[]}:{items:[],total:0};
   await r.fulfill({json:data});
  });
  const url=`http://127.0.0.1:${(server.address() as any).port}`;
  await page.goto(url+'/#/system');
  await expect(page.locator('#platform-workspace .ui-empty')).toContainText('还没有项目');
  await fs.mkdir('/tmp/rl-polish1-shots',{recursive:true});
  await page.screenshot({path:'/tmp/rl-polish1-shots/empty.png',fullPage:true});
  await expect(page.locator('.ui-empty .btn')).toHaveAttribute('href','#/new');
  await page.locator('#platform-nav a[href="#/library"]').click();
  await expect(page.locator('#platform-workspace [role=status]')).toHaveText('加载中…');
  await expect(page.locator('#platform-workspace .ui-empty')).toHaveCount(0);
  await expect.poll(()=>!!release).toBe(true);release!();
  await expect(page.locator('#platform-workspace [role=alert]')).toContainText('用例读取失败');
  failLibrary=false;await page.locator('#platform-workspace').getByRole('button',{name:'重试',exact:true}).click();
  await expect(page.locator('#platform-workspace .ui-empty')).toContainText('没有找到符合条件的用例');
  await page.getByRole('button',{name:'清除筛选',exact:true}).click();
  await expect(page.locator('#platform-workspace .ui-empty')).toBeVisible();
  await page.locator('#platform-nav a[href="#/regression"]').click();
  await expect(page.locator('.regression-history .ui-empty')).toContainText('还没有回归运行记录');
  await page.goto(url+'/#/chat');
  await expect(page.locator('#ch-sessions [role=alert]')).toContainText('历史读取失败');
  failChat=false;await page.locator('#ch-sessions').getByRole('button',{name:'重试'}).click();
  await expect(page.locator('#ch-sessions .ui-empty')).toContainText('还没有对话');
  await page.getByRole('button',{name:'新建对话',exact:true}).click();
  await expect(page.locator('#ch-input')).toBeFocused();
  projects.push({id:'empty',name:'空项目',baseURL:'https://example.test',modules:[],caseCount:0});
  await page.reload();
  // Route only after startup has loaded the new project, otherwise applyRoute redirects to /new.
  await expect(page.locator('#projects [data-project="empty"]')).toBeAttached({timeout:30000});
  await page.goto(url+'/#/p/empty/cases');
  await expect(page.locator('#case-preview .ui-empty')).toContainText('项目里还没有用例',{timeout:15000});
  for(const hash of ['#/system','#/library','#/regression','#/chat','#/p/empty/cases']){
   await page.setViewportSize({width:390,height:844});await page.goto(url+'/'+hash);
   if(hash==='#/system')await expect(page.locator('.project-row')).toBeVisible();
   else if(hash==='#/chat')await expect(page.locator('#ch-input')).toBeVisible();
   else await expect(page.locator('.view:visible .ui-empty').first()).toBeVisible();
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,hash);
  }
 }finally{await browser.close();await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
});
