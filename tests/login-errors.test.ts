import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {chromium} from '@playwright/test';
import {login,loginErrorMessage} from '../src/login.js';
import {loginConfigSchema} from '../src/login-settings.js';

test('login API rejection records server reason immediately without retrying or exposing credentials',{timeout:15000},async()=>{
 let submissions=0,status=400,opaque=false;const password='fixture-private-password';const code='A1B2';
 const server=http.createServer(async(req,res)=>{
  if(req.url==='/api/login'){
   submissions++;for await(const b of req){}res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(opaque?{data:'opaque-gateway-payload'}:{code:400,message:'验证码错误，收到 '+password+' '+code,refreshToken:'not-for-logs'}));return;
  }
  res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<input placeholder="账号"><input type="password"><input placeholder="验证码"><button onclick="fetch(\'/api/login\',{method:\'POST\'}).then(()=>{setTimeout(()=>{const alert=document.createElement(\'div\');alert.className=\'ant-message-error\';alert.textContent=\'图片验证码校验失败\';document.body.append(alert)},100)})">登录</button>');
 });await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const browser=await chromium.launch({headless:true,channel:'chromium'});
 try{const page=await browser.newPage();const config=loginConfigSchema.parse({enabled:true,username:'test',captchaMode:'fixed'});const screenshots:string[]=[];
  for(const responseStatus of [400,200]){status=responseStatus;const start=Date.now();let message='';try{await login(page,config,'http://127.0.0.1:'+(server.address() as any).port,async name=>{screenshots.push(name);},{REGRESSION_LOGIN_PASSWORD:password,REGRESSION_LOGIN_CODE:code});}catch(e){message=String(e);}
   assert.match(message,/验证码错误/);assert.match(message,new RegExp('HTTP '+responseStatus));assert.ok(!message.includes(password));assert.ok(!message.includes(code));assert.ok(!message.includes('not-for-logs'));assert.ok(Date.now()-start<6000);}
  opaque=true;status=400;let opaqueMessage='';try{await login(page,config,'http://127.0.0.1:'+(server.address() as any).port,async()=>{},{REGRESSION_LOGIN_PASSWORD:password,REGRESSION_LOGIN_CODE:code});}catch(e){opaqueMessage=String(e);}assert.match(opaqueMessage,/图片验证码校验失败/);assert.ok(!opaqueMessage.includes('opaque-gateway-payload'));
    status=200;let opaque200='';try{await login(page,config,'http://127.0.0.1:'+(server.address() as any).port,async()=>{},{REGRESSION_LOGIN_PASSWORD:password,REGRESSION_LOGIN_CODE:code});}catch(e){opaque200=String(e);}assert.match(opaque200,/图片验证码校验失败/);
  assert.equal(submissions,4);assert.equal(screenshots.filter(s=>s==='login-failed').length,2);assert.ok(!screenshots.includes('login-success'));
 }finally{await browser.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

test('login messages support nested service errors without dumping unrelated payload fields',()=>{assert.equal(loginErrorMessage({data:{errors:[{defaultMessage:'验证码已过期'}]},token:'do-not-log'}),'验证码已过期');assert.equal(loginErrorMessage({error:'账号被锁定'}),'账号被锁定');assert.equal(loginErrorMessage({data:'ciphertext',token:'do-not-log'}),undefined);});
