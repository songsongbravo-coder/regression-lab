// Evaluation of AI testing without cases ("只做 AI 测试"): how much it covers and which known defects it finds.
// SauceDemo with problem_user has defects the site documents; standard_user has none, so every defect reported there
// is a false alarm. Starts a private platform in a temporary directory (the running platform and its data are not
// touched) and copies the model settings.
// Usage: npm run eval:explore -- [--repeat 2] [--only "SauceDemo · problem_user"] [--out dir] [--tag name]
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createPlatform} from '../src/platform.js';
import {modelTokens} from '../src/model.js';

type Known={id:string;text:string;match:string};
type System={name:string;baseURL:string;login:{username:string;password:string};known:Known[]};
const args=process.argv.slice(2);const arg=(k:string)=>{const i=args.indexOf('--'+k);return i>=0?args[i+1]:undefined;};
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const suite=JSON.parse(await fs.readFile(path.join(root,'eval/explore-suite.json'),'utf8')) as {systems:System[]};
const tag=arg('tag')||'explore';const rounds=Math.max(1,Number(arg('repeat')||1));
const out=path.resolve(arg('out')||path.join(os.tmpdir(),'rl-eval-explore-'+new Date().toISOString().replace(/[:.]/g,'-')));
const data=path.join(out,'data');await fs.mkdir(data,{recursive:true});
await fs.copyFile(path.resolve(root,arg('models')||'platform-data/model-settings.json'),path.join(data,'model-settings.json'));await fs.chmod(path.join(data,'model-settings.json'),0o600);
delete process.env.PLATFORM_TOKEN;

const app=await createPlatform({dataDir:data,port:0});
const call=async(route:string,body?:unknown,method=body===undefined?'GET':'POST')=>{const r=await fetch(app.url+route,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});const t=await r.text();let b:any;try{b=JSON.parse(t);}catch{b=t;}if(!r.ok)throw Error(route+' '+r.status+' '+t.slice(0,300));return b;};
const rows:any[]=[];
try{
 for(const sys of suite.systems.filter(s=>!arg('only')||s.name===arg('only'))){
  const p=await call('/api/projects',{name:sys.name,baseURL:sys.baseURL,login:{enabled:true,username:sys.login.username,password:sys.login.password,captchaMode:'none'}});
  const found=new Set<string>();
  for(let round=1;round<=rounds;round++){
   const t0=Date.now(),k0=modelTokens();
   const job=await call('/api/projects/'+p.id+'/explore/run',{});console.log('▶ '+sys.name+(rounds>1?' 第 '+round+' 轮':'')+'，任务 '+job.id);
   let j:any;for(;;){await new Promise(r=>setTimeout(r,5000));j=(await call('/api/state')).jobs.find((x:any)=>x.id===job.id);if(!['queued','running','stopping'].includes(j.status))break;}
   const report=(await call('/api/jobs/'+job.id+'/detail')).report;const e=report?.explore;
   if(!e){console.log('  没有完成：'+(report?.abortedReason||j.error));rows.push({system:sys.name,round,error:String(report?.abortedReason||j.error).slice(0,300)});continue;}
   const problems=e.problems as {kind:string;text:string;pageTitle:string}[];
   // A known defect counts as found when any reported problem (defect, failed scenario, observation, undetermined) describes it.
   const hits=sys.known.filter(k=>problems.some(q=>new RegExp(k.match,'i').test(q.text)));for(const h of hits)found.add(h.id);
   const defects=problems.filter(q=>q.kind==='defect');const unmatched=defects.filter(q=>!sys.known.some(k=>new RegExp(k.match,'i').test(q.text)));
   const pts=e.pages.map((x:any)=>x.points).filter(Boolean);
   // Exploration runs in a worker process: its tokens come from the report.
   const row={system:sys.name,round,minutes:+((Date.now()-t0)/60000).toFixed(1),tokens:Number(e.tokens||0)||modelTokens()-k0,pages:e.pages.length,scenarios:e.pages.reduce((n:number,x:any)=>n+x.scenarios.length,0),
    points:pts.reduce((n:number,x:any)=>n+x.covered,0)+'/'+pts.reduce((n:number,x:any)=>n+x.total,0),known:sys.known.length,found:hits.map(h=>h.id),defects:defects.length,falseAlarms:unmatched.length,
    unmatched:unmatched.map(q=>q.pageTitle+'：'+q.text.slice(0,160)),scenarioTitles:e.pages.flatMap((x:any)=>x.scenarios.map((s:any)=>x.title+' · '+s.title+'（'+s.status+'）'))};
   rows.push(row);
   console.log('  页面 '+row.pages+'，场景 '+row.scenarios+'，测试点 '+row.points+'，已知缺陷找到 '+hits.length+'/'+sys.known.length+'，报的缺陷 '+row.defects+'（其中对不上已知缺陷的 '+row.falseAlarms+'），'+row.minutes+' 分钟，'+Math.round(row.tokens/1000)+'K token');
  }
  if(rounds>1)console.log('  '+sys.name+'：'+rounds+' 轮累计找到已知缺陷 '+found.size+'/'+sys.known.length);
 }
}finally{await Promise.race([app.close(),new Promise(r=>setTimeout(r,8000))]);}
await fs.writeFile(path.join(out,'result.json'),JSON.stringify({tag,rows},null,2));
const md=['# 不用用例的 AI 测试评测（'+tag+'）','','| 系统 | 轮次 | 页面 | 场景 | 测试点 | 已知缺陷找到 | 报的缺陷 | 对不上已知缺陷 | 用时 | token |','|---|---|---|---|---|---|---|---|---|---|',
 ...rows.map(r=>r.error?'| '+r.system+' | '+r.round+' | 没有完成：'+r.error.replace(/\|/g,'/')+' |||||||| ':'| '+r.system+' | '+r.round+' | '+r.pages+' | '+r.scenarios+' | '+r.points+' | '+r.found.length+'/'+r.known+(r.found.length?'（'+r.found.join('、')+'）':'')+' | '+r.defects+' | '+r.falseAlarms+' | '+r.minutes+' 分钟 | '+Math.round(r.tokens/1000)+'K |'),
 '','## 测了哪些场景','',...rows.filter(r=>!r.error).flatMap(r=>['**'+r.system+' 第 '+r.round+' 轮**','',...r.scenarioTitles.map((t:string)=>'- '+t),'']),
 '## 对不上已知缺陷的缺陷报告','',...rows.filter(r=>!r.error).flatMap(r=>r.unmatched.map((t:string)=>'- '+r.system+'：'+t))];
await fs.writeFile(path.join(out,'result.md'),md.join('\n')+'\n');
console.log('\n结果：'+path.join(out,'result.md'));
process.exit(0);
