import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import {chromium,expect} from '@playwright/test';

test('demo entry loads once, retries errors and links to the seeded project and run',{timeout:60000},async()=>{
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
  const projects:any[]=[];let calls=0,release:(()=>void)|undefined;
  const project={id:'seeded',name:'演示系统',baseURL:'https://example.test',caseCount:3,modules:['任务']};
  await page.route('**/api/**',async r=>{
   const p=new URL(r.request().url()).pathname;
   if(p==='/api/demo/seed'){
    assert.equal(r.request().method(),'POST');calls++;
    if(calls===1){await new Promise<void>(resolve=>{release=resolve;});await r.fulfill({status:503,json:{error:'演示数据暂时不可用'}});return;}
    if(!projects.length)projects.push(project);
    await r.fulfill({status:calls===2?201:200,json:{...project,...(calls===2?{jobId:'run-1'}:{})}});return;
   }
   await r.fulfill({json:p==='/api/state'?{projects,jobs:[],model:{}}:{}});
  });
  await page.goto(`http://127.0.0.1:${(server.address() as any).port}/#/system`);
  await expect(page.locator('#platform-workspace .ui-empty')).toContainText('还没有项目');
  const entry=page.locator('[data-demo-seed]');await expect(entry).toHaveText('运行示例项目');
  await fs.mkdir('/tmp/rl-t7fe-shots',{recursive:true});await page.screenshot({path:'/tmp/rl-t7fe-shots/demo-entry.png',fullPage:true});
  await entry.click();await expect(entry).toBeDisabled();await expect(entry).toHaveText('正在加载演示数据…');
  await entry.evaluate(el=>(el as HTMLButtonElement).click());assert.equal(calls,1);
  await expect.poll(()=>!!release).toBe(true);release!();
  await expect(page.locator('.demo-seed-entry [role=alert]')).toContainText('演示数据暂时不可用');await expect(entry).toBeEnabled();
  await entry.click();await expect(page.locator('.project-row')).toContainText('演示系统');
  await expect(page.locator('#toast')).toHaveText('演示数据已就绪，正在跑一遍回归');
  await expect(page.getByRole('link',{name:'进入项目',exact:true})).toHaveAttribute('href','#/p/seeded/overview');
  await expect(page.getByRole('link',{name:'查看回归运行',exact:true})).toHaveAttribute('href','#/p/seeded/run/run-1');
  await expect(entry).toHaveCount(0);await page.reload();
  await expect(page.locator('.project-row')).toHaveCount(1);await expect(entry).toHaveCount(0);assert.equal(calls,2);
 }finally{await browser.close();await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
});
