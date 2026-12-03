import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {chromium,expect} from '@playwright/test';
import {createPlatform} from '../src/platform.js';
test('model dialog saves secrets privately, probes capabilities, applies to workers and survives restart',{timeout:60000},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'regression-model-settings-'));
 const saved={PLATFORM_TOKEN:process.env.PLATFORM_TOKEN,MODEL_BASE_URL:process.env.MODEL_BASE_URL,MODEL_NAME:process.env.MODEL_NAME,MIDSCENE_MODEL_NAME:process.env.MIDSCENE_MODEL_NAME};
 process.env.PLATFORM_TOKEN='settings-test-token';delete process.env.MODEL_BASE_URL;delete process.env.MODEL_NAME;delete process.env.MIDSCENE_MODEL_NAME;
 const key='fixture-private-api-key';let generationCalls=0,visionCalls=0,listCalls=0;const plans=JSON.parse(await fs.readFile('examples/demo-plans.json','utf8'));
 for(const plan of Object.values(plans) as any[])for(const step of plan.steps)if(step.action==='goto'&&step.value==='/')step.value='/demo-target';
 const gateway=http.createServer(async(req,res)=>{
  if(req.headers.authorization!=='Bearer '+key){res.writeHead(401);res.end('Unauthorized');return;}
  if(req.method==='GET'){
   if(req.url==='/v1/empty/models'){res.setHeader('content-type','application/json');res.end(JSON.stringify({data:[]}));return;}
   if(req.url==='/v1/missing/models'){res.writeHead(404);res.end('Not Found');return;}
   listCalls++;res.setHeader('content-type','application/json');res.end(JSON.stringify({data:[{id:'fixture-vision'},{id:'fixture-planner'},{id:'fixture-planner'},null,{name:'other-model'}]}));return;
  }
  let body='';for await(const chunk of req)body+=chunk;const payload=JSON.parse(body);const content=payload.messages[1].content;
  let answer:any={result:12};if(Array.isArray(content)){visionCalls++;assert.ok(content.some((c:any)=>c.type==='image_url'&&c.image_url.url.startsWith('data:image/png;base64,')));answer={background:'blue',shape:'square',color:'yellow'};}
  else if(content.includes('Every expectation ID MUST')){generationCalls++;const input=JSON.parse(content.slice(content.indexOf('\n')+1));answer=plans[input.test.id];}
  res.setHeader('content-type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(answer)}}]}));
 });
 await new Promise<void>(resolve=>gateway.listen(0,'127.0.0.1',resolve));const gatewayURL='http://127.0.0.1:'+(gateway.address() as any).port+'/v1';
 let app=await createPlatform({dataDir:dir,port:0});const browser=await chromium.launch({headless:true,channel:'chromium'});const page=await browser.newPage({viewport:{width:1280,height:900}});const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 const auth={Authorization:'Bearer settings-test-token','Content-Type':'application/json'};
 const get=async(route:string)=>{const r=await fetch(app.url+route,{headers:auth});assert.equal(r.status,200);return r.json() as Promise<any>;};
 const put=async(settings:any)=>{const r=await fetch(app.url+'/api/model-settings',{method:'PUT',headers:auth,body:JSON.stringify(settings)});assert.equal(r.status,200);return r.json() as Promise<any>;};
 const settings={planner:{baseURL:gatewayURL,model:'fixture-planner',apiKey:key,family:'',timeoutMs:10000},vision:{baseURL:gatewayURL,model:'fixture-vision',apiKey:key,family:'gpt-5',timeoutMs:10000}};
 try{
  assert.equal((await fetch(app.url+'/api/model-settings')).status,401);
  await page.goto(app.url);await page.locator('#token').fill('settings-test-token');await page.getByRole('button',{name:'进入工作台'}).click();await expect(page.locator('#auth')).toBeHidden();
  await page.goto(app.url+'/#/settings');
  const globalSettings=page.getByRole('dialog',{name:'全局设置'});
  const openSettings=page.locator('#global-settings-trigger');
  await expect(globalSettings).toBeVisible();
  await expect(page).toHaveURL(/#\/chat$/);
  await page.locator('[name=plannerBaseURL]').fill(gatewayURL+'/chat/completions');await page.locator('[name=plannerKey]').fill(key);
  await page.locator('[data-get-models=planner]').click();await expect(page.locator('#planner-model-list')).toBeVisible();await expect(page.locator('#planner-model-list-status')).toContainText('3 个模型');await page.locator('[name=plannerModel]').fill('planner');await expect(page.locator('#planner-model-options [role=option]')).toHaveCount(1);await page.getByRole('option',{name:'fixture-planner',exact:true}).click();await expect(page.locator('#planner-model-list')).toBeHidden();
  await page.locator('[data-toggle-models=planner]').click();await expect(page.locator('#planner-model-list')).toBeVisible();await page.keyboard.press('Escape');await expect(page.locator('#planner-model-list')).toBeHidden();await expect(page.locator('#model-settings')).toBeVisible();
  await page.locator('[data-toggle-models=planner]').click();await page.locator('[name=plannerBaseURL]').click();await expect(page.locator('#planner-model-list')).toBeHidden();
  await page.locator('[name=plannerModel]').focus();await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');await expect(page.locator('#planner-model-list')).toBeHidden();await expect(page.locator('[name=plannerModel]')).toHaveValue(settings.planner.model);
  assert.equal((await get('/api/model-settings')).planner.hasApiKey,false);
  await page.getByRole('button',{name:'测试规划模型'}).click();await expect(page.locator('#planner-test-result')).toContainText('测试通过');
  // Testing a draft does not save submitted credentials.
  assert.equal((await get('/api/model-settings')).planner.hasApiKey,false);
  await page.getByRole('button',{name:'保存模型配置',exact:true}).click();await expect(page.locator('#model-settings-message')).toContainText('已保存');
  assert.equal(await page.locator('[name=plannerKey]').inputValue(),'');
  let masked=await get('/api/model-settings');assert.equal(masked.planner.hasApiKey,true);assert.equal(masked.planner.baseURL,gatewayURL);assert.equal(masked.planner.test.ok,true);assert.ok(!JSON.stringify(masked).includes(key));assert.equal((await fs.stat(path.join(dir,'model-settings.json'))).mode&0o777,0o600);
  await page.getByRole('button',{name:'关闭全局设置'}).click();await openSettings.click();await expect(page.locator('[name=plannerKey]')).toHaveValue('');
  await page.locator('[data-get-models=planner]').click();await expect(page.locator('#planner-model-list-status')).toContainText('3 个模型');
  await page.locator('[name=visionBaseURL]').fill(gatewayURL);await page.locator('[name=visionKey]').fill(key);
  await page.locator('[data-get-models=vision]').click();await expect(page.locator('#vision-model-list')).toBeVisible();await page.getByRole('option',{name:'fixture-vision',exact:true}).click();await expect(page.locator('#vision-model-list')).toBeHidden();await expect(page.locator('[name=visionModel]')).toHaveValue(settings.vision.model);await page.locator('[name=visionFamily]').fill('gpt-5');assert.equal(listCalls,3);
  await page.getByRole('button',{name:'测试视觉模型'}).click();await expect(page.locator('#vision-test-result')).toContainText('图片理解测试通过');
  await page.getByRole('button',{name:'保存模型配置',exact:true}).click();await expect(page.locator('#model-settings-message')).toContainText('已保存');assert.equal(visionCalls,1);
  masked=await get('/api/model-settings');assert.equal(masked.vision.test.ok,true);assert.ok(!JSON.stringify(masked).includes(key));assert.equal((await get('/api/state')).model.planner,true);
  const denied=await fetch(app.url+'/api/model-settings/models',{method:'POST',headers:auth,body:JSON.stringify({role:'planner',settings:{...settings.planner,model:'',apiKey:'incorrect-key'}})});assert.equal(denied.status,400);assert.match((await denied.json() as any).error,/401/);
  const missing=await fetch(app.url+'/api/model-settings/models',{method:'POST',headers:auth,body:JSON.stringify({role:'vision',settings:{...settings.vision,baseURL:gatewayURL+'/missing',model:'',family:''}})});assert.equal(missing.status,400);assert.match((await missing.json() as any).error,/手动填写/);
  const empty=await fetch(app.url+'/api/model-settings/models',{method:'POST',headers:auth,body:JSON.stringify({role:'planner',settings:{...settings.planner,baseURL:gatewayURL+'/empty',model:''}})});assert.equal(empty.status,200);assert.deepEqual((await empty.json() as any).models,[]);
  // Omitted/blank secret fields retain keys; deliberate clearing removes one.
  await put({planner:{...settings.planner,apiKey:''},vision:{...settings.vision,apiKey:''}});
  const bad=await fetch(app.url+'/api/model-settings/test',{method:'POST',headers:auth,body:JSON.stringify({role:'planner',settings:{...settings,planner:{...settings.planner,apiKey:'wrong-key'}}})});assert.equal(bad.status,200);const rejected=await bad.json() as any;assert.equal(rejected.ok,false);assert.match(rejected.message,/401/);assert.ok(!JSON.stringify(rejected).includes(key));
  assert.equal((await get('/api/model-settings')).planner.hasApiKey,true);
  await put({planner:{...settings.planner,apiKey:'',clearApiKey:true},vision:{...settings.vision,apiKey:''}});assert.equal((await get('/api/model-settings')).planner.hasApiKey,false);await put(settings);
  // Saved settings must reach a real runner subprocess without service restart.
  const created=await fetch(app.url+'/api/projects',{method:'POST',headers:auth,body:JSON.stringify({name:'模型配置执行验证',baseURL:app.url+'/demo-target',scriptEngine:'steps',executor:'steps'})});const p=await created.json() as any;
  const upload=await fetch(app.url+'/api/projects/'+p.id+'/cases',{method:'POST',headers:{Authorization:auth.Authorization,'Content-Type':'application/octet-stream'},body:await fs.readFile('examples/cases.xlsx')});assert.equal(upload.status,200);
  const queued=await fetch(app.url+'/api/projects/'+p.id+'/run',{method:'POST',headers:auth,body:JSON.stringify({modules:['校验']})});assert.equal(queued.status,202);
  await expect.poll(async()=>(await get('/api/state')).jobs[0]?.status,{timeout:20000}).toBe('passed');assert.ok(generationCalls>0);
  await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);assert.equal(await page.locator('#model-settings').evaluate(el=>el.scrollWidth<=el.clientWidth),true);
  // Closing stays available during a pending request; late results cannot reopen the picker.
  await page.setViewportSize({width:1280,height:900});
  let release!:()=>void;const delayed=new Promise<void>(resolve=>release=resolve);
  await page.route('**/api/model-settings/models',async route=>{await delayed;try{await route.fulfill({json:{models:['late-model']}});}catch{/* Request was cancelled by closing. */}});
  await page.locator('[data-get-models=planner]').click();await expect(page.locator('[data-get-models=planner]')).toHaveText('获取中…');
  await page.getByRole('button',{name:'关闭全局设置'}).click();await expect(page.locator('#model-settings')).toBeHidden();
  await openSettings.click();await expect(page.locator('#model-settings')).toBeVisible();release();
  await expect(page.locator('#planner-model-list')).toBeHidden();await expect(page.locator('[data-get-models=planner]')).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(globalSettings).toBeHidden();
  await expect(openSettings).toBeFocused();
  await app.close();app=await createPlatform({dataDir:dir,port:0});masked=await get('/api/model-settings');assert.equal(masked.planner.model,'fixture-planner');assert.equal(masked.planner.hasApiKey,true);assert.equal(masked.vision.hasApiKey,true);assert.ok(!JSON.stringify(masked).includes(key));assert.deepEqual(errors,[]);
 }finally{await browser.close();await app.close();gateway.close();for(const[k,v]of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}await fs.rm(dir,{recursive:true,force:true});}
});
