import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import {chromium} from '@playwright/test';
import {run} from '../src/runner.js';
import {configSchema} from '../src/schema.js';
import {TestDataStore,uploadGenerated} from '../src/test-data.js';

const listen=(s:http.Server)=>new Promise<number>(resolve=>s.listen(0,'127.0.0.1',()=>resolve((s.address() as any).port)));
const reply=(res:http.ServerResponse,value:unknown)=>{res.setHeader('content-type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(value)}}]}));};
test('one login and same page across sequential cases, generated input matches assertions, genuine XLSX uploads and evidence',{timeout:45000},async()=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'session-data-'));let logins=0,uploads=0,plans=0,generations=0;const uploaded:Buffer[]=[];const generated:string[]=[];
 const web=http.createServer(async(req,res)=>{
  if(req.url==='/session'){logins++;res.writeHead(302,{'Set-Cookie':'session=yes; Path=/','Location':'/home'});res.end();return;}
  if(req.url==='/upload'){uploads++;let buffers:Buffer[]=[];for await(const c of req)buffers.push(c);uploaded.push(Buffer.concat(buffers));res.end('上传成功');return;}
  res.setHeader('content-type','text/html;charset=utf-8');
  if(!req.headers.cookie?.includes('session=yes')){res.end('<form action="/session" method="post"><input name="username"><input type="password"><input name="captcha"><button type="submit">登录</button></form>');return;}
  res.end('<h1>工作台</h1><label>任务名称<input id="name"></label><input id="file" type="file" hidden><button id="choose">选择文件</button><button id="submit">提交</button><button id="logout">退出</button><p id="output"></p><script>const name=document.querySelector("#name");if(sessionStorage.getItem("saved"))document.querySelector("#output").textContent=sessionStorage.getItem("saved");document.querySelector("#submit").onclick=()=>{sessionStorage.setItem("saved",name.value);document.querySelector("#output").textContent=name.value;};document.querySelector("#choose").onclick=()=>document.querySelector("#file").click();document.querySelector("#file").onchange=async e=>{document.querySelector("#output").textContent=await (await fetch("/upload",{method:"POST",body:e.target.files[0]})).text();};document.querySelector("#logout").onclick=()=>{document.cookie="session=; Max-Age=0; Path=/";location.href="/";};</script>');
 });const port=await listen(web);
 const cases=[1,2,3,4].map(i=>({id:'C'+i,module:'任务',title:'顺序'+i,instructions:'验证顺序、输入和上传',expectations:[{id:'E1',text:i===1?'名称显示':i===2?'上传成功':i===3?'退出成功':'工作台'}],origin:'Sheet:'+i}));
 const generatedName='${DATA:taskName}';const generatedFile='${FILE:importSheet}';
 const step=(id:string,action:string,target:string,value?:string,expectationId?:string)=>({id,action,target:{by:'css',value:target},description:id,...(value!==undefined?{value}:{}),...(expectationId?{expectationId}:{})});
 const gateway=http.createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;const prompt=JSON.parse(body).messages[1].content;
  if(prompt.startsWith('Generate synthetic')){generations++;const payload=JSON.parse(prompt.slice(prompt.indexOf('\n')+1));if(payload.spec.kind==='text'){const value='回归任务-'+payload.runId;generated.push(value);reply(res,{value});}else reply(res,{rows:[['名称','数量'],['导入测试',2]]});return;}
  plans++;const data=JSON.parse(prompt.slice(prompt.indexOf('\n')+1));const id=data.test.id;assert.ok(data.login.completed);let answer:any;
  if(id==='C1')answer={caseId:id,data:[{name:'taskName',kind:'text',prompt:'唯一任务名'}],steps:[step('fill','fill','#name',generatedName),step('save','click','#submit'),step('check','assertText','#output',generatedName,'E1')]};
  if(id==='C2'){assert.ok(data.observation.text.includes(generated.at(-1)));answer={caseId:id,data:[{name:'importSheet',kind:'file',format:'xlsx',filename:'导入数据.xlsx',prompt:'两列 名称、数量'}],steps:[step('reuse','assertText','#output',generatedName),step('upload','upload','#choose',generatedFile),step('check','assertText','#output','上传成功','E1')]};}
  if(id==='C3')answer={caseId:id,steps:[step('logout','click','#logout'),step('login','assertVisible','input[type=password]',undefined,'E1')]};
  if(id==='C4')answer={caseId:id,steps:[step('check','assertText','h1','工作台','E1')]};reply(res,answer);
 });const modelPort=await listen(gateway);const old={MODEL_BASE_URL:process.env.MODEL_BASE_URL,MODEL_NAME:process.env.MODEL_NAME,REGRESSION_LOGIN_PASSWORD:process.env.REGRESSION_LOGIN_PASSWORD,REGRESSION_LOGIN_CODE:process.env.REGRESSION_LOGIN_CODE};Object.assign(process.env,{MODEL_BASE_URL:'http://127.0.0.1:'+modelPort+'/v1',MODEL_NAME:'mock',REGRESSION_LOGIN_PASSWORD:'private-test',REGRESSION_LOGIN_CODE:'AB12'});
 const casesFile=path.join(directory,'cases.json');await fs.writeFile(casesFile,JSON.stringify(cases));
 try{
  const config=configSchema.parse({baseURL:'http://127.0.0.1:'+port,casesFile,outputDir:path.join(directory,'runs'),login:{enabled:true,username:'tester'},stepTimeoutMs:2000});
  let scripts:Record<string,{plan:unknown;source:'workspace'}>|undefined;
  for(let i=0;i<2;i++){const collected:Record<string,{plan:unknown;source:'workspace'}>={};const result=await run(configSchema.parse({...config,scripts}),{onCaseScript:s=>{if(s.plan)collected[s.caseId]={plan:s.plan,source:'workspace'};}});scripts=collected;assert.equal(result.ok,true,JSON.stringify(result.report.results));assert.deepEqual(result.report.results.map(r=>r.status),['passed','passed','passed','passed']);assert.equal(result.report.results[1].attempts[0].loginScreenshots!.length,0);assert.equal(result.report.results[0].attempts[0].steps[0].inputValue,generated[i]);const attachment=result.report.results[1].attempts[0].steps[1].attachment!;assert.ok(attachment.sha256);assert.deepEqual(await fs.readFile(path.join(result.directory,attachment.file)),uploaded[i]);const workbook=new ExcelJS.Workbook();await workbook.xlsx.load(uploaded[i] as any);assert.equal(workbook.worksheets[0].getCell('A2').value,'导入测试');const html=await fs.readFile(path.join(result.directory,'index.html'),'utf8');assert.ok(html.includes('下载数据清单'));assert.ok(html.includes('上传文件'));for(const r of result.report.results){assert.ok(r.attempts[0].trace);assert.ok(r.attempts[0].steps.every(s=>s.screenshot));}}
  assert.equal(logins,4); // initial login and explicit logout recovery per batch, no per-case login
  assert.equal(uploads,2);assert.equal(plans,4); // second run replays the first run's scripts; generated data is still fresh per run
  assert.equal(generations,4);assert.notEqual(generated[0],generated[1]);
 }finally{for(const[k,v]of Object.entries(old))if(v===undefined)delete process.env[k];else process.env[k]=v;for(const server of [web,gateway]){server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}await fs.rm(directory,{recursive:true,force:true});}
});

