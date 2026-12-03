import type {Locator} from '@playwright/test';
import {checkStopped} from './run-control.js';
// CSS visibility alone also includes offscreen or overflow-clipped duplicate menus.
export async function resolveActionTarget(matches:Locator){
 const visible:Locator[]=[],reachable:Locator[]=[];
 for(const item of await matches.all()){
  if(!await item.isVisible())continue;visible.push(item);
  const hit=await item.evaluate(element=>{
   const box=element.getBoundingClientRect();let left=Math.max(0,box.left),right=Math.min(innerWidth,box.right),top=Math.max(0,box.top),bottom=Math.min(innerHeight,box.bottom);
   for(let parent=element.parentElement;parent;parent=parent.parentElement){const style=getComputedStyle(parent),rect=parent.getBoundingClientRect();if(/hidden|clip|scroll|auto/.test(style.overflowX)){left=Math.max(left,rect.left);right=Math.min(right,rect.right);}if(/hidden|clip|scroll|auto/.test(style.overflowY)){top=Math.max(top,rect.top);bottom=Math.min(bottom,rect.bottom);}}
   if(right-left<1||bottom-top<1)return false;
   for(const [x,y]of [[(left+right)/2,(top+bottom)/2],[left+1,top+1],[right-1,bottom-1]]){const hit=document.elementFromPoint(x,y);if(hit&&(hit===element||element.contains(hit)))return true;}
   return false;
  });
  if(hit)reachable.push(item);
 }
 const candidates=reachable.length?reachable:visible;
 return {target:candidates.length===1?candidates[0]:undefined,visibleCount:visible.length,reachableCount:reachable.length};
}
const actions=new Set(['click','fill','select','press']);
/**
 * Waits for a step's locator to mean exactly one element: actions need one visible, reachable element; assertions and
 * uploads accept one match (it may be hidden; the assertion decides). Several matches get a 1 second grace period only.
 */
export async function findUnique(matches:Locator,action:string,timeout:number):Promise<{target?:Locator;problem:string}>{
 const started=Date.now();let ambiguousSince:number|undefined;
 for(;;){
  checkStopped();let target:Locator|undefined,count:number;
  if(actions.has(action)){const r=await resolveActionTarget(matches);target=r.target;count=r.reachableCount||r.visibleCount;}
  else{const all=await matches.all();count=all.length;if(count===1)target=all[0];else if(count>1){const visible:Locator[]=[];for(const item of all)if(await item.isVisible())visible.push(item);if(visible.length===1)target=visible[0];else if(visible.length)count=visible.length;}}
  if(target)return {target,problem:''};
  const now=Date.now(),problem=count>1?'匹配到 '+count+' 个元素，无法确定是哪一个':'没有找到可用的元素';
  if(count>1){ambiguousSince??=now;if(now-ambiguousSince>=1000)return {problem};}else ambiguousSince=undefined;
  if(now-started>=timeout)return {problem};
  await new Promise(resolve=>setTimeout(resolve,200));
 }
}
