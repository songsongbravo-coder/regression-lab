import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import ExcelJS from 'exceljs';
import {createPlatform} from '../src/platform.js';
test('AI import timeout stays in project state and preserves existing cases',{timeout:15000},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'import-timeout-'));const token=process.env.PLATFORM_TOKEN;delete process.env.PLATFORM_TOKEN;
 const gateway=http.createServer(()=>{});await new Promise<void>(resolve=>gateway.listen(0,'127.0.0.1',resolve));
 const app=await createPlatform({dataDir:dir,port:0});
 const post=async(route:string,data:unknown,method='POST')=>fetch(app.url+route,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
 try{
  const project=await (await post('/api/projects',{name:'导入超时验证',baseURL:app.url})).json() as any;
  const upload=async(bytes:Uint8Array)=>fetch(app.url+'/api/projects/'+project.id+'/cases',{method:'POST',body:Buffer.from(bytes)});
  const good=new ExcelJS.Workbook();good.addWorksheet('用例').addRows([['编号','模块','标题','步骤','预期'],...Array.from({length:3},(_,i)=>['C'+i,'模块','标题','步骤','预期'])]);const goodBytes=Buffer.from(await good.xlsx.writeBuffer());
  assert.equal((await upload(goodBytes)).status,200);
  assert.equal((await post('/api/model-settings',{planner:{baseURL:'http://127.0.0.1:'+(gateway.address() as any).port+'/v1',model:'mock',timeoutMs:1000},vision:{baseURL:'',model:''}},'PUT')).status,200);
  const workbook=new ExcelJS.Workbook();workbook.addWorksheet('用例').addRows([['非标准表头'],['需要语义识别']]);
  const failed=await upload(Buffer.from(await workbook.xlsx.writeBuffer()));assert.equal(failed.status,504);assert.match((await failed.json() as any).error,/AI 识别表格超时/);
  const state=await (await fetch(app.url+'/api/state')).json() as any;assert.match(state.projects[0].importError,/AI 识别表格超时/);assert.equal(state.projects[0].caseCount,3);
  const persisted=JSON.parse(await fs.readFile(path.join(dir,'state.json'),'utf8'));assert.match(persisted.projects[0].importError,/AI 识别表格超时/);
  assert.equal((await upload(goodBytes)).status,200);const recovered=await (await fetch(app.url+'/api/state')).json() as any;assert.equal(recovered.projects[0].importError,undefined);
 }finally{gateway.closeAllConnections();await new Promise<void>(resolve=>gateway.close(()=>resolve()));await app.close();await fs.rm(dir,{recursive:true,force:true});if(token===undefined)delete process.env.PLATFORM_TOKEN;else process.env.PLATFORM_TOKEN=token;}
});
