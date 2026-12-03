// One case library per project (docs/case-asset-contract.md): imported cases (from the uploaded workbook, with any edits
// made in the platform) and cases saved from the AI assistant, under stable ids, plus suites. Scripts and review
// status stay in the script library; this file only holds what a case says, where it came from and what it relates to.
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {caseSchema,type Case} from './schema.js';
import type {ExploreResult} from './explore.js';

const relationSchema=z.object({caseId:z.string().min(1),type:z.enum(['automates','derived-from'])});
const provenanceSchema=z.union([
 z.object({kind:z.literal('import'),origin:z.string()}),
 z.object({kind:z.literal('ai'),sessionId:z.string(),candidateIndex:z.number().int().min(0),verified:z.boolean(),evidence:z.string(),savedAt:z.string()}),
]);
const contentSchema=z.object({module:z.string().min(1).max(100),title:z.string().min(1).max(200),preconditions:z.string().max(2000),instructions:z.string().min(1).max(8000),expectations:z.array(z.object({id:z.string().min(1),text:z.string().min(1).max(1000)})).min(1).max(30)});
// An AI case is reviewed on its own (R3): only confirmed ones join a default regression; its script is reviewed in the script library once planned.
const aiCaseSchema=contentSchema.extend({id:z.string().regex(/^ai-[\w-]{4,40}$/),status:z.enum(['pending','confirmed','excluded']).default('pending'),provenance:provenanceSchema,origin:z.literal('explore').optional(),relations:z.array(relationSchema).default([]),createdAt:z.string(),updatedAt:z.string()});
const editSchema=contentSchema.partial().extend({updatedAt:z.string()});
const suiteSchema=z.object({id:z.string(),name:z.string().min(1).max(60),caseIds:z.array(z.string()).max(500),createdAt:z.string(),updatedAt:z.string()});
const specSchema=z.object({file:z.string(),digest:z.string(),status:z.enum(['pending','confirmed','excluded']),generatedAt:z.string(),sessionId:z.string().optional(),
 last:z.object({status:z.string(),at:z.string(),jobId:z.string().optional(),error:z.string().optional()}).optional()});
export type CaseSpec=z.infer<typeof specSchema>;
const storeSchema=z.object({
 ai:z.array(aiCaseSchema).default([]),
 // Imported cases edited in the platform: the edit wins over the workbook until the user resets it.
 edits:z.record(z.string(),editSchema).default({}),
 relations:z.record(z.string(),z.array(relationSchema)).default({}),
 suites:z.array(suiteSchema).default([]),
 // Idempotent saves: request id -> case ids it created.
 requests:z.record(z.string(),z.array(z.string())).default({}),
 // A case's Playwright script (tests/generated/case-<id>.spec.ts): written for the content with this digest,
 // reviewed on its own, with the latest run. Content edits after generation make it stale (not runnable).
 specs:z.record(z.string(),specSchema).default({}),
});
type Store=z.infer<typeof storeSchema>;
export type AICase=z.infer<typeof aiCaseSchema>;
export type Suite=z.infer<typeof suiteSchema>;
export type Relation=z.infer<typeof relationSchema>;
export type CaseContent=z.infer<typeof contentSchema>;
/** A case as the platform runs and lists it, with where it came from. */
export type AssetCase=Case&{source:'import'|'ai';status?:'pending'|'confirmed'|'excluded';edited?:boolean;relations:Relation[];from?:AICase['provenance'];createdAt?:string;updatedAt?:string};