test('generated files have real formats and unsafe paths or unresolved references fail before upload',{timeout:20000},async()=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'generated-formats-'));const gateway=http.createServer(async(req,res)=>{let body='';for await(const c of req)body+=c;const prompt=JSON.parse(body).messages[1].content;const data=JSON.parse(prompt.slice(prompt.indexOf('\n')+1));reply(res,data.spec.format==='csv'?{rows:[['字段','值'],['测试',3]]}:{content:data.spec.format==='json'?' {"测试":true} ':'测试文档\n自动化生成内容'});});const port=await listen(gateway);const previous={MODEL_BASE_URL:process.env.MODEL_BASE_URL,MODEL_NAME:process.env.MODEL_NAME};Object.assign(process.env,{MODEL_BASE_URL:'http://127.0.0.1:'+port,MODEL_NAME:'mock'});const browser=await chromium.launch({headless:true,channel:'chromium'});const context=await browser.newContext();const page=await context.newPage();
 try{const store=new TestDataStore(directory,'run1');const formats=['txt','csv','json','docx','pdf','png','jpeg'] as const;await store.prepare({caseId:'C',steps:[],data:formats.map(format=>({name:format,kind:'file',format,prompt:'测试文件'}))},{id:'C',module:'文件',title:'格式',preconditions:'',instructions:'生成文件',expectations:[{id:'E1',text:'正确'}],origin:'test'},page);
 for(const format of formats){const file=store.file('${FILE:'+format+'}').file!;const bytes=await fs.readFile(file);if(format==='docx'){const zip=await JSZip.loadAsync(bytes);assert.ok((await zip.file('word/document.xml')!.async('string')).includes('测试文档'));}if(format==='pdf')assert.equal(bytes.subarray(0,4).toString(),'%PDF');if(format==='png')assert.equal(bytes.subarray(1,4).toString(),'PNG');if(format==='jpeg')assert.equal(bytes.readUInt16BE(0),0xffd8);if(format==='json')assert.equal(JSON.parse(bytes.toString()).测试,true);}
 await page.setContent('<input id="hidden-upload" type="file" hidden>');await uploadGenerated(page,page.locator('#hidden-upload'),store.file('${FILE:txt}').file!,2000);assert.equal(await page.locator('#hidden-upload').evaluate((e:HTMLInputElement)=>e.files?.[0]?.name),'txt.txt');
 assert.throws(()=>store.file('/etc/passwd'),/引用/);assert.throws(()=>store.resolve('${DATA:missing}'),/未生成/);
 await assert.rejects(()=>store.prepare({caseId:'C',steps:[],data:[{name:'bad',kind:'file',format:'txt',filename:'../escape.txt',prompt:'text'}]},{id:'C',module:'m',title:'t',preconditions:'',instructions:'i',expectations:[{id:'E',text:'x'}],origin:'t'},page),/名称与格式/);
 }finally{await browser.close();for(const[k,v]of Object.entries(previous))if(v===undefined)delete process.env[k];else process.env[k]=v;gateway.closeAllConnections();await new Promise<void>(resolve=>gateway.close(()=>resolve()));await fs.rm(directory,{recursive:true,force:true});}
});

