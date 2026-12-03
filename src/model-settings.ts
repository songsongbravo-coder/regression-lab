import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {askJSON} from './model.js';

const roleSchema=z.object({
 baseURL:z.string().trim().max(2000),
 model:z.string().trim().max(200),
 apiKey:z.string().max(8192).optional(),
 clearApiKey:z.boolean().default(false),
 family:z.string().trim().max(100).default(''),
 timeoutMs:z.number().int().min(1000).max(180000).default(60000),
}).strict();
const inputSchema=z.object({planner:roleSchema,vision:roleSchema}).strict();
type Role='planner'|'vision';
type ModelConfig={baseURL:string;model:string;apiKey:string;family:string;timeoutMs:number};
type Probe={ok:boolean;message:string;checkedAt:string;fingerprint:string};
type Saved={planner?:ModelConfig;vision?:ModelConfig;tests?:Partial<Record<Role,Probe>>};
const diskSchema=z.object({
 planner:roleSchema.omit({clearApiKey:true}).extend({apiKey:z.string()}).optional(),
 vision:roleSchema.omit({clearApiKey:true}).extend({apiKey:z.string()}).optional(),
 tests:z.record(z.string(),z.object({ok:z.boolean(),message:z.string(),checkedAt:z.string(),fingerprint:z.string()})).optional(),
});
export class ModelSettings {
 private stored:Saved={};
 private writes:Promise<void>=Promise.resolve();
 constructor(private filename:string,private probeImage:string,private baseline:NodeJS.ProcessEnv={...process.env}){}
 async load(){try{this.stored=diskSchema.parse(JSON.parse(await fs.readFile(this.filename,'utf8'))) as Saved;}catch(e){if((e as any).code!=='ENOENT')throw e;}}
 private effective(role:Role):ModelConfig {
  if(this.stored[role])return {...this.stored[role]};
  const prefix=role==='planner'?'MODEL_':'MIDSCENE_MODEL_';
  return {baseURL:this.baseline[prefix+'BASE_URL']||'',model:this.baseline[prefix+'NAME']||'',apiKey:this.baseline[prefix+'API_KEY']||'',family:this.baseline[prefix+'FAMILY']||'',timeoutMs:Number(this.baseline[prefix+'TIMEOUT'+(role==='planner'?'_MS':'')]||60000)};
 }
 private fingerprint(config:ModelConfig){return createHash('sha256').update(JSON.stringify(config)).digest('hex');}
 private normalizeBaseURL(value:string){
  let url:URL;try{url=new URL(value);}catch{throw Error('请填写有效的中转站 Base URL');}
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash)throw Error('中转站地址必须是 HTTP/HTTPS 地址，密钥请填在 API Key 中');
  const normalized=value.replace(/\/+$/,'').replace(/\/(?:chat\/completions|models)$/,'');
  if(normalized.endsWith('/responses'))throw Error('当前请使用支持 Chat Completions 的中转站 Base URL');
  return normalized;
 }
 private merge(input:unknown){
  const parsed=inputSchema.parse(input);const next={} as Record<Role,ModelConfig>;
  for(const role of ['planner','vision'] as const){
   const v=parsed[role];const old=this.effective(role);let baseURL=v.baseURL;
   if(baseURL)baseURL=this.normalizeBaseURL(baseURL);
   if(Boolean(baseURL)!==Boolean(v.model))throw Error('请同时填写中转站地址和模型名；全部留空可停用该模型');
   if(role==='vision'&&baseURL&&!v.family)throw Error('视觉模型需要填写模型类型 Family');
   next[role]={baseURL,model:v.model,apiKey:v.clearApiKey?'':v.apiKey?.trim()||old.apiKey,family:v.family,timeoutMs:v.timeoutMs};
  }
  return next;
 }
 private async write(update:(current:Saved)=>Saved){
  this.writes=this.writes.catch(()=>{}).then(async()=>{const next=update(this.stored);await fs.mkdir(path.dirname(this.filename),{recursive:true});
   const temporary=this.filename+'.tmp';await fs.writeFile(temporary,JSON.stringify(next,null,2),{mode:0o600});await fs.chmod(temporary,0o600);await fs.rename(temporary,this.filename);this.stored=next;});
  await this.writes;
 }
 async save(input:unknown){const configs=this.merge(input);await this.write(current=>({...current,...configs}));return this.public();}
 async list(role:Role,input:unknown){
  // Model discovery only needs this role's URL/key; model name and visual family can still be empty.
  const v=roleSchema.parse(input);const baseURL=this.normalizeBaseURL(v.baseURL);const key=v.clearApiKey?'':v.apiKey?.trim()||this.effective(role).apiKey;
  let response:Response;
  try{response=await fetch(baseURL+'/models',{headers:key?{Authorization:'Bearer '+key}:{},signal:AbortSignal.timeout(v.timeoutMs)});}
  catch(e){if((e as Error).name==='TimeoutError')throw Error('获取模型超时，请检查网络或增加请求超时');throw Error('无法连接中转站，请检查地址、网络或证书');}
  if(!response.ok){if([401,403].includes(response.status))throw Error('获取模型失败：HTTP '+response.status+'，请检查 API Key 和模型列表访问权限');if([404,405].includes(response.status))throw Error('中转站未提供 /models 接口，请手动填写模型名称');throw Error('获取模型失败：中转站返回 HTTP '+response.status);}
  let raw:any;try{raw=await response.json();}catch{throw Error('中转站返回的模型列表不是有效 JSON，请手动填写模型名称');}
  const rows=Array.isArray(raw)?raw:Array.isArray(raw?.data)?raw.data:raw?.models;
  if(!Array.isArray(rows))throw Error('无法识别中转站的模型列表格式，请手动填写模型名称');
  const models=[...new Set<string>(rows.map((item:any)=>typeof item==='string'?item:item?.id||item?.name).filter((id:unknown):id is string=>typeof id==='string'&&id.trim().length>0&&id.length<=200&&id!==key))].sort((a,b)=>a.localeCompare(b));
  return {models,fetchedAt:new Date().toISOString()};
 }
 public(){
  const result={} as Record<Role,unknown>;
  for(const role of ['planner','vision'] as const){const c=this.effective(role);const test=this.stored.tests?.[role];result[role]={baseURL:c.baseURL,model:c.model,family:c.family,timeoutMs:c.timeoutMs,hasApiKey:!!c.apiKey,configured:!!(c.baseURL&&c.model&&(role==='planner'||c.family)),test:test?.fingerprint===this.fingerprint(c)?{ok:test.ok,message:test.message,checkedAt:test.checkedAt}:undefined};}
  return result;
 }
 environment(){
  const env:NodeJS.ProcessEnv={};for(const role of ['planner','vision'] as const){const c=this.effective(role);const prefix=role==='planner'?'MODEL_':'MIDSCENE_MODEL_';env[prefix+'BASE_URL']=c.baseURL;env[prefix+'NAME']=c.model;env[prefix+'API_KEY']=c.apiKey;env[prefix+(role==='planner'?'TIMEOUT_MS':'TIMEOUT')]=String(c.timeoutMs);if(role==='vision'){env[prefix+'FAMILY']=c.family;if(this.stored.vision)env[prefix+'PROTOCOL']='openai-chat';}}return env;
 }
 async test(role:Role,input:unknown){
  const config=this.merge(input)[role];if(!config.baseURL||!config.model)throw Error('请先填写要测试的模型配置');
  const env:NodeJS.ProcessEnv={MODEL_BASE_URL:config.baseURL,MODEL_NAME:config.model,MODEL_API_KEY:config.apiKey,MODEL_TIMEOUT_MS:String(config.timeoutMs)};
  let ok=false;let message='';
  try{
   if(role==='planner'){const raw:any=await askJSON('Compute 7+5. Return JSON {"result":number} only.',[],env);if(raw?.result!==12)throw Error('连接成功，但模型没有返回要求的 JSON 结果');message='文本与 JSON 响应测试通过';}
   else {const png=await fs.readFile(this.probeImage);const raw:any=await askJSON('Describe this synthetic test image. Return JSON {"background":"color in English","shape":"shape in English","color":"foreground color in English"}.', ['data:image/png;base64,'+png.toString('base64')],env);if(String(raw?.background).toLowerCase()!=='blue'||String(raw?.shape).toLowerCase()!=='square'||String(raw?.color).toLowerCase()!=='yellow')throw Error('图片已发送，但模型未正确识别测试图，请检查图片输入和模型能力');message='图片理解测试通过；Midscene 页面定位仍需实际用例验证';}
   ok=true;
  }catch(e){message=String(e).replace(/^Error: /,'');if(config.apiKey)message=message.split(config.apiKey).join('[REDACTED]');if(message.includes('fetch failed'))message='无法连接中转站，请检查地址、网络或证书';}
  const probe:Probe={ok,message,checkedAt:new Date().toISOString(),fingerprint:this.fingerprint(config)};
  // Draft tests never save submitted credentials. Only the current saved settings and probe metadata are written.
  await this.write(current=>({...current,tests:{...current.tests,[role]:probe}}));
  return {ok,message,checkedAt:probe.checkedAt};
 }
}
