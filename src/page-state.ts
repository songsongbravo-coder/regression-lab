import type {Page} from '@playwright/test';
import {expect} from '@playwright/test';

export function safeURL(value:string){try{const url=new URL(value);for(const key of [...url.searchParams.keys()])if(/token|password|secret|key|code|ticket/i.test(key))url.searchParams.set(key,'[REDACTED]');return url.href;}catch{return value;}}
export async function authorizeFirstTenant(page:Page,evidence:(name:string)=>Promise<void>){
 const modal=page.locator('.authorization-modal').filter({hasText:'是否授权登录'}).first();
 if(!await modal.isVisible())return false;
 const first=modal.locator('.auth-card').first();await expect(first).toBeVisible({timeout:10000});await first.click();
 await evidence('tenant-first-selected');await modal.getByRole('button',{name:/^\s*授\s*权\s*$/}).click();await expect(modal).toBeHidden({timeout:20000});return true;
}
export async function waitForAppReady(page:Page,options:{timeout?:number;authenticated?:boolean;passwordSelector?:string;successSelector?:string;evidence?:(name:string)=>Promise<void>}={}){
 let previous='',stable=0;const timeout=options.timeout||25000;
 try{await expect.poll(async()=>{
  if(await authorizeFirstTenant(page,options.evidence|| (async()=>{}))){previous='';stable=0;return false;}
  const snapshot=await page.evaluate(({passwordSelector,successSelector})=>{
   const text=document.body?.innerText.trim()||'';const passwords=[...document.querySelectorAll(passwordSelector||'input[type=password]')].some(e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.visibility!=='hidden'&&s.display!=='none';});
   const loading=[...document.querySelectorAll('.ant-skeleton,.el-skeleton,[aria-busy=true],[data-loading=true]')].some(e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.visibility!=='hidden'&&s.display!=='none';});
   const success=!successSelector||[...document.querySelectorAll(successSelector)].some(e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.visibility!=='hidden'&&s.display!=='none';});
   const nodes=[...document.querySelectorAll('a,button,input,nav,[role=menuitem]')].filter(e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.visibility!=='hidden'&&s.display!=='none';}).map(e=>(e.textContent||'').trim().slice(0,80));
   const navigation=[...document.querySelectorAll('nav a,nav button,aside a,aside button,[role=menuitem],.ant-menu-item')].filter(e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.visibility!=='hidden'&&s.display!=='none';}).map(e=>(e.textContent||'').trim()).filter(Boolean);
   return {path:location.origin+location.pathname,text:text.slice(0,12000),passwords,loading,success,nodes,navigation};
  },{passwordSelector:options.passwordSelector,successSelector:options.successSelector});
  const shellReady=!!options.authenticated&&snapshot.navigation.length>0;
  if((options.authenticated&&snapshot.passwords)||(snapshot.loading&&!shellReady)||!snapshot.success||!snapshot.text||/是否授权登录/.test(snapshot.text)){stable=0;previous='';return false;}
  const fingerprint=JSON.stringify(shellReady?{path:snapshot.path,navigation:snapshot.navigation}:{path:snapshot.path,text:snapshot.text,nodes:snapshot.nodes});stable=fingerprint===previous?stable+1:0;previous=fingerprint;return stable>=2;
 },{timeout,intervals:[250,500,500]}).toBe(true);}catch(e){throw Error('页面尚未就绪：仍在登录／租户授权／加载阶段，或登录成功标识未出现；已停止，未开始生成业务计划。 '+String(e).slice(0,600));}
}

// ---------- Waiting for the page to settle before it is judged ----------
// An assertion right after an action used to see the page mid-change: a dialog still fading out, a list still
// loading (0/0), a toast not yet shown. Settled means: no finite CSS/JS animation running on a visible element,
// no visible loading indicator, no XHR/fetch younger than LONG_REQUEST_MS in flight, and the page text and
// element count unchanged across two checks. Never throws: after the time limit the caller judges what it sees.
const pending=new WeakMap<Page,Map<import('@playwright/test').Request,number>>();
const LONG_REQUEST_MS=3000,LOADER_STABLE_MS=1500;
/** Tracks in-flight API requests of a page (once per page). */
export function trackRequests(page:Page){
 if(pending.has(page))return;const inflight=new Map<import('@playwright/test').Request,number>();pending.set(page,inflight);
 page.on('request',r=>{if(['xhr','fetch'].includes(r.resourceType()))inflight.set(r,Date.now());});
 const done=(r:import('@playwright/test').Request)=>inflight.delete(r);page.on('requestfinished',done);page.on('requestfailed',done);
}
// Runs in the page. Kept as source text: a compiled function would carry the build tool's helpers (__name) into the page.
const settleProbe=`(()=>{
 const shown=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.visibility!=='hidden'&&s.display!=='none'&&Number(s.opacity)>0.05;};
 // Infinite animations (spinners, blinking cursors, breathing dots) never end and are not waited for;
 // a visible loading indicator is caught by the selector list instead.
 const moving=(document.getAnimations?document.getAnimations():[]).filter(a=>{if(a.playState!=='running')return false;const t=a.effect&&a.effect.getComputedTiming?a.effect.getComputedTiming():null;if(!t||t.iterations===Infinity||t.endTime===Infinity)return false;const el=a.effect.target;return !el||shown(el);});
 const loading=[...document.querySelectorAll('.ant-spin-spinning,.ant-skeleton,.ant-skeleton-active,.el-loading-mask,.el-skeleton,.van-loading,.loading-mask,[aria-busy=true],[data-loading=true]')].filter(shown);
 const text=document.body?document.body.innerText:'';
 return {busy:moving.length?'动画进行中':loading.length?'加载中':'',print:text.length+':'+document.getElementsByTagName('*').length+':'+text.slice(0,400)+text.slice(-400)};
})()`;
export const settleTimeoutMs=()=>Math.max(0,Number(process.env.STEP_SETTLE_MS??8000));
export async function waitForSettled(page:Page,timeout=settleTimeoutMs()):Promise<{settled:boolean;waitedMs:number;reason?:string}>{
 trackRequests(page);const started=Date.now();let previous='';let reason='';let sameSince=0;
 while(true){
  let state:{busy:string;print:string}|undefined;
  try{state=await page.evaluate(settleProbe) as {busy:string;print:string};}catch{state=undefined;}   // navigating: the next check sees the new page
  const now=Date.now();const inflight=[...(pending.get(page)?.values()||[])].filter(t=>now-t<LONG_REQUEST_MS).length;
  const busy=!state?'页面跳转中':state.busy||(inflight?'接口请求未返回':'');
  const same=!!state&&state.print===previous;if(!same)sameSince=now;previous=state?.print||'';
  if(!busy&&same)return {settled:true,waitedMs:now-started};
  // Some regions show a loading indicator for good (a panel that never loads, an AI area that keeps "检索中"). With no
  // animation, no request in flight and nothing on the page changing for LOADER_STABLE_MS, that indicator is not
  // waited for any longer; a list that is really loading changes or has its request in flight.
  if(busy==='加载中'&&same&&!inflight&&now-sameSince>=LOADER_STABLE_MS)return {settled:true,waitedMs:now-started,reason:'加载提示一直显示，页面已不再变化'};
  reason=busy||'页面内容仍在变化';
  if(now-started>=timeout)return {settled:false,waitedMs:now-started,reason};
  await page.waitForTimeout(150).catch(()=>{});
 }
}
