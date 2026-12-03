import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validatePlan,validateRepair,PlanBlockedError,type Case,type Plan} from '../src/schema.js';
import {substitute} from '../src/runner.js';
const c:Case={id:'1',module:'m',title:'t',preconditions:'',instructions:'x',expectations:[{id:'E1',text:'expected'}],origin:'row:1'};
const plan:Plan={caseId:'1',steps:[{id:'1',description:'click',action:'click',target:{by:'css',value:'#a'}},{id:'2',description:'assert',action:'assertText',target:{by:'css',value:'#result'},value:'expected',expectationId:'E1'}]};
test('missing expectation cannot pass validation',()=>assert.throws(()=>validatePlan(c,{...plan,steps:plan.steps.slice(0,1)}),/Unverified/));
test('actions cannot pretend to verify expectations',()=>assert.throws(()=>validatePlan(c,{...plan,steps:[{...plan.steps[0],expectationId:'E1'}]}),/mapping/));
test('repair preserves business oracle',()=>{const repaired=structuredClone(plan);repaired.steps[1].value='wrong';assert.throws(()=>validateRepair(plan,repaired),/assertions/);});
test('repair permits action locator only',()=>{const repaired=structuredClone(plan);repaired.steps[0].target!.value='#new';validateRepair(plan,repaired);repaired.steps[0].action='fill';assert.throws(()=>validateRepair(plan,repaired),/only/);});
test('missing secret reference fails explicitly',()=>assert.throws(()=>substitute(String.fromCharCode(36)+'{REGRESSION_UNSET_SECRET}'),/Missing/));
test('planner blocks carry an explicit scope',()=>{
 for(const scope of ['case','batch'] as const)assert.throws(()=>validatePlan(c,{...plan,blockedReason:'需要无权限账号',blockedScope:scope}),(e:unknown)=>e instanceof PlanBlockedError&&e.scope===scope&&e.message==='BLOCKED: 需要无权限账号');
 assert.throws(()=>validatePlan(c,{...plan,blockedReason:'需要无权限账号'}),(e:unknown)=>!(e instanceof PlanBlockedError)&&/requires blockedScope/.test(String(e)));
 assert.throws(()=>validatePlan(c,{...plan,blockedScope:'case'}),/requires blockedReason/);
 assert.throws(()=>validatePlan(c,{...plan,blockedReason:'x',blockedScope:'module'}));
});
