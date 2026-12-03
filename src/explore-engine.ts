// Pure algorithms, compact snapshots, deterministic state diffs, 0-token defect probes and scenario plan schemas
// for AI autonomous exploration. No site-specific rules or hardcoding.
import {z} from 'zod';
import type {Page} from '@playwright/test';
import type {ActionGuard} from './action-guard.js';
import type {Step} from './schema.js';

export type PageInputState={key:string;label:string;value:string;selectedText?:string};
export type PageListItem={title:string;price?:number;snippet:string};
export type PageState={
 url:string;
 heading:string;
 detailTitles:string[];
 textHash:string;
 textLen:number;
 buttons:string[];
 alerts:string[];
 inputs:PageInputState[];
 listItems:PageListItem[];
 badges:string[];
 dialogs:number;
};

export type DiffMeta={
 action:string;
 targetLabel?:string;
 targetKey?:string;
 beforeSelectValue?:string;
 beforeSelectText?:string;
 afterSelectValue?:string;
 afterSelectText?:string;
 value?:string;
 apiCountDelta:number;
};

export type StateDiff={
 summary:string;
 noEffect:boolean;
 defect?:string;
};

/**
 * Compacts a full page ariaSnapshot (preserving all [ref=eN] from one consistent snapshot) by folding global
 * chrome subtrees outside <main> (navigation, contentinfo, complementary, menu, menubar) while preserving
 * page-level toolbar controls (combobox, searchbox, cart/back links, buttons) in header/secondary-header areas.
 */
