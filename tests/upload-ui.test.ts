import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {chromium,expect} from '@playwright/test';
import {createPlatform} from '../src/platform.js';

test('upload button opens picker after project creation and from demo; import feedback survives refresh',{timeout:30000},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'regression-upload-ui-'));
 const savedToken=process.env.PLATFORM_TOKEN;delete process.env.PLATFORM_TOKEN;
 const app=await createPlatform({dataDir:dir,port:0});const browser=await chromium.launch({headless:true,channel:'chromium'});
 try{
  const page=await browser.newPage();const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  const state=async()=>await (await fetch(app.url+'/api/state')).json() as any;
  const chooseFile=async(sel='#select-file')=>{const chooser=page.waitForEvent('filechooser');await page.locator(sel).first().click();return await chooser;};
  await page.goto(app.url+'/#/new');
  await expect(page.getByRole('dialog',{name:'新建测试项目'})).toBeVisible();
  assert.equal((await state()).projects.length,0);
  await page.locator('#project-form [name=name]').fill('用例上传验证');
  await page.locator('#project-form [name=baseURL]').fill(app.url+'/demo-target');
  await page.locator('#save-project').click();
  await page.locator('#tabs a',{hasText:'测试用例'}).click();
  await (await chooseFile()).setFiles('examples/cases.xlsx');
  await expect(page.locator('#case-count')).toContainText('3 条用例');await expect(page.locator('#wb-table')).toContainText('新增任务');await expect(page.locator('#select-file')).toBeEnabled();
  // Actual click opens the picker for an existing project too; errors remain after periodic refresh.
  await (await chooseFile()).setFiles({name:'broken.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:Buffer.from('invalid excel')});
  await expect(page.locator('#import-note')).toContainText('导入失败');await page.waitForTimeout(2700);await expect(page.locator('#import-note')).toContainText('导入失败');await expect(page.locator('#select-file')).toBeEnabled();
  await (await chooseFile()).setFiles('examples/cases.xlsx');await expect(page.locator('#import-note')).toContainText('已导入 3 条用例');
  const demo=await (await fetch(app.url+'/api/demo',{method:'POST'})).json() as any;
  await page.reload();await page.goto(app.url+'/#/p/'+demo.id+'/overview');await page.locator('#tabs a',{hasText:'测试用例'}).click();await expect(page.locator('#select-file')).toBeEnabled();await expect(page.locator('#select-file')).toHaveText('上传我的用例');
  await (await chooseFile()).setFiles('examples/cases.xlsx');await expect(page.locator('#project-file-note')).toContainText('保存后导入');await expect(page.locator('[name=name]')).toBeEnabled();
  await page.locator('[name=name]').fill('我的实际项目');await page.locator('[name=baseURL]').fill(app.url+'/demo-target');await page.locator('#save-project').click();await expect(page.locator('#heading')).toHaveText('我的实际项目');await expect(page.locator('#import-note')).toContainText('已导入 3 条用例');
  const final=await state();assert.equal(final.projects.length,3);assert.equal(final.projects.find((p:any)=>p.id===demo.id).demo,true);assert.equal(final.projects.find((p:any)=>p.name==='我的实际项目').caseCount,3);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();await app.close();await fs.rm(dir,{recursive:true,force:true});if(savedToken===undefined)delete process.env.PLATFORM_TOKEN;else process.env.PLATFORM_TOKEN=savedToken;}
});
