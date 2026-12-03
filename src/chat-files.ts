// Files the user attaches to an AI 助手 conversation: stored in the session folder, read as text for the model,
// and handed to the page when a form asks for an upload. Nothing outside the session folder is ever read.
import fs from 'node:fs/promises';
import path from 'node:path';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';

export const MAX_UPLOAD=20*1024*1024,MAX_UPLOADS=10,MAX_TEXT=30000;
const textExt=/\.(txt|md|markdown|csv|tsv|json|xml|html?|log|ya?ml|sql|ini|conf|js|ts|py|java|sh)$/i;

/** A file name safe on every system; keeps Chinese characters and the extension. */
export function safeName(name:string){
 const base=path.basename(String(name||'').replace(/\\/g,'/')).normalize('NFC').replace(/[\u0000-\u001f<>:"/\\|?*]+/g,'_').replace(/^\.+/,'').trim();
 return (base||'file').slice(-120);
}
export const isImage=(name:string)=>/\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name);
export const canRead=(name:string)=>textExt.test(name)||/\.(xlsx|docx)$/i.test(name);

/** Text content for the model, at most MAX_TEXT characters; undefined for files it cannot read (images, PDF…). */
export async function readText(file:string,name:string):Promise<string|undefined>{
 let text:string|undefined;
 if(/\.xlsx$/i.test(name)){
  const wb=new ExcelJS.Workbook();await wb.xlsx.readFile(file);const out:string[]=[];
  wb.eachSheet(ws=>{out.push('## 工作表：'+ws.name);ws.eachRow(r=>{const cells:string[]=[];r.eachCell({includeEmpty:true},(c,j)=>{const v:any=c.value;cells[j-1]=v==null?'':typeof v==='object'?(v.richText?v.richText.map((x:any)=>x.text).join(''):v.text??v.result??(v instanceof Date?v.toISOString().slice(0,10):'')):String(v);});out.push(cells.map(c=>String(c??'').replace(/\s+/g,' ')).join('\t'));});});
  text=out.join('\n');
 }else if(/\.docx$/i.test(name)){
  const zip=await JSZip.loadAsync(await fs.readFile(file));const xml=await zip.file('word/document.xml')?.async('string');if(xml===undefined)return;
  text=xml.replace(/<w:tab\/>/g,'\t').replace(/<\/w:p>/g,'\n').replace(/<[^>]+>/g,'').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&amp;/g,'&');
 }else if(textExt.test(name))text=(await fs.readFile(file,'utf8')).replace(/^﻿/,'');
 if(text===undefined)return;
 text=text.replace(/\n{3,}/g,'\n\n').trim();
 return text.length>MAX_TEXT?text.slice(0,MAX_TEXT)+'\n…（只读了前 '+MAX_TEXT+' 字，文件共 '+text.length+' 字）':text;
}
