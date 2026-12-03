// Evaluation of AI-led case testing across systems with known answers (eval/suite.json).
// Starts a private platform in a temporary directory (the running platform and its data are not touched), copies the
// model settings, imports each system's cases, runs them and scores every expectation against its known answer:
//   correct       the verdict matches the known answer
//   false pass    the system has the defect, the verdict says passed (the costly mistake)
//   false fail    the system works, the verdict says failed
//   undecided     unverifiable / to review / case outdated
// --repeat N runs every system N times in the same platform: later rounds replay the paths earlier rounds found, and
// the result tells how often an expectation got the same verdict in every round.
// Usage: npm run eval -- [--only "The Internet"] [--repeat 3] [--models platform-data/model-settings.json] [--out dir] [--tag name]
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import ExcelJS from 'exceljs';
import {createPlatform} from '../src/platform.js';
import {modelTokens} from '../src/model.js';

type Case={id:string;module:string;title:string;preconditions:string;steps:string;expected:string[];truth:('passed'|'failed')[]};
type System={name:string;baseURL:string;vars:Record<string,string>;suite:string;truth:Record<string,('passed'|'failed')[]>};
const args=process.argv.slice(2);const arg=(k:string)=>{const i=args.indexOf('--'+k);return i>=0?args[i+1]:undefined;};
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const suite=JSON.parse(await fs.readFile(path.join(root,'eval/suite.json'),'utf8')) as {systems:System[];suites:Record<string,Case[]>};
const tag=arg('tag')||process.env.AI_EXECUTOR||'own';
const out=path.resolve(arg('out')||path.join(os.tmpdir(),'rl-eval-'+new Date().toISOString().replace(/[:.]/g,'-')+'-'+tag));
const data=path.join(out,'data');await fs.mkdir(data,{recursive:true});
await fs.copyFile(path.resolve(root,arg('models')||'platform-data/model-settings.json'),path.join(data,'model-settings.json'));await fs.chmod(path.join(data,'model-settings.json'),0o600);
delete process.env.PLATFORM_TOKEN;
const fill=(s:string,v:Record<string,string>)=>s.replace(/\{(\w+)\}/g,(m,k)=>v[k]??m);

