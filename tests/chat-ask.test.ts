import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createPlatform} from '../src/platform.js';
import {reply} from './fixtures/openai-reply.js';

// The fake model asks once with ask_user, then answers with text. The user message picks the question.
const asks:Record<string,any>={
 '登录':{question:'请提供测试账号',fields:[{key:'username',label:'账号',type:'text'},{key:'password',label:'密码',type:'password'}]},
 '验证码':{question:'请看手机，输入短信验证码',fields:[{key:'code',label:'验证码',type:'code'}]},
 '取消':{question:'请提供测试账号',fields:[{key:'username',label:'账号',type:'text'}]},
};
async function setup(){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'chat-ask-'));const saved=process.env.PLATFORM_TOKEN;delete process.env.PLATFORM_TOKEN;
 const site=http.createServer((_req,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<!doctype html><title>首页</title><h1>首页</h1>');});
 const requests:any[]=[];
 const gateway=http.createServer(async(req,res)=>{
  if(req.url!.endsWith('/models')){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({data:[{id:'fixture'}]}));return;}
  let body='';for await(const c of req)body+=c;const b=JSON.parse(body);requests.push(b);
  const users=b.messages.filter((m:any)=>m.role==='user');const last=String(users.at(-1).content);const key=Object.keys(asks).find(k=>last.includes(k))||'登录';
  const after=b.messages.slice(b.messages.lastIndexOf(users.at(-1))+1);const usage={prompt_tokens:10,completion_tokens:2,total_tokens:12};
  if(after.some((m:any)=>m.role==='assistant')){await reply(res,b,{role:'assistant',content:'好的，结束。'},'stop',usage);return;}
  await reply(res,b,{role:'assistant',content:null,tool_calls:[{id:'c'+requests.length,type:'function',function:{name:'ask_user',arguments:JSON.stringify(asks[key])}}]},'tool_calls',usage);
 });
 for(const s of [site,gateway])await new Promise<void>(r=>s.listen(0,'127.0.0.1',r));
 const siteURL='http://127.0.0.1:'+(site.address() as any).port;const gw='http://127.0.0.1:'+(gateway.address() as any).port+'/v1';
 const app=await createPlatform({dataDir:dir,port:0});
 const call=async(route:string,body?:any,method=body===undefined?'GET':'POST')=>{const r=await fetch(app.url+route,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,body:await r.json() as any};};
 assert.equal((await call('/api/model-settings',{planner:{baseURL:gw,model:'fixture',apiKey:'ask-secret-key-1'},vision:{baseURL:'',model:''}},'PUT')).status,200);
 const until=async(f:()=>Promise<boolean>,what:string)=>{for(let i=0;i<200;i++){if(await f())return;await new Promise(r=>setTimeout(r,50));}assert.fail('timed out waiting for '+what);};
 // Starts a conversation without a project, with a test address, and waits for the pending question.
 const start=async(text:string)=>{
  const c=await call('/api/chat',{});assert.equal(c.status,201);const sid=c.body.id;
  assert.equal((await call('/api/chat/'+sid+'/target',{url:siteURL+'/'},'PUT')).status,200);
  assert.equal((await call('/api/chat/'+sid+'/messages',{text})).status,202);
  let s:any;await until(async()=>(s=(await call('/api/chat/'+sid)).body).status==='waiting','ask_user');
  const ask=s.entries.find((e:any)=>e.kind==='ask');assert.equal(ask.status,'pending');
  return {sid,ask};};
 const done=async(sid:string)=>{let s:any;await until(async()=>(s=(await call('/api/chat/'+sid)).body).status==='idle'&&requests.length>=2,'the turn to finish');return s;};
 const sessionDir=(sid:string)=>path.join(dir,'chat','_free',sid);
 const files=async(sid:string)=>{const out:Record<string,string>={};for(const f of await fs.readdir(sessionDir(sid),{recursive:true})){const p=path.join(sessionDir(sid),f);if((await fs.stat(p)).isFile())out[f]=await fs.readFile(p,'utf8');}return out;};
 const close=async()=>{await app.close();site.close();gateway.close();if(saved!==undefined)process.env.PLATFORM_TOKEN=saved;await fs.rm(dir,{recursive:true,force:true});};
 return {call,start,done,files,requests,close,until,dir,siteURL};
}
const toolResults=(requests:any[])=>JSON.stringify(requests.flatMap(b=>b.messages.filter((m:any)=>m.role==='tool')));

