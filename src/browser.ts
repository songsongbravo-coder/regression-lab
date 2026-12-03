// Browser primitives shared by case runs and autonomous exploration: locating step targets, observing the page,
// opening the browser and performing one plan step.
import fs from 'node:fs/promises';
import path from 'node:path';
import {chromium,expect,type Page,type BrowserContext,type Locator} from '@playwright/test';
import type {Config,Step} from './schema.js';
import {askJSON} from './model.js';
import {safeURL,waitForAppReady,waitForSettled} from './page-state.js';
import {resolveActionTarget} from './action-target.js';
import {runSignal} from './run-control.js';
import {pageSnapshot} from './page-snapshot.js';
import {TestDataStore,uploadGenerated} from './test-data.js';
import type {ActionGuard} from './action-guard.js';
export const save=async(file:string,data:unknown)=>{await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,JSON.stringify(data,null,2));};
/** ${NAME} from the environment; ${EXTENSION_ID} and ${RUN_ID} (this run's tag for data it creates) from the run. */
export function substitute(v:string,extensionId='',runId=''){return v.replace(/\$\{([A-Z_][A-Z0-9_]*)\}/g,(_,k)=>{if(k==='EXTENSION_ID'){if(!extensionId)throw Error('Extension ID unavailable');return extensionId;}if(k==='RUN_ID'&&runId)return runId;if(process.env[k]===undefined)throw Error('Missing environment variable '+k);return process.env[k]!;});}
export function locator(page:Page,t:NonNullable<Step['target']>):Locator{switch(t.by){case'label':return page.getByLabel(t.value,{exact:true});case'role':return page.getByRole(t.value as any,{name:t.name,exact:true});case'text':return page.getByText(t.value,{exact:true});case'testId':return page.getByTestId(t.value);case'css':case'locator':return page.locator(t.value);case'ref':return page.getByRef(t.value);}}
// The planner sees the accessibility tree with element refs; fields keep form constraints the tree leaves out.
export async function observe(page:Page){
 const fields=await page.locator('input,select,textarea').evaluateAll(els=>els.filter(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&getComputedStyle(e).visibility!=='hidden';}).slice(0,80).map(e=>Object.fromEntries(Object.entries({tag:e.tagName.toLowerCase(),type:e.getAttribute('type'),name:e.getAttribute('name'),id:e.id,placeholder:e.getAttribute('placeholder'),label:e.getAttribute('aria-label'),required:e.hasAttribute('required'),maxLength:e.getAttribute('maxlength'),min:e.getAttribute('min'),max:e.getAttribute('max'),pattern:e.getAttribute('pattern'),accept:e.getAttribute('accept'),multiple:e.hasAttribute('multiple')}).filter(([,v])=>v!==null&&v!==''&&v!==false))));
 return {url:safeURL(page.url()),text:(await page.locator('body').innerText()).slice(0,6000),snapshot:await pageSnapshot(page).catch(()=>''),fields,fileInputs:await page.locator('input[type=file]').evaluateAll(els=>els.map(e=>({id:e.id,name:e.getAttribute('name'),accept:e.getAttribute('accept'),multiple:e.hasAttribute('multiple')})))};
}
export async function openContext(config:Config){
 const options={headless:config.headless,channel:'chromium',viewport:{width:1440,height:1000}};
 if(config.extensionPath){const ext=path.resolve(config.extensionPath);await fs.access(path.join(ext,'manifest.json'));const context=await chromium.launchPersistentContext('',{...options,args:['--disable-extensions-except='+ext,'--load-extension='+ext]});return {context,close:()=>context.close()};}
 const browser=await chromium.launch(options);const context=await browser.newContext({viewport:options.viewport});return {context,close:()=>browser.close()};
}
export async function extensionID(ctx:BrowserContext,config:Config){if(!config.extensionPath)return '';const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker',{timeout:10000});return new URL(worker.url()).host;}
/** Click; an element that only shows while its container is hovered gets its ancestors hovered first. */
export async function clickRevealing(t:Locator,timeout:number){
 try{await t.click({timeout:Math.min(timeout,5000)});return;}catch(e){if(!/Timeout|not visible|intercept/i.test(String(e)))throw e;
  // Caught by a part of the same control (the label text of a radio button): the click lands on that control anyway.
  if(/intercepts pointer events/.test(String(e))&&await t.evaluate(el=>{const r=el.getBoundingClientRect();const hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);const ctl=el.closest('label,button,a,[role=radio],[role=tab],[role=button],[role=checkbox],[role=switch],[role=option],[role=menuitem]')||el.parentElement;return !!hit&&(el.contains(hit)||!!ctl&&ctl.contains(hit));}).catch(()=>false)){await t.click({force:true,timeout});return;}}
 for(let up=1;up<=4;up++){const ancestor=t.locator('xpath='+Array(up).fill('..').join('/'));await ancestor.hover({timeout:2000}).catch(()=>{});if(await t.isVisible().catch(()=>false))break;}
 await t.click({timeout});
}
export async function perform(page:Page,s:Step,config:Config,ext:string,agent:()=>Promise<any>,data:TestDataStore,resolved?:Locator,guard?:ActionGuard){
 const v=s.action==='upload'?'':s.value||'';let t=resolved||(s.target?locator(page,s.target):undefined);
 if(!resolved&&t&&['click','fill','select','press','captcha'].includes(s.action)){const resolved=await resolveActionTarget(t);if(resolved.target)t=resolved.target;}
 const timeout=s.timeoutMs||config.stepTimeoutMs;
 // Judge the page only once it has stopped changing (dialogs closed, lists loaded); see waitForSettled.
 if(/^assert|^aiAssert$|^aiAct$/.test(s.action))await waitForSettled(page);
 // Exploration runs every action past the safety rules first, on the very element it will touch.
 if(guard)await guard.check(page,s,t,s.action==='goto'?new URL(v,config.baseURL).href:undefined);
 switch(s.action){
 case'goto':{const url=new URL(v,config.baseURL);if(!['http:','https:','chrome-extension:'].includes(url.protocol))throw Error('Unsupported navigation protocol');await page.goto(url.href,{timeout,waitUntil:'domcontentloaded'});await waitForAppReady(page,{authenticated:!!config.login?.enabled});break;}
 case'click':await clickRevealing(t!,timeout);break;
 case'fill':if(await t!.evaluate(el=>{const x=(el.tagName==='LABEL'?(el as HTMLLabelElement).control:el) as HTMLInputElement|null;return x?.readOnly===true;}).catch(()=>false))throw Error('这是只读输入框（日期、下拉等选择框），不能直接输入：先点击它，再在弹出的面板里点选');
  if(/^[/@#＠]/.test(v)||v.length<=2){await t!.fill('',{timeout});await t!.pressSequentially(v,{delay:60,timeout});}else await t!.fill(v,{timeout});break;
 case'select':await t!.selectOption(v,{timeout});break;
 case'upload':await uploadGenerated(page,t!,data.file(s.value!).file!,timeout);break;
 case'press':await t!.press(v,{timeout});break;
 case'assertText':await expect(t!).toContainText(v,{timeout});break;
 case'assertVisible':await expect(t!).toBeVisible({timeout});break;
 case'assertValue':await expect(t!).toHaveValue(v,{timeout});break;
 case'assertURL':await expect.poll(()=>page.url(),{timeout}).toContain(v);break;
 case'captcha':{const bytes=await t!.screenshot({timeout});const raw:any=await askJSON('Read the image character CAPTCHA. Return {text:string}. Preserve case. Do not add explanation.',['data:image/png;base64,'+bytes.toString('base64')]);if(typeof raw.text!=='string'||!raw.text.trim()||raw.text.length>32)throw Error('CAPTCHA returned invalid text');await page.locator(v).fill(raw.text.trim(),{timeout});break;}
 case'aiAct':await (await agent()).aiAct(s.prompt!);break;
 case'aiAssert':await visualAssert(page,await agent(),s.prompt!,s.timeoutMs);break;
 }
}

/**
 * A visual assertion looks at one screenshot. A page that is still changing used to fail it once and for all, while
 * the step screenshot taken a moment later showed the expected state. It is now checked again, on a settled page,
 * until it holds or the time limit (step timeout, else VISUAL_ASSERT_RETRY_MS, default 6 s) runs out; the error of
 * the last check is reported. Each extra check is one more model call, made only while the assertion fails.
 */
export async function visualAssert(page:Page,agent:{aiAssert:(prompt:string)=>Promise<unknown>},prompt:string,timeoutMs?:number){
 const limit=timeoutMs??Math.max(0,Number(process.env.VISUAL_ASSERT_RETRY_MS??6000));const started=Date.now();let checks=0;
 while(true){
  checks++;
  try{await agent.aiAssert(prompt);return checks;}
  catch(e){
   const left=limit-(Date.now()-started);
   if(left<=0||runSignal()?.aborted||/aborted|已停止|Target (page|closed)|has been closed/i.test(String(e))){if(checks>1&&e instanceof Error)e.message+='（页面稳定后共检查 '+checks+' 次，都不成立）';throw e;}
   await page.waitForTimeout(Math.min(1500,left)).catch(()=>{});await waitForSettled(page,Math.max(0,limit-(Date.now()-started)));
  }
 }
}
