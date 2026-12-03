// Safety rules for AI exploration on shared systems. The executor checks every action against the element it is
// about to touch, so the rules hold even when the model ignores its instructions.
import type {Page,Locator} from '@playwright/test';
import type {Step} from './schema.js';

export type GuardPolicy={writes:boolean;runTag:string;aiQuota:number};
/** An action the safety rules refused; nothing was clicked or typed. */
export class GuardError extends Error{}

const squash=(s:string)=>s.replace(/\s+/g,'');
// Never touched, whatever the mode: data wipes, session/tenant switches and account or permission administration.
export const forbidden=/清空|全部删除|批量删除|删除全部|一键删除|退出登录|退出系统|注销|登出|logout|logoff|signout|切换(租户|组织|企业|账号|团队|空间)|权限|成员管理|角色|系统设置|重置密码|修改密码|账号设置|安全设置/i;
export const destructive=/删除|移除|作废|撤销|撤回|delete|remove/i;
const addCartWord=/加入购物车|添加(到|至)购物车|add\s*to\s*cart/i;
const cartRemoveWord=/^(remove|移出购物车|移除购物车|取消加购|remove\s*from\s*cart)$/i;
const confirmWord=/^(确定|确认|是|ok|好的|继续|删除|确认删除|确定删除)$/i;
const destructiveDialog=/删除|移除|清空|不可恢复|无法恢复|永久/;
const editWord=/^(编辑|修改|重命名|设置|配置|启用|停用|禁用|开启|关闭)$/;
// Actions that spend the system's own AI quota.
export const aiWord=/生成|发送|提问|分析|识别|翻译|总结|润色|续写|扩写|改写|写作|重做|重写|问答|AI/;
// In read-only mode nothing that commits a change may be clicked; opening a form and cancelling is fine.
export const commitWord=/保存|提交|确定|确认|发布|上传|导入|导出|存入|存到|添加到|加入|应用|同意|授权|发送|生成|收藏|点赞|关注|启用|停用|禁用|分享|复制到|移动到|新建会话|新对话|新建对话|重命名/;
export const submitWord=/^(保存|提交|确定|确认|创建|新建|新增|添加|完成|发布|下一步)$/;