test('ask_user: account question validates the answer, keeps the password out of the session and the model',{timeout:60000},async()=>{
 const t=await setup();
 try{
  const {sid,ask}=await t.start('登录测试');
  assert.deepEqual(ask.fields.map((f:any)=>f.key),['username','password']);
  assert.equal((await t.call('/api/chat/'+sid+'/ask',{id:'wrong-id',values:{username:'tester',password:'pw-ask-77'}})).status,409);
  const partial=await t.call('/api/chat/'+sid+'/ask',{id:ask.id,values:{username:'tester'}});assert.equal(partial.status,400);assert.match(partial.body.error||JSON.stringify(partial.body),/密码/);
  assert.equal((await t.call('/api/chat/'+sid+'/ask',{id:ask.id,values:{username:'tester',password:'pw-ask-77'}})).status,200);
  const s=await t.done(sid);const e=s.entries.find((x:any)=>x.kind==='ask');
  assert.equal(e.status,'answered');assert.equal(e.answer.password,'已提供');assert.equal(e.answer.username,'tester');
  assert.ok(!JSON.stringify(s.entries).includes('pw-ask-77'));
  const disk=await t.files(sid);assert.ok(disk['login.json']?.includes('pw-ask-77'),'login.json keeps the password');
  for(const [f,text] of Object.entries(disk))if(f!=='login.json')assert.ok(!text.includes('pw-ask-77'),f+' leaks the password');
  const results=toolResults(t.requests);assert.ok(results.includes('tester'));assert.ok(!results.includes('pw-ask-77'),'tool result leaks the password');
 }finally{await t.close();}
});

test('ask_user: a project conversation saves the account into the project login settings',{timeout:60000},async()=>{
 const t=await setup();
 try{
  const p=(await t.call('/api/projects',{name:'项目账号',baseURL:t.siteURL})).body;const base='/api/projects/'+p.id+'/chat';
  const c=await t.call(base,{});assert.equal(c.status,201);const sid=c.body.id;
  assert.equal((await t.call(base+'/'+sid+'/messages',{text:'登录测试'})).status,202);
  let s:any;await t.until(async()=>(s=(await t.call(base+'/'+sid)).body).status==='waiting','ask_user');
  const ask=s.entries.find((e:any)=>e.kind==='ask');
  assert.equal((await t.call(base+'/'+sid+'/ask',{id:ask.id,values:{username:'proj-user',password:'pw-proj-88'}})).status,200);
  await t.until(async()=>(s=(await t.call(base+'/'+sid)).body).status==='idle'&&t.requests.length>=2,'the turn to finish');
  const e=s.entries.find((x:any)=>x.kind==='ask');assert.equal(e.answer.password,'已提供');
  assert.ok(s.entries.some((x:any)=>x.kind==='note'&&x.text==='已提供登录账号 proj-user（已存进项目登录配置，密码 AI 看不到）'));
  const st=(await t.call('/api/state')).body;const got=st.projects.find((x:any)=>x.id===p.id);
  assert.equal(got.login.username,'proj-user');assert.equal(got.login.hasPassword,true);assert.equal(got.login.enabled,true);
  assert.ok(!JSON.stringify(st).includes('pw-proj-88'));
  const dir=path.join(t.dir,'chat',p.id,sid);for(const f of await fs.readdir(dir,{recursive:true})){const fp=path.join(dir,f);if((await fs.stat(fp)).isFile())assert.ok(!(await fs.readFile(fp,'utf8')).includes('pw-proj-88'),f+' leaks the password');}
  const results=toolResults(t.requests);assert.ok(results.includes('账号已存进项目的登录配置'));assert.ok(!results.includes('pw-proj-88'));
 }finally{await t.close();}
});

