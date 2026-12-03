import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {existsSync,readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {chromium,expect} from '@playwright/test';
import {login} from '../src/login.js';
import {loginConfigSchema} from '../src/login-settings.js';
import {parseArithmetic} from '../src/arithmetic.js';
import {ocrPython} from '../src/local-ocr.js';
import {createPlatform} from '../src/platform.js';

test('arithmetic questions parse common OCR misreads and are solved by the platform',()=>{
 const solve=(text:string,digits:1|2=1)=>parseArithmetic(text,digits)?.answer;
 // The "= ?" tail is ignored even when OCR reads it as digits: real poc captchas read 2-8=? as "2-89" and 8x2=? as "8x29".
 for(const [text,answer] of [['2-89',-6],['8x29',16],['6-2=?',4],['6－2＝？',4],['2x6=',12],['1+2=？',3],['7-3-？',4],['1x2？',2],['5+9-',14],['8÷2=?',4],['8/2=?',4],['4一2=?',2],['3十4=?',7],['6 - 2 = ?',4],['3*4=?',12],['9×9=',81],['4-2=2',2],['6-2=?5',4],['7-3-2',4],['3x5->',15]] as const)assert.equal(solve(text),answer,text);
 // A dropped operator, a second operator, a too-long first number, a non-integer quotient or division by zero is never answered.
 for(const text of ['009','72=3','88=>','862','1+2+3=?','1+2×3','12+3=?','7÷2=?','8/0=?','','abc'])assert.equal(solve(text),undefined,text);
 // Two-digit questions are opt-in; their tail is ignored the same way.
 for(const [text,answer] of [['12+30=?',42],['12+309',42],['99×10=',990]] as const)assert.equal(solve(text,2),answer,text);
 for(const text of ['2-8=?','12+3+4=?'])assert.equal(solve(text,2),undefined,text);
});

test('real arithmetic captchas from the poc system: ddddocr readings are answered or refreshed correctly',{skip:!existsSync(ocrPython())&&'本地识别环境未安装：npm run setup:ocr'},()=>{
 const read=(file:string)=>JSON.parse(execFileSync(ocrPython(),['-I','ocr/recognize.py','--charset','arithmetic'],{input:readFileSync(path.join('tests/fixtures/arithmetic-captcha',file))}).toString()).text as string;
 assert.equal(parseArithmetic(read('2-minus-8.png'))?.answer,-6);
 assert.equal(parseArithmetic(read('8-times-2.png'))?.answer,16);
 // 0 + 0 = ? loses its plus sign: it is refreshed, never answered.
 assert.equal(parseArithmetic(read('0-plus-0.png')),undefined);
});

// Login page whose captcha shows a new question on every image request; only the latest answer is accepted.
function arithmeticSite(questions:string[],render:(question:string)=>{type:string;body:string|Buffer}){
 const site={requests:0,submitted:[] as string[],url:''};
 const answer=(q:string)=>String(parseArithmetic(q)!.answer);
 const server=http.createServer(async(req,res)=>{
  if(req.url?.startsWith('/captcha')){const q=questions[Math.min(site.requests++,questions.length-1)];const {type,body}=render(q);res.writeHead(200,{'Content-Type':type,'Cache-Control':'no-store'});res.end(body);return;}
  if(req.url==='/api/login'){let body='';for await(const b of req)body+=b;const {code}=JSON.parse(body);site.submitted.push(code);const ok=code===answer(questions[Math.min(site.requests,questions.length)-1]);res.writeHead(ok?200:400,{'Content-Type':'application/json'});res.end(JSON.stringify(ok?{ok:true}:{message:'验证码不正确'}));return;}
  res.setHeader('Content-Type','text/html; charset=utf-8');res.end(`<input placeholder="账号"><input type="password"><input placeholder="请输入验证码!"><img alt="captcha" src="/captcha" style="width:79px;height:29px"><button id="submit">登 录</button><script>const img=document.querySelector('img');img.onclick=()=>{img.src='/captcha?'+Date.now()};document.querySelector('#submit').onclick=async()=>{const r=await fetch('/api/login',{method:'POST',body:JSON.stringify({code:document.querySelector('input[placeholder="请输入验证码!"]').value})});if(r.ok){document.body.innerHTML='<h1>工作台</h1>';}else{const e=document.createElement('div');e.className='ant-message-error';e.textContent=(await r.json()).message;document.body.append(e);}};</script>`);
 });
 return {site,start:()=>new Promise<void>(resolve=>server.listen(0,'127.0.0.1',()=>{site.url='http://127.0.0.1:'+(server.address() as any).port;resolve();})),stop:()=>{server.closeAllConnections();return new Promise<void>(resolve=>server.close(()=>resolve()));}};
}
const svg=(q:string)=>({type:'image/svg+xml',body:`<svg xmlns="http://www.w3.org/2000/svg" width="158" height="58"><rect width="158" height="58" fill="white"/><text x="20" y="40" font-size="30" fill="#2a7">${q.replace(/</g,'&lt;')}</text></svg>`});
const config=(captchaMode:'local'|'model')=>loginConfigSchema.parse({enabled:true,username:'tester',captchaMode,captchaType:'arithmetic',captchaCharset:'digits',captchaLength:2});

test('local arithmetic captcha: unparsable reads are refreshed, the computed answer is submitted, values stay out of logs',{timeout:90000,skip:process.platform==='win32'&&'the stand-in recognizer is a shebang script'},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'arith-ocr-'));const fake=path.join(dir,'python.mjs'),queueFile=path.join(dir,'queue.json'),argsFile=path.join(dir,'args.jsonl');
 await fs.writeFile(fake,`#!${process.execPath}
import fs from 'node:fs';
for await(const _ of process.stdin);
const queue=JSON.parse(fs.readFileSync(${JSON.stringify(queueFile)},'utf8'));const text=queue.shift();fs.writeFileSync(${JSON.stringify(queueFile)},JSON.stringify(queue));
fs.appendFileSync(${JSON.stringify(argsFile)},JSON.stringify(process.argv.slice(2))+'\\n');process.stdout.write(JSON.stringify({text}));
`,{mode:0o755});
 const browser=await chromium.launch({headless:true,channel:'chromium'});
 const attempt=async(questions:string[],reads:string[])=>{
  const {site,start,stop}=arithmeticSite(questions,svg);await start();await fs.writeFile(queueFile,JSON.stringify(reads));await fs.rm(argsFile,{force:true});
  const events:any[]=[];const page=await browser.newPage();let error='';
  // The digits/2-character text rules must not apply to the arithmetic answer.
  try{await login(page,config('local'),site.url,async()=>{},{PATH:process.env.PATH,REGRESSION_LOGIN_PASSWORD:'arith-private-pw',OCR_PYTHON:fake},e=>events.push(e));}catch(e){error=String(e);}finally{await page.close();await stop();}
  const args=(await fs.readFile(argsFile,'utf8').catch(()=>'')).split('\n').filter(Boolean).map(l=>JSON.parse(l));
  return {error,events,args,submitted:site.submitted,requests:site.requests};
 };
 try{
  // "72=3" lost its minus sign: refreshed, never answered. Then "2-89" (the poc reading of 2-8=?) is answered with -6.
  let r=await attempt(['7-2=?','2-8=?'],['72=3','2-89']);
  assert.equal(r.error,'');assert.deepEqual(r.submitted,['-6']);assert.equal(r.requests,2);assert.deepEqual(r.args[0].slice(-2),['--charset','arithmetic']);
  assert.deepEqual(r.events.filter(e=>e.stage==='captcha-invalid').map(e=>e.reason),['expression']);assert.ok(r.events.some(e=>e.stage==='captcha-ready'&&e.type==='arithmetic'));
  assert.ok(!JSON.stringify(r.events).includes('72=3')&&!JSON.stringify(r.events).includes('2-89'));
  // A wrong but well-formed read (× read as +) is rejected by the server, refreshed and retried once.
  r=await attempt(['5×8=?','3+4=?'],['5+8=?','3+4=']);assert.equal(r.error,'');assert.deepEqual(r.submitted,['13','7']);
  // Three unparsable reads stop before any submission.
  r=await attempt(['1+1=?','2+2=?','3+3=?'],['11','x=?','1+2+3']);
  assert.match(r.error,/本地识别连续 3 次结果不符合「算术题：一位数、运算符、一位数」，已停止，未提交验证码。请确认验证码是“数字 运算符 数字”形式的算术题，并核对登录配置中的数字位数/);assert.deepEqual(r.submitted,[]);
 }finally{await browser.close();await fs.rm(dir,{recursive:true,force:true});}
});