const app=await createPlatform({dataDir:data,port:0});
const call=async(route:string,body?:unknown,method=body===undefined?'GET':'POST')=>{const r=await fetch(app.url+route,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});const t=await r.text();let b:any;try{b=JSON.parse(t);}catch{b=t;}if(!r.ok)throw Error(route+' '+r.status+' '+t.slice(0,300));return b;};
const rows:any[]=[];const systems:any[]=[];const stable:{name:string;same:number;total:number}[]=[];
try{
 for(const sys of suite.systems.filter(s=>!arg('only')||s.name===arg('only'))){
  const cases=suite.suites[sys.suite];
  const p=await call('/api/projects',{name:sys.name,baseURL:sys.baseURL});
  const wb=new ExcelJS.Workbook();wb.addWorksheet('用例').addRows([['编号','模块','标题','前置条件','步骤','预期结果'],...cases.map(c=>[c.id,c.module,c.title,fill(c.preconditions,sys.vars),fill(c.steps,sys.vars),c.expected.map(e=>fill(e,sys.vars)).join('\n')])]);
  const up=await fetch(app.url+'/api/projects/'+p.id+'/cases',{method:'POST',body:Buffer.from(await wb.xlsx.writeBuffer())});if(!up.ok)throw Error('导入失败 '+await up.text());
  const rounds=Math.max(1,Number(arg('repeat')||1));const seen=new Map<string,string[]>();
  for(let round=1;round<=rounds;round++){
  const t0=Date.now(),k0=modelTokens();
  const job=await call('/api/projects/'+p.id+'/run',{modules:[]});console.log('▶ '+sys.name+(rounds>1?' 第 '+round+' 轮':'')+'：'+cases.length+' 条用例，任务 '+job.id);
  let j:any;for(;;){await new Promise(r=>setTimeout(r,5000));j=(await call('/api/state')).jobs.find((x:any)=>x.id===job.id);if(!['queued','running','stopping'].includes(j.status))break;}
  const ms=Date.now()-t0,tokens=modelTokens()-k0;
  const report=(await call('/api/jobs/'+job.id+'/detail')).report;
  const score={correct:0,falsePass:0,falseFail:0,undecided:0,total:0};
  for(const c of cases){const truth=sys.truth[c.id]||c.truth;const r=report?.results?.find((x:any)=>x.test.id===c.id);
   c.expected.forEach((e,i)=>{const v=r?.verdicts?.find((x:any)=>x.id==='E'+(i+1));const got=v?.status||(r?'unverifiable':'not-run');const want=truth[i];
    const kind=got===want?'correct':got==='passed'&&want==='failed'?'falsePass':got==='failed'&&want==='passed'?'falseFail':'undecided';
    (score as any)[kind]++;score.total++;const key=c.id+' E'+(i+1);seen.set(key,[...(seen.get(key)||[]),got]);rows.push({system:sys.name,round,caseId:c.id,title:c.title,expectation:'E'+(i+1)+' '+fill(e,sys.vars),want,got,kind,reason:String(v?.reason||r?.error||'').slice(0,300),checked:v?.checked});});}
  const replayed=(report?.results||[]).filter((x:any)=>x.source==='replayed').length;
  systems.push({name:sys.name+(rounds>1?' 第 '+round+' 轮':''),cases:cases.length,replayed,minutes:+(ms/60000).toFixed(1),tokens,...score});
  console.log('  '+sys.name+(rounds>1?' 第 '+round+' 轮':'')+'：正确 '+score.correct+'/'+score.total+'，错判通过 '+score.falsePass+'，错判失败 '+score.falseFail+'，未判定 '+score.undecided+'，按上次路径 '+replayed+' 条，'+(ms/60000).toFixed(1)+' 分钟，'+Math.round(tokens/1000)+'K token');
  }
  if(rounds>1){const same=[...seen.values()].filter(v=>v.every(x=>x===v[0])).length;stable.push({name:sys.name,same,total:seen.size});console.log('  '+sys.name+'：'+rounds+' 轮结论一致的预期 '+same+'/'+seen.size);}
 }
}finally{await Promise.race([app.close(),new Promise(r=>setTimeout(r,8000))]);}
const sum=(k:string)=>systems.reduce((n,s)=>n+s[k],0);
const total={tag,correct:sum('correct'),falsePass:sum('falsePass'),falseFail:sum('falseFail'),undecided:sum('undecided'),total:sum('total'),minutes:+sum('minutes').toFixed(1),tokens:sum('tokens')};
await fs.writeFile(path.join(out,'result.json'),JSON.stringify({total,systems,stable,rows},null,2));
const md=['# 评测结果（'+tag+'）','','| 系统 | 正确 | 错判通过 | 错判失败 | 未判定 | 按上次路径 | 用时 | token |','|---|---|---|---|---|---|---|---|',
 ...[...systems,{name:'合计',...total,replayed:sum('replayed')}].map(s=>'| '+s.name+' | '+s.correct+'/'+s.total+' | '+s.falsePass+' | '+s.falseFail+' | '+s.undecided+' | '+(s.replayed??0)+' | '+s.minutes+' 分钟 | '+Math.round(s.tokens/1000)+'K |'),
 ...(stable.length?['','## 多轮结论一致','',...stable.map(x=>'- '+x.name+'：'+x.same+'/'+x.total+' 条预期每轮结论相同')]:[]),
 '','## 判错和未判定的预期','',...rows.filter(r=>r.kind!=='correct').map(r=>'- **'+r.system+(r.round>1?' 第 '+r.round+' 轮':'')+' '+r.caseId+' '+r.expectation+'**：应为 '+r.want+'，判为 '+r.got+'。'+r.reason.replace(/\n/g,' '))];
await fs.writeFile(path.join(out,'result.md'),md.join('\n')+'\n');
console.log('\n合计：正确 '+total.correct+'/'+total.total+'，错判通过 '+total.falsePass+'，错判失败 '+total.falseFail+'，未判定 '+total.undecided+'\n结果：'+path.join(out,'result.md'));
process.exit(0);
