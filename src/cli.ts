import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import cron from 'node-cron';
import {configSchema} from './schema.js';
import {semanticImport} from './model.js';
import {run,save} from './runner.js';
const [command='help',file,...rest]=process.argv.slice(2);
try{
 if(command==='import-ai'){if(!file||!rest[0])throw Error('Usage: import-ai input.xlsx output.json');await save(rest[0],await semanticImport(file));console.log('Saved mapping: '+rest[0]);}
 else if(command==='run'||command==='schedule'){
 if(!file)throw Error('Config path required');const raw=JSON.parse(await fs.readFile(file,'utf8'));const base=path.dirname(path.resolve(file));for(const key of ['casesFile','extensionPath','sourceDir','outputDir','demoPlansFile'])if(raw[key])raw[key]=path.resolve(base,raw[key]);const config=configSchema.parse(raw);
 const i=rest.indexOf('--module');if(i>=0){if(!rest[i+1])throw Error('Missing module');config.modules=rest[i+1].split(',');}
 const once=async()=>{
 const controller=new AbortController();const stop=(message:unknown)=>{if(message&&typeof message==='object'&&(message as any).type==='stop')controller.abort(Error('用户停止执行'));};process.on('message',stop);if(process.send)process.send({type:'worker-ready'});
 // Under the platform, scripts and exploration results go back over IPC to the project's script library.
 const send=(message:object)=>{if(process.send&&process.connected)process.send(message);};
 try{const result=await run(config,{signal:controller.signal,onCaseScript:script=>send({type:'case-script',...script}),onAutoExplore:result=>send({type:'auto-explore-result',result})});console.log(JSON.stringify({ok:result.ok,directory:result.directory,abortedReason:result.report.abortedReason,stopped:result.report.stopped}));return result.ok;}
 finally{process.off('message',stop);if(process.connected)process.disconnect();}
 };
 if(command==='run'){process.exitCode=await once()?0:1;}
 else{if(!config.cron||!cron.validate(config.cron))throw Error('Valid cron required');const lock=path.resolve(config.outputDir,'.schedule.lock');await fs.mkdir(config.outputDir,{recursive:true});cron.schedule(config.cron,async()=>{let handle;try{handle=await fs.open(lock,'wx');await handle.writeFile(String(process.pid));if(!await once())console.error('Scheduled batch failed; see report');}catch(e){if((e as any).code==='EEXIST')console.error('Skipped overlapping schedule: lock exists');else console.error(e);}finally{if(handle){await handle.close();await fs.unlink(lock);}}},{timezone:config.timezone,noOverlap:true});console.log('Scheduler active '+config.cron+' '+config.timezone);}
 }else console.log('Commands:\n  npm start -- run config.json [--module name1,name2]\n  npm start -- schedule config.json\n  npm start -- import-ai input.xlsx output.json\n  npm run demo');
}catch(e){console.error(String(e));process.exitCode=1;}
