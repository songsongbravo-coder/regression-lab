import ExcelJS from 'exceljs';
import fs from 'node:fs/promises';
import {save} from './runner.js';
export async function sample(){
 await fs.mkdir('examples',{recursive:true});const wb=new ExcelJS.Workbook();const ws=wb.addWorksheet('回归用例');ws.addRow(['用例编号','模块','用例标题','前置条件','测试步骤','预期结果']);
 ws.addRow(['WEB-01','任务','新增任务','','打开首页；填写任务名称“回归任务”；点击添加','列表显示回归任务\n输入框已清空']);
 ws.addRow(['WEB-02','校验','空名称不允许提交','','打开首页；不输入名称；点击添加','页面显示请输入任务名称']);
 ws.addRow(['EXT-01','插件','插件弹窗计数','','打开插件popup.html；点击增加','计数显示1']);
 await wb.xlsx.writeFile('examples/cases.xlsx');
 const target=(by:string,value:string)=>({by,value});
 const step=(id:string,action:string,description:string,extra:object={})=>({id,action,description,...extra});
 const plans={
 'WEB-01':{caseId:'WEB-01',steps:[step('S1','goto','打开首页',{value:'/'}),step('S2','fill','填写名称',{target:target('label','任务名称'),value:'回归任务'}),step('S3','click','提交',{target:{by:'role',value:'button',name:'添加'}}),step('S4','assertText','检查列表',{target:target('testId','tasks'),value:'回归任务',expectationId:'E1'}),step('S5','assertValue','检查输入清空',{target:target('label','任务名称'),value:'',expectationId:'E2'})]},
 'WEB-02':{caseId:'WEB-02',steps:[step('S1','goto','打开首页',{value:'/'}),step('S2','click','提交空值',{target:{by:'role',value:'button',name:'添加'}}),step('S3','assertText','检查校验提示',{target:target('testId','message'),value:'请输入任务名称',expectationId:'E1'})]},
 'EXT-01':{caseId:'EXT-01',steps:[step('S1','goto','打开插件页面',{value:'chrome-extension://'+String.fromCharCode(36)+'{EXTENSION_ID}/popup.html'}),step('S2','click','增加计数',{target:{by:'role',value:'button',name:'增加'}}),step('S3','assertText','检查插件计数',{target:target('testId','count'),value:'1',expectationId:'E1'})]}};
 await save('examples/demo-plans.json',plans);await save('examples/config.json',{baseURL:'http://127.0.0.1:4317',casesFile:'cases.xlsx',extensionPath:'extension',sourceDir:'source',outputDir:'../runs',cron:'0 2 * * *',timezone:'Asia/Shanghai'});
}
if(process.argv[1]?.endsWith('sample.ts'))await sample();
