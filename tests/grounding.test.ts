import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {chromium} from '@playwright/test';
import {run} from '../src/runner.js';
import {configSchema,validatePlan} from '../src/schema.js';
import {normalizeGeneratedPlan} from '../src/model.js';
import {pageSnapshot,durableTarget} from '../src/page-snapshot.js';

// Shaped like the real OCR page: the menu text repeats, the upload area is not a button, the dialog only appears after a click.
const page=`<meta charset="utf-8"><aside><nav><ul role="menu"><li role="menuitem"><span>聊天</span></li><li role="menuitem"><span>OCR</span></li></ul></nav></aside>
<main><h1>OCR</h1><div class="ant-upload" tabindex="0"><span>点击上传或将图片拖拽到此处</span><input type="file" accept="image/png" style="display:none"></div>
<button id="open">打开设置</button><div hidden><span>OCR</span></div></main>
<script>document.querySelector('#open').onclick=()=>{const d=document.createElement('div');d.setAttribute('role','dialog');d.innerHTML='<h2>设置</h2><button>确 定</button>';document.body.append(d);d.querySelector('button').onclick=()=>{d.remove();document.querySelector('h1').textContent='OCR 已保存';};};</script>`;
const ref=(snapshot:string,pattern:RegExp)=>snapshot.split('\n').map(line=>pattern.test(line)?/\[ref=(\w+)\]/.exec(line)?.[1]:undefined).find(Boolean);
const listen=(server:http.Server)=>new Promise<number>(resolve=>server.listen(0,'127.0.0.1',()=>resolve((server.address() as any).port)));
const reply=(res:http.ServerResponse,value:unknown)=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(value)}}]}));};

async function harness(plan:(id:string,snapshot:string)=>unknown,choose:(description:string,snapshot:string)=>unknown,options:{withNote?:boolean}={}){
 const calls={plans:0,groundings:0,screenshots:0,dataRequests:0,problems:[] as string[]};
 const web=http.createServer((_,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end(options.withNote?page.replace('</main>','<label>说明<input id="note"></label></main>'):page);});
 const gateway=http.createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;const content=JSON.parse(body).messages[1].content;
  const text=Array.isArray(content)?content[0].text:content;const payload=JSON.parse(text.slice(text.indexOf('\n')+1));
  if(text.startsWith('Generate synthetic regression test data')){calls.dataRequests++;reply(res,{value:'回归说明'});return;}
  if(text.startsWith('Choose the page element')){calls.groundings++;if(Array.isArray(content)&&content[1]?.image_url?.url.startsWith('data:image/jpeg;base64,'))calls.screenshots++;calls.problems.push(payload.problem);reply(res,choose(payload.step.description,payload.snapshot));return;}
  calls.plans++;assert.match(payload.observation.snapshot,/\[ref=e\d+\]/);assert.equal(payload.observation.elements,undefined);reply(res,plan(payload.test.id,payload.observation.snapshot));
 });
 const webPort=await listen(web),modelPort=await listen(gateway);const dir=await fs.mkdtemp(path.join(os.tmpdir(),'grounding-'));
 const saved={MODEL_BASE_URL:process.env.MODEL_BASE_URL,MODEL_NAME:process.env.MODEL_NAME};Object.assign(process.env,{MODEL_BASE_URL:'http://127.0.0.1:'+modelPort,MODEL_NAME:'fixture'});
 const scripts:any[]=[];
 const execute=async(cases:{id:string;expectations:string[]}[],extra:object={})=>{const casesFile=path.join(dir,'cases.json');await fs.writeFile(casesFile,JSON.stringify(cases.map(c=>({id:c.id,module:'OCR',title:'OCR 页面 '+c.id,instructions:'检查 OCR 页面',expectations:c.expectations.map((text,i)=>({id:'E'+(i+1),text})),origin:'Sheet:'+c.id}))));return run(configSchema.parse({baseURL:'http://127.0.0.1:'+webPort,casesFile,outputDir:path.join(dir,'runs'),stepTimeoutMs:1500,...extra}),{onCaseScript:s=>scripts.push(s)});};
 const close=async()=>{for(const[k,v]of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}for(const server of [web,gateway]){server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}await fs.rm(dir,{recursive:true,force:true});};
 return {calls,execute,close,dir,scripts};
}

