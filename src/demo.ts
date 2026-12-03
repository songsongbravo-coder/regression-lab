import http from 'node:http';
import fs from 'node:fs/promises';
import {sample} from './sample.js';
import {run} from './runner.js';
import {configSchema} from './schema.js';
await sample();const html=await fs.readFile('examples/source/index.html');const server=http.createServer((_,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end(html);});await new Promise<void>(r=>server.listen(4317,'127.0.0.1',r));
try{const result=await run(configSchema.parse({baseURL:'http://127.0.0.1:4317',casesFile:'examples/cases.xlsx',extensionPath:'examples/extension',sourceDir:'examples/source',outputDir:'runs',demoPlansFile:'examples/demo-plans.json'}));console.log(JSON.stringify({ok:result.ok,directory:result.directory,results:result.report.results.map(r=>({id:r.test.id,status:r.status,error:r.error}))},null,2));process.exitCode=result.ok?0:1;}finally{server.close();}
