import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import type {Config,Case} from './schema.js';
import {importCases} from './excel.js';
import {writeReport,type CaseResult} from './report.js';
export async function preserveStoppedReport(config:Config,directory:string|undefined,startedAt:string|undefined,reason:string){
 if(!directory){try{for(const name of (await fs.readdir(config.outputDir)).filter(n=>n!=='assets').sort().reverse()){const dir=path.join(config.outputDir,name);try{const progress=JSON.parse(await fs.readFile(path.join(dir,'progress.json'),'utf8'));if(startedAt&&progress.startedAt>=startedAt){directory=dir;break;}}catch{}}}catch{}}
 directory=directory||path.join(config.outputDir,'stopped-'+randomUUID());const dir=path.resolve(directory);if(!dir.startsWith(path.resolve(config.outputDir)+path.sep))throw Error('无效的任务报告目录');await fs.mkdir(dir,{recursive:true});
 let report:any;try{report=JSON.parse(await fs.readFile(path.join(dir,'report.json'),'utf8'));}catch{}
 if(report){if(!report.stopped){report.stopped=true;report.abortedReason=reason;await fs.writeFile(path.join(dir,'report.json'),JSON.stringify(report,null,2));}await writeReport(dir,report);return dir;}
 let cases:Case[];try{cases=JSON.parse(await fs.readFile(path.join(dir,'cases-snapshot.json'),'utf8'));}catch{if(config.casesFile.endsWith('.xlsx'))cases=await importCases(config.casesFile);else{const data=JSON.parse(await fs.readFile(config.casesFile,'utf8'));cases=Array.isArray(data)?data:data.cases;}if(config.modules?.length)cases=cases.filter(c=>config.modules!.includes(c.module));}
 const results:CaseResult[]=[];
 for(const name of (await fs.readdir(dir)).filter(n=>/^\d+$/.test(n)).sort()){
  const folder=path.join(dir,name);let result:CaseResult|undefined;try{result=JSON.parse(await fs.readFile(path.join(folder,'result.json'),'utf8'));}catch{}
  if(!result){const test=cases[Number(name)-1];if(!test)continue;result={test,status:'interrupted',error:reason,attempts:[]};}
  if(!['passed','repaired','failed','blocked'].includes(result.status)||!result.error&&!['passed','repaired'].includes(result.status)){
   result.status='interrupted';result.error=reason;const last=result.attempts.at(-1);if(last){last.status='interrupted';last.error=reason;for(const step of last.steps)if(step.status!=='passed'&&!step.error){step.status='interrupted';step.error=reason;}}
  }
  if(result.status==='interrupted'){
   for(const attemptName of (await fs.readdir(folder)).filter(n=>/^attempt-\d+$/.test(n)).sort()){
    const attemptDir=path.join(folder,attemptName),files=await fs.readdir(attemptDir);let attempt=result.attempts.find(a=>a.index===Number(attemptName.slice(8)));
    if(!attempt){attempt={index:Number(attemptName.slice(8)),status:'interrupted',error:reason,steps:[]};result.attempts.push(attempt);}
    const known=new Set([...(attempt.loginScreenshots||[]),...attempt.steps.map(s=>s.screenshot).filter(Boolean)]);const additional=files.filter(f=>f.endsWith('.png')).map(f=>path.relative(dir,path.join(attemptDir,f))).filter(f=>!known.has(f));attempt.loginScreenshots=[...(attempt.loginScreenshots||[]),...additional];
    if(files.includes('trace.zip'))attempt.trace=path.relative(dir,path.join(attemptDir,'trace.zip'));if(files.includes('midscene.html'))attempt.visualReport=path.relative(dir,path.join(attemptDir,'midscene.html'));
   }
  }
  results.push(result);
 }
 let testData:unknown[]=[];try{testData=JSON.parse(await fs.readFile(path.join(dir,'test-data','manifest.json'),'utf8'));}catch{}
 const completed=new Set(results.map(r=>r.test.id));report={sessionMode:'shared-sequential',testData,id:path.basename(dir),createdAt:new Date().toISOString(),demo:!!config.demoPlansFile,baseURL:config.baseURL,stopped:true,abortedReason:reason,total:cases.length,results,unexecuted:cases.filter(c=>!completed.has(c.id)).map(c=>({id:c.id,title:c.title,origin:c.origin})),source:{digest:'',truncated:false}};
 await fs.writeFile(path.join(dir,'report.json'),JSON.stringify(report,null,2));await writeReport(dir,report);return dir;
}
