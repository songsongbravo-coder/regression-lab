import fs from 'node:fs/promises';
import path from 'node:path';
import {importCases} from './excel.js';
import {validatePlan,type Case} from './schema.js';
import type {CaseAssets} from './case-assets.js';
import type {ScriptLibrary} from './script-library.js';

export const DEMO_SEED_NAME='演示系统';

/** Fills a seeded project: sample workbook cases, their sample plans as confirmed scripts, and two AI cases (one pending, one from exploration). */
export async function seedDemo(root:string,data:string,projectId:string,caseAssets:CaseAssets,scripts:ScriptLibrary){
 const casesFile=path.join(data,'uploads','demo-seed-'+projectId+'.xlsx');await fs.mkdir(path.dirname(casesFile),{recursive:true});
 await fs.copyFile(path.join(root,'examples/cases.xlsx'),casesFile);const cases:Case[]=await importCases(casesFile);
 const plans=JSON.parse(await fs.readFile(path.join(root,'examples/demo-plans.json'),'utf8')) as Record<string,any>;
 const confirmed:string[]=[];
 for(const c of cases){const raw=plans[c.id];if(!raw)continue;
  for(const s of raw.steps||[])if(s.action==='goto'&&s.value==='/')s.value='/demo-target';
  try{await scripts.adopt(projectId,c,validatePlan(c,raw),true);confirmed.push(c.id);}catch{/* a plan that no longer fits its case is skipped */}}
 const item=(i:number,content:Parameters<CaseAssets['saveAI']>[3][number]['content'],origin?:'explore')=>({content,sessionId:'demo-seed',candidateIndex:i,verified:false,evidence:'演示系统示例用例',relatesTo:[],...(origin?{origin}:{})});
 await caseAssets.saveAI(projectId,'demo-seed-'+projectId,false,[
  item(0,{module:'任务',title:'连续添加两个任务',preconditions:'',instructions:'打开首页；在任务名称中填写“任务甲”并点击添加；再填写“任务乙”并点击添加',
   expectations:[{id:'E1',text:'任务列表依次显示任务甲、任务乙'},{id:'E2',text:'状态栏显示添加成功，输入框已清空'}]}),
  item(1,{module:'校验',title:'只输入空格不允许提交',preconditions:'',instructions:'打开首页；在任务名称中只输入几个空格；点击添加',
   expectations:[{id:'E1',text:'页面显示请输入任务名称'},{id:'E2',text:'任务列表没有新增条目'}]},'explore')]);
 return {casesFile,cases,confirmed};
}
