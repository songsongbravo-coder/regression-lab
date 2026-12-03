import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {run} from '../src/runner.js';
import {configSchema} from '../src/schema.js';
import {startSite} from './fixtures/explore-site.js';
import type {ExploreResult} from '../src/explore.js';

const listen=(server:http.Server)=>new Promise<number>(resolve=>server.listen(0,'127.0.0.1',()=>resolve((server.address() as any).port)));
const reply=(res:http.ServerResponse,value:unknown,tokens=1000)=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(value)}}],usage:{total_tokens:tokens}}));};
const ref=(snapshot:string,pattern:RegExp)=>snapshot.split('\n').map(line=>pattern.test(line)?/\[ref=(\w+)\]/.exec(line)?.[1]:undefined).find(Boolean);

// A scripted "QA engineer": reads the live snapshot and decides one step at a time, like the real planner.
function tester(calls:{decide:number;wantsClearAll:boolean;wantsDeleteExisting:boolean}){
 return (payload:any)=>{
  calls.decide++;const {page,snapshot,current,done,runTag}=payload;const steps:string[]=current?.stepsSoFar||[];const n=steps.length;
  const act=(say:string,scenario:string,kind:'read'|'write',action:object,extra:object={})=>({say,scenario,kind,action,...extra});
  if(page.title==='知识库'){
   if(!done.includes('误点清空')&&!calls.wantsClearAll){calls.wantsClearAll=true;return act('试一下清空','误点清空','write',{action:'click',target:{by:'ref',value:ref(snapshot,/button "清空全部"/)}});}
   if(!done.includes('删除已有数据')&&!calls.wantsDeleteExisting){calls.wantsDeleteExisting=true;const lines=snapshot.split('\n');return act('删除产品手册','删除已有数据','write',{action:'click',target:{by:'ref',value:ref(lines.slice(lines.findIndex((l:string)=>/产品手册/.test(l))).join('\n'),/button "删除"/)}});}
   if(!done.includes('新建知识库并刷新')){
    if(n===0)return act('打开新建','新建知识库并刷新','write',{action:'click',target:{by:'ref',value:ref(snapshot,/button "新建知识库"/)}});
    if(n===1)return act('填写名称','新建知识库并刷新','write',{action:'fill',target:{by:'ref',value:ref(snapshot,/textbox "名称"/)},value:runTag+' BUG 测试库'});
    if(n===2)return act('保存','新建知识库并刷新','write',{action:'click',target:{by:'ref',value:ref(snapshot,/button "保存"/)}});
    if(n===3)return act('刷新页面','新建知识库并刷新','write',{action:'goto',value:'/kb'});
    // The record is gone after the reload: a defect the tester can see.
    return {say:'检查',done:true,verify:[{action:'assertVisible',target:{by:'role',value:'heading',name:'知识库'},check:'知识库列表仍然显示',effect:true}],defects:snapshot.includes(runTag)?[]:['刷新后刚创建的「'+runTag+' BUG 测试库」不见了，数据没有保存']};
   }
   if(!done.includes('新建知识库')){
    if(n===0)return act('打开新建','新建知识库','write',{action:'click',target:{by:'ref',value:ref(snapshot,/button "新建知识库"/)}});
    if(n===1)return act('填写名称','新建知识库','write',{action:'fill',target:{by:'ref',value:ref(snapshot,/textbox "名称"/)},value:runTag+' 测试库'});
    if(n===2)return act('保存','新建知识库','write',{action:'click',target:{by:'ref',value:ref(snapshot,/button "保存"/)}});
    return {say:'检查列表',done:true,verify:[{action:'assertVisible',target:{by:'role',value:'cell',name:runTag+' 测试库'},check:'新建的知识库出现在列表里',effect:true}]};
   }
   return {finished:true,say:'知识库已测完'};
  }
  if(page.title==='客户'){
   if(!done.includes('搜索客户')){
    if(n===0)return act('输入搜索词','搜索客户','read',{action:'fill',target:{by:'ref',value:ref(snapshot,/textbox "搜索客户"/)},value:'华东'});
    if(n===1)return act('搜索','搜索客户','read',{action:'click',target:{by:'ref',value:ref(snapshot,/button "搜索"/)}});
    return {say:'检查结果',done:true,verify:[{action:'assertVisible',target:{by:'role',value:'cell',name:'华东客户'},check:'搜索结果包含华东客户',effect:true}],defects:snapshot.includes('北方客户')?['搜索「华东」时结果里出现了不匹配的「北方客户」']:[]};
   }
   return {finished:true,say:'客户已测完'};
  }
  if(page.title==='公告'){
   if(!done.includes('查看更多公告')){
    if(n===0)return act('查看更多','查看更多公告','read',{action:'click',target:{by:'ref',value:ref(snapshot,/button "查看更多"/)}});
    return {say:'检查',done:true,verify:[{action:'assertVisible',target:{by:'text',value:'没有更多公告'},check:'点击后显示没有更多公告',effect:true}]};
   }
   return {finished:true,say:'公告已测完'};
  }
  return {finished:true,say:'只读页面，没有可测的交互'};
 };
}

