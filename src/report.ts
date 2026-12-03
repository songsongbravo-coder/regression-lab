import fs from 'node:fs/promises';
import path from 'node:path';
import type {Case} from './schema.js';
export interface StepResult{id:string;stepId?:string;description:string;action:string;expectationId?:string;inputValue?:string;attachment?:{file:string;sha256:string;size:number};status:string;durationMs:number;error?:string;screenshot?:string;evidenceError?:string;grounding?:{problem:string;planned:string;chosen:string};}
export interface VerdictResult{id:string;text:string;status:string;reason:string;checked?:string;}
export interface CaseResult{test:Case;status:string;outcome?:string;error?:string;source?:'version'|'workspace'|'planned'|'fixture';verdicts?:VerdictResult[];attempts:{index:number;steps:StepResult[];status:string;error?:string;trace?:string;visualReport?:string;loginScreenshots?:string[]}[];}
export const escape=(x:unknown)=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
const verdictLabels:Record<string,string>={passed:'通过',failed:'不符合',outdated:'用例需更新',unverifiable:'无法验证',review:'待确认'};
const verdictTone:Record<string,string>={passed:'good',failed:'bad',outdated:'warn',unverifiable:'warn',review:'warn'};
const outcomeLabels:Record<string,string>={unverifiable:'无法验证',review:'待确认',outdated:'用例需更新'};
const caseOutcome=(r:CaseResult)=>r.status!=='blocked'?undefined:r.outcome||(r.verdicts?.some(v=>v.status==='unverifiable')?'unverifiable':r.verdicts?.some(v=>v.status==='review')?'review':r.verdicts?.length?'outdated':undefined);
const caseBadge=(r:CaseResult,ai:boolean):{label:string;tone:string}=>{
 if(r.status==='passed'||r.status==='repaired')return {label:'通过',tone:'good'};
 if(r.status==='failed')return {label:ai||r.verdicts?.length?'不符合':'失败',tone:'bad'};
 if(r.status==='interrupted')return {label:'已中断',tone:'warn'};
 const out=caseOutcome(r);
 if(out&&outcomeLabels[out])return {label:outcomeLabels[out],tone:'warn'};
 if(r.status==='blocked')return {label:'未得出结论',tone:'warn'};
 return {label:r.status||'未知',tone:'neutral'};
};
const stepBadge=(status:string):{label:string;tone:string}=>({passed:{label:'通过',tone:'good'},failed:{label:'失败',tone:'bad'},blocked:{label:'拦截',tone:'warn'},interrupted:{label:'中断',tone:'warn'},manual:{label:'待确认',tone:'warn'},skipped:{label:'跳过',tone:'neutral'}}[status]||{label:status||'—',tone:'neutral'});
const hostOf=(u?:string)=>{if(!u)return '';try{return new URL(u).host;}catch{return u;}};
const stat=(value:string|number,label:string,sub:string,tone='')=>'<div class="stat '+tone+'"><b>'+escape(value)+'</b><span>'+escape(label)+'</span><small>'+escape(sub)+'</small></div>';

