import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {chromium,expect} from '@playwright/test';
import {login} from '../src/login.js';
import {loginConfigSchema} from '../src/login-settings.js';
import {localOcrStatus,ocrPython} from '../src/local-ocr.js';
import {createPlatform} from '../src/platform.js';

// Login page whose captcha changes on every image request; the server accepts only the latest answer.
function captchaSite(image:(answer:string,index:number)=>{type:string;body:string|Buffer}){
 const site={answers:[] as string[],imageRequests:0,submitted:[] as string[],url:''};
 const server=http.createServer(async(req,res)=>{
  if(req.url?.startsWith('/captcha')){const index=site.imageRequests++;const {type,body}=image(site.answers[index]??'00',index);res.writeHead(200,{'Content-Type':type,'Cache-Control':'no-store'});res.end(body);return;}
  if(req.url==='/api/login'){let body='';for await(const b of req)body+=b;const {code}=JSON.parse(body);site.submitted.push(code);const ok=code===site.answers[site.imageRequests-1];res.writeHead(ok?200:400,{'Content-Type':'application/json'});res.end(JSON.stringify(ok?{ok:true}:{message:'验证码不正确'}));return;}
  res.setHeader('Content-Type','text/html; charset=utf-8');res.end(`<input placeholder="账号"><input type="password"><input placeholder="验证码"><img alt="captcha" src="/captcha" style="width:79px;height:29px"><button id="submit">登录</button><script>const img=document.querySelector('img');img.onclick=()=>{img.src='/captcha?'+Date.now()};document.querySelector('#submit').onclick=async()=>{const r=await fetch('/api/login',{method:'POST',body:JSON.stringify({code:document.querySelector('input[placeholder=验证码]').value})});if(r.ok){document.body.innerHTML='<h1>工作台</h1>';}else{const e=document.createElement('div');e.className='ant-message-error';e.textContent=(await r.json()).message;document.body.append(e);}};</script>`);
 });
 return {site,server,start:()=>new Promise<void>(resolve=>server.listen(0,'127.0.0.1',()=>{site.url='http://127.0.0.1:'+(server.address() as any).port;resolve();})),stop:()=>{server.closeAllConnections();return new Promise<void>(resolve=>server.close(()=>resolve()));}};
}
const svg=(answer:string,index:number)=>({type:'image/svg+xml',body:`<svg xmlns="http://www.w3.org/2000/svg" width="158" height="58"><rect width="158" height="58" fill="hsl(${index*67%360} 55% 38%)"/><text x="48" y="40" font-size="32" fill="white">${answer}</text></svg>`});