/** "1. 打开\n2. 点击" from a list of steps. */
export const numbered=(steps:string[])=>steps.map((x,i)=>(i+1)+'. '+x.replace(/^\s*\d+[.、)]\s*/,'')).join('\n');
/** New exploration scenarios as case content: steps become numbered instructions, checks become expectations; titles already in the library or repeated are dropped. */
export function exploreCandidates(result:Pick<ExploreResult,'scenarios'>,existingTitles:string[]):CaseContent[]{
 const seen=new Set(existingTitles.map(t=>t.trim()));const out:CaseContent[]=[];
 for(const sc of result.scenarios){const title=sc.title.trim().slice(0,200);if(!title||seen.has(title))continue;seen.add(title);
  const checks=sc.checks.map(x=>x.trim()).filter(Boolean).slice(0,30);
  out.push({module:(sc.pageTitle||'探索').slice(0,100),title,preconditions:'',instructions:numbered(sc.steps.map(s=>s.description)).slice(0,8000),
   expectations:(checks.length?checks:['页面正常显示，无报错']).map((text,i)=>({id:'E'+(i+1),text:text.slice(0,1000)}))});}
 return out;
}

export class CaseAssets{
 private cache=new Map<string,Store>();private writes=new Map<string,Promise<unknown>>();
 constructor(private directory:string){}
 private file(projectId:string){if(!/^[\w-]{1,80}$/.test(projectId))throw Error('项目标识无效');return path.join(this.directory,projectId+'.json');}
 async load(projectId:string):Promise<Store>{
  const hit=this.cache.get(projectId);if(hit)return hit;
  let s:Store;try{s=storeSchema.parse(JSON.parse(await fs.readFile(this.file(projectId),'utf8')));}catch(e){if((e as any).code!=='ENOENT')throw e;s=storeSchema.parse({});}
  this.cache.set(projectId,s);return s;
 }
 /** Deletes the project's cases and suites (the project is being deleted). */
 async removeProject(projectId:string){const f=this.file(projectId);await this.writes.get(projectId)?.catch(()=>{});this.writes.delete(projectId);this.cache.delete(projectId);await fs.rm(f,{force:true});await fs.rm(f+'.tmp',{force:true});}
 private update<T>(projectId:string,change:(s:Store)=>T):Promise<T>{
  const run=(this.writes.get(projectId)||Promise.resolve()).catch(()=>{}).then(async()=>{
   const s=structuredClone(await this.load(projectId));const result=change(s);const checked=storeSchema.parse(s);
   await fs.mkdir(this.directory,{recursive:true});const f=this.file(projectId);await fs.writeFile(f+'.tmp',JSON.stringify(checked,null,1));await fs.rename(f+'.tmp',f);
   this.cache.set(projectId,checked);return result;});
  this.writes.set(projectId,run);return run;
 }
 /** Imported cases with platform edits applied, then AI cases. Ids never collide: AI ids start with "ai-". */
 async merge(projectId:string,imported:Case[]):Promise<AssetCase[]>{
  const s=await this.load(projectId);
  const fromFile=imported.map(c=>{const e=s.edits[c.id];const {updatedAt:_u,...edit}=e||{} as any;
   return {...c,...edit,source:'import' as const,edited:!!e,relations:s.relations[c.id]||[]};});
  const ai:AssetCase[]=s.ai.map(a=>({id:a.id,module:a.module,title:a.title,preconditions:a.preconditions,instructions:a.instructions,expectations:a.expectations,
   origin:a.origin==='explore'?'explore':'AI 助手保存'+(a.provenance.kind==='ai'?'（'+(a.provenance.verified?'已验证':'未验证')+'）':''),from:a.provenance,source:'ai',status:a.status,relations:a.relations,createdAt:a.createdAt,updatedAt:a.updatedAt}));
  return [...fromFile,...ai];
 }
 /** Saves candidates as AI cases. The same request id returns what it created the first time. */
 async saveAI(projectId:string,requestId:string,confirm:boolean,items:{content:CaseContent;sessionId:string;candidateIndex:number;verified:boolean;evidence:string;relatesTo:string[];origin?:'explore'}[]){
  return this.update(projectId,s=>{
   const done=s.requests[requestId];if(done)return {ids:done,repeated:true,skipped:[] as {candidateIndex:number;reason:string}[]};
   const ids:string[]=[];const skipped:{candidateIndex:number;reason:string}[]=[];const now=new Date().toISOString();
   for(const it of items){
    const dup=s.ai.find(a=>a.provenance.kind==='ai'&&a.provenance.sessionId===it.sessionId&&a.provenance.candidateIndex===it.candidateIndex);
    if(dup){skipped.push({candidateIndex:it.candidateIndex,reason:'已保存为 '+dup.id});continue;}
    const id='ai-'+randomUUID().slice(0,12);
    s.ai.push({id,...it.content,status:confirm?'confirmed':'pending',provenance:{kind:'ai',sessionId:it.sessionId,candidateIndex:it.candidateIndex,verified:it.verified,evidence:it.evidence.slice(0,600),savedAt:now},
     relations:[...new Set(it.relatesTo)].map(caseId=>({caseId,type:'automates' as const})),...(it.origin?{origin:it.origin}:{}),createdAt:now,updatedAt:now});ids.push(id);
   }
   s.requests[requestId]=ids;const keys=Object.keys(s.requests);for(const k of keys.slice(0,Math.max(0,keys.length-500)))delete s.requests[k];
   return {ids,repeated:false,skipped};
  });
 }
 /** Content and relation edits; imported cases keep the edit apart from the workbook. */
 async edit(projectId:string,c:AssetCase,patch:Partial<CaseContent>&{relations?:string[]}){
  const content=contentSchema.partial().parse(Object.fromEntries(Object.entries(patch).filter(([k])=>k!=='relations')));
  const relations=patch.relations?[...new Set(patch.relations)].filter(id=>id!==c.id).map(caseId=>({caseId,type:'automates' as const})):undefined;
  return this.update(projectId,s=>{const now=new Date().toISOString();
   if(c.source==='ai'){const a=s.ai.find(x=>x.id===c.id);if(!a)throw Object.assign(Error('用例不存在'),{status:404});Object.assign(a,content,{updatedAt:now});if(relations)a.relations=relations;}
   else{if(Object.keys(content).length)s.edits[c.id]={...(s.edits[c.id]||{}),...content,updatedAt:now};if(relations)s.relations[c.id]=relations;}
  });
 }
 /** Drops platform edits of an imported case: the workbook content applies again. */
 /** Review of AI cases (their own status); imported cases are reviewed in the script library. */
 async reviewAI(projectId:string,caseIds:string[],action:'confirm'|'exclude'|'include'|'reset'){
  return this.update(projectId,s=>{const changed:string[]=[];const now=new Date().toISOString();
   for(const a of s.ai){if(!caseIds.includes(a.id))continue;const next=action==='confirm'?'confirmed':action==='exclude'?'excluded':'pending';
    if(action==='include'&&a.status!=='excluded')continue;if(a.status!==next){a.status=next;a.updatedAt=now;changed.push(a.id);}}
   return changed;});
 }
 async specs(projectId:string){return (await this.load(projectId)).specs;}
 /** A newly written script replaces the old one and needs review again (an exclusion stays the user's call). */
 async setSpec(projectId:string,caseId:string,v:{file:string;digest:string;sessionId?:string;last?:CaseSpec['last']}){
  return this.update(projectId,s=>{const old=s.specs[caseId];s.specs[caseId]={file:v.file,digest:v.digest,status:old?.status==='excluded'?'excluded':'pending',generatedAt:new Date().toISOString(),sessionId:v.sessionId,last:v.last};});
 }
 async specResult(projectId:string,caseId:string,last:NonNullable<CaseSpec['last']>){return this.update(projectId,s=>{if(s.specs[caseId])s.specs[caseId].last=last;});}
 async reviewSpecs(projectId:string,caseIds:string[],action:'confirm'|'exclude'|'include'|'reset'){
  return this.update(projectId,s=>{for(const id of caseIds){const x=s.specs[id];if(!x)continue;
   if(action==='reset')delete s.specs[id];else if(action==='confirm')x.status='confirmed';else if(action==='exclude')x.status='excluded';else if(action==='include'&&x.status==='excluded')x.status='pending';}});
 }
 async resetEdit(projectId:string,caseId:string){return this.update(projectId,s=>{delete s.edits[caseId];});}
 async removeAI(projectId:string,caseId:string){return this.update(projectId,s=>{const n=s.ai.length;s.ai=s.ai.filter(a=>a.id!==caseId);for(const a of s.ai)a.relations=a.relations.filter(r=>r.caseId!==caseId);for(const k of Object.keys(s.relations))s.relations[k]=s.relations[k].filter(r=>r.caseId!==caseId);s.suites.forEach(x=>x.caseIds=x.caseIds.filter(id=>id!==caseId));return n!==s.ai.length;});}
 async suites(projectId:string){return (await this.load(projectId)).suites;}
 async saveSuite(projectId:string,input:{id?:string;name:string;caseIds:string[]}){
  return this.update(projectId,s=>{const now=new Date().toISOString();const ids=[...new Set(input.caseIds)];
   if(input.id){const x=s.suites.find(y=>y.id===input.id);if(!x)throw Object.assign(Error('用例集不存在'),{status:404});x.name=input.name;x.caseIds=ids;x.updatedAt=now;return x;}
   if(s.suites.some(y=>y.name===input.name))throw Object.assign(Error('已有同名用例集'),{status:409});
   const x={id:randomUUID(),name:input.name,caseIds:ids,createdAt:now,updatedAt:now};s.suites.push(x);return x;});
 }
 async removeSuite(projectId:string,id:string){return this.update(projectId,s=>{const n=s.suites.length;s.suites=s.suites.filter(x=>x.id!==id);return n!==s.suites.length;});}
}