export async function writeReport(dir:string,report:any){
 const results=(report.results||[]) as CaseResult[];
 const unexecuted=(report.unexecuted||[]) as {id:string;title:string;origin?:string}[];
 const ai=report.engine==='ai';
 const engineLabel=ai?'AI 主导执行':report.engine==='playwright'?'Playwright 脚本回放':report.mode?'模式 '+report.mode:'';
 const timeLabel=report.createdAt?new Date(report.createdAt).toLocaleString('zh-CN',{hour12:false}):'';
 const meta=[report.id,hostOf(report.baseURL),engineLabel,report.demo?'示例计划':'',report.runTag?'运行标记 '+report.runTag:'',timeLabel].filter(Boolean).map(escape).join(' · ');

 const total=report.total??(results.length+unexecuted.length);
 const passed=results.filter(r=>r.status==='passed'||r.status==='repaired').length;
 const failed=results.filter(r=>r.status==='failed').length;
 const interrupted=results.filter(r=>r.status==='interrupted').length;
 const blocked=results.filter(r=>r.status==='blocked').length;
 const notRun=unexecuted.length+interrupted;
 const unv=results.filter(r=>caseOutcome(r)==='unverifiable').length;
 const rev=results.filter(r=>caseOutcome(r)==='review').length;
 const out=results.filter(r=>caseOutcome(r)==='outdated').length;
 const rate=total?((passed/total)*100).toFixed(1)+'%':'—';

 const summary='<section class="summary">'
  +stat(rate,'通过率',passed+' / '+total+' 条通过',passed===total&&total>0?'good':failed?'bad':'')
  +stat(passed,'通过',total?'占比 '+rate:'暂无用例','good')
  +stat(failed,'失败',failed?'业务断言不符，已留证':'没有失败',failed?'bad':'')
  +(ai
   ?stat(unv+rev+out,'未判定','无法验证 '+unv+' · 待确认 '+rev+' · 用例需更新 '+out,unv+rev+out?'warn':'')
   :stat(blocked,'未得出结论',blocked?'无法执行，已记录原因':'没有未得出结论',blocked?'warn':''))
  +stat(notRun,'未执行',interrupted?'含中断 '+interrupted+' 条':unexecuted.length?'未执行 '+unexecuted.length+' 条':'整批未中断',notRun?'warn':'')
  +'</section>';

 const rows=results.map(r=>{
  const badge=caseBadge(r,ai);
  const expBlock=r.verdicts?.length
   ?'<ul class="verdicts">'+r.verdicts.map(v=>{
    const vt=verdictTone[v.status]||'neutral';
    const vl=verdictLabels[v.status]||v.status;
    return '<li><span class="tag t-'+vt+'">'+escape(vl)+'</span><b>'+escape(v.id)+'：'+escape(v.text)+'</b>'+(v.reason?'<p>'+escape(v.reason)+'</p>':'')+(v.checked?'<small>平台核对：'+escape(v.checked)+'</small>':'')+'</li>';
   }).join('')+'</ul>'
   :'<ul>'+r.test.expectations.map(e=>'<li>'+escape(e.id+': '+e.text+' ['+(r.attempts.at(-1)?.steps.find(s=>s.expectationId===e.id)?.status||'未执行')+']')+'</li>').join('')+'</ul>';
  const attemptsHtml=r.attempts.map(a=>{
   const ab={passed:'通过',repaired:'通过',failed:'失败',blocked:'未得出结论',interrupted:'已中断'}[a.status]||a.status;
   return '<h3>第 '+(a.index+1)+' 次执行：'+escape(ab)+'</h3>'
    +(a.error?'<p class="err">'+escape(a.error)+'</p>':'')
    +(a.loginScreenshots||[]).map(img=>'<p><a href="'+escape(img)+'"><img loading="lazy" src="'+escape(img)+'" alt="登录证据（输入框已遮挡）"></a></p>').join('')
    +(a.visualReport?'<p><a download href="'+escape(a.visualReport)+'">下载视觉操作记录</a></p>':'')
    +(a.trace?'<p><a href="'+escape(a.trace)+'">下载 Trace</a></p>':'')
    +'<table><thead><tr><th>步骤 / 校验</th><th>状态</th><th>实际结果 / 证据</th></tr></thead><tbody>'
    +a.steps.map(s=>{
     const sb=stepBadge(s.status);
     return '<tr class="st-'+escape(s.status)+'"><td>'+escape(s.id+' '+s.description)+(s.expectationId?'<br><small>'+escape(s.expectationId)+'</small>':'')+'</td>'
      +'<td><span class="tag t-'+sb.tone+'">'+escape(sb.label)+'</span><br><small>'+s.durationMs+'ms</small></td>'
      +'<td>'+escape(s.error||'操作或断言执行成功')
      +(s.grounding?'<p>定位已按当前页面重新选择：'+escape(s.grounding.planned)+' → '+escape(s.grounding.chosen)+'（'+escape(s.grounding.problem)+'）</p>':'')
      +(s.inputValue!==undefined?'<p>实际输入：'+escape(s.inputValue)+'</p>':'')
      +(s.attachment?'<p>上传文件：<a download href="'+escape(s.attachment.file)+'">'+escape(path.basename(s.attachment.file))+'</a> · '+s.attachment.size+' bytes<br>SHA256 '+escape(s.attachment.sha256)+'</p>':'')
      +(s.screenshot?'<br><a href="'+escape(s.screenshot)+'"><img loading="lazy" src="'+escape(s.screenshot)+'"></a>':'')
      +(s.evidenceError?'<p class="err">'+escape(s.evidenceError)+'</p>':'')+'</td></tr>';
    }).join('')
    +'</tbody></table>';
  }).join('');
  return '<article><div class="case-h"><h2>'+escape(r.test.id+' · '+r.test.module+' · '+r.test.title)+'</h2><span class="tag t-'+badge.tone+'">'+escape(badge.label)+'</span></div>'
   +'<p class="meta">来源：'+escape(r.test.origin)+(r.test.provenance?' · '+escape(r.test.provenance):'')+'</p>'
   +'<h3>预期结果</h3>'+expBlock+attemptsHtml+'</article>';
 }).join('');

 const html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>回归测试报告</title><style>'+css+'</style>'
  +'<header><p class="eyebrow">自动化回归测试报告</p><h1>'+escape(hostOf(report.baseURL)||'回归测试报告')+'</h1><p class="meta">'+meta+'</p></header>'
  +'<main>'+summary
  +(report.exploratoryError?'<article class="alert"><h2>AI 探索错误</h2><p>'+escape(report.exploratoryError)+'</p></article>':'')
  +(report.abortedReason?'<article class="alert"><h2>执行已停止</h2><p>'+escape(report.abortedReason)+'</p><p>计划 '+escape(total)+' 条，已处理 '+results.length+' 条，未执行 '+unexecuted.length+' 条。未执行用例未判定为产品失败。</p>'+(unexecuted.length?'<details><summary>未执行用例</summary><ul>'+unexecuted.map(c=>'<li>'+escape(c.id+' · '+c.title)+'</li>').join('')+'</ul></details>':'')+'</article>':'')
  +(report.testData?.length?'<article><h2>本轮生成的测试数据</h2><p><a href="test-data/manifest.json">下载数据清单</a></p><ul>'+report.testData.map((d:any)=>'<li>'+escape(d.name)+' · '+(d.file?'<a download href="'+escape(d.file)+'">'+escape(path.basename(d.file))+'</a>':escape(d.value))+'</li>').join('')+'</ul></article>':'')
  +rows+'</main></html>';

 await fs.writeFile(path.join(dir,'index.html'),html);
 await fs.writeFile(path.join(dir,'junit.xml'),'<?xml version="1.0"?><testsuite name="regression" tests="'+results.length+'" failures="'+results.filter(r=>!['passed','repaired','interrupted'].includes(r.status)).length+'">'+results.map(r=>'<testcase name="'+escape(r.test.id+' '+r.test.title)+'">'+(r.status==='interrupted'?'<skipped message="'+escape(r.error)+'"/>':!['passed','repaired'].includes(r.status)?'<failure message="'+escape(r.error)+'"/>':'')+'</testcase>').join('')+'</testsuite>');
 // Native Allure result files: no dependency on a hosted or commercial service.
 const allure=path.join(dir,'allure-results');await fs.mkdir(allure,{recursive:true});
 for(const [i,r] of results.entries()){
  const allSteps=[];
  for(const a of r.attempts)for(const s of a.steps){
   const attachments=[];
   if(s.screenshot){const name=i+'-'+a.index+'-'+s.id.replace(/[^a-z0-9_-]/gi,'_')+'.png';if(await fs.copyFile(path.join(dir,s.screenshot),path.join(allure,name)).then(()=>true,()=>false))attachments.push({name:'Screenshot',source:name,type:'image/png'});}
   if(s.attachment){const name=i+'-'+a.index+'-'+s.id.replace(/[^a-z0-9_-]/gi,'_')+'-'+path.basename(s.attachment.file);if(await fs.copyFile(path.join(dir,s.attachment.file),path.join(allure,name)).then(()=>true,()=>false))attachments.push({name:'Uploaded test data',source:name,type:'application/octet-stream'});}
   allSteps.push({name:'Attempt '+(a.index+1)+' / '+s.description,status:s.status==='interrupted'?'skipped':s.status,statusDetails:{message:s.error},attachments,parameters:[{name:'expectationId',value:s.expectationId||''},...(s.inputValue!==undefined?[{name:'actualInput',value:s.inputValue}]:[])]});
  }
  await fs.writeFile(path.join(allure,i+'-result.json'),JSON.stringify({uuid:report.id+'-'+i,historyId:r.test.id,name:r.test.title,fullName:r.test.module+'.'+r.test.id,status:r.status==='passed'||r.status==='repaired'?'passed':r.status==='interrupted'?'skipped':r.status==='blocked'?'broken':'failed',statusDetails:{message:r.error},labels:[{name:'suite',value:r.test.module}],steps:allSteps},null,2));
 }
}

