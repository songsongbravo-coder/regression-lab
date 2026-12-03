import ExcelJS from 'exceljs';
import { caseSchema,type Case } from './schema.js';
export type ExcelRow={origin:string;cells:string[]};
export type Columns={title:number;instructions:number;expected:number;id?:number|null;module?:number|null;preconditions?:number|null};
export type SheetMapping={sheet:string;headerOrigin:string;columns:Columns};
const aliases:Record<keyof Columns,string[]>={
 id:['id','caseid','用例id','用例编号','测试用例编号','编号'],
 module:['module','模块','所属模块','一级模块','功能模块','测试模块'],
 title:['title','标题','用例名称','用例标题','测试标题','测试用例名称','测试用例标题'],
 instructions:['steps','步骤','操作步骤','测试步骤','执行步骤'],
 expected:['expected','expectedresult','预期','预期结果','期望结果','预期输出'],
 preconditions:['preconditions','前置条件','前提条件','测试前提']
};
function content(v:unknown):string{if(v===null||v===undefined)return '';if(typeof v==='object'){const o=v as any;if(o.richText)return o.richText.map((x:any)=>x.text).join('');if(o.result!==undefined)return content(o.result);if(o.text)return o.text;}return String(v).trim();}
export async function readRows(file:string){const wb=new ExcelJS.Workbook();await wb.xlsx.readFile(file);const rows:ExcelRow[]=[];wb.eachSheet(ws=>ws.eachRow((r,i)=>{const cells:string[]=[];r.eachCell({includeEmpty:true},(cell,j)=>cells[j-1]=content(cell.value));if(cells.some(Boolean))rows.push({origin:ws.name+':'+i,cells});}));return rows;}
export const sheetName=(row:ExcelRow)=>row.origin.slice(0,row.origin.lastIndexOf(':'));
export function groupSheets(rows:ExcelRow[]){const sheets=new Map<string,ExcelRow[]>();for(const row of rows){const name=sheetName(row);if(!sheets.has(name))sheets.set(name,[]);sheets.get(name)!.push(row);}return sheets;}
function headerColumns(row:ExcelRow):Columns|undefined{
 const mapped:Partial<Columns>={};for(const [key,names]of Object.entries(aliases)){const i=row.cells.findIndex(c=>names.includes(c?.toLowerCase().replace(/[\s_\-:：*＊]/g,'')));if(i>=0)mapped[key as keyof Columns]=i;}
 if(['title','instructions','expected'].every(k=>typeof mapped[k as keyof Columns]==='number'))return mapped as Columns;
}
export function detectMapping(sheet:string,rows:ExcelRow[]):SheetMapping|undefined{
 for(const row of rows.slice(0,30)){const columns=headerColumns(row);if(columns)return {sheet,headerOrigin:row.origin,columns};}
}
export function parseMappedRows(rows:ExcelRow[],mappings:SheetMapping[]=[]){
 const result:Case[]=[];const ignored:{origin:string;reason:string}[]=[];const applied:SheetMapping[]=[];
 for(const [sheet,sheetRows]of groupSheets(rows)){
  const mapping=mappings.find(m=>m.sheet===sheet)||detectMapping(sheet,sheetRows);
  if(!mapping)throw Error('Unrecognized Excel headers at '+sheetRows[0].origin+'; use import-ai for column mapping');
  const headerIndex=sheetRows.findIndex(r=>r.origin===mapping.headerOrigin);
  if(headerIndex<0)throw Error('表头位置不存在：'+mapping.headerOrigin);
  let columns=mapping.columns;const indexes=Object.values(columns).filter((v):v is number=>v!==null&&v!==undefined);
  if(!['title','instructions','expected'].every(k=>Number.isInteger(columns[k as keyof Columns]))||indexes.some(i=>!Number.isInteger(i)||i<0||i>=sheetRows[headerIndex].cells.length)||new Set(indexes).size!==indexes.length)throw Error('表头列映射无效：'+mapping.headerOrigin);
  applied.push(mapping);let currentModule=sheet;let count=0;
  for(let i=0;i<sheetRows.length;i++){
   const row=sheetRows[i];
   if(i<=headerIndex){ignored.push({origin:row.origin,reason:i===headerIndex?'表头':'表头前的说明行'});continue;}
   const repeated=headerColumns(row);if(repeated&&(columns.id==null||repeated.id!=null)){columns=repeated;currentModule=sheet;ignored.push({origin:row.origin,reason:'重复表头'});continue;}
   const get=(key:keyof Columns)=>{const index=columns[key];return index===null||index===undefined?'':row.cells[index]||'';};
   const module=get('module').trim();if(module)currentModule=module;
   const missing=(['title','instructions','expected'] as const).filter(key=>!get(key).trim());
   if(missing.length)throw Error('用例字段不完整（'+row.origin+'）：缺少 '+missing.map(k=>({title:'标题',instructions:'步骤',expected:'预期结果'}[k])).join('、')+'；未跳过该行，请核对表格。');
   const expected=get('expected').split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
   result.push(caseSchema.parse({id:get('id').trim()||row.origin,module:currentModule,title:get('title'),instructions:get('instructions'),preconditions:get('preconditions'),expectations:expected.map((text,j)=>({id:'E'+(j+1),text})),origin:row.origin}));count++;
  }
  if(!count)throw Error('工作表没有用例：'+sheet);
 }
 if(!result.length)throw Error('Excel has no cases');assertUnique(result);return {cases:result,ignored,mappings:applied,reviewRequired:true};
}
export async function importCases(file:string):Promise<Case[]>{return parseMappedRows(await readRows(file)).cases;}
export function assertUnique(cases:Case[]){if(new Set(cases.map(c=>c.id)).size!==cases.length)throw Error('Duplicate case IDs');}