test('local captcha mode refreshes unusable results before submitting and retries once after a server rejection',{timeout:90000,skip:process.platform==='win32'&&'the stand-in recognizer is a shebang script'},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'local-ocr-'));const fake=path.join(dir,'python.mjs'),queueFile=path.join(dir,'queue.json'),callsFile=path.join(dir,'calls.jsonl');
 // Stand-in for .venv-ocr/bin/python: answers from a queue and records what it received.
 await fs.writeFile(fake,`#!${process.execPath}
import fs from 'node:fs';
const chunks=[];for await(const chunk of process.stdin)chunks.push(chunk);const image=Buffer.concat(chunks);
const queue=JSON.parse(fs.readFileSync(${JSON.stringify(queueFile)},'utf8'));const text=queue.shift();fs.writeFileSync(${JSON.stringify(queueFile)},JSON.stringify(queue));
fs.appendFileSync(${JSON.stringify(callsFile)},JSON.stringify({args:process.argv.slice(2),png:image.subarray(1,4).toString(),width:image.readUInt32BE(16),env:Object.keys(process.env)})+'\\n');
process.stdout.write(JSON.stringify({text}));
`,{mode:0o755});
 const {site,start,stop}=captchaSite(svg);await start();const browser=await chromium.launch({headless:true,channel:'chromium'});
 const password='local-ocr-private-password';const config=loginConfigSchema.parse({enabled:true,username:'tester',captchaMode:'local',captchaCharset:'digits',captchaLength:2});
 const run=async(answers:string[],ocr:string[],python=fake)=>{
  site.answers=answers;site.imageRequests=0;site.submitted=[];await fs.writeFile(queueFile,JSON.stringify(ocr));await fs.rm(callsFile,{force:true});
  const events:any[]=[];const page=await browser.newPage();let error='';
  // No vision model is configured: local mode must not need one. The model key only checks that secrets stay out of the recognizer.
  try{await login(page,config,site.url,async()=>{},{PATH:process.env.PATH,REGRESSION_LOGIN_PASSWORD:password,MIDSCENE_MODEL_API_KEY:'model-private-key',OCR_PYTHON:python},e=>events.push(e));}catch(e){error=String(e);}finally{await page.close();}
  const calls=(await fs.readFile(callsFile,'utf8').catch(()=>'')).split('\n').filter(Boolean).map(line=>JSON.parse(line));
  return {error,events,calls,submitted:[...site.submitted],imageRequests:site.imageRequests};
 };
 const leaks=(events:any[],values:string[])=>events.filter(e=>Object.values(e).some(v=>typeof v==='string'&&values.includes(v)));
 try{
  // A wrong-length result is never typed in: refresh, read again, then submit once.
  let r=await run(['37','52'],['370','52']);
  assert.equal(r.error,'');assert.deepEqual(r.submitted,['52']);assert.equal(r.calls.length,2);assert.equal(r.imageRequests,2);
  assert.deepEqual(r.calls[0].args.slice(-2),['--charset','digits']);assert.equal(r.calls[0].png,'PNG');assert.equal(r.calls[0].width,158);
  assert.ok(!r.calls[0].env.includes('REGRESSION_LOGIN_PASSWORD')&&!r.calls[0].env.includes('MIDSCENE_MODEL_API_KEY'));
  const invalid=r.events.find(e=>e.stage==='captcha-invalid');assert.deepEqual([invalid.reason,invalid.characterCount,invalid.expectedLength],['length',3,2]);
  assert.ok(r.events.some(e=>e.stage==='captcha-refresh'&&e.reason==='invalid-result'));assert.ok(r.events.some(e=>e.stage==='captcha-recognizing'&&e.engine==='ddddocr'));
  assert.deepEqual(leaks(r.events,['370','52',password]),[]);
  // Three unusable results stop before any submission.
  r=await run(['11','22','33'],['ab','1','12345']);
  assert.match(r.error,/本地识别连续 3 次结果不符合「数字、2 位」，已停止，未提交验证码/);assert.deepEqual(r.submitted,[]);assert.equal(r.calls.length,3);assert.equal(r.imageRequests,3);
  assert.deepEqual(r.events.filter(e=>e.stage==='captcha-invalid').map(e=>e.reason),['charset','length','length']);
  // A well-formed code the server rejects: refresh and retry once, as in model mode.
  r=await run(['48','63'],['84','63']);
  assert.equal(r.error,'');assert.deepEqual(r.submitted,['84','63']);assert.ok(r.events.some(e=>e.stage==='captcha-rejected'));
  r=await run(['10','20'],['01','02']);
  assert.match(r.error,/验证码不正确（原图识别并刷新重试后仍未通过）/);assert.deepEqual(r.submitted,['01','02']);assert.ok(!r.error.includes('01')&&!r.error.includes('02'));
  // Missing environment: a clear instruction, nothing submitted.
  r=await run(['10'],[],path.join(dir,'missing','python'));
  assert.match(r.error,/本地验证码识别环境未安装：请在服务目录执行 npm run setup:ocr/);assert.deepEqual(r.submitted,[]);
 }finally{await browser.close();await stop();await fs.rm(dir,{recursive:true,force:true});}
});

test('real ddddocr reads native captcha pixels during login',{timeout:60000,skip:!existsSync(ocrPython())&&'本地识别环境未安装：npm run setup:ocr'},async()=>{
 // Pillow's embedded font renders the sample identically on every machine.
 const render=(text:string)=>execFileSync(ocrPython(),['-I','-c','import io,sys\nfrom PIL import Image,ImageDraw,ImageFont\nc=Image.new("RGB",(158,58),"white")\nImageDraw.Draw(c).text((48,4),sys.argv[1],fill="black",font=ImageFont.load_default(size=40))\nb=io.BytesIO();c.save(b,"PNG");sys.stdout.buffer.write(b.getvalue())',text]);
 const {site,start,stop}=captchaSite(answer=>({type:'image/png',body:render(answer)}));await start();const browser=await chromium.launch({headless:true,channel:'chromium'});
 try{
  const status=await localOcrStatus();assert.equal(status.installed,true,status.message);assert.match(status.version!,/^ddddocr 1\.6\.1 /);
  site.answers=['58','31'];const events:any[]=[];const page=await browser.newPage();
  await login(page,loginConfigSchema.parse({enabled:true,username:'tester',captchaMode:'local',captchaCharset:'digits',captchaLength:2}),site.url,async()=>{},{PATH:process.env.PATH,REGRESSION_LOGIN_PASSWORD:'private-pw',...(process.env.OCR_PYTHON?{OCR_PYTHON:process.env.OCR_PYTHON}:{})},e=>events.push(e));
  assert.deepEqual(site.submitted,['58']);assert.ok(events.some(e=>e.stage==='captcha-ready'&&e.characterCount===2));assert.ok(!events.some(e=>e.stage==='captcha-invalid'));
 }finally{await browser.close();await stop();}
});

