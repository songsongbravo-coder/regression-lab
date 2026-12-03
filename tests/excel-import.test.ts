import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import {importCases,parseMappedRows} from '../src/excel.js';
import {semanticImport} from '../src/model.js';

test('Chinese workbook aliases, sparse modules, missing module column and repeated headers preserve cases',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'excel-import-'));
 try{
  const wb=new ExcelJS.Workbook();const header=['用例编号','一级模块','测试标题','前置条件','操作步骤','预期结果'];
  const ws=wb.addWorksheet('登录');ws.addRows([['测试说明'],header,['A1','登录','正确登录','已有账号','输入账号\n提交','展示首页\n展示用户名'],['A2','','错误登录','','输入错误密码','显示错误'],header,['A3','','再次登录','','点击登录','显示表单']]);
  const ocr=wb.addWorksheet('OCR');ocr.addRows([['用例编号','关联功能','测试标题','操作步骤','预期结果'],['B1','识别','上传图片','选择图片','输出文字']]);
  const file=path.join(dir,'cases.xlsx');await wb.xlsx.writeFile(file);const cases=await importCases(file);assert.equal(cases.length,4);assert.deepEqual(cases.map(c=>c.module),['登录','登录','登录','OCR']);assert.equal(cases[0].instructions,'输入账号\n提交');assert.deepEqual(cases[0].expectations.map(e=>e.text),['展示首页','展示用户名']);assert.equal(cases[3].origin,'OCR:2');
  ws.addRow(['A4','','缺预期','','点击']);await wb.xlsx.writeFile(file);await assert.rejects(()=>importCases(file),/登录:7.*预期结果/);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('AI identifies bounded header samples while local parser imports all rows verbatim',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'excel-map-'));let prompt='';let requests=0;let invalid=false;
 const server=http.createServer(async(req,res)=>{let b='';for await(const c of req)b+=c;requests++;prompt=JSON.parse(b).messages[1].content;const mapping={headerOrigin:invalid?'自定义:99999':'自定义:1',columns:{id:0,module:null,title:1,preconditions:null,instructions:2,expected:3}};res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(mapping)}}]}));});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{
  const wb=new ExcelJS.Workbook();const ws=wb.addWorksheet('自定义');ws.addRow(['标识','验证点','执行过程','验收条件']);for(let i=0;i<1000;i++)ws.addRow(['C'+i,'用例'+i,'操作原文'+i,'预期原文'+i+'\n第二个预期']);
  const file=path.join(dir,'custom.xlsx');await wb.xlsx.writeFile(file);const env={MODEL_BASE_URL:'http://127.0.0.1:'+(server.address() as any).port,MODEL_NAME:'mock'};
  const result=await semanticImport(file,env);assert.equal(requests,1);assert.ok(prompt.length<18000);assert.ok(!prompt.includes('操作原文999'));assert.equal(result.cases.length,1000);assert.equal(result.cases[999].instructions,'操作原文999');assert.deepEqual(result.cases[999].expectations.map(e=>e.text),['预期原文999','第二个预期']);assert.equal(result.cases[999].module,'自定义');assert.equal(result.ignored.length,1);
  invalid=true;await assert.rejects(()=>semanticImport(file,env),/样本之外/);
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await fs.rm(dir,{recursive:true,force:true});}
});

test('column mappings cannot reuse or invent columns and duplicate IDs cannot silently merge',()=>{
 const rows=[{origin:'Sheet:1',cells:['编号','标题','步骤','预期']},{origin:'Sheet:2',cells:['A','标题','操作','结果']}];
 assert.throws(()=>parseMappedRows(rows,[{sheet:'Sheet',headerOrigin:'Sheet:1',columns:{id:0,title:1,instructions:2,expected:99}}]),/映射无效/);
 assert.throws(()=>parseMappedRows(rows,[{sheet:'Sheet',headerOrigin:'Sheet:1',columns:{id:0,title:1,instructions:2,expected:2}}]),/映射无效/);
 assert.throws(()=>parseMappedRows([...rows,{origin:'Sheet:3',cells:['A','另一用例','其他操作','其他结果']}]),/Duplicate/);
});