export function compactExploreSnapshot(fullSnapshot:string,limit=10000):string{
 if(!fullSnapshot)return '';
 const lines=fullSnapshot.split('\n');
 const out:string[]=[];
 const dropRoles=new Set(['navigation','contentinfo','complementary','menu','menubar']);
 let skipIndent=-1;
 let mainIndent=-1;
 for(const line of lines){
  if(!line.trim()){continue;}
  const indent=line.search(/\S/);
  if(skipIndent>=0){
   if(indent>skipIndent)continue;
   skipIndent=-1;
  }
  if(mainIndent>=0&&indent<=mainIndent){
   mainIndent=-1;
  }
  if(mainIndent<0){
   const mainMatch=/^\s*-\s+main(?::|\s|\[|$)/.exec(line);
   if(mainMatch)mainIndent=indent;
  }
  if(mainIndent<0){
   const roleMatch=/^(\s*)-\s+(navigation|contentinfo|complementary|menu|menubar)(?::|\s|\[|$)/.exec(line);
   if(roleMatch&&dropRoles.has(roleMatch[2])){
    out.push(`${roleMatch[1]}- ${roleMatch[2]} (omitted)`);
    skipIndent=indent;
    continue;
   }
  }
  out.push(line);
 }
 const text=out.join('\n');
 return text.length>limit?text.slice(0,limit)+'\n- (snapshot truncated)':text;
}

const CAPTURE_STATE_SCRIPT=`(()=>{
 const visible=e=>{
  if(!e||!(e instanceof Element))return false;
  const r=e.getBoundingClientRect(),s=getComputedStyle(e);
  return r.width>0&&r.height>0&&s.visibility!=='hidden'&&s.display!=='none'&&Number(s.opacity)!==0;
 };
 const norm=s=>(s||'').replace(/\\s+/g,' ').trim();
 const url=location.pathname+location.search+location.hash;
 const mainRoot=document.querySelector('main,[role=main],.ant-layout-content,.el-main')||document.body;
 const headingEl=[...document.querySelectorAll('main h1,main h2,[role=main] h1,[role=main] h2,h1,h2,[class*=title]')].find(e=>visible(e)&&!e.closest('nav,aside,.ant-menu,.el-menu')&&norm(e.textContent));
 const heading=headingEl?norm(headingEl.textContent).slice(0,80):'';
 const detailTitles=[];
 const seenDetail=new Set();
 for(const e of mainRoot.querySelectorAll('h1,h2,h3,[class*=detail] [class*=name],[class*=detail] [class*=title],[class*=details_name],[data-test*=item-name]')){
  if(!visible(e)||e.closest('nav,aside,.ant-menu,.el-menu'))continue;
  const t=norm(e.textContent).slice(0,80);
  if(t&&!seenDetail.has(t)){seenDetail.add(t);detailTitles.push(t);if(detailTitles.length>=6)break;}
 }
 const bodyText=norm(mainRoot.innerText||'');
 let h=2166136261;
 for(let i=0;i<bodyText.length;i++){h^=bodyText.charCodeAt(i);h=Math.imul(h,16777619);}
 const textHash=(h>>>0).toString(16);
 const buttons=[];
 const seenBtn=new Set();
 for(const e of document.body.querySelectorAll('button,[role=button],input[type=button],input[type=submit]')){
  if(!visible(e)||e.closest('nav,aside,.ant-menu,.el-menu'))continue;
  const t=norm(e.innerText||e.getAttribute('aria-label')||e.value||e.getAttribute('title')).slice(0,50);
  if(t){buttons.push(t);if(buttons.length>=40)break;}
 }
 const alerts=[];
 const seenAlert=new Set();
 for(const e of document.querySelectorAll('.ant-message-error,.ant-notification-notice-error,.el-message--error,.el-notification .el-icon-error,[role=alert],[data-test=error],[class*=error-message]')){
  if(!visible(e))continue;
  const t=norm(e.innerText||e.textContent).slice(0,160);
  if(t&&!seenAlert.has(t)){seenAlert.add(t);alerts.push(t);if(alerts.length>=5)break;}
 }
 const inputs=[];
 const allInputs=[...document.querySelectorAll('input,textarea,select')];
 let idx=0;
 for(const el of allInputs){
  if(!visible(el))continue;
  const tag=el.tagName.toLowerCase();
  const type=(el.getAttribute('type')||'text').toLowerCase();
  if(['hidden','password','button','submit','reset','file','checkbox','radio'].includes(type))continue;
  idx++;
  let lbl='';
  if(el.id){const l=document.querySelector('label[for="'+CSS.escape(el.id)+'"]');if(l)lbl=norm(l.textContent);}
  if(!lbl)lbl=norm(el.getAttribute('aria-label')||el.getAttribute('placeholder')||el.getAttribute('title')||el.getAttribute('name')||el.id||('field#'+idx)).slice(0,50);
  const key=(tag+'|'+(el.getAttribute('name')||el.id||lbl||'#'+idx)).toLowerCase();
  const value=String(el.value??'').slice(0,80);
  const selectedText=tag==='select'?(el.selectedOptions&&el.selectedOptions[0]?norm(el.selectedOptions[0].textContent):''):undefined;
  inputs.push({key,label:lbl,value,...(selectedText!==undefined?{selectedText}:{})});
  if(inputs.length>=30)break;
 }
 const listItems=[];
 const parsePrice=txt=>{const m=/(?:[$¥€£]|RMB|USD)\\s*(\\d+(?:\\.\\d+)?)/i.exec(txt);return m?Number(m[1]):undefined;};
 const trRows=[...mainRoot.querySelectorAll('tbody tr,[role=row]')].filter(r=>visible(r)&&!r.closest('thead')&&norm(r.innerText).length>=2);
 if(trRows.length>=3){
  for(const row of trRows.slice(0,12)){
   const cells=[...row.querySelectorAll('td,[role=cell],th')].filter(visible);
   const cellText=cells.map(c=>norm(c.innerText)).find(t=>t&&!/^\\d+$/.test(t))||norm(row.innerText);
   if(cellText)listItems.push({title:cellText.slice(0,80),price:parsePrice(norm(row.innerText)),snippet:norm(row.innerText).slice(0,120)});
  }
 }else{
  let bestGroup=[];
  const containers=[mainRoot,...mainRoot.querySelectorAll('div,ul,section,ol')].slice(0,80);
  for(const c of containers){
   if(!visible(c))continue;
   const kids=[...c.children].filter(k=>visible(k)&&norm(k.innerText).length>=4);
   if(kids.length>=3){
    const byTag=new Map();
    for(const k of kids){const t=k.tagName;byTag.set(t,(byTag.get(t)||[]).concat(k));}
    for(const grp of byTag.values()){if(grp.length>=3&&grp.length>bestGroup.length)bestGroup=grp;}
   }
  }
  for(const item of bestGroup.slice(0,12)){
   const titleEl=[...item.querySelectorAll('a,h1,h2,h3,h4,strong,[class*=name],[class*=title],[data-test*=name]')].find(x=>visible(x)&&norm(x.innerText).length>=2);
   const rawText=norm(item.innerText);
   const title=titleEl?norm(titleEl.innerText).slice(0,80):(rawText.split(/\\n|\\s{2,}/)[0]||rawText).slice(0,80);
   if(title)listItems.push({title,price:parsePrice(rawText),snippet:rawText.slice(0,120)});
  }
 }
 const badges=[];
 for(const e of document.querySelectorAll('[class*=badge],[class*=count],[data-test*=badge]')){
  if(!visible(e)||e.closest('nav,aside'))continue;
  const t=norm(e.innerText);
  if(t&&t.length<=20)badges.push(t);
  if(badges.length>=10)break;
 }
 const dialogs=[...document.querySelectorAll('[role=dialog],[role=alertdialog],.ant-modal-wrap,.el-dialog__wrapper')].filter(visible).length;
 return {url,heading,detailTitles,textHash,textLen:bodyText.length,buttons,alerts,inputs,listItems,badges,dialogs};
})()`;

export async function capturePageState(page:Page):Promise<PageState|undefined>{
 return page.evaluate(CAPTURE_STATE_SCRIPT).catch(()=>undefined) as Promise<PageState|undefined>;
}

const normCmp=(s:string)=>s.replace(/[\s,，\-_.:：/]+/g,' ').trim().toLowerCase();
const cleanClickTarget=(s:string)=>normCmp(s.replace(/^(?:view details for|open|edit|delete|remove|查看详情|查看|详情|打开|进入)\s*/i,''));

function isAlreadySorted(items:PageListItem[],optionText:string):boolean{
 const opt=optionText.toLowerCase();
 const prices=items.map(x=>x.price).filter((p):p is number=>typeof p==='number'&&Number.isFinite(p));
 const titles=items.map(x=>x.title.trim()).filter(Boolean);
 if(/price.*low.*high|low.*high|价格.*升|价格.*从低到高|从低到高/i.test(opt)&&prices.length>=3){
  return prices.every((p,i)=>i===0||p>=prices[i-1]);
 }
 if(/price.*high.*low|high.*low|价格.*降|价格.*从高到低|从高到低/i.test(opt)&&prices.length>=3){
  return prices.every((p,i)=>i===0||p<=prices[i-1]);
 }
 if(/z\s*to\s*a|z\s*[-→]\s*a|name.*desc|名称.*降序|倒序/i.test(opt)&&titles.length>=3){
  return titles.every((t,i)=>i===0||t.localeCompare(titles[i-1])<=0);
 }
 if(/a\s*to\s*z|a\s*[-→]\s*z|name.*asc|名称.*升序|正序/i.test(opt)&&titles.length>=3){
  return titles.every((t,i)=>i===0||t.localeCompare(titles[i-1])>=0);
 }
 return true;
}

/**
 * Computes a concise semantic state diff between before/after states and detects deterministic, 0-false-alarm UI bugs:
 * 1) fill lost/overwrote another field; 2) select option reverted or sort had zero effect when list wasn't sorted;
 * 3) clicking item A opened a detail page showing item B (or Not Found).
 */
export function diffPageState(before:PageState|undefined,after:PageState|undefined,meta:DiffMeta):StateDiff{
 if(!before||!after)return {summary:'',noEffect:false};
 const parts:string[]=[];
 const urlChanged=after.url!==before.url;
 if(urlChanged)parts.push('跳转 '+after.url);
 else if(after.heading&&after.heading!==before.heading)parts.push('标题变为「'+after.heading+'」');
 if(after.dialogs>before.dialogs)parts.push('弹出弹窗');
 else if(after.dialogs<before.dialogs)parts.push('关闭弹窗');

 const newAlerts=after.alerts.filter(a=>!before.alerts.includes(a));
 if(newAlerts.length)parts.push('出现提示「'+newAlerts[0]+'」');

 const beforeBtnCounts=new Map<string,number>();
 for(const b of before.buttons)beforeBtnCounts.set(b,(beforeBtnCounts.get(b)||0)+1);
 const addedBtns:string[]=[];const removedBtns:string[]=[];
 const afterBtnCounts=new Map<string,number>();
 for(const b of after.buttons)afterBtnCounts.set(b,(afterBtnCounts.get(b)||0)+1);
 for(const [b,n] of afterBtnCounts)if(n>(beforeBtnCounts.get(b)||0))addedBtns.push(b);
 for(const [b,n] of beforeBtnCounts)if(n>(afterBtnCounts.get(b)||0))removedBtns.push(b);
 if(addedBtns.length||removedBtns.length){
  const change=[removedBtns.length?'-'+removedBtns.slice(0,2).join('/'):'',addedBtns.length?'+'+addedBtns.slice(0,2).join('/'):''].filter(Boolean).join(' ');
  parts.push('按钮变化（'+change+'）');
 }
 if(before.badges.join('|')!==after.badges.join('|'))parts.push('角标变为 '+(after.badges.join('/')||'空'));

 const beforeListStr=before.listItems.map(x=>x.title).join('|');
 const afterListStr=after.listItems.map(x=>x.title).join('|');
 if(beforeListStr!==afterListStr&&after.listItems.length)parts.push('列表首项「'+after.listItems[0].title+'」');

 const changedInputs=after.inputs.filter(ai=>{
  const bi=before.inputs.find(x=>x.key===ai.key);
  return !bi||bi.value!==ai.value||(ai.selectedText!==undefined&&bi.selectedText!==ai.selectedText);
 });
 if(changedInputs.length&&meta.action!=='fill')parts.push('控件更新 '+changedInputs.map(x=>x.label).slice(0,2).join('、'));
 if(!parts.length&&(after.textHash!==before.textHash||meta.apiCountDelta>0)){
  if(meta.apiCountDelta>0)parts.push('触发 '+meta.apiCountDelta+' 次接口');
  if(after.textHash!==before.textHash)parts.push('页面内容有更新');
 }

 let defect:string|undefined;

 // Probe 1: fill cross-field corruption / lost input detection.
 if(meta.action==='fill'&&meta.value&&meta.value.trim()){
  const want=meta.value.trim();
  const targetNorm=normCmp(meta.targetLabel||'');
  const normVal=(x:string)=>x.replace(/[\s,，\-]/g,'');
  const targetInput=targetNorm?after.inputs.find(x=>normCmp(x.label)===targetNorm||normCmp(x.label).includes(targetNorm)):undefined;
  const overwritten=after.inputs.find(ai=>{
   if(targetInput&&ai.key===targetInput.key)return false;
   const bi=before.inputs.find(x=>x.key===ai.key);
   return normVal(ai.value)===normVal(want)&&(!bi||normVal(bi.value)!==normVal(want));
  });
  if(targetInput&&normVal(targetInput.value)!==normVal(want)&&!normVal(targetInput.value).includes(normVal(want))){
   const label=targetInput.label||meta.targetLabel||'输入框';
   defect='在「'+label+'」填入「'+want.slice(0,60)+'」后，输入框里是「'+(targetInput.value.slice(0,60)||'空')+'」，填入的内容没有保留'+(overwritten?'（且「'+overwritten.label+'」被意外改写）':'');
  }
 }

 // Probe 2: select option reverted or explicit sort had zero effect on an unsorted list.
 if(!defect&&meta.action==='select'&&!urlChanged&&!newAlerts.length){
  const wantText=meta.afterSelectText||meta.value||'';
  if(meta.beforeSelectValue!==undefined&&meta.value!==undefined&&meta.beforeSelectValue!==meta.value&&meta.beforeSelectText!==meta.value&&meta.afterSelectValue===meta.beforeSelectValue&&meta.afterSelectText===meta.beforeSelectText){
   defect='切换「'+(meta.targetLabel||'下拉框')+'」为「'+meta.value+'」后选项未生效，仍保持「'+meta.afterSelectText+'」';
  }else if(before.listItems.length>=3&&beforeListStr===afterListStr&&wantText){
   const changedSelection=meta.beforeSelectValue!==meta.afterSelectValue||meta.beforeSelectText!==meta.afterSelectText;
   if(changedSelection&&!isAlreadySorted(before.listItems,wantText)){
    defect='切换排序「'+wantText+'」后，列表顺序没有任何变化（首项仍为「'+before.listItems[0].title+'」）';
   }
  }
 }

 // Probe 3: clicking a list item opened a detail page showing a different item or not-found error.
 if(!defect&&meta.action==='click'&&urlChanged&&before.listItems.length>=2&&meta.targetLabel){
  const clickedClean=cleanClickTarget(meta.targetLabel);
  if(clickedClean.length>=3){
   const matchedItems=before.listItems.filter(it=>{
    const tn=normCmp(it.title);
    return tn.length>=4&&(clickedClean===tn||clickedClean.endsWith(tn)||tn===clickedClean);
   });
   if(matchedItems.length===1){
    const clickedItem=matchedItems[0];
    const notCartOrCheckout=!/\/(cart|checkout|order)/i.test(after.url)&&!/\b(cart|checkout)\b|购物车|结账/i.test(after.heading);
    const singleDetailLike=after.listItems.length<2&&notCartOrCheckout;
    if(notCartOrCheckout&&/item not found|page not found|404|不存在/i.test(after.heading+' '+after.detailTitles.join(' '))){
     defect='点击列表条目「'+clickedItem.title+'」后，详情页提示「'+(after.heading||after.detailTitles[0]||'Not Found')+'」';
    }else if(singleDetailLike&&after.detailTitles.length){
     const detailsNorm=after.detailTitles.map(normCmp);
     const clickedNorm=normCmp(clickedItem.title);
     const hasClicked=detailsNorm.some(d=>d.includes(clickedNorm)||clickedNorm.includes(d));
     const wrongItem=!hasClicked&&before.listItems.find(other=>{
      const on=normCmp(other.title);
      return other.title!==clickedItem.title&&on.length>=4&&detailsNorm.some(d=>d===on||d.includes(on));
     });
     if(wrongItem){
      defect='从列表点击「'+clickedItem.title+'」进入详情页，但详情页显示的是另一个商品/条目「'+wrongItem.title+'」';
     }
    }
   }
  }
 }

 const noEffect=(meta.action==='click'||meta.action==='select')&&parts.length===0&&!urlChanged&&after.textHash===before.textHash&&meta.apiCountDelta===0;
 const summary=noEffect?'无明显变化（URL、文本、按钮、表单、列表、弹窗与接口均未变化）':parts.join('；');
 return {summary,noEffect,...(defect?{defect}:{})};
}

/**
 * When a repeated item action button (appearing >=3 times on one page) shows noEffect on click, probes up to 6
 * siblings (checking ActionGuard on every click!) to classify whether only a subset of items are broken.
 * Only reports a defect when >=1 sibling works and >=1 fails (0 false alarms on healthy sites).
 */
export async function probeSimilarToggleButtons(page:Page,buttonLabel:string,guard:ActionGuard):Promise<{defect?:string;observation?:string}>{
 if(!buttonLabel||!guard.policy.writes)return {};
 const btnLocator=page.getByRole('button',{name:buttonLabel,exact:true});
 const total=await btnLocator.count().catch(()=>0);
 if(total<3)return {};
 const worked:string[]=[];const broken:string[]=[];
 const state0=await capturePageState(page);
 const listTitles=state0?.listItems.map(x=>x.title)||[];
 // Read all matching buttons' nearest card/row title in order.
 const cards:string[]=await btnLocator.evaluateAll(els=>els.map((e,idx)=>{
  const box=e.closest('tr,[role=row],li,[role=listitem],.ant-card,.el-card,article,[class*=item],[class*=card]')||e.parentElement;
  const h=box&&box.querySelector('a,h1,h2,h3,h4,strong,[class*=name],[class*=title]');
  const txt=((h?.textContent||box?.textContent||'').replace(/\s+/g,' ').trim()).slice(0,50);
  return txt||('第'+(idx+1)+'项');
 })).catch(()=>[]);

 const limit=Math.min(total,6);
 // Re-query from the end or track titles carefully, because clicking an element may change its text (removing it from btnLocator)!
 const triedTitles=new Set<string>();
 for(let attempt=0;attempt<limit;attempt++){
  const currentCount=await btnLocator.count().catch(()=>0);
  if(currentCount===0)break;
  let pickedIndex=-1,pickedTitle='';
  for(let i=0;i<currentCount;i++){
   const t=await btnLocator.nth(i).evaluate((e,fallbackIdx)=>{
    const box=e.closest('tr,[role=row],li,[role=listitem],.ant-card,.el-card,article,[class*=item],[class*=card]')||e.parentElement;
    const h=box&&box.querySelector('a,h1,h2,h3,h4,strong,[class*=name],[class*=title]');
    const txt=((h?.textContent||box?.textContent||'').replace(/\s+/g,' ').trim()).slice(0,50);
    return txt||('第'+(fallbackIdx+1)+'项');
   },i).catch(()=>cards[attempt]||('第'+(attempt+1)+'项'));
   if(!triedTitles.has(t)){pickedIndex=i;pickedTitle=t;break;}
  }
  if(pickedIndex<0)break;
  triedTitles.add(pickedTitle);
  const target=btnLocator.nth(pickedIndex);
  try{
   const step:Step={id:'probe',description:'尝试点击「'+pickedTitle+'」的「'+buttonLabel+'」',action:'click',target:{by:'role',value:'button',name:buttonLabel}};
   await guard.check(page,step,target);
  }catch{
   break;
  }
  const before=await capturePageState(page);
  await target.click({timeout:2000}).catch(()=>{});
  await page.waitForTimeout(150);
  const after=await capturePageState(page);
  if(!before||!after)continue;
  const diff=diffPageState(before,after,{action:'click',targetLabel:buttonLabel,apiCountDelta:0});
  if(diff.noEffect)broken.push(pickedTitle);
  else worked.push(pickedTitle);
 }
 if(worked.length>=1&&broken.length>=1){
  const listHint=listTitles.length?'（页面共 '+listTitles.length+' 项）':'';
  return {defect:'同类「'+buttonLabel+'」按钮存在局部失效'+listHint+'：「'+worked.slice(0,2).join('」「')+'」等 '+worked.length+' 项可正常操作，但「'+broken.join('」「')+'」点击无任何反应'};
 }
 return {};
}

const LOGIN_CHECK_SCRIPT=`(()=>{
 const vis=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.visibility!=='hidden'&&s.display!=='none';};
 const pws=[...document.querySelectorAll('input[type=password]')].filter(vis);
 if(!pws.length)return false;
 // Ignore password inputs inside an in-app modal/drawer when a navigation shell is already visible.
 const hasShell=[...document.querySelectorAll('nav a,[role=navigation] a,.ant-menu-item,.el-menu-item')].some(vis);
 if(hasShell&&pws.every(p=>!!p.closest('[role=dialog],[role=alertdialog],.ant-modal,.el-dialog')))return false;
 return true;
})()`;

/** Returns true when the page is currently displaying a standalone login form (e.g. session expired or navigated to /). */
export async function isLoginPage(page:Page):Promise<boolean>{
 return Boolean(await page.evaluate(LOGIN_CHECK_SCRIPT).catch(()=>false));
}

/** Optional model tiering: use EXPLORE_EXEC_MODEL_* for step-by-step decide() while keeping main/vision model for planning & review. */
export function execModelEnv(base:NodeJS.ProcessEnv=process.env):NodeJS.ProcessEnv{
 if(!base.EXPLORE_EXEC_MODEL_NAME)return base;
 return {
  ...base,
  MODEL_NAME:base.EXPLORE_EXEC_MODEL_NAME,
  ...(base.EXPLORE_EXEC_MODEL_BASE_URL?{MODEL_BASE_URL:base.EXPLORE_EXEC_MODEL_BASE_URL}:{}),
  ...(base.EXPLORE_EXEC_MODEL_API_KEY?{MODEL_API_KEY:base.EXPLORE_EXEC_MODEL_API_KEY}:{}),
  ...(base.EXPLORE_EXEC_MODEL_TIMEOUT?{MODEL_TIMEOUT_MS:base.EXPLORE_EXEC_MODEL_TIMEOUT}:{}),
 };
}

export const plannedActionSchema=z.object({
 action:z.enum(['click','fill','select','press','goto']),
 target:z.object({by:z.string(),value:z.string().min(1),name:z.string().optional()}).optional(),
 value:z.string().optional(),
 say:z.string().optional(),
});
export const plannedScenarioSchema=z.object({
 title:z.string().min(1),
 kind:z.enum(['read','write']).default('read'),
 e2e:z.boolean().optional(),
 covers:z.array(z.string()).max(10).optional(),
 actions:z.array(plannedActionSchema).min(1).max(8),
 expect:z.string().optional(),
});
export type PlannedAction=z.infer<typeof plannedActionSchema>;
export type PlannedScenario=z.infer<typeof plannedScenarioSchema>;

export function parsePlannedScenarios(raw:unknown):PlannedScenario[]{
 if(!raw||typeof raw!=='object')return [];
 const list=(raw as any).plans;
 if(!Array.isArray(list))return [];
 const out:PlannedScenario[]=[];
 for(const item of list.slice(0,6)){
  const parsed=plannedScenarioSchema.safeParse(item);
  if(!parsed.success)continue;
  // Filter actions that require a target when none was supplied.
  const validActions=parsed.data.actions.filter(a=>a.action==='goto'||!!a.target);
  if(validActions.length)out.push({...parsed.data,actions:validActions});
 }
 return out;
}