test('ask_user: a code answer reaches no session file',{timeout:60000},async()=>{
 const t=await setup();
 try{
  const {sid,ask}=await t.start('验证码');
  assert.equal((await t.call('/api/chat/'+sid+'/ask',{id:ask.id,values:{code:'583927'}})).status,200);
  const s=await t.done(sid);const e=s.entries.find((x:any)=>x.kind==='ask');
  assert.equal(e.status,'answered');assert.equal(e.answer.code,'已提供');
  for(const [f,text] of Object.entries(await t.files(sid)))assert.ok(!text.includes('583927'),f+' leaks the code');
 }finally{await t.close();}
});

test('ask_user: cancelling marks the question cancelled and the turn still finishes',{timeout:60000},async()=>{
 const t=await setup();
 try{
  const {sid,ask}=await t.start('取消');
  assert.equal((await t.call('/api/chat/'+sid+'/ask',{id:ask.id,cancel:true})).status,200);
  const s=await t.done(sid);
  assert.equal(s.entries.find((x:any)=>x.kind==='ask').status,'cancelled');
  assert.ok(!s.entries.some((x:any)=>x.kind==='error'),JSON.stringify(s.entries));
  assert.ok(toolResults(t.requests).includes('用户没有提供'));
 }finally{await t.close();}
});
test('ask_user: a Playwright mode turn without a test address asks for it first, cancelling ends the turn quietly',{timeout:60000},async()=>{
 const t=await setup();
 try{
  const c=await t.call('/api/chat',{});assert.equal(c.status,201);const sid=c.body.id;
  assert.equal((await t.call('/api/chat/'+sid+'/messages',{text:'规划首页的测试',mode:'planner'})).status,202);
  let s:any;await t.until(async()=>(s=(await t.call('/api/chat/'+sid)).body).status==='waiting','the address question');
  const ask=s.entries.find((e:any)=>e.kind==='ask');assert.equal(ask.status,'pending');assert.ok(ask.fields.some((f:any)=>f.key==='url'));
  assert.equal((await t.call('/api/chat/'+sid+'/ask',{id:ask.id,cancel:true})).status,200);
  await t.until(async()=>(s=(await t.call('/api/chat/'+sid)).body).status==='idle','the turn to end');
  assert.ok(s.entries.some((x:any)=>x.kind==='note'&&x.text.includes('没有测试地址')),JSON.stringify(s.entries));
  assert.ok(!s.entries.some((x:any)=>x.kind==='error'),JSON.stringify(s.entries));
  assert.equal(t.requests.length,0);
 }finally{await t.close();}
});

test('tools: a conversation saved with switched-off tools by an older page still gets every tool, and the saved list is kept',{timeout:60000},async()=>{
 const t=await setup();
 try{
  const c=await t.call('/api/chat',{off:['net']});assert.equal(c.status,201);const sid=c.body.id;
  assert.equal((await t.call('/api/chat/'+sid+'/target',{url:t.siteURL+'/'},'PUT')).status,200);
  assert.equal((await t.call('/api/chat/'+sid+'/messages',{text:'取消'})).status,202);
  let s:any;await t.until(async()=>(s=(await t.call('/api/chat/'+sid)).body).status==='waiting','ask_user');
  const names=(t.requests[0].tools||[]).map((x:any)=>x.function?.name);
  assert.ok(names.includes('network_requests')&&names.includes('network_request'),'old switched-off list must be ignored: '+names.join(','));
  assert.deepEqual(s.off,['net'],'saved data is not deleted');
  const ask=s.entries.find((e:any)=>e.kind==='ask');
  assert.equal((await t.call('/api/chat/'+sid+'/ask',{id:ask.id,cancel:true})).status,200);
  await t.done(sid);
 }finally{await t.close();}
});
