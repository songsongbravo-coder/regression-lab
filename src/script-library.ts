// Per-project script library: the working script of every case, its review status, frozen versions per module,
// and exploration candidates kept apart from imported cases. One JSON file per project, written atomically.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {planSchema,type Plan,type Case} from './schema.js';
import {scenarioSchema,mapPageSchema,type ExploreResult,type MapPage,type Scenario} from './explore.js';

export const scriptStatuses=['pending','confirmed','excluded','grounding'] as const;
export type ScriptStatus=typeof scriptStatuses[number];
export type ScriptSource='version'|'workspace'|'planned'|'fixture'|'ai';
const resultSchema=z.object({status:z.string(),outcome:z.string().optional(),error:z.string().optional(),jobId:z.string().optional(),at:z.string(),source:z.enum(['version','workspace','planned','fixture','ai','replayed','replanned']).optional(),report:z.string().optional()});
const groundedSchema=z.array(z.object({index:z.number().int().min(0),target:planSchema.shape.steps.element.shape.target.unwrap(),planned:z.string(),chosen:z.string(),problem:z.string()}));
const entrySchema=z.object({plan:planSchema.optional(),status:z.enum(scriptStatuses),caseDigest:z.string(),updatedAt:z.string(),lastResult:resultSchema.optional(),grounded:groundedSchema.optional(),stale:z.boolean().optional()});
const versionSchema=z.object({id:z.string(),number:z.number().int().min(1),note:z.string().max(200),createdAt:z.string(),plans:z.record(z.string(),planSchema)});
const librarySchema=z.object({
 workspace:z.record(z.string(),entrySchema).default({}),
 versions:z.record(z.string(),z.array(versionSchema)).default({}),
 selected:z.record(z.string(),z.string().nullable()).default({}),
 // AI autonomous exploration: the functional map, the scenarios kept as replayable baselines, the latest run summary.
 auto:z.object({
  pages:z.array(mapPageSchema).default([]),
  scenarios:z.array(scenarioSchema.extend({status:z.enum(['active','excluded']),lastStatus:z.string().optional(),lastAt:z.string().optional(),lastError:z.string().optional()})).default([]),
  lastRun:z.object({jobId:z.string().optional(),at:z.string(),pages:z.number(),problems:z.number(),scenarios:z.number(),tokens:z.number(),durationMs:z.number()}).optional(),
 }).default({pages:[],scenarios:[]}),
 migrated:z.boolean().default(false),
 // Per-step screenshots, keyed by case then step id; stepDigest pins each image to the step content it was taken for.
 shots:z.record(z.string(),z.record(z.string(),z.object({file:z.string(),stepDigest:z.string(),source:z.enum(['chat','run']),at:z.string()}))).default({}),
});
export type Library=z.infer<typeof librarySchema>;
export type Entry=z.infer<typeof entrySchema>;
export type Grounded=z.infer<typeof groundedSchema>;

/** Identity of a case's content; a script is only replayed for the exact case it was written for. */
export const caseDigest=(c:Case)=>createHash('sha256').update(JSON.stringify({module:c.module,title:c.title,preconditions:c.preconditions,instructions:c.instructions,expectations:c.expectations})).digest('hex').slice(0,16);

type Step=Plan['steps'][number];
export const stepDigest=(s:Step)=>createHash('sha256').update(JSON.stringify({action:s.action,target:s.target,value:s.value,description:s.description})).digest('hex').slice(0,16);
const safeId=(id:string)=>{if(!/^[\w-]{1,80}$/.test(id))throw Error('标识无效');return id;};
/** Folder for a case's shots; ids with other characters map to a stable hash so any case id stays inside the shots folder. */
export const shotFolder=(caseId:string)=>/^[\w-]{1,80}$/.test(caseId)?caseId:'c'+createHash('sha256').update(caseId).digest('hex').slice(0,16);

