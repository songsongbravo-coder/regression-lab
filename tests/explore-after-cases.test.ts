import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {shouldExploreAfter} from '../src/platform.js';
import {CaseAssets,exploreCandidates} from '../src/case-assets.js';

const on={id:'p1',exploreAfterCases:true};
const run=(status='passed')=>({projectId:'p1',kind:'run',status});

test('finished case run triggers explore only when the project opts in', () => {
 assert.equal(shouldExploreAfter(run('passed'),on,[]),true);
 assert.equal(shouldExploreAfter(run('failed'),on,[]),true);
 assert.equal(shouldExploreAfter(run(),{id:'p1',exploreAfterCases:false},[]),false);
 assert.equal(shouldExploreAfter(run(),{id:'p1'},[]),false);
});

test('a task can independently request or skip follow-up exploration', () => {
 assert.equal(shouldExploreAfter({...run(),exploreAfterCases:true},{id:'p1'},[]),true);
 assert.equal(shouldExploreAfter({...run(),exploreAfterCases:false},on,[]),false);
 assert.equal(shouldExploreAfter({...run('stopped'),exploreAfterCases:true},on,[]),false);
});

test('demo project never triggers explore', () => {
 assert.equal(shouldExploreAfter(run(),{...on,demo:true},[]),false);
});

test('pending explore in the same project blocks a second one', () => {
 for(const status of ['queued','running','stopping'])
  assert.equal(shouldExploreAfter(run(),on,[{projectId:'p1',kind:'explore',status}]),false);
 assert.equal(shouldExploreAfter(run(),on,[{projectId:'p1',kind:'explore',status:'passed'}]),true);
 assert.equal(shouldExploreAfter(run(),on,[{projectId:'p2',kind:'explore',status:'running'}]),true);
});

test('explore jobs and unfinished or stopped runs do not trigger', () => {
 assert.equal(shouldExploreAfter({projectId:'p1',kind:'explore',status:'passed'},on,[]),false);
 for(const status of ['queued','running','stopped','interrupted'])
  assert.equal(shouldExploreAfter(run(status),on,[]),false);
});

const scenario=(title:string,checks:string[]=[])=>({id:'AS-'+title,pageKey:'k',pageTitle:'任务',title,kind:'read' as const,steps:[{id:'s1',description:'打开任务列表',action:'goto' as const},{id:'s2',description:'点击「新增」',action:'click' as const}],checks,createdAt:''});

test('explore candidates drop known and repeated titles, and default the expectation', () => {
 const items=exploreCandidates({scenarios:[scenario('新增任务',['列表出现新任务']),scenario('已有用例'),scenario('新增任务'),scenario('切换标签')]},['已有用例']);
 assert.deepEqual(items.map(x=>x.title),['新增任务','切换标签']);
 assert.equal(items[0].instructions,'1. 打开任务列表\n2. 点击「新增」');
 assert.deepEqual(items[0].expectations,[{id:'E1',text:'列表出现新任务'}]);
 assert.deepEqual(items[1].expectations,[{id:'E1',text:'页面正常显示，无报错'}]);
 assert.equal(items[1].module,'任务');assert.equal(items[1].preconditions,'');
});

test('explore cases keep origin and the same request id saves once', async () => {
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'explore-cases-'));const assets=new CaseAssets(dir);
 const items=exploreCandidates({scenarios:[scenario('新增任务')]},[]).map((content,i)=>({content,sessionId:'explore-j1',candidateIndex:i,verified:true,evidence:'探索',relatesTo:[],origin:'explore' as const}));
 const first=await assets.saveAI('p1','explore-j1',false,items);
 const again=await assets.saveAI('p1','explore-j1',false,items);
 assert.equal(first.ids.length,1);assert.equal(again.repeated,true);assert.deepEqual(again.ids,first.ids);
 const cases=await assets.merge('p1',[]);
 assert.equal(cases.length,1);assert.equal(cases[0].origin,'explore');assert.equal(cases[0].status,'pending');
 await fs.rm(dir,{recursive:true,force:true});
});