test('login settings UI saves the local captcha mode with charset, length and environment status',{timeout:60000},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'local-ocr-ui-'));const old=process.env.PLATFORM_TOKEN;delete process.env.PLATFORM_TOKEN;
 const app=await createPlatform({dataDir:dir,port:0});const browser=await chromium.launch({headless:true,channel:'chromium'});
 const login=async()=>((await (await fetch(app.url+'/api/state')).json()) as any).projects[0]?.login;
 try{
  const page=await browser.newPage({viewport:{width:1280,height:1000}});const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));await page.goto(app.url+'/#/new');
  await page.locator('[name=name]').fill('本地识别验证');await page.locator('[name=baseURL]').fill('http://127.0.0.1:9/');
  const openSettings=()=>page.getByRole('button',{name:'项目设置',exact:true}).click();
  const saveSettings=async()=>{
   await page.getByRole('button',{name:'保存项目',exact:true}).click();
   await expect(page.locator('#project-dialog')).toBeHidden();
  };
  await page.locator('[name=loginEnabled]').check();
  await page.locator('[name=loginUsername]').fill('tester');await page.locator('[name=loginPassword]').fill('ui-private-password');
  await expect(page.locator('#captcha-local-fields')).toBeHidden();await page.locator('label:has(> input[name=captchaMode][value=local])').click();
  await expect(page.locator('#captcha-local-fields')).toBeVisible();await expect(page.locator('#fixed-code-field')).toBeHidden();await expect(page.locator('#captcha-model-note')).toBeHidden();
  const status=await (await fetch(app.url+'/api/local-ocr')).json() as any;assert.equal(typeof status.installed,'boolean');
  await expect(page.locator('#local-ocr-status')).toHaveAttribute('data-state',status.installed?'ready':'missing');
  if(!status.installed)await expect(page.locator('#local-ocr-status code')).toHaveText('npm run setup:ocr');
  await page.locator('[name=loginCaptchaCharset]').selectOption('digits');await page.locator('[name=loginCaptchaLength]').fill('0');await page.getByRole('button',{name:'保存项目',exact:true}).click();
  await expect(page.locator('#project-dialog-error')).toContainText('验证码位数请填写 1 到 12 的整数');assert.equal(await login(),undefined);
  await page.locator('[name=loginCaptchaLength]').fill('2');await expect(page.locator('#login-summary')).toHaveText('本地识别 · 数字 · 2 位');
  await saveSettings();await openSettings();
  let saved=await login();assert.deepEqual([saved.captchaMode,saved.captchaCharset,saved.captchaLength,saved.hasPassword],['local','digits',2,true]);
  await page.reload();await openSettings();await expect(page.locator('[name=captchaMode][value=local]')).toBeChecked();await expect(page.locator('[name=loginCaptchaCharset]')).toHaveValue('digits');await expect(page.locator('[name=loginCaptchaLength]')).toHaveValue('2');
  // Clearing the length turns the length check off; switching modes keeps the local settings for later.
  await page.locator('[name=loginCaptchaLength]').fill('');await saveSettings();await openSettings();
  saved=await login();assert.equal(saved.captchaLength,undefined);assert.equal(saved.captchaCharset,'digits');
  await page.locator('label:has(> input[name=captchaMode][value=model])').click();await expect(page.locator('#captcha-local-fields')).toBeHidden();await saveSettings();await openSettings();
  saved=await login();assert.deepEqual([saved.captchaMode,saved.captchaCharset],['model','digits']);
  await page.locator('label:has(> input[name=captchaMode][value=local])').click();await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  assert.equal(await page.evaluate(()=>getComputedStyle(document.querySelector('.seg3')!).gridTemplateColumns.split(' ').length),1);assert.deepEqual(errors,[]);
 }finally{await browser.close();await app.close();await fs.rm(dir,{recursive:true,force:true});if(old===undefined)delete process.env.PLATFORM_TOKEN;else process.env.PLATFORM_TOKEN=old;}
});