export type Info={name:string;tag:string;role:string;href:string;editable:boolean;textarea:boolean;rowText:string;dialogText:string;formValues:string[]|null};
// Browser-side code is a plain string: tsx would otherwise inject helpers the page does not have.
const inspectScript=`(node)=>{
 const e=node;function text(x){return x?((x.innerText||x.textContent||'').trim().slice(0,2000)):'';}
 const tag=e.tagName.toLowerCase(),type=(e.getAttribute('type')||'').toLowerCase();
 const name=(e.getAttribute('aria-label')||text(e)||e.value||e.getAttribute('title')||'').trim().slice(0,200);
 const row=e.closest('tr,[role=row],li,[role=listitem],.ant-list-item,.ant-card,.el-card,article,.ant-table-row,.el-table__row');
 const dialog=e.closest('dialog[open],[role=dialog],[role=alertdialog],.ant-modal,.el-dialog,.ant-popover,.ant-popconfirm,.el-popconfirm,.el-message-box,.ant-drawer');
 const scope=dialog||e.closest('form');
 const fields=scope?[...scope.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]):not([type=password]),textarea,[contenteditable=true]')].map(f=>((f.value!==undefined?f.value:f.innerText)||'').trim()).filter(Boolean):null;
 const a=e.closest('a');const href=a?a.href:'';
 return {name,tag,role:e.getAttribute('role')||'',href,editable:tag==='textarea'||e.isContentEditable||(tag==='input'&&!['button','submit','checkbox','radio','file'].includes(type)),textarea:tag==='textarea'||e.isContentEditable,rowText:row&&row!==document.body?text(row):'',dialogText:text(dialog),formValues:fields};
}`;
export async function inspect(target:Locator):Promise<Info>{
 const handle=await target.elementHandle({timeout:5000});if(!handle)throw Error('元素不存在');
 try{return await handle.evaluate(new Function('return '+inspectScript)() as (n:Element)=>Info);}finally{await handle.dispose();}
}
type SharedGuardState={quota:{aiUsed:number};events:ActionGuard['events'];cart:{touched:boolean}};
export class ActionGuard{
 private quota:{aiUsed:number};private cart:{touched:boolean};private deleteArmedUntil=0;
 readonly blocked:{description:string;reason:string}[]=[];
 /** Every refusal and every spend of the system's AI quota, in order, for the live page. Never cleared. */
 readonly events:{at:string;kind:'block'|'ai';text:string;reason?:string}[];
 constructor(readonly policy:GuardPolicy,private baseURL:string,shared?:SharedGuardState){
  this.quota=shared?.quota??{aiUsed:0};
  this.cart=shared?.cart??{touched:false};
  this.events=shared?.events??[];
 }
 get aiUsed(){return this.quota.aiUsed;}
 set aiUsed(v:number){this.quota.aiUsed=v;}
 /** Per-worker guard sharing global AI quota and safety feed while keeping delete confirmation and blocked list isolated. */
 fork(){return new ActionGuard(this.policy,this.baseURL,{quota:this.quota,events:this.events,cart:this.cart});}
 private refuse(step:Step,reason:string):never{this.blocked.push({description:step.description,reason});this.events.push({at:new Date().toISOString(),kind:'block',text:step.description,reason});throw new GuardError('安全规则拦截：'+reason);}
 private tagged(text:string){return !!text&&text.includes(this.policy.runTag);}
 private spendAI(step:Step,what:string){
  if(!this.policy.writes)this.refuse(step,'只读探索不'+what);
  if(this.aiUsed>=this.policy.aiQuota)this.refuse(step,'本次运行消耗系统 AI 额度的操作已达上限（'+this.policy.aiQuota+' 次）');
  this.aiUsed++;this.events.push({at:new Date().toISOString(),kind:'ai',text:step.description});
 }
 /** Throws GuardError when the step may not run. target is the element the step will act on. */
 async check(page:Page,step:Step,target?:Locator,url?:string){
  if(step.action==='aiAct')this.refuse(step,'AI 自动探索不使用无法预先检查目标的视觉操作');
  if(step.action==='goto'){if(url&&new URL(url).origin!==new URL(this.baseURL).origin)this.refuse(step,'不离开被测系统：'+new URL(url).origin);return;}
  if(step.action==='upload'){if(!this.policy.writes)this.refuse(step,'只读探索不上传文件');return;}
  if(!target||!['click','press','select','fill'].includes(step.action))return;
  const info=await inspect(target);const name=squash(info.name);
  if(step.action==='fill'||step.action==='select')return;
  if(step.action==='press'){
   if(/^enter$/i.test(step.value||'')&&info.textarea)this.spendAI(step,'在多行输入框里按回车发送内容');
   return;
  }
  if(info.href&&/^https?:/.test(info.href)&&new URL(info.href).origin!==new URL(page.url()).origin)this.refuse(step,'不打开外部网站链接');
  if(forbidden.test(name))this.refuse(step,'「'+info.name.slice(0,30)+'」属于禁止操作（清空、退出、切换租户、权限和系统设置等）');
  const inDialog=!!info.dialogText;
  if(inDialog&&confirmWord.test(name)&&destructiveDialog.test(info.dialogText)){
   if(/清空|全部/.test(info.dialogText))this.refuse(step,'不确认清空或批量删除');
   if(Date.now()>this.deleteArmedUntil&&!this.tagged(info.dialogText))this.refuse(step,'只确认删除本次运行创建的数据');
   this.deleteArmedUntil=0;return;
  }
  if(destructive.test(name)){
   if(!this.policy.writes)this.refuse(step,'只读探索不删除数据');
   if(cartRemoveWord.test(info.name.trim())&&(this.cart.touched||/移出购物车|移除购物车|remove\s*from\s*cart/i.test(info.name)||/\/cart\b|购物车|your cart/i.test(page.url())))return;
   if(!this.tagged(info.rowText)&&!this.tagged(info.dialogText))this.refuse(step,'只删除名称带本次运行标记（'+this.policy.runTag+'）的数据');
   this.deleteArmedUntil=Date.now()+30000;return;
  }
  if((editWord.test(name)||info.role==='switch')&&info.rowText&&!this.tagged(info.rowText)){
   if(this.policy.writes||info.role==='switch'||/启用|停用|禁用|开启/.test(name))this.refuse(step,'不修改系统原有数据，只修改本次运行创建的数据');
  }
  if(!this.policy.writes&&(commitWord.test(name)||info.role==='switch'))this.refuse(step,'只读探索不点击会提交或修改数据的「'+info.name.slice(0,30)+'」');
  if(aiWord.test(info.name))this.spendAI(step,'调用系统的 AI 功能');
  // Anything saved must carry the run tag, so it can be told apart from real data and cleaned up afterwards.
  if(this.policy.writes&&submitWord.test(name)&&info.formValues?.length&&!info.formValues.some(v=>this.tagged(v)))this.refuse(step,'提交的内容里没有本次运行标记（'+this.policy.runTag+'），可能改动了已有数据');
  if(this.policy.writes&&addCartWord.test(info.name))this.cart.touched=true;
 }
}
