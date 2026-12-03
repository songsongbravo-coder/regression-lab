import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {chromium} from '@playwright/test';
import {login} from '../src/login.js';
import {loginConfigSchema} from '../src/login-settings.js';

test('native captcha pixels, image-change guard, bounded captcha retry and non-captcha failure stop',{timeout:30000},async()=>{
 let scenario='retry',imageRequests=0,submissions=0,modelCalls=0;const events:any[]=[];const evidence:{name:string;bytes?:Buffer}[]=[];
 const web=http.createServer(async(req,res)=>{
  if(req.url?.startsWith('/captcha.svg')){imageRequests++;const color=imageRequests%2?'red':'blue';res.setHeader('Content-Type','image/svg+xml');res.setHeader('Cache-Control','no-store');res.end('<svg xmlns="http://www.w3.org/2000/svg" width="158" height="58"><rect width="158" height="58" fill="'+color+'"/><text x="10" y="38" font-size="32" fill="white">AB12</text></svg>');return;}
  if(req.url==='/api/login'){submissions++;let body='';for await(const b of req)body+=b;const {code}=JSON.parse(body);
   if(scenario==='silent'&&submissions===1){res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({silent:true}));return;}const failed=scenario==='password'||scenario==='always-wrong'||(scenario==='retry'&&submissions===1);res.writeHead(failed?400:200,{'Content-Type':'application/json'});res.end(JSON.stringify(failed?{message:scenario==='password'?'账号或密码错误':'验证码不正确'}:{ok:true}));if(!failed)assert.equal(code,'AB12');return;}
  res.setHeader('Content-Type','text/html; charset=utf-8');res.end(`<img src="data:image/png;base64,iVBORw0KGgo=" style="width:10px;height:10px"><input placeholder="账号"><input type="password"><input placeholder="验证码"><img alt="captcha" src="/captcha.svg" style="width:79px;height:29px" onclick="this.src='/captcha.svg?'+Date.now()"><button id="submit">登录</button><script>document.querySelector('img[alt=captcha]').onclick=function(){this.src='/captcha.svg?refresh='+Date.now()};document.querySelector('#submit').onclick=async()=>{const r=await fetch('/api/login',{method:'POST',body:JSON.stringify({code:document.querySelector('input[placeholder=验证码]').value})});const j=await r.json();if(r.ok&&j.silent){document.querySelector('img[alt=captcha]').src='/captcha.svg?silent='+Date.now();return;}if(r.ok){document.body.innerHTML='<h1>工作台</h1>';}else{const e=document.createElement('div');e.className='ant-message-error';e.textContent=j.message;document.body.append(e);}};</script>`);
 });
 let page:any;
 const gateway=http.createServer(async(req,res)=>{let body='';for await(const b of req)body+=b;modelCalls++;const data=JSON.parse(body).messages[1].content[1].image_url.url;const png=Buffer.from(data.split(',')[1],'base64');assert.equal(png.readUInt32BE(16),158);assert.equal(png.readUInt32BE(20),58);
  if(scenario==='changed'&&modelCalls===1){await page.locator('img[alt=captcha]').click();await page.waitForFunction(()=>{const img=document.querySelector('img[alt=captcha]') as HTMLImageElement;return img.complete&&img.naturalWidth>0;});}
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({text:(scenario==='retry'||scenario==='silent')&&modelCalls===1?'WRONG':'AB12'})}}]}));
 });
 for(const server of [web,gateway])await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const browser=await chromium.launch({headless:true,channel:'chromium'});
 try{
  page=await browser.newPage();const config=loginConfigSchema.parse({enabled:true,username:'tester',captchaMode:'model'});const env={REGRESSION_LOGIN_PASSWORD:'private-password',MIDSCENE_MODEL_BASE_URL:'http://127.0.0.1:'+(gateway.address() as any).port,MIDSCENE_MODEL_NAME:'mock'};const url='http://127.0.0.1:'+(web.address() as any).port;
  for(const mode of ['retry','changed','password','always-wrong','silent']){
   scenario=mode;imageRequests=0;submissions=0;modelCalls=0;events.length=0;evidence.length=0;let error='';
   const t0=Date.now();try{await login(page,config,url,async(name,bytes)=>{evidence.push({name,bytes});},env,event=>events.push(event));}catch(e){error=String(e);}
   if(mode==='retry'){assert.equal(error,'');assert.equal(submissions,2);assert.equal(modelCalls,2);assert.equal(imageRequests,2);assert.ok(events.some(e=>e.stage==='captcha-refresh'));}
   if(mode==='changed'){assert.equal(error,'');assert.equal(submissions,1);assert.equal(modelCalls,2);assert.equal(imageRequests,2);assert.ok(events.some(e=>e.stage==='captcha-changed'));}
   if(mode==='password'){assert.match(error,/账号或密码错误/);assert.equal(submissions,1);assert.equal(modelCalls,1);assert.equal(imageRequests,1);}
   // A silent rejection is noticed from the new captcha image within a second or two, not after the form timeout.
   if(mode==='silent'){assert.equal(error,'');assert.equal(submissions,2);assert.ok(events.some(e=>e.stage==='captcha-refreshed-after-submit'),JSON.stringify(events));assert.ok(Date.now()-t0<12000,'took '+(Date.now()-t0)+' ms');}
   if(mode==='always-wrong'){assert.match(error,/刷新重试后仍未通过/);assert.equal(submissions,2);assert.equal(modelCalls,2);}
   const original=evidence.find(e=>e.name.startsWith('captcha-original'));assert.ok(original?.bytes);assert.equal(original.bytes.readUInt32BE(16),158);assert.ok(!JSON.stringify(events).includes('AB12'));assert.ok(!JSON.stringify(events).includes('private-password'));
  }
 }finally{await browser.close();for(const server of [web,gateway]){server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}}
});