const css=`:root{--ink:#17202f;--muted:#5d6878;--line:#e2e6ec;--bad:#b42318;--good:#1f7a4d;--warn:#9a6700}
*{box-sizing:border-box}body{margin:0;font:15px/1.6 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;background:#f3f5f8;color:var(--ink)}
header{padding:36px max(24px,calc(50% - 550px)) 24px;background:#101826;color:#fff}header h1{margin:4px 0;font-size:26px}.eyebrow{margin:0;color:#9fb3ff;font-size:13px;letter-spacing:.08em}header .meta{color:#aab4c3;margin:4px 0 0}
main{max-width:1100px;margin:0 auto;padding:24px}.summary{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin-bottom:20px}
.stat{background:#fff;border-radius:12px;padding:16px 18px;border:1px solid var(--line)}.stat b{display:block;font-size:26px;line-height:1.2}.stat span{display:block;font-weight:600}.stat small{color:var(--muted)}.stat.bad b{color:var(--bad)}.stat.good b{color:var(--good)}.stat.warn b{color:var(--warn)}
article{background:#fff;padding:24px;margin:20px 0;border-radius:12px;border:1px solid var(--line)}article.alert{border-color:#f3c9c4;background:#fff7f6}
.case-h{display:flex;justify-content:space-between;align-items:flex-start;gap:12px}.case-h h2{margin:0;font-size:19px}.meta{color:var(--muted);font-size:13px;margin:4px 0 12px}
.tag{display:inline-block;font-size:12px;padding:2px 9px;border-radius:999px;white-space:nowrap;background:#eef0f4;color:var(--ink)}.t-good{background:#e3f4ea;color:var(--good)}.t-bad{background:#fde8e6;color:var(--bad)}.t-warn{background:#fff4d6;color:var(--warn)}
.verdicts{list-style:none;padding:0;margin:8px 0 16px}.verdicts li{padding:10px 12px;border:1px solid var(--line);border-radius:8px;margin-bottom:8px}.verdicts li .tag{margin-right:8px}.verdicts li p{margin:4px 0 2px}.verdicts li small{color:var(--muted)}
.err{color:var(--bad)}p{white-space:pre-wrap}table{border-collapse:collapse;width:100%;margin-top:8px}td,th{border:1px solid var(--line);padding:10px 12px;text-align:left;vertical-align:top}th{background:#f8fafc;font-size:13px;color:var(--muted)}
img{max-width:360px;width:100%;border:1px solid var(--line);border-radius:6px;margin-top:6px}@media (max-width:600px){main{padding:12px}article{padding:16px}img{max-width:100%}}`;