test('planner refs become durable locators; ambiguous or wrong locators are re-chosen from the live page and reported with the script',{timeout:90000},async()=>{
 const steps=(snapshot:string)=>[
  {id:'s1',description:'点击左侧 OCR 菜单',action:'click',target:{by:'ref',value:ref(snapshot,/menuitem "OCR"/)}},
  {id:'s2',description:'左侧菜单显示 OCR',action:'assertVisible',target:{by:'text',value:'OCR'},expectationId:'E1'},
  {id:'s3',description:'上传区域显示提示文字',action:'assertVisible',target:{by:'role',value:'button',name:'点击上传或将图片拖拽到此处'},expectationId:'E2'},
  {id:'s4',description:'打开设置',action:'click',target:{by:'role',value:'button',name:'打开设置'},timeoutMs:120000},
  {id:'s5',description:'点击设置弹窗里的确定',action:'click',target:{by:'role',value:'button',name:'确定'}},
  {id:'s6',description:'标题显示已保存',action:'assertText',target:{by:'css',value:'h1'},value:'OCR 已保存',expectationId:'E3'}];
 const choices:Record<string,RegExp>={'左侧菜单显示 OCR':/menuitem "OCR"/,'上传区域显示提示文字':/generic \[ref=\w+\]: 点击上传或将图片拖拽到此处/,'点击设置弹窗里的确定':/button "确 定"/};
 const h=await harness((id,snapshot)=>({caseId:id,steps:steps(snapshot)}),(description,snapshot)=>({ref:ref(snapshot,choices[description])}));
 const cases=[{id:'C1',expectations:['左侧菜单有 OCR','显示上传提示','保存后标题更新']}];
 try{
  let r=await h.execute(cases);const done=r.report.results[0].attempts[0].steps;
  assert.equal(r.ok,true,String(r.report.results[0].error));assert.deepEqual(done.map(s=>s.status),Array(6).fill('passed'));
  assert.deepEqual(done.filter(s=>s.grounding).map(s=>s.id),['s2','s3','s5']);
  assert.match(done[1].grounding!.problem,/匹配到 2 个元素/);assert.match(done[2].grounding!.problem,/没有找到可用的元素/);
  assert.equal(done[1].grounding!.chosen,"getByRole('menuitem', { name: 'OCR' })");assert.equal(done[2].grounding!.planned,'role button "点击上传或将图片拖拽到此处"');
  assert.equal(h.calls.plans,1);assert.equal(h.calls.groundings,3);assert.equal(h.calls.screenshots,3);
  // The planner's ref was pinned before anything ran; the over-limit timeout was capped instead of rejecting the plan.
  const planned=JSON.parse(await fs.readFile(path.join(r.directory,'001/attempt-0/plan.json'),'utf8'));
  assert.deepEqual(planned.steps[0].target,{by:'locator',value:'internal:role=menuitem[name="OCR"i]',code:"getByRole('menuitem', { name: 'OCR' })"});assert.equal(planned.steps[3].timeoutMs,60000);
  // The script goes back with the re-chosen locators, so the library can propose them for confirmation.
  const script=h.scripts.at(-1);assert.equal(script.source,'planned');assert.equal(script.status,'passed');assert.deepEqual(script.grounded.map((g:any)=>g.index),[1,2,4]);
  assert.deepEqual(script.grounded.map((g:any)=>g.target.by),['locator','locator','locator']);assert.equal(script.grounded[0].chosen,"getByRole('menuitem', { name: 'OCR' })");
  assert.match(await fs.readFile(path.join(r.directory,'index.html'),'utf8'),/定位已按当前页面重新选择/);
  // Replaying the script with the confirmed locators needs no planning and no grounding.
  const confirmed={...script.plan,steps:script.plan.steps.map((s:any,i:number)=>{const g=script.grounded.find((x:any)=>x.index===i);return g?{...s,target:g.target}:s;})};
  r=await h.execute(cases,{scripts:{C1:{plan:confirmed,source:'version'}}});assert.equal(r.ok,true,String(r.report.results[0].error));assert.equal(h.calls.plans,1);assert.equal(h.calls.groundings,3);assert.equal(h.scripts.at(-1).source,'version');
  assert.ok(r.report.results[0].attempts[0].steps.every(s=>!s.grounding));
 }finally{await h.close();}
});

