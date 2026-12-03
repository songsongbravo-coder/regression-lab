// Conversational test assistant (demo): the user describes what to test, a tool-calling agent (AI SDK ToolLoopAgent)
// drives a browser on the system under test, and verified findings are recorded as candidate cases.
// Safety: the agent only reaches the project's own address, forbidden buttons are refused outright, and
// anything that may change data (save, submit, delete, send, the system's own AI features…) waits for the user's approval.
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {chromium,type Browser,type Page,type Locator,type Request,type Response} from '@playwright/test';
import {ToolLoopAgent,tool,type ModelMessage,type ToolSet} from 'ai';
import {createOpenAICompatible} from '@ai-sdk/openai-compatible';
import {z} from 'zod';
import {pageSnapshot,pinRefs} from './page-snapshot.js';
import type {Step} from './schema.js';
import {inspect,forbidden,destructive,aiWord,commitWord,submitWord} from './action-guard.js';
import {login} from './login.js';
import {redact} from './redact.js';
import {safeURL} from './page-state.js';
import {createMCPClient,type MCPClient} from '@ai-sdk/mcp';
import {Experimental_StdioMCPTransport} from '@ai-sdk/mcp/mcp-stdio';
import {checkCaseSpec,saveStartPage,agentInstructions,modeTools,modeNames,workspace,prepareWorkspace,checkTest,testPath,specPath,listScripts,listPlans,recordOutput,testMCPArgs,type AgentMode,type Workspace} from './pw-agents.js';
import type {LoginConfig} from './login-settings.js';
import {safeName,canRead,isImage,readText,MAX_UPLOAD,MAX_UPLOADS} from './chat-files.js';
import {chatLogin} from './chat-login.js';

/** A conversation with no project: the user gives the address (and optionally a login) in the chat or when the platform asks (ask_user). */
export const FREE='_free';
export type ChatProject={id:string;name:string;baseURL:string;login?:LoginConfig;free?:boolean};
export type AskField={key:string;label:string;type:'text'|'url'|'password'|'code';optional?:boolean};
export type ChatTarget={url:string;login?:{url:string;username:string;captcha:'auto'|'none'|'manual'}};
export type Upload={name:string;size:number;at:string;readable:boolean;image:boolean};
/** Tool groups the user can switch off per conversation; the page snapshot and each mode's core tools always stay. */
export const toolGroups={
 chat:[{key:'page',label:'页面操作',hint:'打开、点击、填写、选择、按键、等待',tools:['open','click','fill','select','press','wait','login']},{key:'shot',label:'截图',hint:'截图并标注给你看',tools:['screenshot']},
  {key:'net',label:'接口请求',hint:'查看接口列表和详情',tools:['network_requests','network_request']},{key:'case',label:'记录用例',hint:'把验证过的测试点记成候选用例',tools:['record_case']},
  {key:'skill',label:'Skill',hint:'读取已勾选 skill 的说明',tools:['load_skill']},{key:'file',label:'文件',hint:'读取上传的文件、把文件传进页面',tools:['read_file','upload_file']}],
 pw:[{key:'page',label:'页面操作',hint:'点击、输入、选择、导航、上传',tools:['browser_click','browser_type','browser_fill_form','browser_select_option','browser_check','browser_uncheck','browser_press_key','browser_hover','browser_navigate','browser_navigate_back','browser_wait_for','browser_handle_dialog','browser_file_upload']},
  {key:'verify',label:'断言检查',hint:'检查元素、文字、列表、值，生成定位',tools:['browser_verify_element_visible','browser_verify_text_visible','browser_verify_list_visible','browser_verify_value','browser_generate_locator','browser_find']},
  {key:'debug',label:'控制台和接口',hint:'查看控制台消息和接口请求',tools:['browser_console_messages','browser_network_requests']},{key:'shot',label:'截图',hint:'截取页面画面',tools:['browser_take_screenshot']}],
} as const;
const offTools=(mode:AgentMode,off:string[]=[])=>new Set<string>(toolGroups[mode==='chat'?'chat':'pw'].filter(g=>off.includes(g.key)).flatMap(g=>[...g.tools]));
/** A replayable browser operation recorded on a tool entry. target is pinned from the snapshot ref to a durable locator when possible; password values are stored as {{password}}. */
export type OpStep=Pick<Step,'action'|'description'>&Partial<Pick<Step,'target'|'value'>>;
const SECRET_PARAM=/token|code|ticket|session|sid|key|sig|signature|auth|password|secret/i;
const redactParams=(q:string)=>q.split('&').map(p=>{const i=p.indexOf('=');if(i<0)return p;let n=p.slice(0,i);try{n=decodeURIComponent(n.replace(/\+/g,' '));}catch{}return SECRET_PARAM.test(n)?p.slice(0,i)+'={{redacted}}':p;}).join('&');
/** A URL safe to store in a recorded step: credentials dropped, secret-looking query/hash parameter values replaced with {{redacted}}. */
export function stepUrl(href:string):string{
 const r=redact(href);let u:URL;try{u=new URL(r);}catch{return r;}
 u.username='';u.password='';
 const q=redactParams(u.search.slice(1));if(q!==u.search.slice(1))u.search=q;
 const h=u.hash.slice(1),j=h.indexOf('?'),nh=j<0?redactParams(h):h.slice(0,j+1)+redactParams(h.slice(j+1));if(nh!==h)u.hash=nh;
 return u.href;
}
/** Indexes of the ok tool entries with a step since the last case marker: the operations behind the next recorded case. */
export function opsSince(entries:Entry[]):number[]{
 let from=0;entries.forEach((e,i)=>{if(e.kind==='case')from=i+1;});
 const ops:number[]=[];for(let i=from;i<entries.length;i++){const e=entries[i];if(e.kind==='tool'&&e.status==='ok'&&e.step)ops.push(i);}
 return ops;
}
export type Entry=
 |{kind:'user'|'assistant'|'error'|'note';at:string;text:string}
 |{kind:'tool';at:string;name:string;label:string;status:'ok'|'error'|'blocked'|'denied';detail?:string;shot?:string;url?:string;ms:number;step?:OpStep}
 |{kind:'approval';at:string;id:string;label:string;reason:string;status:'pending'|'approved'|'denied'|'expired'}
 |{kind:'skill';at:string;name:string}
 |{kind:'case';at:string;index:number}
 |{kind:'shot';at:string;shot:string;caption:string;url?:string}
 |{kind:'file';at:string;file:string;action:'plan'|'test';status?:string}
 |{kind:'think';at:string;text:string;ms?:number}
 |{kind:'captcha';at:string;id:string;shot:string;why:string;status:'pending'|'done'|'cancelled'}
 |{kind:'ask';at:string;id:string;question:string;fields:AskField[];status:'pending'|'answered'|'cancelled';answer?:Record<string,string>}
 /** After a turn that recorded new candidates: asks whether to save them as cases (never saved silently). */
 |{kind:'save-offer';at:string;candidates:number[];status:'pending'|'saved'|'dismissed'};
export type Candidate={title:string;module:string;preconditions:string;steps:string[];expected:string[];verified:boolean;evidence:string;at:string;
 /** Indexes into entries: the ok tool entries since the previous record_case, i.e. the operations behind this case. */
 ops?:number[];
 /** Set once saved: the project and case id it became. */
 saved?:{projectId:string;caseId:string;at:string}};
export type Session={id:string;projectId:string;title:string;createdAt:string;updatedAt:string;status:'idle'|'running'|'waiting'|'stopping'|'error';
 skills:string[];runTag:string;entries:Entry[];candidates:Candidate[];tokens:number;steps:number;shotSeq?:number;mode?:AgentMode;messages:ModelMessage[];shot?:string;url?:string;
 /** ask: data-changing actions wait for the user; auto: they run and are noted. Forbidden actions are refused either way. */
 approval?:'ask'|'auto';model?:string;off?:string[];files?:Upload[];target?:ChatTarget;savedProjectId?:string;
 /** Saved by the user to 测试记录 (only saved conversations are listed there). */
 record?:{title:string;note?:string;at:string};
 /** While a script-generation job drives this conversation: the case being scripted. Writes go to this file only and
  * must cover these expectations; when healing, the assertions of `previous` may not change. */
 caseTarget?:{caseId:string;file:string;expectationIds:string[];previous?:string};
 /** Reasoning of the step in progress, streamed from the model; cleared when the step ends. Not persisted. */
 liveThink?:{text:string;since:string}};
export type Skill={name:string;description:string;file:string};
type Net={id:number;at:number;method:string;url:string;type:string;request:Request;response?:Response;status?:number;ms?:number;failure?:string};
type Live={controller:AbortController;browser?:Browser;page?:Page;mcp?:MCPClient;mcpMode?:AgentMode;net:Net[];netSeq:number;secrets:string[];approval?:{id:string;resolve:(ok:boolean)=>void};captcha?:{id:string;resolve:(code?:string)=>void};ask?:{id:string;resolve:(v:Record<string,string>|undefined)=>void};code?:string;idle?:ReturnType<typeof setTimeout>};
export type ChatDeps={modelEnv:()=>NodeJS.ProcessEnv;loginEnv:(p:ChatProject)=>NodeJS.ProcessEnv;project:(id:string)=>ChatProject;headless?:boolean;dataDir:string;saveProjectLogin?:(projectId:string,login:{url?:string;username:string;password?:string})=>Promise<void>};

const APPROVAL_MS=10*60000,IDLE_MS=10*60000,MAX_RUNNING=2;
const now=()=>new Date().toISOString();
const squash=(s:string)=>s.replace(/\s+/g,'');
const navRoles=/^(menuitem|menuitemradio|menuitemcheckbox|link|tab|treeitem)$/;
const clip=(s:string,n:number)=>s.length>n?s.slice(0,n)+'…':s;

