import { z } from 'zod';
import {loginConfigSchema} from './login-settings.js';
// ref: an element ref from the page snapshot, valid only while that page is shown. locator: a durable Playwright selector derived from a ref; code is its readable form.
const target=z.object({by:z.enum(['ref','label','role','text','testId','css','locator']),value:z.string().min(1),name:z.string().optional(),code:z.string().optional()});
export const dataItemSchema=z.object({name:z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/),kind:z.enum(['text','file']),prompt:z.string().min(1).max(12000),format:z.enum(['txt','csv','json','xlsx','docx','pdf','png','jpeg']).optional(),filename:z.string().min(1).max(160).optional()}).strict();
export const stepSchema=z.object({id:z.string().min(1),description:z.string().min(1),action:z.enum(['goto','click','fill','select','press','assertText','assertVisible','assertValue','assertURL','captcha','upload','aiAct','aiAssert']),target:target.optional(),value:z.string().optional(),prompt:z.string().optional(),expectationId:z.string().optional(),timeoutMs:z.number().int().min(100).max(60000).optional()}).strict();
export const caseSchema=z.object({id:z.string().min(1),module:z.string().min(1),title:z.string().min(1),preconditions:z.string().default(''),instructions:z.string().min(1),expectations:z.array(z.object({id:z.string().min(1),text:z.string().min(1)})).min(1),origin:z.string(),provenance:z.string().optional()}).strict();
export const planSchema=z.object({caseId:z.string(),steps:z.array(stepSchema).min(1),data:z.array(dataItemSchema).max(30).optional(),blockedReason:z.string().optional(),blockedScope:z.enum(['case','batch']).optional(),metadata:z.object({prerequisites:z.union([z.string(),z.array(z.string())]).optional(),notes:z.union([z.string(),z.array(z.string())]).optional()}).strict().optional()}).strict();
export const configSchema=z.object({login:loginConfigSchema.optional(),baseURL:z.url(),casesFile:z.string(),headless:z.boolean().default(true),extensionPath:z.string().optional(),sourceDir:z.string().optional(),outputDir:z.string().default('runs'),modules:z.array(z.string()).optional(),stepTimeoutMs:z.number().int().min(500).max(60000).default(10000),caseTimeoutMs:z.number().int().min(1000).max(600000).default(300000),maxRepairs:z.number().int().min(0).max(2).default(0),explore:z.boolean().default(false),maxExploratory:z.number().int().min(1).max(20).default(5),cron:z.string().optional(),timezone:z.string().default('Asia/Shanghai'),demoPlansFile:z.string().optional(),
 // Script workbench: run only these cases, re-plan these, replay these scripts, add these (adopted exploration) cases.
 caseIds:z.array(z.string()).optional(),forcePlan:z.array(z.string()).optional(),scripts:z.record(z.string(),z.object({plan:z.unknown(),source:z.enum(['version','workspace'])})).optional(),extraCases:z.array(z.unknown()).optional(),
 // AI autonomous exploration: no cases. Limits keep cost bounded; memory is the map and scenarios kept from earlier runs.
 autoExplore:z.object({maxPages:z.number().int().min(1).max(200).default(30),maxScenariosPerPage:z.number().int().min(0).max(30).default(10),parallel:z.number().int().min(1).max(5).default(3),mapOnly:z.boolean().optional(),maxMinutes:z.number().int().min(0).max(240).default(15),maxSteps:z.number().int().min(2).max(15).default(8),tokenBudget:z.number().int().min(10000).max(20000000).default(3000000),writes:z.boolean().default(true),cleanup:z.boolean().default(true),understand:z.boolean().default(true),review:z.boolean().default(true),aiQuota:z.number().int().min(0).max(50).default(10),scope:z.array(z.string()).optional(),scopeURLs:z.array(z.string()).max(20).optional(),covered:z.array(z.string()).max(300).optional(),memory:z.object({pages:z.array(z.unknown()).default([]),scenarios:z.array(z.unknown()).default([])}).default({pages:[],scenarios:[]})}).optional()}).strict();
export type Case=z.infer<typeof caseSchema>; export type Plan=z.infer<typeof planSchema>; export type Step=z.infer<typeof stepSchema>; export type Config=z.infer<typeof configSchema>;
const assertions=new Set(['assertText','assertVisible','assertValue','assertURL','aiAssert']);
// The planner states how far a blocker reaches: case skips only this case, batch stops the run.
export class PlanBlockedError extends Error{scope:'case'|'batch';constructor(reason:string,scope:'case'|'batch'){super('BLOCKED: '+reason);this.scope=scope;}}
export function validatePlan(test:Case, raw:unknown):Plan {
 const p=planSchema.parse(raw); if(p.caseId!==test.id)throw Error('Plan caseId mismatch');
 if(p.blockedReason){if(!p.blockedScope)throw Error('blockedReason requires blockedScope: case or batch');throw new PlanBlockedError(p.blockedReason,p.blockedScope);}
 if(p.blockedScope)throw Error('blockedScope requires blockedReason');
 if(new Set((p.data||[]).map(d=>d.name)).size!==(p.data||[]).length)throw Error('Duplicate test data names');
 for(const d of p.data||[])if(d.kind==='file'&&!d.format)throw Error('Generated file requires format');
 if(new Set(p.steps.map(s=>s.id)).size!==p.steps.length)throw Error('Duplicate step IDs');
 if(new Set(test.expectations.map(e=>e.id)).size!==test.expectations.length)throw Error('Duplicate expectation IDs');
 const ids=new Set(test.expectations.map(e=>e.id));
 for(const s of p.steps){
  if(s.expectationId&&(!assertions.has(s.action)||!ids.has(s.expectationId)))throw Error('Invalid expectation mapping');
  if(['click','fill','select','press','assertText','assertVisible','assertValue','upload'].includes(s.action)&&!s.target)throw Error('Target missing: '+s.id);
  if(['goto','fill','select','press','assertText','assertValue','assertURL','upload'].includes(s.action)&&s.value===undefined)throw Error('Value missing: '+s.id);
  if(s.action.startsWith('ai')&&!s.prompt)throw Error('AI prompt missing');
  if(s.action==='captcha'&&(!s.target||!s.value))throw Error('CAPTCHA needs image target and input CSS in value');
 }
 for(const e of test.expectations)if(!p.steps.some(s=>assertions.has(s.action)&&s.expectationId===e.id))throw Error('Unverified expectation: '+e.id);
 return p;
}
export function validateRepair(old:Plan,next:Plan){
 if(JSON.stringify(old.data)!==JSON.stringify(next.data))throw Error('Repair cannot alter generated test data');
 const a=old.steps.filter(s=>assertions.has(s.action));const b=next.steps.filter(s=>assertions.has(s.action));
 if(JSON.stringify(a)!==JSON.stringify(b))throw Error('Repair cannot alter assertions; requires business review');
 const strip=(p:Plan)=>p.steps.map(({target,timeoutMs,...rest})=>rest);
 if(JSON.stringify(strip(old))!==JSON.stringify(strip(next)))throw Error('Repair may only change action targets/timeouts');
}