test('model arithmetic captcha: the model only reads the question; the platform computes the answer',{timeout:60000},async()=>{
 const prompts:string[]=[];
 const gateway=http.createServer(async(req,res)=>{let body='';for await(const b of req)body+=b;prompts.push(JSON.parse(body).messages[1].content[0].text);res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({text:'9 - 3 = ?'})}}]}));});
 await new Promise<void>(resolve=>gateway.listen(0,'127.0.0.1',resolve));
 const {site,start,stop}=arithmeticSite(['9-3=?'],svg);await start();const browser=await chromium.launch({headless:true,channel:'chromium'});
 try{
  const page=await browser.newPage();
  await login(page,config('model'),site.url,async()=>{},{REGRESSION_LOGIN_PASSWORD:'pw',MIDSCENE_MODEL_BASE_URL:'http://127.0.0.1:'+(gateway.address() as any).port,MIDSCENE_MODEL_NAME:'vision'});
  assert.deepEqual(site.submitted,['6']);assert.equal(prompts.length,1);assert.match(prompts[0],/without solving it/);
 }finally{await browser.close();await stop();gateway.closeAllConnections();await new Promise<void>(resolve=>gateway.close(()=>resolve()));}
});

test('real ddddocr reads a rendered arithmetic question and login submits the computed answer',{timeout:60000,skip:!existsSync(ocrPython())&&'本地识别环境未安装：npm run setup:ocr'},async()=>{
 // Pillow's embedded font with spaced operators reads reliably; tight "4-2" loses the minus (refreshed in real use).
 const render=(q:string)=>({type:'image/png',body:execFileSync(ocrPython(),['-I','-c','import io,sys\nfrom PIL import Image,ImageDraw,ImageFont\nc=Image.new("RGB",(158,58),"white")\nImageDraw.Draw(c).text((14,8),sys.argv[1],fill="black",font=ImageFont.load_default(size=34))\nb=io.BytesIO();c.save(b,"PNG");sys.stdout.buffer.write(b.getvalue())',q.split('').join(' ').replace(/(\d) (\d)/g,'$1$2')])});
 const {site,start,stop}=arithmeticSite(['7+5=?'],render);await start();const browser=await chromium.launch({headless:true,channel:'chromium'});
 try{const page=await browser.newPage();await login(page,config('local'),site.url,async()=>{},{PATH:process.env.PATH,REGRESSION_LOGIN_PASSWORD:'pw',...(process.env.OCR_PYTHON?{OCR_PYTHON:process.env.OCR_PYTHON}:{})});assert.deepEqual(site.submitted,['12']);}
 finally{await browser.close();await stop();}
});