/** Reads SKILL.md files (name + description from the front matter). Text-only: no script in a skill folder is ever run. */
export async function discoverSkills(dirs:string[]):Promise<Skill[]>{
 const found=new Map<string,Skill>();
 for(const dir of dirs){let names:string[]=[];try{names=await fs.readdir(dir);}catch{continue;}
  for(const n of names.sort()){const file=path.join(dir,n,'SKILL.md');let text='';try{text=await fs.readFile(file,'utf8');}catch{continue;}
   const head=/^---\n([\s\S]*?)\n---/.exec(text)?.[1]||'';const field=(k:string)=>new RegExp('^'+k+':\\s*(.+)$','m').exec(head)?.[1].trim().replace(/^["']|["']$/g,'')||'';
   const name=field('name')||n;if(!/^[\w.-]{1,64}$/.test(name))continue;found.set(name,{name,description:clip(field('description'),300),file});}}
 return [...found.values()];
}

export class ChatAgents{
 private sessions=new Map<string,Session>();private live=new Map<string,Live>();private writes=new Map<string,Promise<void>>();private loaded=new Set<string>();
 constructor(private dir:string,private skillDirs:string[],private deps:ChatDeps){}
 private file(projectId:string,id:string){return path.join(this.dir,projectId,id,'session.json');}
 shotFile(s:Session,name:string){if(!/^shot-\d+\.png$/.test(name))throw Object.assign(Error('无效截图'),{status:403});return path.join(this.dir,s.projectId,s.id,name);}
 private save(s:Session){s.updatedAt=now();const {liveThink:_l,...kept}=s;const snapshot=JSON.stringify(kept,null,1);const f=this.file(s.projectId,s.id);
  const next=(this.writes.get(s.id)||Promise.resolve()).then(async()=>{await fs.mkdir(path.dirname(f),{recursive:true});await fs.writeFile(f+'.tmp',snapshot,{mode:0o600});await fs.rename(f+'.tmp',f);}).catch(()=>{});
  this.writes.set(s.id,next);return next;}
 private async loadProject(projectId:string){
  if(this.loaded.has(projectId))return;this.loaded.add(projectId);let ids:string[]=[];try{ids=await fs.readdir(path.join(this.dir,projectId));}catch{return;}
  for(const id of ids){if(this.sessions.has(id))continue;try{const s:Session=JSON.parse(await fs.readFile(this.file(projectId,id),'utf8'));
   // A session left running by a restart cannot resume its browser; it stays readable and can take a new message.
   if(s.status!=='idle'&&s.status!=='error'){s.status='idle';for(const e of s.entries){if(e.kind==='approval'&&e.status==='pending')e.status='expired';if((e.kind==='captcha'||e.kind==='ask')&&e.status==='pending')e.status='cancelled';}s.entries.push({kind:'note',at:now(),text:'平台重启，上一轮对话已中断'});await this.save(s);}
   this.sessions.set(id,s);}catch{}}
 }
 async list(projectId:string){await this.loadProject(projectId);return [...this.sessions.values()].filter(s=>s.projectId===projectId).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))
  .map(s=>({id:s.id,title:s.title,status:s.status,mode:s.mode||'chat',updatedAt:s.updatedAt,candidates:s.candidates.length,tokens:s.tokens}));}
 async get(projectId:string,id:string){await this.loadProject(projectId);const s=this.sessions.get(id);if(!s||s.projectId!==projectId)throw Object.assign(Error('会话不存在'),{status:404});return s;}
 view(s:Session){const {messages:_m,...rest}=s;return rest;}
 skills(){return discoverSkills(this.skillDirs);}
 /** Every conversation across projects and free ones, for the AI 助手 page that is not tied to a project. */
 async listAll(projectIds:string[]){await Promise.all([...projectIds,FREE].map(id=>this.loadProject(id)));const ok=new Set([...projectIds,FREE]);
  return [...this.sessions.values()].filter(s=>ok.has(s.projectId)).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))
   .map(s=>({id:s.id,projectId:s.projectId,title:s.title,status:s.status,mode:s.mode||'chat',updatedAt:s.updatedAt,candidates:s.candidates.length,tokens:s.tokens,target:s.target?.url}));}
 async find(id:string){for(const s of this.sessions.values())if(s.id===id)return s;throw Object.assign(Error('会话不存在'),{status:404});}
 async create(projectId:string,skills:string[],mode:AgentMode='chat',extra:{approval?:'ask'|'auto';model?:string;off?:string[]}={}){await this.loadProject(projectId);const known=new Set((await this.skills()).map(k=>k.name));
  const s:Session={id:randomUUID(),projectId,title:'新对话',createdAt:now(),updatedAt:now(),status:'idle',skills:skills.filter(k=>known.has(k)),runTag:'RL-chat-'+Date.now().toString(36).slice(-5),entries:[],candidates:[],tokens:0,steps:0,mode,messages:[],
   approval:extra.approval||'ask',model:extra.model||undefined,off:extra.off?.length?extra.off:undefined};
  this.sessions.set(s.id,s);await this.save(s);return s;}

 async send(s:Session,text:string,skills?:string[],mode?:AgentMode){
  if(s.status!=='idle'&&s.status!=='error')throw Object.assign(Error('上一条消息还在执行，请等待或先停止'),{status:409});
  if([...this.sessions.values()].filter(x=>['running','waiting','stopping'].includes(x.status)).length>=MAX_RUNNING)throw Object.assign(Error('同时进行的对话已达上限（'+MAX_RUNNING+' 个），请稍后'),{status:409});
  const env=this.deps.modelEnv();if(!env.MODEL_BASE_URL||!env.MODEL_NAME)throw Object.assign(Error('请先在「模型接入」配置规划模型'),{status:400});
  if(skills){const known=new Set((await this.skills()).map(k=>k.name));s.skills=skills.filter(k=>known.has(k));}
  if(mode&&mode!==(s.mode||'chat')){s.mode=mode;s.entries.push({kind:'note',at:now(),text:'切换到「'+modeNames[mode]+'」'});}
  // A conversation without a project takes the first web address the user writes as the system under test.
  if(s.projectId===FREE&&!s.target){const m=/https?:\/\/[^\s<>"'，。）)]+/i.exec(text);if(m){try{const u=new URL(m[0].replace(/[.,;:!?]+$/,''));s.target={url:u.href};s.entries.push({kind:'note',at:now(),text:'测试地址：'+redact(u.href)});}catch{}}}
  if(s.title==='新对话')s.title=clip(text.replace(/\s+/g,' ').trim(),40);
  s.entries.push({kind:'user',at:now(),text});s.status='running';await this.save(s);
  const live:Live=this.live.get(s.id)||{controller:new AbortController(),net:[],netSeq:0,secrets:[]};live.controller=new AbortController();if(live.idle)clearTimeout(live.idle);this.live.set(s.id,live);
  void this.turn(s,live,text,env);
 }
 /** Sends one message and resolves when that turn has ended (idle or error); approvals in between are the user's. */
 async sendAndWait(s:Session,text:string,mode:AgentMode,signal?:AbortSignal){
  await this.send(s,text,undefined,mode);
  while(['running','waiting','stopping'].includes(s.status)){if(signal?.aborted){await this.stop(s);}await new Promise(r=>setTimeout(r,400));}
  return s;
 }
 /** Closes this conversation's browser and test MCP now instead of after the idle wait (used when a job ends). */
 /** Deletes every conversation of a project (the project is being deleted); refused while one of them is still working. */
 async removeProject(projectId:string){
  if(!/^[\w-]{1,80}$/.test(projectId)||projectId===FREE)throw Object.assign(Error('项目标识无效'),{status:400});
  await this.loadProject(projectId);const mine=[...this.sessions.values()].filter(s=>s.projectId===projectId);
  if(mine.some(s=>s.status!=='idle'&&s.status!=='error'))throw Object.assign(Error('项目里有正在进行的 AI 助手对话，请先停止'),{status:409});
  for(const s of mine){await this.release(s);await this.writes.get(s.id);this.writes.delete(s.id);this.sessions.delete(s.id);}
  this.loaded.delete(projectId);await fs.rm(path.join(this.dir,projectId),{recursive:true,force:true});
 }
 async release(s:Session){const live=this.live.get(s.id);if(!live)return;if(live.idle)clearTimeout(live.idle);await live.browser?.close().catch(()=>{});await live.mcp?.close().catch(()=>{});this.live.delete(s.id);}
 async stop(s:Session){const live=this.live.get(s.id);if(!live||!['running','waiting'].includes(s.status))return;s.status='stopping';live.approval?.resolve(false);live.captcha?.resolve(undefined);live.ask?.resolve(undefined);live.controller.abort();await this.save(s);}
 async approve(s:Session,id:string,ok:boolean){const live=this.live.get(s.id);if(!live?.approval||live.approval.id!==id)throw Object.assign(Error('这个确认已失效'),{status:409});live.approval.resolve(ok);}
 /** Approval mode, model and switched-off tool groups. Takes effect from the next model request; switching to auto also approves a waiting card. */
 async settings(s:Session,b:{approval?:'ask'|'auto';model?:string|null;off?:string[]}){
  if(b.approval&&b.approval!==(s.approval||'ask')){s.approval=b.approval;s.entries.push({kind:'note',at:now(),text:b.approval==='auto'?'已切换到「自动批准」：保存、提交、删除等操作直接执行，禁止操作照样拦截':'已切换到「请求批准」：可能修改数据的操作会先等你确认'});
   const live=this.live.get(s.id);if(b.approval==='auto'&&live?.approval){const e=s.entries.find(x=>x.kind==='approval'&&x.id===live.approval!.id);live.approval.resolve(true);if(e&&e.kind==='approval')e.status='approved';}}
  if(b.model!==undefined)s.model=b.model||undefined;
  if(b.off)s.off=[...new Set(b.off)].slice(0,20);
  await this.save(s);return s;
 }
 private dirOf(s:Session){return path.join(this.dir,s.projectId,s.id);}
 uploadFile(s:Session,name:string){const n=safeName(name);if(!(s.files||[]).some(f=>f.name===n))throw Object.assign(Error('文件不存在'),{status:404});return path.join(this.dirOf(s),'files',n);}
 async upload(s:Session,name:string,bytes:Buffer){
  if(!bytes.length)throw Object.assign(Error('文件是空的'),{status:400});if(bytes.length>MAX_UPLOAD)throw Object.assign(Error('单个文件最大 20MB'),{status:413});
  const files=s.files||[];let n=safeName(name);
  if(!files.some(f=>f.name===n)&&files.length>=MAX_UPLOADS)throw Object.assign(Error('一个对话最多 '+MAX_UPLOADS+' 个文件，请先删除不用的'),{status:400});
  const dir=path.join(this.dirOf(s),'files');await fs.mkdir(dir,{recursive:true});await fs.writeFile(path.join(dir,n),bytes,{mode:0o600});
  const f:Upload={name:n,size:bytes.length,at:now(),readable:canRead(n),image:isImage(n)};s.files=[...files.filter(x=>x.name!==n),f];await this.save(s);return s;
 }
 async removeUpload(s:Session,name:string){const n=safeName(name);await fs.rm(path.join(this.dirOf(s),'files',n),{force:true});s.files=(s.files||[]).filter(f=>f.name!==n);await this.save(s);return s;}
 /** The code the user typed for a captcha the model could not read. */
 async answerCaptcha(s:Session,id:string,code?:string){const live=this.live.get(s.id);if(!live?.captcha||live.captcha.id!==id)throw Object.assign(Error('这个验证码已失效'),{status:409});live.captcha.resolve(code?.trim()||undefined);}
 /** The user's answer to an ask_user question; no values means the user declined. */
 async answerAsk(s:Session,id:string,values?:Record<string,string>){const live=this.live.get(s.id);if(!live?.ask||live.ask.id!==id)throw Object.assign(Error('这个提问已经结束'),{status:409});
  if(values){const e=s.entries.find((x):x is Extract<Entry,{kind:'ask'}>=>x.kind==='ask'&&x.id===id);const miss=(e?.fields||[]).filter(f=>!f.optional&&!values[f.key]?.trim()).map(f=>f.label);
   if(miss.length)throw Object.assign(Error('请填写：'+miss.join('、')),{status:400});}
  live.ask.resolve(values);}
 /** Address and optional login for a conversation without a project. The password stays in memory and in login.json (0600), never in the session. */
 async setTarget(s:Session,t:{url:string;login?:{url?:string;username:string;password?:string;captcha:'auto'|'none'|'manual'}|null}){
  if(s.projectId!==FREE)throw Object.assign(Error('绑定项目的对话使用项目的地址和登录配置'),{status:400});
  let url:URL;try{url=new URL(t.url);}catch{throw Object.assign(Error('请填写完整的地址，例如 https://example.com'),{status:400});}
  if(!/^https?:$/.test(url.protocol)||url.username||url.password)throw Object.assign(Error('只支持 http/https 地址，账号密码请填在登录信息里'),{status:400});
  const prev=s.target;s.target={url:url.href};const secret=path.join(this.dirOf(s),'login.json');
  if(t.login){let lu=url.href;if(t.login.url){try{lu=new URL(t.login.url,url.href).href;}catch{throw Object.assign(Error('登录地址无效'),{status:400});}}
   const old=await fs.readFile(secret,'utf8').then(JSON.parse,()=>({}));const password=t.login.password||(old.username===t.login.username?old.password:'');
   if(!t.login.username||!password)throw Object.assign(Error('请填写账号和密码'),{status:400});
   await fs.mkdir(this.dirOf(s),{recursive:true});await fs.writeFile(secret,JSON.stringify({username:t.login.username,password}),{mode:0o600});
   s.target.login={url:lu,username:t.login.username,captcha:t.login.captcha};}
  else await fs.rm(secret,{force:true});
  if(prev?.url!==s.target.url||JSON.stringify(prev?.login)!==JSON.stringify(s.target.login)){
   s.entries.push({kind:'note',at:now(),text:'测试地址：'+redact(s.target.url)+(s.target.login?'，登录账号 '+s.target.login.username+'（密码已保存，AI 看不到）':'')});
   // A new address or login takes effect on a fresh browser.
   const live=this.live.get(s.id);if(live&&!['running','waiting','stopping'].includes(s.status)){await live.browser?.close().catch(()=>{});live.browser=undefined;live.page=undefined;await live.mcp?.close().catch(()=>{});live.mcp=undefined;}}
  await this.save(s);return s;
 }
 private async freeSecret(s:Session):Promise<{username:string;password:string}|undefined>{try{return JSON.parse(await fs.readFile(path.join(this.dirOf(s),'login.json'),'utf8'));}catch{return;}}
 /** The project this session works on: a saved project, or one made from the session's own address and login. */
 private project(s:Session):ChatProject{
  if(s.projectId!==FREE)return this.deps.project(s.projectId);
  return {id:FREE+'/'+s.id,name:'临时测试',baseURL:s.target?.url||'about:blank',free:true};
 }
 /** After 「保存为项目」 the conversation stays where it is; its project id is remembered for the page. */
 /** Candidates that became cases: marked on the candidate, the offer card closes when nothing is left to save. */
 async noteSaved(s:Session,projectId:string,caseIds:string[],indexes:number[]){
  const at=now();indexes.forEach((i,k)=>{const c=s.candidates[i];if(c&&caseIds[k])c.saved={projectId,caseId:caseIds[k],at};});
  for(const e of s.entries)if(e.kind==='save-offer'&&e.status==='pending'&&e.candidates.every(i=>s.candidates[i]?.saved))e.status='saved';
  s.entries.push({kind:'note',at,text:'已保存 '+caseIds.length+' 条用例到用例库'});await this.save(s);return s;
 }
 /** 不保存: the offer closes; the conversation, its candidates and evidence stay and can still be saved later. */
 async dismissOffer(s:Session){for(const e of s.entries)if(e.kind==='save-offer'&&e.status==='pending')e.status='dismissed';await this.save(s);return s;}
 async setRecord(s:Session,r:{title?:string;note?:string}|null){
  if(r===null){if(s.record){s.record=undefined;s.entries.push({kind:'note',at:now(),text:'已从测试记录移除'});}}
  else{const first=!s.record;s.record={title:r.title||s.record?.title||s.title,note:r.note??s.record?.note,at:s.record?.at||now()};if(first)s.entries.push({kind:'note',at:now(),text:'已保存到测试记录'});}
  await this.save(s);return s;
 }
 /** Conversations the user saved to 测试记录, for the records list. */
 async recorded(projectIds:string[]){await this.listAll(projectIds);return [...this.sessions.values()].filter(s=>s.record);}
 async markSaved(s:Session,projectId:string){s.savedProjectId=projectId;s.entries.push({kind:'note',at:now(),text:'已保存为项目：地址已带过去，登录信息没有复制。需要登录的系统请到项目设置里填写登录配置，上传用例后执行回归'});await this.save(s);return s;}
 async freeLogin(s:Session){const l=s.target?.login;if(!l)return;const sec=await this.freeSecret(s);return sec?{...l,password:sec.password}:undefined;}
 async close(){for(const [id,live] of this.live){live.approval?.resolve(false);live.captcha?.resolve(undefined);live.ask?.resolve(undefined);live.controller.abort();if(live.idle)clearTimeout(live.idle);await live.browser?.close().catch(()=>{});await live.mcp?.close().catch(()=>{});this.live.delete(id);}await Promise.all(this.writes.values());}

 private async browserPage(s:Session,live:Live,p:ChatProject){
  if(live.page&&!live.page.isClosed())return live.page;
  live.browser=await chromium.launch({headless:this.deps.headless!==false,channel:'chromium'});
  const page=await (await live.browser.newContext({viewport:{width:1440,height:900}})).newPage();live.page=page;
  page.on('dialog',d=>{s.entries.push({kind:'note',at:now(),text:'页面弹出浏览器对话框「'+clip(redact(d.message()),80)+'」，已自动取消'});void d.dismiss().catch(()=>{});});
  const loginEnv=p.free?{}:this.deps.loginEnv(p);const free=p.free?await this.freeLogin(s):undefined;
  live.secrets=[loginEnv.REGRESSION_LOGIN_PASSWORD,loginEnv.REGRESSION_LOGIN_CODE,free?.password,this.deps.modelEnv().MODEL_API_KEY].filter((v):v is string=>!!v&&v.length>=3);
  this.watchNetwork(page,live);
  if(p.free&&!s.target){await page.goto('about:blank');await this.save(s);return page;}
  if(free){
   s.entries.push({kind:'note',at:now(),text:'正在用用户提供的账号登录'});await this.save(s);
   await chatLogin(page,free,{...process.env,...this.deps.modelEnv()},{note:t=>{s.entries.push({kind:'note',at:now(),text:t});void this.save(s);},askCode:(img,why)=>this.askCaptcha(s,live,img,why)});
   s.entries.push({kind:'note',at:now(),text:'登录成功'});
   if(new URL(page.url()).origin!==new URL(p.baseURL).origin||/^about:/.test(page.url()))await page.goto(p.baseURL,{waitUntil:'domcontentloaded',timeout:30000}).catch(()=>{});
  }else if(p.login?.enabled){
   s.entries.push({kind:'note',at:now(),text:'正在自动登录'});await this.save(s);
   await login(page,p.login,p.baseURL,async()=>{},{...process.env,...this.deps.modelEnv(),...loginEnv});
   s.entries.push({kind:'note',at:now(),text:'登录成功'});
  }else await page.goto(p.baseURL,{waitUntil:'domcontentloaded',timeout:30000});
  await this.shoot(s,page);await this.save(s);return page;
 }
 /** Logs in with the platform browser (captcha handling included) and saves the state for the Playwright workspace's seed. */
 private async saveLogin(s:Session,live:Live,p:ChatProject,w:Workspace){
  const page=await this.browserPage(s,live,p);await page.context().storageState({path:w.state});await fs.chmod(w.state,0o600).catch(()=>{});
  await saveStartPage(w,page.url()).catch(()=>{});
 }
 private nextShot(s:Session){s.shotSeq=(s.shotSeq??s.entries.filter(e=>'shot' in e&&e.shot).length)+1;return 'shot-'+s.shotSeq+'.png';}
 private async shoot(s:Session,page:Page){
  const name=this.nextShot(s);
  try{await page.waitForLoadState('domcontentloaded',{timeout:3000}).catch(()=>{});await page.screenshot({path:this.shotFile(s,name),mask:[page.locator('input[type=password]')],timeout:8000});s.shot=name;s.url=redact(page.url());return name;}catch{return undefined;}
 }

 /** Shows the captcha picture in the conversation and waits for the code the user types (10 minutes at most). */
 private async askCaptcha(s:Session,live:Live,image:Buffer,why:string){
  const shot=this.nextShot(s);await fs.writeFile(this.shotFile(s,shot),image);
  const id=randomUUID();const entry:Extract<Entry,{kind:'captcha'}>={kind:'captcha',at:now(),id,shot,why,status:'pending'};s.entries.push(entry);s.status='waiting';await this.save(s);
  const code=await new Promise<string|undefined>(resolve=>{const timer=setTimeout(()=>resolve(undefined),APPROVAL_MS);live.captcha={id,resolve:v=>{clearTimeout(timer);resolve(v);}};if(live.controller.signal.aborted)live.captcha.resolve(undefined);});
  live.captcha=undefined;entry.status=code?'done':'cancelled';if(code)live.secrets.push(code);if(s.status==='waiting')s.status='running';await this.save(s);return code;
 }
 /** Asks the user in the conversation and waits for the answer (10 minutes at most); passwords never reach the model, an account is saved with the session (or the project's login settings). */
 private async askUser(s:Session,live:Live,question:string,fields:AskField[]){
  const id=randomUUID();const entry:Extract<Entry,{kind:'ask'}>={kind:'ask',at:now(),id,question:redact(question),fields,status:'pending'};s.entries.push(entry);s.status='waiting';
  // Register the answer hook before the session shows as waiting, so a quick answer never sees a stale question.
  const pending=new Promise<Record<string,string>|undefined>(resolve=>{const timer=setTimeout(()=>resolve(undefined),APPROVAL_MS);live.ask={id,resolve:v=>{clearTimeout(timer);resolve(v);}};if(live.controller.signal.aborted)live.ask.resolve(undefined);});
  await this.save(s);const values=await pending;
  live.ask=undefined;if(s.status==='waiting')s.status='running';
  if(!values){entry.status='cancelled';await this.save(s);return '用户没有提供，换个办法或结束这一轮并说明缺什么';}
  const v:Record<string,string>={};for(const f of fields){const x=values[f.key]?.trim();if(x)v[f.key]=x;}
  const isCode=(f:AskField)=>f.type==='code'||f.key==='code',isSecret=(f:AskField)=>isCode(f)||f.type==='password'||f.key==='password';
  for(const f of fields)if(v[f.key]&&isSecret(f))live.secrets.push(v[f.key]);
  entry.status='answered';entry.answer=Object.fromEntries(fields.filter(f=>v[f.key]).map(f=>[f.key,isSecret(f)?'已提供':v[f.key]]));
  const out=fields.filter(f=>v[f.key]&&!isSecret(f)).map(f=>f.label+'（'+f.key+'）：'+v[f.key]);
  for(const f of fields)if(v[f.key]&&isCode(f)){live.code=v[f.key];out.push(f.label+'已收到（你看不到）。用 fill 填写时 text 写 {{code}}，平台会换成用户给的验证码；只能用一次');}
  if(['url','loginUrl','username','password'].some(k=>v[k])){
   if(s.projectId!==FREE){
    if(!v.username||!this.deps.saveProjectLogin)out.push(v.url&&!v.username?'项目对话的测试地址在项目设置里改':'项目对话的账号请让用户在项目设置里填写');
    else try{await this.deps.saveProjectLogin(s.projectId,{url:v.loginUrl,username:v.username,password:v.password});out.push('账号已存进项目的登录配置'+(v.password?'，平台会用它登录':''));s.entries.push({kind:'note',at:now(),text:'已提供登录账号 '+v.username+'（已存进项目登录配置，密码 AI 看不到）'});}
    catch(e){out.push('账号没有保存：'+(e as Error).message);}}
   else{const url=v.url||s.target?.url;
    if(!url)out.push('缺测试地址，账号没有保存，先问用户测试地址');
    else try{await this.setTarget(s,{url,login:v.username?{url:v.loginUrl,username:v.username,password:v.password,captcha:s.target?.login?.captcha||'auto'}:s.target?.login?{...s.target.login,password:undefined}:undefined});if(v.password)out.push('账号密码已保存，调用 login 工具登录');}
    catch(e){out.push('测试地址或账号没有保存：'+(e as Error).message);}}}
  await this.save(s);return out.join('\n')||'用户没有填写内容';
 }
 /** Pauses the agent until the user approves or denies on the page; stop and timeouts count as a denial.
  * In 自动批准 the action runs at once and the timeline notes it; `always` cards (none today) would still ask. */
 private async ask(s:Session,live:Live,label:string,reason:string,always=false){
  if(s.approval==='auto'&&!always){s.entries.push({kind:'note',at:now(),text:'已自动批准：'+label+'（'+reason+'）'});await this.save(s);return true;}
  const id=randomUUID();const entry:Entry={kind:'approval',at:now(),id,label,reason,status:'pending'};s.entries.push(entry);s.status='waiting';await this.save(s);
  const ok=await new Promise<boolean>(resolve=>{const timer=setTimeout(()=>{entry.status='expired';resolve(false);},APPROVAL_MS);live.approval={id,resolve:v=>{clearTimeout(timer);resolve(v);}};
   if(live.controller.signal.aborted)live.approval.resolve(false);});
  live.approval=undefined;if(entry.status==='pending')entry.status=ok?'approved':'denied';if(s.status==='waiting')s.status='running';await this.save(s);return ok;
 }


 /** Keeps the newest 300 API and page requests (XHR, fetch, document). Bodies are read only when the model asks for one. */
 private watchNetwork(page:Page,live:Live){
  const keep=['xhr','fetch','document'];
  page.on('request',r=>{if(!keep.includes(r.resourceType()))return;live.net.push({id:++live.netSeq,at:Date.now(),method:r.method(),url:r.url(),type:r.resourceType(),request:r});if(live.net.length>300)live.net.shift();});
  const find=(r:Request)=>live.net.find(n=>n.request===r);
  page.on('response',res=>{const n=find(res.request());if(n){n.response=res;n.status=res.status();n.ms=Date.now()-n.at;}});
  page.on('requestfailed',r=>{const n=find(r);if(n){n.failure=r.failure()?.errorText||'失败';n.ms=Date.now()-n.at;}});
 }
 /** Removes credentials before anything from the network reaches the model or the timeline. */
 private clean(live:Live,text:string){
  let v=redact(text);for(const k of live.secrets)v=v.split(k).join('[REDACTED]');
  v=v.replace(/eyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]+/g,'[REDACTED]').replace(/(Bearer|Basic)\s+[\w.~+/=-]+/gi,'$1 [REDACTED]');
  // JSON / form fields whose name says they hold a credential.
  return v.replace(/("?[\w-]*(?:token|password|passwd|pwd|secret|authorization|cookie|session|ticket|api[-_]?key|credential|captcha)[\w-]*"?\s*[:=]\s*)("(?:[^"\\]|\\.)*"|[^\s,&}"]+)/gi,'$1"[REDACTED]"');
 }
 private headers(live:Live,h:Record<string,string>){const out:Record<string,string>={};for(const [k,v] of Object.entries(h))out[k]=/cookie|authorization|token|secret|api-?key|session|ticket|credential/i.test(k)?'[REDACTED]':this.clean(live,v).slice(0,300);return out;}
 private netURL(live:Live,u:string){return this.clean(live,safeURL(u));}
 /** Same origin as the project's address, like Playwright MCP's --allowed-origins. */
 /** A conversation without a project is not limited to one site (the user's choice); only http(s) pages open. */
 private inside(p:ChatProject,target:string){try{const u=new URL(target,p.free?undefined:p.baseURL);if(p.free)return /^https?:$/.test(u.protocol)||u.href==='about:blank';return u.origin===new URL(p.baseURL).origin;}catch{return false;}}

 /** ask_user, in every mode: the model asks the user for what it cannot find on the page. */
 private askTool(s:Session,live:Live){
  return tool({description:'只有缺少测试地址、登录账号密码、验证码或必要的测试数据，并且自己在页面上查不到时才用：在对话里向用户提问并等待回答。一次把缺的都问齐。密码和验证码用 password/code 类型，你看不到密码。',
   inputSchema:z.object({question:z.string().min(1).max(500),fields:z.array(z.object({key:z.string().regex(/^[a-zA-Z]\w{0,30}$/).describe('url/loginUrl/username/password/code 是固定含义的键：测试地址、登录页地址、账号、密码、验证码；其他数据自己起名'),label:z.string().min(1).max(40),type:z.enum(['text','url','password','code']),optional:z.boolean().optional()})).min(1).max(8)}),
   execute:async({question,fields})=>this.askUser(s,live,question,fields)});
 }
 private tools(s:Session,live:Live,p:ChatProject,skills:Skill[]):ToolSet{
  const page=()=>this.browserPage(s,live,p);
  // Runs one browser action and records it on the timeline with a screenshot. Errors go back to the model as text.
  const act=async(name:string,label:string,run:(pg:Page)=>Promise<string|void>,step?:OpStep)=>{
   const started=Date.now();const pg=await page();const entry:Extract<Entry,{kind:'tool'}>={kind:'tool',at:now(),name,label,status:'ok',ms:0};
   // Pin the ref before acting: a click or fill may leave the page the ref belongs to. Unpinnable refs stay as refs.
   const pinned=step?.target?.by==='ref'?await pinRefs(pg,{steps:[{id:'op',...step}]}).then(r=>r.steps[0].target,()=>undefined):undefined;
   try{const detail=await run(pg);await pg.waitForTimeout(400);
    if(!p.free&&!this.inside(p,pg.url())){const away=redact(new URL(pg.url()).origin+new URL(pg.url()).pathname);await pg.goBack({timeout:10000}).catch(()=>pg.goto(p.baseURL));throw Error('页面跳到了被测系统以外（'+away+'），已退回');}
    if(detail)entry.detail=clip(detail,300);
    if(step)entry.step={...step,...(pinned&&{target:pinned})};
   }catch(e){entry.status=(e as any).denied?'denied':(e as any).blocked?'blocked':'error';entry.detail=clip(redact(String((e as Error).message||e).replace(/\u001b\[[0-9;]*m/g,'').split('\n')[0]),300);}
   entry.shot=await this.shoot(s,pg);entry.url=s.url;entry.ms=Date.now()-started;s.entries.push(entry);await this.save(s);
   if(entry.status==='ok')return {ok:true,url:s.url,result:entry.detail||'完成'};
   return {ok:false,url:s.url,error:entry.detail,hint:entry.status==='denied'?'用户拒绝了这个操作，不要换别的方式绕过，改为告诉用户还能做什么':entry.status==='blocked'?'安全规则禁止这个操作，不要重试':'先调用 snapshot 重新查看页面再决定'};
  };
  const element=async(pg:Page,ref:string)=>{const t=pg.getByRef(ref);if(!await t.count())throw Error('页面上没有 ref='+ref+' 的元素，请重新 snapshot');return t.first();};
  // Approval rules for a click on target; returns once allowed, throws when refused.
  const guard=async(pg:Page,t:Locator,label:string,kind:'click'|'enter')=>{
   const info=await inspect(t);const nm=squash(info.name);const deny=(m:string)=>{throw Object.assign(Error(m),{blocked:true});};
   if(kind==='click'&&info.href&&/^https?:/.test(info.href)&&!this.inside(p,info.href))deny('不打开被测系统以外的链接');
   if(forbidden.test(nm))deny('「'+clip(info.name,30)+'」属于禁止操作（清空、退出登录、切换租户、权限和系统设置等）');
   let reason='';
   if(kind==='enter'){if(info.textarea)reason='在多行输入框按回车可能会发送内容';}
   else if(destructive.test(nm))reason='可能删除或撤销数据'+(info.rowText?'（所在行：'+clip(info.rowText,60)+'）':'');
   else if(info.dialogText&&/^(确定|确认|是|好的?|OK)$/i.test(nm))reason='确认弹窗：'+clip(info.dialogText,80);
   else if(navRoles.test(info.role)||(info.tag==='a'&&info.href))reason='';
   else if(submitWord.test(nm)||commitWord.test(nm)||info.role==='switch')reason='可能提交或修改数据';
   else if(aiWord.test(info.name))reason='会调用被测系统的 AI 功能，消耗额度';
   if(reason&&!await this.ask(s,live,label,reason))throw Object.assign(Error('用户拒绝了「'+label+'」'),{denied:true});
  };
  const ref=z.string().min(1).max(40).describe('snapshot 里的元素 ref，例如 e12');
  const what=z.string().max(80).describe('元素的可见名称，例如「保存」按钮');
  const tools:ToolSet={
   snapshot:tool({description:'查看当前页面：返回 URL、标题和带 ref 的无障碍快照。每次操作后都要调用它确认结果，不要猜测页面内容。',inputSchema:z.object({}),
    execute:async()=>{const pg=await page();const text=await pageSnapshot(pg).catch(e=>'快照失败：'+String(e));s.url=redact(pg.url());await this.save(s);return {url:s.url,title:redact(await pg.title().catch(()=>'')),snapshot:text};}}),
   open:tool({description:p.free?'打开一个网页地址（完整 http/https URL，或相对当前测试地址的路径）。':'打开被测系统内的一个地址（相对路径或完整 URL），只能是被测系统自己的地址。',inputSchema:z.object({url:z.string().min(1).max(2000)}),
    execute:async({url})=>{
     if(p.free){let u:URL;try{u=new URL(url,s.target?.url);}catch{return {ok:false,error:'不是有效的网页地址，请给完整 URL'};}
      if(!/^https?:$/.test(u.protocol))return {ok:false,error:'只能打开 http/https 网页'};
      if(!s.target){s.target={url:u.origin+'/'};s.entries.push({kind:'note',at:now(),text:'测试地址：'+redact(s.target.url)});await this.save(s);p.baseURL=s.target.url;}
      return act('open','打开 '+clip(redact(u.href),80),async pg=>{await pg.goto(u.href,{waitUntil:'domcontentloaded',timeout:30000});},{action:'goto',description:'打开 '+stepUrl(u.href),value:stepUrl(u.href)});}
     if(!this.inside(p,url))return {ok:false,error:'只能打开被测系统内的地址：'+p.baseURL};return act('open','打开 '+clip(redact(url),80),async pg=>{await pg.goto(new URL(url,p.baseURL).href,{waitUntil:'domcontentloaded',timeout:30000});},{action:'goto',description:'打开 '+stepUrl(new URL(url,p.baseURL).href),value:stepUrl(new URL(url,p.baseURL).href)});}}),
   click:tool({description:'点击元素。保存、提交、删除、发送等可能修改数据的按钮会先暂停，等用户在页面上同意。',inputSchema:z.object({ref,element:what}),
    execute:async({ref:r,element:el})=>act('click','点击「'+clip(el,40)+'」',async pg=>{const t=await element(pg,r);await guard(pg,t,'点击「'+clip(el,40)+'」','click');await t.click({timeout:10000});},{action:'click',description:'点击「'+clip(el,40)+'」',target:{by:'ref',value:r}})}),
   fill:tool({description:'在输入框里填写文字（会先清空原内容）。新建的数据名称要带上本次标记。',inputSchema:z.object({ref,element:what,text:z.string().max(4000)}),
    execute:async({ref:r,element:el,text})=>{const op:OpStep={action:'fill',description:'填写「'+clip(el,30)+'」',target:{by:'ref',value:r},value:text};
     return act('fill','填写「'+clip(el,30)+'」：'+clip(text,40),async pg=>{const t=await element(pg,r);
      if(/password|密码/i.test(el)||await t.getAttribute('type',{timeout:2000}).catch(()=>null)==='password')op.value='{{password}}';let real=text;if(text.includes('{{code}}')&&live.code){real=text.split('{{code}}').join(live.code);live.code=undefined;op.value='{{code}}';}await t.fill(real,{timeout:10000});},op);}}),
   select:tool({description:'在下拉框里选择选项。',inputSchema:z.object({ref,element:what,values:z.array(z.string().max(200)).min(1).max(10)}),
    execute:async({ref:r,element:el,values})=>act('select','选择「'+clip(el,30)+'」：'+clip(values.join('、'),40),async pg=>{const t=await element(pg,r);await t.selectOption(values,{timeout:10000});})}),
   press:tool({description:'按键，例如 Enter、Escape、Tab。可指定 ref 先聚焦元素。',inputSchema:z.object({key:z.string().regex(/^[A-Za-z0-9+]{1,30}$/),ref:ref.optional(),element:what.optional()}),
    execute:async({key,ref:r,element:el})=>act('press','按键 '+key+(el?'（'+clip(el,30)+'）':''),async pg=>{const t=r?await element(pg,r):undefined;if(t&&/^enter$/i.test(key))await guard(pg,t,'在「'+clip(el||'输入框',30)+'」按回车','enter');if(t)await t.press(key,{timeout:10000});else await pg.keyboard.press(key);})}),
   wait:tool({description:'等待页面出现某段文字，或等待几秒（最多 15 秒）。',inputSchema:z.object({text:z.string().max(200).optional(),seconds:z.number().min(0.2).max(15).optional()}),
    execute:async({text,seconds})=>act('wait',text?'等待出现「'+clip(text,30)+'」':'等待 '+(seconds||1)+' 秒',async pg=>{if(text)await pg.getByText(text).first().waitFor({timeout:(seconds||10)*1000});else await pg.waitForTimeout((seconds||1)*1000);})}),
   screenshot:tool({description:'截一张图给用户看（例如给开发提缺陷时的证据）。可以截整个可见页面、整页长图，或只截某个元素；可以用红框标出要指给开发看的元素。截图直接显示在对话里，用户可以下载或复制。你自己看不到图片内容，要看页面请用 snapshot。',
    inputSchema:z.object({caption:z.string().min(1).max(120).describe('图片说明，例如「保存后提示 agentId 不存在」'),ref:ref.optional().describe('只截这个元素'),fullPage:z.boolean().optional().describe('截整页长图'),highlight:z.array(ref).max(5).optional().describe('用红框标出的元素 ref')}),
    execute:async({caption,ref:r,fullPage,highlight})=>{const started=Date.now();const pg=await page();const name=this.nextShot(s);const file=this.shotFile(s,name);
     const marked:Locator[]=[];
     try{
      for(const h of highlight||[]){const t=pg.getByRef(h);if(await t.count()){await t.first().evaluate((el:HTMLElement)=>{el.dataset.rlMark=el.style.outline||'';el.style.outline='3px solid #E5484D';el.style.outlineOffset='2px';});marked.push(t.first());}}
      const mask=[pg.locator('input[type=password]')];
      if(r){const t=await element(pg,r);await t.scrollIntoViewIfNeeded({timeout:5000}).catch(()=>{});await t.screenshot({path:file,mask,timeout:10000});}
      else await pg.screenshot({path:file,fullPage:!!fullPage,mask,timeout:15000});
     }catch(e){const msg=clip(redact(String((e as Error).message).split('\n')[0]),200);s.entries.push({kind:'tool',at:now(),name:'screenshot',label:'截图「'+clip(caption,40)+'」',status:'error',detail:msg,ms:Date.now()-started});await this.save(s);return {ok:false,error:msg};}
     finally{for(const t of marked)await t.evaluate((el:HTMLElement)=>{el.style.outline=el.dataset.rlMark||'';el.style.outlineOffset='';delete el.dataset.rlMark;}).catch(()=>{});}
     s.entries.push({kind:'shot',at:now(),shot:name,caption:redact(caption),url:redact(safeURL(pg.url()))});await this.save(s);
     return {ok:true,shown:'截图已显示在对话里，用户可以下载或复制',file:name};}}),
   network_requests:tool({description:'列出浏览器最近发出的接口请求（XHR/fetch 和页面跳转，最多保留 300 条），用来检查操作后接口是否调用、是否报错。返回编号、方法、地址、状态码、耗时。',
    inputSchema:z.object({contains:z.string().max(200).optional().describe('只看地址里包含这段文字的请求'),errorsOnly:z.boolean().optional().describe('只看状态码 >= 400 或失败的请求'),limit:z.number().int().min(1).max(100).optional()}),
    execute:async({contains,errorsOnly,limit})=>{const started=Date.now();await page();let list=live.net;
     if(contains)list=list.filter(n=>n.url.includes(contains));if(errorsOnly)list=list.filter(n=>n.failure||(n.status||0)>=400);
     const rows=list.slice(-(limit||40)).map(n=>({id:n.id,method:n.method,url:this.netURL(live,n.url),type:n.type,status:n.failure?'失败：'+n.failure:n.status??'进行中',ms:n.ms}));
     s.entries.push({kind:'tool',at:now(),name:'network_requests',label:'查看接口请求'+(contains?'（'+clip(contains,30)+'）':'')+(errorsOnly?'（只看报错）':''),status:'ok',detail:rows.length+' 条',ms:Date.now()-started});await this.save(s);
     return {total:live.net.length,shown:rows.length,requests:rows};}}),
   network_request:tool({description:'查看一条接口请求的详情：请求头、请求体、响应状态、响应头和响应内容（最多 8000 字）。登录凭据会被遮掉。',inputSchema:z.object({id:z.number().int().describe('network_requests 返回的编号')}),
    execute:async({id})=>{const started=Date.now();const n=live.net.find(x=>x.id===id);if(!n)return {ok:false,error:'没有编号 '+id+' 的请求（可能已被新请求挤掉），请重新 network_requests'};
     let body='';try{if(n.response){const ct=n.response.headers()['content-type']||'';body=/json|text|xml|javascript|html|form/.test(ct)||!ct?(await n.response.text()).slice(0,8000):'（'+ct+' 内容，不显示）';}}catch(e){body='（响应内容已不可读：'+String((e as Error).message).split('\n')[0]+'）';}
     const post=n.request.postData();
     const detail={id,method:n.method,url:this.netURL(live,n.url),status:n.failure?'失败：'+n.failure:n.status,ms:n.ms,requestHeaders:this.headers(live,n.request.headers()),requestBody:post?this.clean(live,post.slice(0,4000)):undefined,
      responseHeaders:n.response?this.headers(live,n.response.headers()):undefined,responseBody:body?this.clean(live,body):undefined};
     s.entries.push({kind:'tool',at:now(),name:'network_request',label:'查看接口 '+n.method+' '+clip(new URL(n.url).pathname,60),status:'ok',detail:'状态 '+(detail.status??'进行中'),ms:Date.now()-started});await this.save(s);
     return detail;}}),
   record_case:tool({description:'记录一条候选测试用例。只有亲眼在页面上验证过预期结果时 verified 才为 true；没验证完的也可以记录，但 verified 为 false 并在 evidence 写明原因。',
    inputSchema:z.object({title:z.string().min(1).max(120),module:z.string().max(60).default(''),preconditions:z.string().max(500).default(''),steps:z.array(z.string().min(1).max(300)).min(1).max(30),expected:z.array(z.string().min(1).max(300)).min(1).max(15),verified:z.boolean(),evidence:z.string().max(600).describe('实际看到了什么')}),
    execute:async c=>{s.candidates.push({...c,title:redact(c.title),evidence:redact(c.evidence),at:now(),ops:opsSince(s.entries)});s.entries.push({kind:'case',at:now(),index:s.candidates.length-1});await this.save(s);return {saved:true,count:s.candidates.length};}}),
   ask_user:this.askTool(s,live),
  };
  if(skills.length)tools.load_skill=tool({description:'读取一个已启用 skill 的完整说明（SKILL.md）。可用：'+skills.map(k=>k.name).join('、'),inputSchema:z.object({name:z.enum(skills.map(k=>k.name) as [string,...string[]])}),
   execute:async({name})=>{const k=skills.find(x=>x.name===name)!;s.entries.push({kind:'skill',at:now(),name});await this.save(s);return {name,content:clip(await fs.readFile(k.file,'utf8'),20000)};}});
  // The account the user provided: the model asks for a login, the platform fills it; the password never reaches the model.
  if(p.free)tools.login=tool({description:'用用户提供的账号登录。你看不到密码，平台会自动填写；有验证码时平台先用视觉模型识别，识别不了会请用户输入。只在需要登录时调用。',inputSchema:z.object({}),
   execute:async()=>{if(!s.target?.login)return {ok:false,error:'还没有账号，先用 ask_user 问用户'};const started=Date.now();const pg=await page();const l=await this.freeLogin(s);if(!l)return {ok:false,error:'还没有登录账号，先用 ask_user 问用户'};
    const entry:Extract<Entry,{kind:'tool'}>={kind:'tool',at:now(),name:'login',label:'登录（'+clip(l.username,30)+'）',status:'ok',ms:0};
    try{live.secrets.push(l.password);await chatLogin(pg,l,{...process.env,...this.deps.modelEnv()},{note:t=>{s.entries.push({kind:'note',at:now(),text:t});void this.save(s);},askCode:(img,why)=>this.askCaptcha(s,live,img,why)});}
    catch(e){entry.status='error';entry.detail=clip(this.clean(live,String((e as Error).message||e).split('\n')[0]),200);}
    entry.shot=await this.shoot(s,pg);entry.url=s.url;entry.ms=Date.now()-started;s.entries.push(entry);await this.save(s);
    return entry.status==='ok'?{ok:true,url:s.url,result:'已登录'}:{ok:false,error:entry.detail};}});
  // A project conversation logs in with the project's login settings (possibly saved by ask_user this turn); the password never reaches the model.
  if(!p.free)tools.login=tool({description:'用项目登录配置里的账号登录。你看不到密码，平台会自动填写。只在需要登录时调用。',inputSchema:z.object({}),
   execute:async()=>{if(!p.login?.enabled)return {ok:false,error:'项目没有启用登录，先用 ask_user 问用户账号密码'};const started=Date.now();const pg=await page();
    const entry:Extract<Entry,{kind:'tool'}>={kind:'tool',at:now(),name:'login',label:'登录（'+clip(p.login.username,30)+'）',status:'ok',ms:0};
    try{const env=this.deps.loginEnv(p);if(env.REGRESSION_LOGIN_PASSWORD)live.secrets.push(env.REGRESSION_LOGIN_PASSWORD);await login(pg,p.login,p.baseURL,async()=>{},{...process.env,...this.deps.modelEnv(),...env});}
    catch(e){entry.status='error';entry.detail=clip(this.clean(live,String((e as Error).message||e).split('\n')[0]),200);}
    entry.shot=await this.shoot(s,pg);entry.url=s.url;entry.ms=Date.now()-started;s.entries.push(entry);await this.save(s);
    return entry.status==='ok'?{ok:true,url:s.url,result:'已登录'}:{ok:false,error:entry.detail};}});
  // Files the user attached: read as text, or put into a file input on the page (an upload changes data: approval rules apply).
  const files=s.files||[];
  if(files.length){
   const names=files.map(f=>f.name) as [string,...string[]];
   tools.read_file=tool({description:'读取用户上传的文件内容（文本、Markdown、CSV、JSON、Excel、Word）。可读：'+files.filter(f=>f.readable).map(f=>f.name).join('、'),inputSchema:z.object({name:z.enum(names)}),
    execute:async({name})=>{const f=files.find(x=>x.name===name)!;const started=Date.now();let text:string|undefined;let err='';
     try{text=await readText(this.uploadFile(s,name),name);}catch(e){err=String((e as Error).message).split('\n')[0];}
     s.entries.push({kind:'tool',at:now(),name:'read_file',label:'读取文件 '+clip(name,60),status:text!==undefined?'ok':'error',detail:text!==undefined?text.length+' 字':err||(f.image?'图片无法读取文字':'这种文件无法读取文字'),ms:Date.now()-started});await this.save(s);
     return text!==undefined?{name,text:this.clean(live,text)}:{ok:false,error:f.image?'这是图片，你看不到图片内容；可以用 upload_file 把它传到页面上':'无法读取这种文件的文字'+(err?'：'+err:'')};}});
   tools.upload_file=tool({description:'把用户上传的文件放进页面上的文件选择框（input type=file，或点击后会弹出选择文件的按钮）。可用：'+names.join('、'),inputSchema:z.object({ref,element:what,names:z.array(z.enum(names)).min(1).max(10)}),
    execute:async({ref:r,element:el,names:picked})=>act('upload_file','上传 '+clip(picked.join('、'),50)+' 到「'+clip(el,30)+'」',async pg=>{
     const t=await element(pg,r);const paths=picked.map(n=>this.uploadFile(s,n));
     if(!await this.ask(s,live,'上传 '+clip(picked.join('、'),40)+' 到「'+clip(el,30)+'」','会把文件传到被测系统'))throw Object.assign(Error('用户拒绝了上传'),{denied:true});
     const isInput=await t.evaluate((x:Element)=>x instanceof HTMLInputElement&&x.type==='file').catch(()=>false);
     if(isInput)await t.setInputFiles(paths,{timeout:10000});
     else{const [chooser]=await Promise.all([pg.waitForEvent('filechooser',{timeout:10000}),t.click({timeout:10000})]);await chooser.setFiles(paths);}
     return '已上传 '+picked.length+' 个文件';})});
  }
  // Tools are built in and always on; a switched-off list saved by older pages is ignored.
  for(const n of offTools('chat',[]))delete (tools as any)[n];
  return tools;
 }


 workspace(projectId:string){return workspace(this.deps.dataDir,projectId);}
 async scripts(projectId:string){const w=this.workspace(projectId);return {plans:await listPlans(w),scripts:await listScripts(w)};}

 /** Starts Playwright's test MCP for this session (one per session, restarted when the mode changes). */
 private async mcp(s:Session,live:Live,p:ChatProject,mode:AgentMode){
  if(live.mcp&&live.mcpMode===mode)return live.mcp;
  await live.mcp?.close().catch(()=>{});live.mcp=undefined;
  const w=this.workspace(p.id);await prepareWorkspace(w,p.baseURL,{anySite:!!p.free});
  if(p.login?.enabled||(p.free&&s.target?.login)){s.entries.push({kind:'note',at:now(),text:'正在登录并保存登录状态，供 Playwright 测试使用'});await this.save(s);await this.saveLogin(s,live,p,w);}
  // Only PATH/HOME etc. are inherited (AI SDK default): the model key and login password never reach the test runner.
  live.mcp=await createMCPClient({transport:new Experimental_StdioMCPTransport({command:process.execPath,args:[...testMCPArgs(w),...(this.deps.headless===false?[]:[])],cwd:w.dir,env:{PWTEST_HEADLESS:'1'}})});
  live.mcpMode=mode;return live.mcp;
 }

 private async agentPrompt(p:ChatProject,s:Session,mode:Exclude<AgentMode,'chat'>){
  const w=this.workspace(p.id);const {plans,scripts}=await this.scripts(p.id);
  return [await agentInstructions(mode),'',
   '## Regression Lab 的约定（必须遵守）',
   '- 用简体中文和用户交流，测试计划、测试名称和步骤注释也用中文。',
   p.free?'- 测试地址是 '+p.baseURL+'（用户在对话里给出的，没有绑定项目）。':'- 被测系统地址是 '+p.baseURL+'（「'+p.name+'」）。浏览器只能打开这个系统里的页面，其他网站打不开。',
   '- seed 文件固定是 tests/seed.spec.ts'+(p.login?.enabled||(p.free&&s.target?.login)?'，它启动时已经是登录状态，不要在测试里写登录步骤':'')+'。',
   '- 测试计划保存到 specs/ 目录；测试文件只能写到 tests/generated/，文件名用英文短横线，例如 tests/generated/add-task.spec.ts。',
   '- 测试里用相对地址 page.goto(\'/\') 或 page.goto(\'/some/path\')，不要写死完整网址。',
   '- 测试只能用 @playwright/test 的 page 和 expect 操作页面，不能用 page.evaluate、request、文件读写、process 等；平台会检查代码，违规的写入会被拒绝。',
   '- 需要新建测试数据时，名称带上「'+s.runTag+'」标记；不要删除或修改系统原有数据。',
   '- 保存、提交、删除、发送等操作会暂停等用户同意；被拒绝或被安全规则拦截时，不要换别的方式绕过，在计划或测试里注明。',
   ...(mode==='healer'?['- 修复时先用 read_test 读出文件，改好后用 generator_write_test 写回完整代码（不能只写改动的部分），再用 test_run 运行确认。']:[]),
   '- 同一条测试最多修改 3 次；页面本身有缺陷时不要一直改测试，改用 test.fixme() 并写清原因，然后在回复里告诉用户这是系统缺陷。',
   '',
   '当前已有的测试计划：'+(plans.map(x=>x.file).join('、')||'无'),
   '当前已有的测试脚本：'+(scripts.map(x=>x.file+(x.last?'（上次'+({passed:'通过',failed:'失败',flaky:'不稳定',skipped:'跳过'} as any)[x.last.status]+'）':'')).join('、')||'无'),
  ].join('\n');
 }

 /** Test MCP tools for one mode: whitelisted, each action passes the platform's safety rules, file writes are checked. */
 private async agentTools(s:Session,live:Live,p:ChatProject,mode:Exclude<AgentMode,'chat'>):Promise<ToolSet>{
  const client=await this.mcp(s,live,p,mode);const all=await client.tools();const w=this.workspace(p.id);
  // After a timeout the MCP server is restarted: look the tool up on the current connection at call time.
  let current={client,tools:all};let setupArgs:any;
  const fresh=async(n:string)=>{if(!live.mcp||live.mcp!==current.client){const c=await this.mcp(s,live,p,mode);current={client:c,tools:await c.tools()};
    // A restarted test MCP has no page until setup runs again; repeat the agent's last setup (planner/generator).
    const setup=mode==='planner'?'planner_setup_page':mode==='generator'?'generator_setup_page':'';
    if(setup&&setupArgs&&!/setup_page$/.test(n)){try{await (current.tools[setup] as any).execute(setupArgs,{toolCallId:'re-setup',messages:[]});s.entries.push({kind:'note',at:now(),text:'浏览器已重新打开到起始页'});}catch{}}}
   return current.tools[n] as any;};
  const off=offTools(mode,[]);const allowed=[...modeTools[mode],...((s.files||[]).length&&mode!=='healer'?['browser_file_upload']:[])].filter(n=>!off.has(n));const out:ToolSet={};
  const text=(r:any)=>(r?.content||[]).filter((c:any)=>c.type==='text').map((c:any)=>c.text).join('\n');
  const pageOf=(r:any)=>{const t=text(r);return {url:/- Page URL: (\S+)/.exec(t)?.[1],snapshot:/```yaml\n([\s\S]*?)```/.exec(t)?.[1]};};
  let lastSnapshot='';
  const nameOf=(ref:string)=>{const m=new RegExp('- (\\w+)(?: "((?:[^"\\\\]|\\\\.)*)")?[^\\n]*\\[ref='+ref.replace(/[^\w]/g,'')+'\\]').exec(lastSnapshot);return m?{role:m[1],name:(m[2]||'').replace(/\\"/g,'"')}:undefined;};
  const label=(n:string,a:any)=>{const el=a?.element?'「'+clip(String(a.element),40)+'」':'';
   return ({browser_click:'点击'+el,browser_type:'输入'+el+'：'+clip(String(a?.text??''),30),browser_fill_form:'填写表单',browser_select_option:'选择'+el,browser_check:'勾选'+el,browser_uncheck:'取消勾选'+el,browser_press_key:'按键 '+(a?.key||''),browser_hover:'悬停'+el,
    browser_navigate:'打开 '+clip(String(a?.url||''),60),browser_navigate_back:'返回上一页',browser_wait_for:a?.text?'等待出现「'+clip(a.text,30)+'」':'等待 '+(a?.time||1)+' 秒',browser_handle_dialog:(a?.accept?'确认':'取消')+'浏览器弹窗',
    browser_verify_element_visible:'检查可见「'+clip(String(a?.accessibleName||''),30)+'」',browser_verify_text_visible:'检查文字「'+clip(String(a?.text||''),30)+'」',browser_verify_list_visible:'检查列表',browser_verify_value:'检查值'+el,
    browser_generate_locator:'生成定位'+el,browser_find:'查找「'+clip(String(a?.text||a?.pattern||''),30)+'」',browser_console_messages:'查看控制台',browser_network_requests:'查看接口请求',browser_take_screenshot:'截图',browser_snapshot:'查看页面',
    planner_setup_page:'打开页面（规划）',planner_save_plan:'保存测试计划',generator_setup_page:'打开页面（生成）',generator_read_log:'读取操作记录',generator_write_test:'写入测试 '+clip(String(a?.fileName||''),60),
    test_list:'列出测试',test_run:'运行测试'+(a?.locations?.length?' '+clip(a.locations.join(' '),60):''),test_debug:'调试测试「'+clip(String(a?.test?.title||''),40)+'」'} as Record<string,string>)[n]||n;};
  // Safety rules for clicks, mirrored from the platform's own browser tools; the element comes from the last snapshot.
  const judge=(n:string,a:any):{block?:string;ask?:string}=>{
   if(n==='browser_navigate'&&!this.inside(p,new URL(String(a.url||''),p.baseURL).href))return {block:p.free?'只能打开 http/https 网页':'只能打开被测系统内的地址：'+p.baseURL};
   if(n==='browser_file_upload'&&a.paths?.length)return {ask:'会把文件传到被测系统'};
   if(n==='browser_handle_dialog'&&a.accept)return {ask:'确认浏览器弹窗'};
   if(n==='browser_press_key'&&/^enter$/i.test(String(a.key)))return {ask:'按回车可能会提交或发送内容'};
   if(n==='browser_type'&&a.submit)return {ask:'输入后按回车提交'};
   if(['browser_click','browser_check','browser_uncheck','browser_select_option'].includes(n)){
    const el=nameOf(String(a.target||''));const nm=squash(String(el?.name||a.element||''));
    if(forbidden.test(nm))return {block:'「'+clip(nm,30)+'」属于禁止操作（清空、退出登录、切换租户、权限和系统设置等）'};
    if(n!=='browser_click')return {};
    if(destructive.test(nm))return {ask:'可能删除或撤销数据'};
    // Navigation (menu items, links, tabs, tree items) opens a page: words like 「应用」「AI」 in its name do not change data.
    if(el&&navRoles.test(el.role))return {};
    if(submitWord.test(nm)||commitWord.test(nm)||el?.role==='switch')return {ask:'可能提交或修改数据'};
    if(aiWord.test(nm))return {ask:'会调用被测系统的 AI 功能，消耗额度'};
   }
   if(n==='browser_fill_form'){for(const f of a.fields||[])if(f.type==='checkbox'||f.type==='radio'){const nm=squash(String(f.name||''));if(forbidden.test(nm))return {block:'「'+clip(nm,30)+'」属于禁止操作'};}}
   return {};
  };
  if(mode==='healer'||mode==='generator'){
   out.read_test=tool({description:'读取 tests/generated/ 下一个测试文件的内容（修复前先读）。',inputSchema:z.object({fileName:z.string().min(1).max(200)}),
    execute:async({fileName})=>{const target=testPath(w,fileName);let code:string|undefined;try{code=await fs.readFile(target.abs,'utf8');}catch{}
     s.entries.push({kind:'tool',at:now(),name:'read_test',label:'读取测试 '+target.rel,status:code===undefined?'error':'ok',detail:code===undefined?'文件不存在':undefined,ms:0});await this.save(s);
     return code===undefined?{ok:false,error:'文件不存在：'+target.rel}:{file:target.rel,code};}});
   if(mode==='healer')out.generator_write_test={...(all.generator_write_test as any),description:'把修复后的完整测试代码写回 tests/generated/ 下的文件（整文件覆盖）。'} as any;
  }
  const names=[...allowed,...(mode==='healer'?['generator_write_test']:[])];
  for(const n of names){
   const base=(all[n]||out[n]) as any;if(!base)continue;
   out[n]={...base,execute:async(a:any,opts:any)=>{
    const started=Date.now();const entry:Extract<Entry,{kind:'tool'}>={kind:'tool',at:now(),name:n,label:label(n,a),status:'ok',ms:0};
    const finish=async(status:typeof entry.status,detail?:string)=>{entry.status=status;if(detail)entry.detail=clip(redact(detail),300);entry.ms=Date.now()-started;entry.url=s.url;s.entries.push(entry);await this.save(s);};
    // Writes are checked by the platform and done by the platform, inside the project workspace only.
    if(n==='generator_write_test'){
     const ct=s.caseTarget;const target=ct?{abs:path.join(w.dir,ct.file),rel:ct.file}:testPath(w,a.fileName);entry.label='写入测试 '+target.rel;
     const problem=ct?checkCaseSpec(String(a.code||''),ct.expectationIds,ct.previous):checkTest(String(a.code||''));
     if(problem){await finish('blocked',problem);return {isError:true,content:[{type:'text',text:'写入被拒绝：'+problem+'。请改用 page/expect 的写法后重新写入 '+target.rel}]};}
     const code=String(a.code).replace(/page\.goto\((['"`])https?:\/\/[^'"`]*?(\/[^'"`]*)?\1/g,(_m,q,rest)=>{return 'page.goto('+q+(rest||'/')+q;});
     await fs.mkdir(path.dirname(target.abs),{recursive:true});await fs.writeFile(target.abs,code);
     s.entries.push({kind:'file',at:now(),file:target.rel,action:'test'});await finish('ok',target.rel);
     return {content:[{type:'text',text:'已写入 '+target.rel+'。用 test_run 运行它确认通过。'}]};
    }
    if(n==='planner_save_plan'){
     const target=specPath(w,a.fileName||a.name||'plan');const md=['# '+(a.name||'测试计划'),'',a.overview||'','',...(a.suites||[]).flatMap((su:any,i:number)=>['### '+(i+1)+'. '+su.name,'','**Seed:** `'+(su.seedFile||'tests/seed.spec.ts')+'`','',
      ...(su.tests||[]).flatMap((t:any,j:number)=>['#### '+(i+1)+'.'+(j+1)+' '+t.name,'','**File:** `'+testPath(w,t.file||t.name).rel+'`','','**Steps:**',...(t.steps||[]).map((st:any,k:number)=>(k+1)+'. '+(st.perform||'')+((st.expect||[]).length?'\n   - 预期：'+st.expect.join('；'):'')),''])])].join('\n');
     await fs.mkdir(path.dirname(target.abs),{recursive:true});await fs.writeFile(target.abs,redact(md));
     s.entries.push({kind:'file',at:now(),file:target.rel,action:'plan'});await finish('ok',target.rel);
     return {content:[{type:'text',text:'测试计划已保存到 '+target.rel+'。'}]};
    }
    if(n==='test_run'||n==='test_debug'){
     if(n==='test_run')a={...a,locations:(a.locations?.length?a.locations:['tests/generated']).map((l:string)=>String(l).replace(/^\.?\/?/,'')).filter((l:string)=>/^tests\/(generated|seed)/.test(l))};
     if(n==='test_run'&&!a.locations.length)a.locations=['tests/generated'];
     if(n==='test_run')entry.label=label(n,a);
    }
    // Playwright MCP reads "/x" as a host name: send the full address inside the system under test.
    if(n==='browser_navigate'&&a?.url){try{a={...a,url:new URL(String(a.url),p.baseURL).href};}catch{}}
    // Uploads: the model names files the user attached; only those reach the page, copied into the workspace the test MCP may read.
    if(n==='browser_file_upload'&&a?.paths?.length){
     const picked:string[]=[];for(const x of a.paths){const name=path.basename(String(x));try{const src=this.uploadFile(s,name);const dst=path.join(w.dir,'uploads',safeName(name));await fs.mkdir(path.dirname(dst),{recursive:true});await fs.copyFile(src,dst);picked.push(dst);}
      catch{await finish('blocked','只能上传本对话里的文件：'+clip(name,40));return {isError:true,content:[{type:'text',text:'只能上传用户在本对话里上传的文件：'+(s.files||[]).map(f=>f.name).join('、')}]};}}
     a={...a,paths:picked};entry.label='上传 '+picked.map(x=>path.basename(x)).join('、');}
    const verdict=judge(n,a);
    if(verdict.block){await finish('blocked',verdict.block);return {isError:true,content:[{type:'text',text:'安全规则拦截：'+verdict.block+'。不要重试或绕过。'}]};}
    if(verdict.ask&&!await this.ask(s,live,entry.label,verdict.ask)){await finish('denied','用户拒绝');return {isError:true,content:[{type:'text',text:'用户拒绝了「'+entry.label+'」，不要换别的方式绕过；需要时在计划或测试里注明这一步未执行。'}]};}
    // A click on an element covered by a dialog waits forever inside Playwright, so every call gets a time limit.
    // Runs and debugging may take minutes; page actions get 45 s. The stop button aborts the call too.
    if(/setup_page$/.test(n))setupArgs=a;
    const limit=n==='test_run'||n==='test_debug'?10*60000:/setup_page$/.test(n)?3*60000:Number(process.env.CHAT_ACTION_TIMEOUT_MS||45000);
    const ctl=new AbortController();const onStop=()=>ctl.abort();live.controller.signal.addEventListener('abort',onStop,{once:true});
    const timer=setTimeout(()=>ctl.abort(),limit);
    let r:any;
    try{const exec=base.execute&&all[n]?(await fresh(n)).execute:base.execute;r=await Promise.race([exec(a,{...opts,abortSignal:ctl.signal}),new Promise((_,reject)=>ctl.signal.addEventListener('abort',()=>reject(Object.assign(Error('timeout'),{timedOut:!live.controller.signal.aborted})),{once:true}))]);}
    catch(e){
     clearTimeout(timer);live.controller.signal.removeEventListener('abort',onStop);
     if((e as any).timedOut){
      // The MCP server is stuck on that action; restart it so the next call starts clean.
      await live.mcp?.close().catch(()=>{});live.mcp=undefined;
      const why=n==='browser_click'||n==='browser_hover'||n==='browser_check'?'元素可能被弹窗或遮罩挡住，无法点击':'操作没有在 '+Math.round(limit/1000)+' 秒内完成';
      await finish('error','超时：'+why);
      return {isError:true,content:[{type:'text',text:'「'+entry.label+'」超时（'+Math.round(limit/1000)+' 秒）：'+why+'。下一次调用时浏览器会重新打开到起始页（之前的操作要重做）。请先 browser_snapshot 查看页面，若有弹窗（例如授权、提示框）先关闭它，再继续。'}]};
     }
     await finish('error',String((e as Error).message||e).split('\n')[0]);throw e;
    }
    clearTimeout(timer);live.controller.signal.removeEventListener('abort',onStop);
    const t=text(r);const pg=pageOf(r);if(pg.snapshot)lastSnapshot=pg.snapshot;else if(n==='browser_snapshot')lastSnapshot=t;
    if(pg.url){s.url=redact(safeURL(pg.url));if(!p.free&&!this.inside(p,pg.url)&&!pg.url.startsWith('about:'))entry.detail='注意：页面不在被测系统内';}
    // Screenshots the tool returns become the browser panel's picture; the model gets text only (it cannot read images).
    const img=(r?.content||[]).find((c:any)=>c.type==='image');
    if(img){const name=this.nextShot(s);await fs.writeFile(this.shotFile(s,name),Buffer.from(img.data,'base64'));entry.shot=name;s.shot=name;r={...r,content:r.content.filter((c:any)=>c.type!=='image')};}
    // The browser panel follows the agent: after each page action, take a screenshot through the same MCP browser (not shown to the model).
    if(!img&&!r?.isError&&/^(browser_(click|type|fill_form|select_option|check|uncheck|press_key|hover|navigate|navigate_back|wait_for|handle_dialog)|planner_setup_page|generator_setup_page)$/.test(n)&&all.browser_take_screenshot){
     try{const shot:any=await (await fresh('browser_take_screenshot')).execute({type:'png',scale:'css'},opts);const im=(shot?.content||[]).find((c:any)=>c.type==='image');
      if(im){const name=this.nextShot(s);await fs.writeFile(this.shotFile(s,name),Buffer.from(im.data,'base64'));entry.shot=name;s.shot=name;}}catch{}
    }
    if(n==='test_run'||n==='test_debug'){const runs=await recordOutput(w,t);if(runs.length)entry.detail=runs.map(x=>x.file.replace('tests/generated/','')+' '+({passed:'通过',failed:'失败',skipped:'跳过'} as any)[x.status]).join('，');
     else if(/^Error:|No tests found/m.test(t)){await finish('error',t.split('\n').find((l:string)=>l.trim())||'运行失败');return {...r,content:[{type:'text',text:this.clean(live,t)}]};}}
    await finish(r?.isError?'error':'ok',r?.isError?t.split('\n').find((l:string)=>l.trim())||'失败':entry.detail);
    // Mask credentials in everything the model reads back (network listings, console messages, error text).
    const cleaned={...r,content:(r?.content||[]).map((c:any)=>c.type==='text'?{...c,text:this.clean(live,c.text)}:c)};
    return cleaned;
   }} as any;
  }
  out.ask_user=this.askTool(s,live);
  return out;
 }

 private instructions(p:ChatProject,s:Session,skills:Skill[]){
  const files=s.files||[];
  const head=p.free
   ?(s.target?'你是 Regression Lab 的 Web 测试助手。这次对话没有绑定项目，用户给的测试地址是 '+p.baseURL+'。'+(s.target.login?'用户提供了登录账号 '+s.target.login.username+'：需要登录时调用 login 工具，你看不到也不需要知道密码；不要让用户在聊天里发密码。':'没有提供登录账号；页面要求登录时，用 ask_user 问用户要账号密码，不要让用户在聊天里发密码。')
    :'你是 Regression Lab 的 Web 测试助手。这次对话没有绑定项目，用户还没有给测试地址：先用 ask_user 问用户要测试的网址，拿到地址后用 open 打开。')
   :'你是 Regression Lab 的 Web 测试助手，正在测试「'+p.name+'」，被测系统地址是 '+p.baseURL+'。浏览器已经打开'+(p.login?.enabled?'并登录':'')+'。';
  return [head,
   '规则：',
   '1. 只能通过工具操作浏览器。操作前先 snapshot 看页面，元素用 snapshot 里的 ref；每次操作后再 snapshot 确认实际结果，不要猜测或编造页面内容。',
   s.approval==='auto'?'2. 用户开了「自动批准」，保存、提交等操作会直接执行，所以更要谨慎：只做用户要求的操作。安全规则拦截后，不要换别的按钮或方式绕过。':'2. 保存、提交、删除、发送等操作会暂停等用户同意。用户拒绝或安全规则拦截后，不要换别的按钮或方式绕过。',
   '3. 需要新建测试数据时，名称里带上本次标记「'+s.runTag+'」，不要修改或删除系统里原有的数据。',
   '4. 每验证完一个测试点，用 record_case 记录候选用例：步骤写用户能照着做的操作，预期写页面上可以检查的结果。',
   '5. 用户要截图或需要给开发留证据时，用 screenshot 截图（可用 highlight 红框标出问题位置），不要说没有截图能力。',
   '6. 需要确认接口是否调用成功、返回了什么时，用 network_requests 和 network_request 查看。',
   '7. 用户只是提问、不需要操作页面时，直接回答。',
   '8. 结束时用简体中文简短总结：做了什么、发现了什么问题、记录了哪些用例、还有什么没测。',
   ...(files.length?['','用户上传的文件（用 read_file 读取内容，用 upload_file 传到页面上的文件选择框）：',...files.map(f=>'- '+f.name+'（'+(f.size>=1048576?(f.size/1048576).toFixed(1)+' MB':Math.ceil(f.size/1024)+' KB')+(f.readable?'':f.image?'，图片，你看不到内容':'，无法读取文字')+'）')]:[]),
   ...(skills.length?['','已启用的 skill（需要时先用 load_skill 读取完整说明再按说明做；skill 里提到的脚本不能执行）：',...skills.map(k=>'- '+k.name+'：'+k.description)]:[])].join('\n');
 }

 private async turn(s:Session,live:Live,text:string,env:NodeJS.ProcessEnv){
  let p=this.project(s);const before=s.messages;const key=env.MODEL_API_KEY||'';const mask=(v:string)=>redact(key?v.split(key).join('[REDACTED]'):v);
  let latest:ModelMessage[]=[];
  try{
   const skills=(await this.skills()).filter(k=>s.skills.includes(k.name));
   const timeoutMs=Number(env.MODEL_TIMEOUT_MS||60000);
   const provider=createOpenAICompatible({name:'gateway',baseURL:String(env.MODEL_BASE_URL).replace(/\/+$/,''),apiKey:key||undefined,includeUsage:true,
    fetch:(u,init)=>fetch(u,{...init,signal:AbortSignal.any([init?.signal,AbortSignal.timeout(timeoutMs)].filter(Boolean) as AbortSignal[])})});
   const mode=s.mode||'chat';
   // Playwright modes need the address before the workspace and browser start: ask for it in the conversation.
   if(mode!=='chat'&&p.free&&!s.target){
    await this.askUser(s,live,'这个对话还没有测试地址，请告诉我要测哪个系统',[{key:'url',label:'测试地址',type:'url'},{key:'username',label:'登录账号',type:'text',optional:true},{key:'password',label:'登录密码',type:'password',optional:true}]);
    if(!s.target)throw Object.assign(Error('没有测试地址'),{noTarget:true});
    p=this.project(s);}
   const tools=mode==='chat'?this.tools(s,live,p,skills):await this.agentTools(s,live,p,mode);
   const instructions=mode==='chat'?this.instructions(p,s,skills):await this.agentPrompt(p,s,mode);
   const agent=new ToolLoopAgent({model:provider(String(s.model||env.MODEL_NAME)),tools,toolChoice:'auto',stopWhen:()=>false /* no step limit (user's choice); the SDK default would stop at 20. Stop button aborts. */,maxRetries:1,instructions});
   const messages:ModelMessage[]=[...before,{role:'user',content:text}];
   let stepStart=Date.now();
   const r=await agent.stream({messages,abortSignal:live.controller.signal,onStepEnd:async step=>{
    s.liveThink=undefined;
    s.steps++;s.tokens+=step.usage?.totalTokens||0;latest.push(...step.response.messages as ModelMessage[]);
    // The model's reasoning for this step (deepseek returns it as reasoning_content). Shown folded, before the step's output.
    const thought=(step.reasoningText||'').trim();
    if(thought){const at=now();const firstTool=s.entries.findIndex(e=>e.kind==='tool'&&Date.parse(e.at)>=stepStart);const entry:Entry={kind:'think',at,text:clip(mask(thought),20000),ms:Date.now()-stepStart};
     if(firstTool>=0)s.entries.splice(firstTool,0,entry);else s.entries.push(entry);}
    stepStart=Date.now();
    if(step.text?.trim())s.entries.push({kind:'assistant',at:now(),text:mask(step.text.trim())});await this.save(s);}});
   // Reasoning arrives token by token; the page polls the session and shows it in the "thinking" row while the step runs.
   // Masked (key, credentials) at most every 250 ms, so the page never sees a raw secret and long reasoning stays cheap.
   let raw='',since='',masked=0;
   for await(const part of r.fullStream){
    if(part.type==='start-step'){stepStart=Date.now();raw='';s.liveThink=undefined;}
    else if(part.type==='reasoning-delta'&&part.text){if(!raw)since=now();raw+=part.text;if(raw.length>20000)raw=raw.slice(-20000);
     if(Date.now()-masked>=250){masked=Date.now();s.liveThink={text:mask(raw),since};}}
    else if(part.type==='reasoning-end'&&raw)s.liveThink={text:mask(raw),since};
    else if(part.type==='error')throw part.error instanceof Error?part.error:Error(String((part.error as any)?.message||part.error));
    else if(part.type==='abort')throw Error('aborted');
   }
   s.liveThink=undefined;
   s.messages=[...messages,...await r.responseMessages as ModelMessage[]];
   // New candidates in this turn: offer to save them (R3: saving is the user's choice).
   const offered=new Set(s.entries.flatMap(e=>e.kind==='save-offer'?e.candidates:[]));
   const fresh=s.candidates.map((c,i)=>({c,i})).filter(x=>!x.c.saved&&!offered.has(x.i)).map(x=>x.i);
   if(fresh.length)s.entries.push({kind:'save-offer',at:now(),candidates:fresh,status:'pending'});
   s.status='idle';
  }catch(e){
   s.liveThink=undefined;
   // Keep what the model already did, so a follow-up message has the context.
   s.messages=[...before,{role:'user',content:text},...latest];
   if(live.controller.signal.aborted){s.entries.push({kind:'note',at:now(),text:'已停止'});s.status='idle';}
   else if((e as {noTarget?:boolean}).noTarget){s.entries.push({kind:'note',at:now(),text:'没有测试地址，这一轮先结束'});s.status='idle';}
   else{s.entries.push({kind:'error',at:now(),text:clip(mask(String((e as Error).message||e)),400)});s.status='error';}
  }
  // Tool calls left without results (stopped mid-step) would make the next request invalid; drop the dangling tail.
  while(s.messages.length&&s.messages.at(-1)!.role==='assistant'&&Array.isArray(s.messages.at(-1)!.content)&&(s.messages.at(-1)!.content as any[]).some(c=>c.type==='tool-call'))s.messages.pop();
  for(const e of s.entries){if(e.kind==='approval'&&e.status==='pending')e.status='expired';if((e.kind==='captcha'||e.kind==='ask')&&e.status==='pending')e.status='cancelled';}
  if(live.controller.signal.aborted&&live.mcp){await live.mcp.close().catch(()=>{});live.mcp=undefined;}
  await this.save(s);
  live.idle=setTimeout(()=>{void live.browser?.close().catch(()=>{});void live.mcp?.close().catch(()=>{});this.live.delete(s.id);},IDLE_MS);live.idle.unref?.();
 }
}