test('grounding never re-points a step to an unrelated element: no clear match fails only that case',{timeout:90000},async()=>{
 const plans:Record<string,unknown[]>={
  C1:[{id:'s1',description:'显示保存成功提示',action:'assertVisible',target:{by:'text',value:'保存成功'},expectationId:'E1'}],
  C2:[{id:'s1',description:'点击不存在的按钮',action:'click',target:{by:'role',value:'button',name:'删除'}},{id:'s2',description:'检查标题',action:'assertText',target:{by:'css',value:'h1'},value:'OCR',expectationId:'E1'}],
  C3:[{id:'s1',description:'页面标题',action:'assertText',target:{by:'css',value:'h1'},value:'OCR',expectationId:'E1'}]};
 // A refusal, then a ref that does not exist on the page: neither may pass.
 const h=await harness(id=>({caseId:id,steps:plans[id]}),description=>description==='显示保存成功提示'?{ref:null,reason:'当前页面没有保存成功提示'}:{ref:'e999'});
 try{
  const r=await h.execute([{id:'C1',expectations:['提示保存成功']},{id:'C2',expectations:['标题']},{id:'C3',expectations:['标题']}]);
  assert.equal(r.report.abortedReason,undefined);assert.deepEqual(r.report.results.map(x=>x.status),['failed','failed','passed']);
  assert.match(r.report.results[0].error!,/页面上找不到这一步对应的元素：显示保存成功提示（计划的定位没有找到可用的元素；按当前页面重新选择也没有找到：当前页面没有保存成功提示）/);
  assert.match(r.report.results[1].error!,/页面上找不到这一步对应的元素：点击不存在的按钮/);assert.equal(h.calls.groundings,2);
 }finally{await h.close();}
});

test('page snapshots hide password values and configured secrets; duplicate elements get index locators',{timeout:30000},async()=>{
 const name='GROUNDING_TEST_API_KEY',old=process.env[name];process.env[name]='sk-grounding-secret-123';const browser=await chromium.launch({headless:true,channel:'chromium'});
 try{
  const p=await browser.newPage();await p.setContent('<label>账号<input value="admin"></label><label>密码<input type="password" value="TopSecret-77"></label><label>令牌<input value="sk-grounding-secret-123"></label><button>保存</button><button>保存</button>');
  const snapshot=await pageSnapshot(p);
  assert.ok(snapshot.includes('admin'));assert.ok(!snapshot.includes('TopSecret-77'));assert.ok(!snapshot.includes('sk-grounding-secret-123'));assert.match(snapshot,/textbox "密码" \[ref=\w+\]: \[REDACTED\]/);
  const buttons=snapshot.split('\n').filter(line=>line.includes('button "保存"')).map(line=>/\[ref=(\w+)\]/.exec(line)![1]);assert.equal(buttons.length,2);
  const second=await durableTarget(p,buttons[1]);assert.equal(second?.target.code,"getByRole('button', { name: '保存' }).nth(1)");assert.equal(await p.locator(second!.target.value).count(),1);
  assert.equal(await durableTarget(p,'e999'),undefined);
 }finally{await browser.close();if(old===undefined)delete process.env[name];else process.env[name]=old;}
});

test('step timeouts outside 100-60000 ms are capped instead of rejecting the plan',()=>{
 const c={id:'C',module:'OCR',title:'识别',preconditions:'',instructions:'上传图片',expectations:[{id:'E1',text:'识别完成'}],origin:'Sheet:2'};
 const plan=validatePlan(c,normalizeGeneratedPlan({caseId:'C',steps:[{id:'1',description:'等待识别结果',action:'assertText',target:{by:'css',value:'body'},value:'完成',expectationId:'E1',timeoutMs:180000},{id:'2',description:'检查页面',action:'assertVisible',target:{by:'css',value:'body'},timeoutMs:5}]}));
 assert.deepEqual(plan.steps.map(s=>s.timeoutMs),[60000,100]);
});