test('login settings UI saves the arithmetic captcha type and hides character rules for it',{timeout:60000},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'arith-ui-'));const old=process.env.PLATFORM_TOKEN;delete process.env.PLATFORM_TOKEN;
 const app=await createPlatform({dataDir:dir,port:0});const browser=await chromium.launch({headless:true,channel:'chromium'});
 const saved=async()=>((await (await fetch(app.url+'/api/state')).json()) as any).projects[0]?.login;
 try{
  const page=await browser.newPage({viewport:{width:1280,height:1000}});const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));await page.goto(app.url+'/#/new');
  await page.locator('[name=name]').fill('算术验证码');await page.locator('[name=baseURL]').fill('http://127.0.0.1:9/');
  const openSettings=()=>page.getByRole('button',{name:'项目设置',exact:true}).click();
  const saveSettings=async()=>{
   await page.getByRole('button',{name:'保存项目',exact:true}).click();
   await expect(page.locator('#project-dialog')).toBeHidden();
  };
  await page.locator('[name=loginEnabled]').check();
  await page.locator('[name=loginUsername]').fill('tester');await page.locator('[name=loginPassword]').fill('ui-private-password');
  await expect(page.locator('#captcha-type-field')).toBeHidden();await page.locator('label:has(> input[name=captchaMode][value=local])').click();await expect(page.locator('#captcha-type-field')).toBeVisible();
  await expect(page.locator('#captcha-text-rules')).toBeVisible();await page.locator('label:has(> input[name=loginCaptchaType][value=arithmetic])').click();
  await expect(page.locator('#captcha-text-rules')).toBeHidden();await expect(page.locator('#captcha-arithmetic-note')).toBeVisible();await expect(page.locator('[name=loginCaptchaDigits]')).toHaveValue('1');await expect(page.locator('#login-summary')).toHaveText('本地识别 · 算术题 · 一位数');
  await page.locator('[name=loginCaptchaDigits]').selectOption('2');await expect(page.locator('#login-summary')).toHaveText('本地识别 · 算术题 · 两位数');
  // A stale invalid length must not block saving an arithmetic captcha: the length does not apply to it.
  await page.evaluate(()=>{(document.querySelector('[name=loginCaptchaLength]') as HTMLInputElement).value='99';});
  await saveSettings();await openSettings();
  assert.deepEqual([(await saved()).captchaMode,(await saved()).captchaType,(await saved()).captchaDigits],['local','arithmetic',2]);
  await page.reload();await openSettings();await expect(page.locator('[name=loginCaptchaType][value=arithmetic]')).toBeChecked();await expect(page.locator('[name=loginCaptchaDigits]')).toHaveValue('2');await expect(page.locator('#captcha-text-rules')).toBeHidden();
  // Model recognition offers the same switch; fixed codes do not.
  await page.locator('label:has(> input[name=captchaMode][value=model])').click();await expect(page.locator('#captcha-type-field')).toBeVisible();await expect(page.locator('#login-summary')).toHaveText('模型识别 · 算术题 · 两位数');await expect(page.locator('#captcha-model-note')).toBeHidden();
  await page.locator('label:has(> input[name=captchaMode][value=fixed])').click();await expect(page.locator('#captcha-type-field')).toBeHidden();await expect(page.locator('#captcha-arithmetic-fields')).toBeHidden();
  await page.locator('label:has(> input[name=captchaMode][value=local])').click();await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);assert.deepEqual(errors,[]);
 }finally{await browser.close();await app.close();await fs.rm(dir,{recursive:true,force:true});if(old===undefined)delete process.env.PLATFORM_TOKEN;else process.env.PLATFORM_TOKEN=old;}
});