export class ScriptLibrary{
 private cache=new Map<string,Library>();private writes=new Map<string,Promise<unknown>>();
 constructor(private directory:string){}
 private file(projectId:string){if(!/^[\w-]{1,80}$/.test(projectId))throw Error('项目标识无效');return path.join(this.directory,projectId+'.json');}
 async load(projectId:string):Promise<Library>{
  const hit=this.cache.get(projectId);if(hit)return hit;
  let lib:Library;try{lib=librarySchema.parse(JSON.parse(await fs.readFile(this.file(projectId),'utf8')));}catch(e){if((e as any).code!=='ENOENT')throw e;lib=librarySchema.parse({});}
  this.cache.set(projectId,lib);return lib;
 }
 /** Deletes the project's scripts, results, exploration map and step shots (the project is being deleted). */
 async removeProject(projectId:string){const f=this.file(projectId);await this.writes.get(projectId)?.catch(()=>{});this.writes.delete(projectId);this.cache.delete(projectId);await fs.rm(f,{force:true});await fs.rm(f+'.tmp',{force:true});await fs.rm(this.shotsDir(projectId),{recursive:true,force:true});}
 /** Serializes changes per project and writes the whole library atomically. */
 async update<T>(projectId:string,change:(lib:Library)=>T):Promise<T>{
  const run=(this.writes.get(projectId)||Promise.resolve()).catch(()=>{}).then(async()=>{
   const lib=structuredClone(await this.load(projectId));const result=change(lib);const checked=librarySchema.parse(lib);
   await fs.mkdir(this.directory,{recursive:true});const file=this.file(projectId);await fs.writeFile(file+'.tmp',JSON.stringify(checked,null,1));await fs.rename(file+'.tmp',file);
   this.cache.set(projectId,checked);return result;
  });
  this.writes.set(projectId,run);return run;
 }
 /** Marks scripts whose case content changed since they were written; they are re-planned instead of replayed. */
 async reconcile(projectId:string,cases:Case[]){
  const digests=new Map(cases.map(c=>[c.id,caseDigest(c)]));const lib=await this.load(projectId);
  const changed=Object.entries(lib.workspace).filter(([id,e])=>e.plan&&digests.has(id)&&e.caseDigest!==digests.get(id)&&!e.stale).map(([id])=>id);
  if(changed.length)await this.update(projectId,l=>{for(const id of changed)l.workspace[id].stale=true;});
  return changed;
 }
 /** One-time import of plans that passed under the old cache, as unreviewed working scripts. */
 async migrate(projectId:string,assetsDir:string,cases:Case[]){
  if((await this.load(projectId)).migrated)return 0;
  const byId=new Map(cases.map(c=>[c.id,c]));const found:Record<string,{plan:Plan;mtime:number}>={};
  for(const name of await fs.readdir(assetsDir).catch(()=>[] as string[])){
   if(!name.endsWith('.json'))continue;const full=path.join(assetsDir,name);
   try{const plan=planSchema.parse(JSON.parse(await fs.readFile(full,'utf8')));if(!byId.has(plan.caseId))continue;const mtime=(await fs.stat(full)).mtimeMs;if(!found[plan.caseId]||found[plan.caseId].mtime<mtime)found[plan.caseId]={plan,mtime};}catch{}
  }
  return this.update(projectId,l=>{let count=0;for(const [id,{plan,mtime}] of Object.entries(found)){if(l.workspace[id])continue;l.workspace[id]={plan,status:'pending',caseDigest:caseDigest(byId.get(id)!),updatedAt:new Date(mtime).toISOString(),lastResult:{status:'passed',at:new Date(mtime).toISOString(),source:'planned'}};count++;}l.migrated=true;return count;});
 }
 /**
  * Records the outcome of one case. A newly planned script becomes the unreviewed working script; a replayed
  * script keeps its review status. Locators re-chosen during replay become a suggestion awaiting confirmation.
  */
 async record(projectId:string,item:{test:Case;plan?:Plan;source?:ScriptSource;status:string;outcome?:string;error?:string;jobId?:string;report?:string;grounded?:Grounded}){
  return this.update(projectId,l=>{
   const now=new Date().toISOString(),old=l.workspace[item.test.id];
   const lastResult={status:item.status,outcome:item.outcome,error:item.error?.slice(0,2000),jobId:item.jobId,at:now,source:item.source,report:item.report};
   // AI-led runs leave only their latest result: they have no script, and an exclusion stays as it is.
   if(item.source==='ai'){const entry:Entry=old||{status:'pending',caseDigest:caseDigest(item.test),updatedAt:now};entry.lastResult=lastResult;l.workspace[item.test.id]=entry;return;}
   if(item.source==='fixture'){if(old)old.lastResult=lastResult;return;}
   const entry:Entry=old||{status:'pending',caseDigest:caseDigest(item.test),updatedAt:now};
   entry.lastResult=lastResult;
   // A newly planned script replaces the working script and needs review again; an exclusion stays the user's call.
   if(item.plan&&(item.source==='planned'||!entry.plan)){entry.plan=item.plan;entry.caseDigest=caseDigest(item.test);entry.updatedAt=now;delete entry.grounded;delete entry.stale;if(entry.status!=='excluded')entry.status='pending';}
   if(item.grounded?.length){entry.grounded=item.grounded;if(entry.status!=='excluded')entry.status='grounding';}
   l.workspace[item.test.id]=entry;
  });
 }
 /** Stores the plan recorded alongside an assistant-saved case; an entry that already has a plan is kept. */
 async adopt(projectId:string,test:Case,plan:Plan,confirmed:boolean){
  return this.update(projectId,l=>{if(l.workspace[test.id]?.plan)return false;
   l.workspace[test.id]={plan,status:confirmed?'confirmed':'pending',caseDigest:caseDigest(test),updatedAt:new Date().toISOString()};return true;});
 }
 /** Shot images live under <directory>/shots/<projectId>/; recorded file names are relative to that folder. */
 shotsDir(projectId:string){return path.join(this.directory,'shots',safeId(projectId));}
 /** Resolves a recorded shot name inside the project's shots folder, rejecting anything that escapes it. */
 shotPath(projectId:string,name:string){const root=this.shotsDir(projectId);const full=path.resolve(root,name);
  if(!/^[\w-]+\/[\w-]+-[0-9a-f]{16}\.png$/.test(name)||!full.startsWith(root+path.sep))throw Object.assign(Error('无效截图'),{status:403});return full;}
 async putShot(projectId:string,caseId:string,stepId:string,srcFile:string,step:Step,source:'chat'|'run'){
  const digest=stepDigest(step);const file=shotFolder(caseId)+'/'+safeId(stepId)+'-'+digest+'.png';const dest=this.shotPath(projectId,file);
  await fs.mkdir(path.dirname(dest),{recursive:true});await fs.copyFile(srcFile,dest);
  return this.update(projectId,l=>{(l.shots[caseId]??={})[stepId]={file,stepDigest:digest,source,at:new Date().toISOString()};return file;});
 }
 /** Only shots whose recorded step digest still matches the plan's current step; edited steps drop their old image. */
 async shotsFor(projectId:string,caseId:string,plan:Plan){
  const recorded=(await this.load(projectId)).shots[caseId]||{};const out:Record<string,string>={};
  for(const s of plan.steps){const r=s.id?recorded[s.id]:undefined;if(r&&r.stepDigest===stepDigest(s))out[s.id!]=r.file;}
  return out;
 }
 /** Steps still in the plan whose recorded shot was taken for different step content. */
 async staleShotsFor(projectId:string,caseId:string,plan:Plan){
  const recorded=(await this.load(projectId)).shots[caseId]||{};
  return plan.steps.flatMap(s=>{const r=s.id?recorded[s.id]:undefined;return r&&r.stepDigest!==stepDigest(s)?[s.id!]:[];});
 }
 async review(projectId:string,caseIds:string[],action:'confirm'|'exclude'|'include'|'reset'){
  return this.update(projectId,l=>{
   const changed:string[]=[];
   for(const id of caseIds){const e=l.workspace[id];
    if(action==='reset'){if(e){delete l.workspace[id];changed.push(id);}continue;}
    if(action==='exclude'){l.workspace[id]=e?{...e,status:'excluded'}:{status:'excluded',caseDigest:'',updatedAt:new Date().toISOString()};changed.push(id);continue;}
    if(!e)continue;
    if(action==='include'){if(e.status==='excluded'){if(e.plan)e.status='pending';else delete l.workspace[id];changed.push(id);}continue;}
    if(action==='confirm'){if(!e.plan||e.stale)throw Error('用例 '+id+' 没有可确认的脚本'+(e.stale?'（用例内容已变更，请重新规划）':''));e.status='confirmed';delete e.grounded;changed.push(id);}
   }
   return changed;
  });
 }
 /** Applies re-chosen locators to the working script and to the selected version of its module, then confirms. */
 async acceptGrounding(projectId:string,caseId:string,module:string){
  return this.update(projectId,l=>{
   const e=l.workspace[caseId];if(!e?.plan||!e.grounded?.length)throw Error('用例 '+caseId+' 没有待确认的定位修正');
   const apply=(plan:Plan)=>({...plan,steps:plan.steps.map((s,i)=>{const g=e.grounded!.find(x=>x.index===i);return g?{...s,target:g.target}:s;})});
   e.plan=apply(e.plan);const versionId=l.selected[module];const version=(l.versions[module]||[]).find(v=>v.id===versionId);
   if(version?.plans[caseId])version.plans[caseId]=apply(version.plans[caseId]);
   e.status='confirmed';delete e.grounded;e.updatedAt=new Date().toISOString();
   return {updatedVersion:version?.number};
  });
 }
 /** Freezes the confirmed scripts of one module into a new numbered version and selects it. */
 async createVersion(projectId:string,module:string,caseIds:string[],note:string){
  return this.update(projectId,l=>{
   const plans:Record<string,Plan>={};for(const id of caseIds){const e=l.workspace[id];if(e?.status==='confirmed'&&e.plan&&!e.stale)plans[id]=e.plan;}
   if(!Object.keys(plans).length)throw Error('模块「'+module+'」还没有已确认的脚本，请先确认后再保存版本');
   const list=l.versions[module]||(l.versions[module]=[]);const version={id:randomUUID(),number:(list.at(-1)?.number||0)+1,note:note.trim().slice(0,200),createdAt:new Date().toISOString(),plans};
   list.push(version);l.selected[module]=version.id;return version;
  });
 }
 async selectVersion(projectId:string,module:string,versionId:string|null){
  return this.update(projectId,l=>{if(versionId&&!(l.versions[module]||[]).some(v=>v.id===versionId))throw Error('版本不存在');l.selected[module]=versionId;});
 }
 async deleteVersion(projectId:string,module:string,versionId:string){
  return this.update(projectId,l=>{if(l.selected[module]===versionId)throw Error('当前选中的版本不能删除，请先选择其他版本');const list=l.versions[module]||[];const index=list.findIndex(v=>v.id===versionId);if(index<0)throw Error('版本不存在');list.splice(index,1);});
 }
 /**
  * Folds one exploration run into the project: the map (with covered test points) is replaced and new scenarios are
  * remembered, so later runs do not repeat them.
  */
 async recordExploration(projectId:string,result:ExploreResult,jobId?:string){
  return this.update(projectId,l=>{
   const at=new Date().toISOString();l.auto.pages=result.map;if(result.mapOnly)return;
   for(const page of result.pages)for(const sc of page.scenarios){const kept=l.auto.scenarios.find(x=>x.id===sc.id);if(kept&&!sc.new){kept.lastStatus=sc.status;kept.lastAt=at;kept.lastError=sc.error?.slice(0,600);}}
   for(const sc of result.scenarios)if(!l.auto.scenarios.some(x=>x.id===sc.id))l.auto.scenarios.push({...sc,status:'active',lastStatus:'passed',lastAt:at});
   l.auto.lastRun={jobId,at,pages:result.pages.length,problems:result.problems.filter(p=>p.kind!=='observation').length,scenarios:result.scenarios.length,tokens:result.tokens,durationMs:result.durationMs};
  });
 }
 /** exclude/include keep or drop a scenario from regression; rebaseline deletes it so the page is explored again. */
 async reviewScenarios(projectId:string,ids:string[],action:'exclude'|'include'|'rebaseline'){
  return this.update(projectId,l=>{
   const set=new Set(ids);
   if(action==='rebaseline'){const pages=new Set(l.auto.scenarios.filter(s=>set.has(s.id)).map(s=>s.pageKey));l.auto.scenarios=l.auto.scenarios.filter(s=>!set.has(s.id));
    // Forget the page's action list too, so its entries count as new and the page is explored again.
    for(const page of l.auto.pages)if(pages.has(page.key))page.actions=[];return;}
   for(const s of l.auto.scenarios)if(set.has(s.id))s.status=action==='exclude'?'excluded':'active';
  });
 }
 /** Forgets the whole map and every scenario: the next run explores the system from scratch. */
 async resetExploration(projectId:string){return this.update(projectId,l=>{l.auto={pages:[],scenarios:[]};});}
 memory(lib:Library):{pages:MapPage[];scenarios:(Scenario&{status:'active'|'excluded'})[]}{return {pages:lib.auto.pages,scenarios:lib.auto.scenarios.map(({lastStatus,lastAt,lastError,...s})=>s)};}
}