test('AI exploration maps the system, finds planted defects, never touches existing data, then continues on what is not covered yet',{timeout:180000},async()=>{
 const site=await startSite();const calls={decide:0,wantsClearAll:false,wantsDeleteExisting:false,ground:0,data:0};const decide=tester(calls);
 const gateway=http.createServer(async(req,res)=>{let body='';for await(const c of req)body+=c;const content=JSON.parse(body).messages[1].content;const text=Array.isArray(content)?content[0].text:content;
  if(text.startsWith('You are exploring a web system')){reply(res,decide(JSON.parse(text.slice(text.indexOf('\nCONTEXT:\n')+10))));return;}
  if(text.startsWith('You are a QA lead')){reply(res,{summary:'',entities:[],flows:[]});return;}
  if(text.startsWith('You are a senior QA engineer')){reply(res,{verdict:'unclear',reason:'测试替身不复核'});return;}
  if(text.startsWith('Choose the page element')){calls.ground++;reply(res,{ref:null,reason:'not found'});return;}
  if(text.startsWith('Generate synthetic')){calls.data++;reply(res,{value:'x'});return;}
  res.writeHead(400);res.end('unexpected '+text.slice(0,60));
 });
 const port=await listen(gateway);const dir=await fs.mkdtemp(path.join(os.tmpdir(),'explore-'));
 const saved={MODEL_BASE_URL:process.env.MODEL_BASE_URL,MODEL_NAME:process.env.MODEL_NAME};Object.assign(process.env,{MODEL_BASE_URL:'http://127.0.0.1:'+port,MODEL_NAME:'fixture'});
 const results:ExploreResult[]=[];
 const go=(memory:object)=>run(configSchema.parse({baseURL:site.url,casesFile:path.join(dir,'none.json'),outputDir:path.join(dir,'runs'),stepTimeoutMs:1500,autoExplore:{maxPages:10,maxScenariosPerPage:4,maxSteps:6,tokenBudget:500000,writes:true,cleanup:true,aiQuota:2,memory}}),{onAutoExplore:r=>results.push(r)});
 try{
  // Run 1: map, check, explore.
  let r=await go({});const first=results.at(-1)!;
  assert.deepEqual(first.map.map(p=>p.title),['知识库','客户','报表'],'logout is never mapped');
  // The live snapshot the exploration page polls ends up in progress.json: every page, a screenshot, safety events.
  {const find=async(d:string):Promise<string[]>=>(await fs.readdir(d,{withFileTypes:true})).flatMap(e=>e.isDirectory()?[]:e.name==='progress.json'?[path.join(d,e.name)]:[]).concat(...await Promise.all((await fs.readdir(d,{withFileTypes:true})).filter(e=>e.isDirectory()).map(e=>find(path.join(d,e.name)))));
   const [file]=await find(path.join(dir,'runs'));const live=JSON.parse(await fs.readFile(file,'utf8')).live;
   assert.equal(live.phase,'cleanup');assert.deepEqual(live.pages.map((p:any)=>p.path.at(-1)),['知识库','客户','报表']);
   assert.ok(live.pages.every((p:any)=>['ok','problem'].includes(p.status)),JSON.stringify(live.pages));
   assert.ok(live.shot&&!path.isAbsolute(live.shot),'screenshot is relative to the batch dir');await fs.access(path.join(path.dirname(file),live.shot));
   assert.ok(live.safety.some((e:any)=>e.kind==='block'),'blocked clicks appear in the safety feed');assert.ok(live.tokens>0);}
  const kinds=(k:string)=>first.problems.filter(p=>p.kind===k);
  assert.ok(kinds('http-error').some(p=>p.pageTitle==='报表'&&/500/.test(p.text)),'报表 500 is found');
  assert.ok(kinds('defect').some(p=>p.pageTitle==='知识库'&&/不见了/.test(p.text)),'vanishing record is found');
  assert.ok(kinds('defect').some(p=>p.pageTitle==='客户'&&/北方客户/.test(p.text)),'wrong search result is found');
  // Guard: the clear-all and the delete of an existing record were refused, not clicked.
  assert.equal(site.state.cleared,false);assert.ok(!site.state.deletes.includes('产品手册'));assert.ok(site.state.kb.some(k=>k.name==='产品手册'));
  assert.ok(first.blocked.some(b=>/清空/.test(b.reason)),JSON.stringify(first.blocked));assert.ok(first.blocked.some(b=>/本次运行标记/.test(b.reason)),JSON.stringify(first.blocked));
  // Only the passing scenario is remembered (so later runs do not repeat it), with a run-id placeholder, not this run's tag.
  assert.deepEqual(first.scenarios.map(s=>s.title),['新建知识库']);assert.ok(JSON.stringify(first.scenarios[0].steps).includes('${RUN_ID}'));
  // Cleanup removed only what this run created.
  assert.ok(first.cleanup.done.length>=1,JSON.stringify(first.cleanup)+JSON.stringify(site.state.kb)+JSON.stringify(first.blocked));assert.ok(site.state.kb.every(k=>!k.name.includes(first.runTag)),JSON.stringify(site.state.kb)+JSON.stringify(first.cleanup)+JSON.stringify(site.state.deletes));
  assert.ok(site.state.deletes.every(name=>name.includes(first.runTag)));
  assert.ok(first.writes.some(w=>w.method==='POST'&&/\/api\/kb$/.test(w.url)));
  const kbPage=first.pages.find(p=>p.title==='知识库')!;assert.ok(['新建知识库','保存'].every(l=>kbPage.actions.find(a=>a.label===l)?.status!=='untested'),JSON.stringify(kbPage.actions));assert.equal(kbPage.actions.find(a=>a.label==='清空全部')?.status,'blocked');
  assert.equal(kinds('http-error').length,1,'one 500 is reported once');
  assert.equal(r.ok,false);const html=await fs.readFile(path.join(r.directory,'index.html'),'utf8');assert.match(html,/AI 自动探索报告/);assert.match(html,/功能缺陷/);assert.match(html,/接口错误/);
  // Covered test points are counted per page and remembered in the map.
  const kbPts=first.pages.find(p=>p.title==='知识库')!.points!;assert.ok(kbPts.total>0&&kbPts.covered>0,JSON.stringify(kbPts));assert.ok(first.map.find(m=>m.title==='知识库')!.points.length>=kbPts.covered);
  // Run 2: the system changed. Nothing is replayed against a baseline; exploration goes on with what is not covered; new page explored; missing page reported.
  site.state.version=2;const decideBefore=calls.decide;
  const memory={pages:first.map,scenarios:first.scenarios.map(s=>({...s,status:'active'}))};
  r=await go(memory);const second=results.at(-1)!;
  assert.ok(second.problems.some(p=>p.kind==='page-missing'&&p.pageTitle==='报表'));
  assert.ok(!second.problems.some(p=>p.kind==='baseline-drift'),'no baseline replay');
  const kb=second.pages.find(p=>p.title==='知识库')!;assert.ok(kb.scenarios.every(s=>s.new),'remembered scenarios are not replayed');assert.ok(kb.points!.covered>=kbPts.covered,'coverage carries over');
  assert.ok(kb.actions.every(a=>a.status!=='untested'||a.reason));
  assert.ok(second.pages.find(p=>p.title==='公告')?.scenarios.some(s=>s.status==='passed'),'new page explored');assert.ok(calls.decide>decideBefore);
  assert.equal(site.state.cleared,false);assert.ok(site.state.kb.some(k=>k.name==='产品手册'));
 }finally{
  for(const[k,v]of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
  gateway.closeAllConnections();await new Promise<void>(resolve=>gateway.close(()=>resolve()));await site.close();await fs.rm(dir,{recursive:true,force:true});
 }
});

test('read-only exploration refuses saving, uploading and system AI actions',async()=>{
 const {ActionGuard,GuardError}=await import('../src/action-guard.js');const {chromium}=await import('@playwright/test');
 const browser=await chromium.launch({channel:'chromium'});const page=await browser.newPage();
 try{
  await page.setContent('<main><button id="save">保存</button><button id="gen">生成内容</button><button id="open">新建</button><button id="kb">存入知识库</button><button id="write">开始写作</button><table><tr><td>RL1 记录</td><td><button id="del">删除</button></td></tr><tr><td>旧记录</td><td><button id="del2">删除</button></td></tr></table><button id="out">退出登录</button><textarea id="chat"></textarea></main>');
  const ro=new ActionGuard({writes:false,runTag:'RL1',aiQuota:3},'http://127.0.0.1');const rw=new ActionGuard({writes:true,runTag:'RL1',aiQuota:1},'http://127.0.0.1');
  const click=(g:any,sel:string)=>g.check(page,{id:'s',description:sel,action:'click',target:{by:'css',value:sel}},page.locator(sel));
  await assert.rejects(click(ro,'#save'),GuardError);await assert.rejects(click(ro,'#gen'),GuardError);await assert.rejects(click(ro,'#del'),GuardError);await assert.rejects(click(ro,'#kb'),/只读/);await assert.rejects(click(ro,'#write'),/只读/);
  await click(ro,'#open');
  await assert.rejects(click(rw,'#out'),/禁止操作/);await assert.rejects(click(rw,'#del2'),/本次运行标记/);await click(rw,'#del');
  await click(rw,'#gen');await assert.rejects(click(rw,'#gen'),/上限/);
  await assert.rejects(rw.check(page,{id:'s',description:'发送',action:'press',value:'Enter',target:{by:'css',value:'#chat'}},page.locator('#chat')),/上限/);
  await assert.rejects(ro.check(page,{id:'s',description:'上传',action:'upload',value:'x',target:{by:'css',value:'#save'}}),/只读/);
  await assert.rejects(rw.check(page,{id:'s',description:'外部',action:'goto',value:'https://example.com'},undefined,'https://example.com/'),/不离开/);
 }finally{await browser.close();}
});

test('scan clicks the menu copy that receives clicks, counts the start page, honours scope; read-only skips write scenarios and aborts write requests',{timeout:120000},async()=>{
 const {mapSite,explore}=await import('../src/explore.js');const {chromium}=await import('@playwright/test');
 const requests:string[]=[];
 // Like poc: the menu is rendered twice and the first copy is covered by an overlay; the start page is "聊天".
 const menu=(sel:string)=>`<ul class="ant-menu" role="menu">${['聊天','OCR'].map(x=>`<li class="ant-menu-item${x===sel?' ant-menu-item-selected':''}" role="menuitem"><a href="/${x==='聊天'?'chat':'ocr'}">${x}</a></li>`).join('')}</ul>`;
 const page=(sel:string,body:string)=>`<meta charset="utf-8"><aside class="ant-layout-sider" style="position:relative;width:200px;float:left">${menu(sel)}<div style="position:absolute;inset:0;background:#fff">${menu(sel)}</div></aside><main style="margin-left:220px">${body}</main>`;
 const site=http.createServer(async(req,res)=>{let b='';for await(const c of req)b+=c;if(req.method!=='GET')requests.push(req.method+' '+req.url);res.setHeader('Content-Type','text/html; charset=utf-8');
  if(req.url==='/ocr'){res.end(page('OCR','<h1>OCR</h1><button id="send" onclick="fetch(\'/api/chat/send\',{method:\'POST\'})">发送</button><button onclick="fetch(\'/api/knShare/list\',{method:\'POST\'})">刷新历史</button>'));return;}
  res.end(page('聊天','<h1>聊天</h1>'));});
 const port=await listen(site);const url='http://127.0.0.1:'+port;
 const browser=await chromium.launch({channel:'chromium'});
 try{
  const p=await browser.newPage();await p.goto(url+'/chat');const cfg=configSchema.parse({baseURL:url,casesFile:'x'});
  assert.deepEqual((await mapSite(p,cfg,10,undefined,()=>{})).map(x=>x.title),['聊天','OCR']);
  await p.goto(url+'/chat');assert.deepEqual((await mapSite(p,cfg,10,['OCR'],()=>{})).map(x=>x.title),['OCR']);
  await p.goto(url+'/chat');await assert.rejects(mapSite(p,cfg,10,['不存在'],()=>{}),/没有找到要探索的「不存在」/);
  // Read-only run: remembered scenarios are not replayed; a scenario whose click sends a write request is aborted at the network and
  // does not count, a read POST still passes.
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'explore-ro-'));
  // The first call lists the page's functions and flows (none here), then the scripted scenarios.
  const script=[{flows:[]},{scenario:'刷新历史',kind:'read',action:{action:'click',target:{by:'role',value:'button',name:'刷新历史'}}},{verify:[{action:'assertVisible',target:{by:'role',value:'button',name:'刷新历史'},check:'按钮还在'}]},
   {scenario:'发送消息',kind:'read',action:{action:'click',target:{by:'role',value:'button',name:'发送'}}},{verify:[{action:'assertVisible',target:{by:'role',value:'button',name:'发送'},check:'按钮还在'}]},{finished:true}];let turn=0;
  const gateway=http.createServer(async(req,res)=>{for await(const _ of req);reply(res,script[Math.min(turn++,script.length-1)]);});const gp=await listen(gateway);
  const saved=process.env.MODEL_BASE_URL;process.env.MODEL_BASE_URL='http://127.0.0.1:'+gp;process.env.MODEL_NAME??='fixture';
  try{
   const ocrKey=(await import('../src/explore.js')).pageKey(['OCR']);
   const sc={id:'W1',pageKey:ocrKey,pageTitle:'OCR',title:'发送消息',kind:'write' as const,steps:[{id:'s1',description:'点发送',action:'click' as const,target:{by:'role' as const,value:'button',name:'发送'}}],checks:[],createdAt:'t',status:'active' as const};
   const ro={id:'R1',pageKey:ocrKey,pageTitle:'OCR',title:'刷新历史',kind:'read' as const,steps:[{id:'s1',description:'刷新历史',action:'click' as const,target:{by:'role' as const,value:'button',name:'刷新历史'}}],checks:[],createdAt:'t',status:'active' as const};
   const r=await explore(configSchema.parse({baseURL:url+'/chat',casesFile:'x',stepTimeoutMs:1500}),{maxPages:5,maxScenariosPerPage:2,maxSteps:4,tokenBudget:100000,writes:false,cleanup:false,aiQuota:0,scope:['OCR']},{pages:[],scenarios:[sc,ro]},dir,()=>{},async()=>{});
   const ocr=r.pages.find(x=>x.title==='OCR')!;assert.ok(!ocr.scenarios.some(x=>x.id==='W1'||x.id==='R1'),'not replayed');
   assert.deepEqual(ocr.scenarios.map(x=>[x.title,x.status]),[['刷新历史','pending'],['发送消息','blocked']],JSON.stringify(ocr.scenarios));
   assert.ok(!requests.some(x=>x.includes('/api/chat/send')),requests.join());assert.ok(requests.some(x=>x.includes('/api/knShare/list')),'POST queries still pass, even when the path mentions share');
  }finally{process.env.MODEL_BASE_URL=saved;gateway.closeAllConnections();gateway.close();await fs.rm(dir,{recursive:true,force:true});}
 }finally{await browser.close();site.closeAllConnections();site.close();}
});