test('a filled field without a name is pinned by its position, not by the text it currently holds',{timeout:30000},async()=>{
 const browser=await chromium.launch({headless:true,channel:'chromium'});
 try{
  const p=await browser.newPage();
  // Shaped like the OCR page: an unlabeled mentions textarea that still holds the previous case's text, and a labeled one.
  await p.setContent('<section><strong>OCR识别内容</strong><div class="ant-mentions"><textarea class="rc-textarea" rows="5">增值税专用发票 发票代码:PLACEHOLDER-FPCODE-0001</textarea></div></section><section><textarea placeholder="请输入具体事项">旧的补充信息</textarea></section><p>本次回归测试数据仅用于验证OCR</p>');
  const snapshot=await pageSnapshot(p);const unlabeled=ref(snapshot,/textbox \[ref=\w+\]: 增值税专用发票/)!,labeled=ref(snapshot,/textbox "请输入具体事项"/)!,generatedText=ref(snapshot,/paragraph \[ref=\w+\]: 本次回归/)!;
  const field=await durableTarget(p,unlabeled);
  assert.deepEqual(field,{target:{by:'locator',value:'internal:role=textbox >> nth=0',code:"getByRole('textbox').first()"},cacheable:true});
  assert.deepEqual((await durableTarget(p,labeled))?.target.code,"getByRole('textbox', { name: '请输入具体事项' })");
  // Text that came from generated test data is usable now but must not be cached for the next run.
  assert.deepEqual(await durableTarget(p,generatedText,['本次回归测试数据仅用于验证OCR']),{target:{by:'locator',value:'internal:text="本次回归测试数据仅用于验证OCR"i',code:"getByText('本次回归测试数据仅用于验证OCR')"},cacheable:false});
  assert.equal((await durableTarget(p,generatedText))?.cacheable,true);
  // Reloading clears the field: the positional locator still finds it.
  await p.locator('textarea').first().fill('');assert.equal(await p.locator(field!.target.value).count(),1);
 }finally{await browser.close();}
});

test('a replan that redefines generated data reuses it; a data conflict blocks only that case',{timeout:90000},async()=>{
 let round=0;const fill=(id:string)=>({id:'s2',description:'填写说明',action:'fill',target:{by:'css',value:'#note'},value:'${DATA:'+id+'}'});
 const check={id:'s3',description:'标题',action:'assertText',target:{by:'css',value:'h1'},value:'OCR',expectationId:'E1'};
 const h=await harness((id,snapshot)=>{round++;
  // C1 first plans a missing button (forcing a replan), then redefines the data under the same name and kind.
  if(id==='C1')return {caseId:id,data:[{name:'note',kind:'text',prompt:round===1?'一句话说明':'换个说法的一句话说明'}],steps:[round===1?{id:'s1',description:'点击不存在的按钮',action:'click',target:{by:'role',value:'button',name:'删除'}}:{id:'s1',description:'打开设置',action:'click',target:{by:'ref',value:ref(snapshot,/button "打开设置"/)}},fill('note'),check]};
  // C2 reuses the name note for a different definition: only C2 is blocked.
  if(id==='C2')return {caseId:id,data:[{name:'note',kind:'text',prompt:'完全不同的定义'}],steps:[fill('note'),check]};
  return {caseId:id,steps:[check]};
 },()=>({ref:null}),{withNote:true});
 try{
  const r=await h.execute([{id:'C1',expectations:['标题']},{id:'C2',expectations:['标题']},{id:'C3',expectations:['标题']}]);
  assert.equal(r.report.abortedReason,undefined);assert.deepEqual(r.report.results.map(x=>x.status),['passed','blocked','passed']);
  assert.match(r.report.results[1].error!,/测试数据名称已被其他定义使用：note/);assert.equal(h.calls.dataRequests,1);
  const revised=JSON.parse(await fs.readFile(path.join(r.directory,'001/attempt-0/plan-revision-1.json'),'utf8'));assert.equal(revised.data[0].prompt,'一句话说明');
 }finally{await h.close();}
});