/** What the runner reads: plain cases without platform-only fields. */
export const runnable=(c:AssetCase):Case=>caseSchema.parse({id:c.id,module:c.module,title:c.title,preconditions:c.preconditions,instructions:c.instructions,expectations:c.expectations,origin:c.origin,provenance:c.provenance});

export type CaseStep={id:string;kind:'operation'|'assertion';text:string};
const assertActions=new Set(['assertText','assertVisible','assertValue','assertURL','aiAssert']);
const stepNumber=/^\s*(?:步骤\s*\d+\s*[:：.、]?|[(（]\s*\d+\s*[)）]|[①-⑳]|\d+\s*(?:\.(?!\d)|[、)）]))\s*/;
const clean=(lines:string[])=>lines.map(x=>x.replace(stepNumber,'').trim()).filter(Boolean);
/** One list of operation and assertion steps for a case: from its script plan when there is one, otherwise from its text. */
export function caseSteps(c:{instructions:string;expectations:{id:string;text:string}[]},plan?:{steps:{id:string;description:string;action:string}[]}|null):{steps:CaseStep[];stepsSource:'script'|'case'}{
 if(plan)return {steps:plan.steps.map(s=>({id:s.id,kind:assertActions.has(s.action)?'assertion':'operation',text:s.description})),stepsSource:'script'};
 let ops=clean(c.instructions.split(/\r?\n/));
 if(ops.length===1&&/[；;]/.test(ops[0]))ops=clean(ops[0].split(/[；;]/));
 return {steps:[...ops.map((text,i):CaseStep=>({id:'op-'+(i+1),kind:'operation',text})),...c.expectations.map((e):CaseStep=>({id:e.id,kind:'assertion',text:e.text}))],stepsSource:'case'};
}
/** Inverse of caseSteps for case-sourced steps: numbered instructions plus expectations. */
export function stepsToCase(steps:CaseStep[]):{instructions:string;expectations:{id:string;text:string}[]}{
 return {instructions:steps.filter(s=>s.kind==='operation').map((s,i)=>(i+1)+'. '+s.text).join('\n'),expectations:steps.filter(s=>s.kind==='assertion').map(s=>({id:s.id,text:s.text}))};
}