test('stopping during AI data generation retains completed cases and prevents upload and remaining cases',{timeout:15000},async()=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'stop-data-'));const controller=new AbortController();let uploadCalls=0;let entered!:()=>void;const started=new Promise<void>(resolve=>{entered=resolve;});
 const web=http.createServer((req,res)=>{if(req.url==='/upload')uploadCalls++;res.setHeader('content-type','text/html');res.end('<h1>Ready</h1><input id="file" type="file">');});const port=await listen(web);
 const gateway=http.createServer(async(req,res)=>{for await(const _ of req){}entered();});const modelPort=await listen(gateway);
 const saved={MODEL_BASE_URL:process.env.MODEL_BASE_URL,MODEL_NAME:process.env.MODEL_NAME};Object.assign(process.env,{MODEL_BASE_URL:'http://127.0.0.1:'+modelPort,MODEL_NAME:'mock'});
 const cases=[1,2,3].map(i=>({id:'C'+i,module:'m',title:'t'+i,instructions:'check',expectations:[{id:'E1',text:'Ready'}],origin:'test'}));const assertion={id:'check',action:'assertText',description:'检查',target:{by:'css',value:'h1'},value:'Ready',expectationId:'E1'};
 const casesFile=path.join(directory,'cases.json'),plansFile=path.join(directory,'plans.json');await fs.writeFile(casesFile,JSON.stringify(cases));await fs.writeFile(plansFile,JSON.stringify({C1:{caseId:'C1',steps:[assertion]},C2:{caseId:'C2',data:[{name:'upload',kind:'file',format:'txt',prompt:'生成文本'}],steps:[{id:'upload',action:'upload',description:'上传',target:{by:'css',value:'#file'},value:'${FILE:upload}'},assertion]},C3:{caseId:'C3',steps:[assertion]}}));
 try{const running=run(configSchema.parse({baseURL:'http://127.0.0.1:'+port,casesFile,demoPlansFile:plansFile,outputDir:path.join(directory,'runs')}),{signal:controller.signal});await started;controller.abort(Error('停止'));const result=await running;assert.equal(result.report.stopped,true);assert.deepEqual(result.report.results.map(r=>r.status),['passed','interrupted']);assert.deepEqual(result.report.unexecuted.map(c=>c.id),['C3']);assert.equal(result.report.results[1].attempts[0].steps.length,0);assert.ok(result.report.results[0].attempts[0].trace);assert.equal(uploadCalls,0);}
 finally{for(const[k,v]of Object.entries(saved))if(v===undefined)delete process.env[k];else process.env[k]=v;for(const server of [web,gateway]){server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}await fs.rm(directory,{recursive:true,force:true});}
});
