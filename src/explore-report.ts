// HTML report of one AI exploration run: what was found wrong first, then coverage per page with each scenario's
// steps and screenshots. Reports are served sandboxed without scripts, so it is plain HTML and CSS.
import fs from 'node:fs/promises';
import path from 'node:path';
import {escape} from './report.js';
import type {ExploreResult,Problem,PageResult} from './explore.js';

const kindLabels:Record<Problem['kind'],string>={'page-error':'页面错误','http-error':'接口错误','script-error':'脚本报错','error-message':'错误提示','blank':'空白页面','scenario-failed':'场景失败','baseline-drift':'与基线不一致','page-missing':'页面消失','defect':'功能缺陷','undetermined':'待判定','observation':'可疑现象'};
const severe=new Set<Problem['kind']>(['http-error','page-missing','baseline-drift','blank','page-error','defect']);
const scenarioLabels={baseline:'首次记录',passed:'与基线一致',failed:'失败',pending:'待判定',blocked:'被安全规则拦截'};
const pageLabels={ok:'正常',problem:'有问题',unreachable:'打不开',skipped:'未测'};
const actionLabels={tested:'已测',skipped:'跳过',blocked:'已拦截',untested:'未测'};
const minutes=(ms:number)=>ms<60000?Math.round(ms/1000)+' 秒':Math.round(ms/60000)+' 分钟';

export async function writeExploreReport(dir:string,report:{id:string;baseURL:string;createdAt:string;abortedReason?:string;explore?:ExploreResult}){
 const r=report.explore;const rel=(file?:string)=>file?path.relative(dir,file):'';
 const img=(file?:string,alt='截图')=>file?'<a href="'+escape(rel(file))+'"><img loading="lazy" src="'+escape(rel(file))+'" alt="'+escape(alt)+'"></a>':'';
 let body='';
 if(!r){body='<section class="card alert"><h2>探索没有完成</h2><p>'+escape(report.abortedReason||'未知错误')+'</p></section>';}
 else{
  const problems=r.problems.filter(p=>p.kind!=='observation'),observations=r.problems.filter(p=>p.kind==='observation');
  const tested=r.pages.filter(p=>p.status!=='skipped'&&p.status!=='unreachable').length;
  const actions=r.pages.flatMap(p=>p.actions);const testedActions=actions.filter(a=>a.status==='tested').length;
  const scen=r.pages.flatMap(p=>p.scenarios);
  const count=(s:string)=>scen.filter(x=>x.status===s).length;
  body+='<section class="summary">'
   +stat(r.pages.length,'发现页面','已测 '+tested+' 个')
   +stat(problems.length,'发现问题',problems.filter(p=>severe.has(p.kind)).length+' 个严重',problems.length?'bad':'good')
   +stat(scen.length,'测试场景','回归一致 '+count('passed')+' · 首次记录 '+count('baseline'))
   +stat(testedActions+' / '+actions.length,'已测操作入口','只统计已发现的入口')
   +stat(minutes(r.durationMs),'用时',Math.round(r.tokens/1000).toLocaleString()+'K token')
   +'</section>';
  if(report.abortedReason||r.budgetStop)body+='<section class="card alert"><h2>提前结束</h2><p>'+escape(report.abortedReason||r.budgetStop)+'。未测的页面在下方标为「未测」，下次执行时继续。</p></section>';
  body+='<section class="card"><h2>发现的问题 <small>'+problems.length+'</small></h2>'+(problems.length?'<ol class="problems">'+problems.map(p=>'<li class="'+(severe.has(p.kind)?'severe':'')+'"><span class="tag k-'+p.kind+'">'+kindLabels[p.kind]+'</span><b>'+escape(p.pageTitle)+'</b><p>'+escape(p.text)+'</p>'+img(p.evidence,'问题证据')+'</li>').join('')+'</ol>':'<p class="ok">没有发现问题。这只说明已发现的范围内没有报错、接口错误或与基线不一致，不代表业务规则全部正确。</p>')+'</section>';
  if(observations.length)body+='<section class="card"><h2>可疑现象 <small>'+observations.length+'</small></h2><p class="hint">模型在操作中觉得不对劲的地方，没有业务规则支撑，需要人工判断。</p><ul class="problems">'+observations.map(p=>'<li><b>'+escape(p.pageTitle)+'</b><p>'+escape(p.text)+'</p>'+img(p.evidence,'现象截图')+'</li>').join('')+'</ul></section>';
  body+='<section class="card"><h2>页面与覆盖</h2><p class="hint">覆盖只统计本次在菜单里发现的页面和页面上的操作入口，不等于全系统覆盖率。首次记录的场景以当时的实际表现为基线，本身不判定为通过。</p>'+r.pages.map(pageBlock).join('')+'</section>';
  body+='<section class="card"><h2>安全记录</h2><p>本次运行标记：<code>'+escape(r.runTag)+'</code>。新建的数据名称里都带这个标记，只修改或删除带标记的数据。</p>'
   +'<details'+(r.blocked.length?' open':'')+'><summary>被拦截的操作（'+r.blocked.length+'）</summary>'+(r.blocked.length?'<table><tr><th>页面</th><th>操作</th><th>原因</th></tr>'+r.blocked.map(b=>'<tr><td>'+escape(b.page)+'</td><td>'+escape(b.description)+'</td><td>'+escape(b.reason)+'</td></tr>').join('')+'</table>':'<p class="hint">没有操作被拦截。</p>')+'</details>'
   +'<details><summary>写入类请求（'+r.writes.length+'）</summary>'+(r.writes.length?'<table><tr><th>页面</th><th>请求</th><th>状态</th></tr>'+r.writes.map(w=>'<tr><td>'+escape(w.page)+'</td><td><code>'+escape(w.method+' '+w.url)+'</code></td><td>'+w.status+'</td></tr>').join('')+'</table>':'<p class="hint">没有发出写入类请求。</p>')+'</details>'
   +'<details'+(r.cleanup.failed.length?' open':'')+'><summary>清理本次创建的数据：成功 '+r.cleanup.done.length+'，失败 '+r.cleanup.failed.length+'</summary><ul>'+[...r.cleanup.done.map(x=>'<li>已删除 '+escape(x)+'</li>'),...r.cleanup.failed.map(x=>'<li class="bad">未能删除 '+escape(x)+'，请手动处理带 '+escape(r.runTag)+' 标记的数据</li>')].join('')+'</ul></details></section>';
 }
 const html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>AI 自动探索报告</title><style>'+css+'</style><header><p class="eyebrow">AI 自动探索报告</p><h1>'+escape(new URL(report.baseURL).host)+'</h1><p class="meta">'+escape(report.id)+' · '+escape(new Date(report.createdAt).toLocaleString('zh-CN',{hour12:false}))+'</p></header><main>'+body+'</main></html>';
 await fs.writeFile(path.join(dir,'index.html'),html);
 function pageBlock(p:PageResult){
  const bad=r!.problems.filter(x=>x.pageKey===p.key&&x.kind!=='observation').length;
  return '<details class="page"'+(p.status==='problem'||p.status==='unreachable'?' open':'')+'><summary><span class="ps s-'+p.status+'">'+pageLabels[p.status]+'</span><b>'+escape(p.path.join(' / '))+'</b><span class="meta">'+p.scenarios.length+' 个场景 · 入口 '+p.actions.filter(a=>a.status==='tested').length+'/'+p.actions.length+(bad?' · '+bad+' 个问题':'')+(p.tokens?' · '+Math.round(p.tokens/1000)+'K token':'')+'</span></summary>'
   +(p.reason?'<p class="hint">'+escape(p.reason)+'</p>':'')+(p.screenshot?'<div class="shot">'+img(p.screenshot,p.title+' 页面截图')+'</div>':'')
   +p.scenarios.map(s=>'<div class="scenario"><h4><span class="ss s-'+s.status+'">'+scenarioLabels[s.status]+'</span>'+escape(s.title)+(s.new?' <em>新探索</em>':'')+(s.kind==='write'?' <em>写操作</em>':'')+'</h4>'+(s.error?'<p class="bad">'+escape(s.error)+'</p>':'')+(s.checks.length?'<p class="checks">基线检查：'+s.checks.map(escape).join('；')+'</p>':'')
    +'<ol class="steps">'+s.steps.map(st=>'<li class="st-'+escape(st.status)+'"><span>'+escape(st.description)+'</span>'+(st.error?'<small>'+escape(st.error)+'</small>':'')+(st.grounding?'<small>定位已按当前页面重新选择：'+escape(st.grounding)+'</small>':'')+img(st.screenshot,st.description)+'</li>').join('')+'</ol></div>').join('')
   +(p.actions.length?'<details class="actions"><summary>操作入口（'+p.actions.length+'）</summary><table><tr><th>入口</th><th>类型</th><th>状态</th><th>说明</th></tr>'+p.actions.map(a=>'<tr><td>'+escape(a.label)+'</td><td>'+escape(a.role)+'</td><td>'+actionLabels[a.status]+'</td><td>'+escape(a.reason||'')+'</td></tr>').join('')+'</table></details>':'')
   +'</details>';
 }
}
const stat=(value:string|number,label:string,sub:string,tone='')=>'<div class="stat '+tone+'"><b>'+escape(value)+'</b><span>'+escape(label)+'</span><small>'+escape(sub)+'</small></div>';
const css=`:root{--ink:#17202f;--muted:#5d6878;--line:#e2e6ec;--bad:#b42318;--good:#1f7a4d;--warn:#9a6700;--accent:#2b4acb}
*{box-sizing:border-box}body{margin:0;font:15px/1.6 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;background:#f3f5f8;color:var(--ink)}
header{padding:40px max(24px,calc(50% - 540px)) 24px;background:#101826;color:#fff}header h1{margin:4px 0;font-size:28px}.eyebrow{margin:0;color:#9fb3ff;font-size:13px;letter-spacing:.08em}header .meta{color:#aab4c3}
main{max-width:1080px;margin:0 auto;padding:24px}.summary{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin-bottom:20px}
.stat{background:#fff;border-radius:12px;padding:16px 18px;border:1px solid var(--line)}.stat b{display:block;font-size:26px;line-height:1.2}.stat span{display:block;font-weight:600}.stat small{color:var(--muted)}.stat.bad b{color:var(--bad)}.stat.good b{color:var(--good)}
.card{background:#fff;border:1px solid var(--line);border-radius:12px;padding:20px 24px;margin-bottom:20px}.card h2{margin:0 0 12px;font-size:19px}.card h2 small{color:var(--muted);font-weight:500}.alert{border-color:#f3c9c4;background:#fff7f6}
.hint{color:var(--muted);font-size:14px}.ok{color:var(--good)}.bad{color:var(--bad)}code{font:13px ui-monospace,Menlo,monospace;background:#f1f3f6;padding:1px 5px;border-radius:4px;word-break:break-all}
.problems{padding-left:20px}.problems li{margin-bottom:14px}.problems li p{margin:2px 0 6px}.problems li.severe b{color:var(--bad)}
.tag{display:inline-block;font-size:12px;padding:1px 8px;border-radius:999px;background:#eef0f4;margin-right:8px}.k-http-error,.k-page-missing,.k-baseline-drift,.k-blank,.k-page-error{background:#fde8e6;color:var(--bad)}.k-defect{background:#fde8e6;color:var(--bad)}.k-undetermined{background:#fff4d6;color:var(--warn)}
img{display:block;max-width:360px;width:100%;border:1px solid var(--line);border-radius:6px;margin:6px 0}
details.page{border-top:1px solid var(--line);padding:10px 0}details.page>summary{cursor:pointer;display:flex;flex-wrap:wrap;gap:10px;align-items:baseline}details.page>summary .meta{color:var(--muted);font-size:13px}
.ps,.ss{font-size:12px;padding:1px 8px;border-radius:999px;background:#eef0f4;white-space:nowrap}.s-ok,.s-passed{background:#e3f4ea;color:var(--good)}.s-problem,.s-failed,.s-unreachable{background:#fde8e6;color:var(--bad)}.s-pending,.s-blocked{background:#fff4d6;color:var(--warn)}.s-baseline{background:#e8edff;color:var(--accent)}
.scenario{margin:12px 0 12px 12px;padding-left:14px;border-left:3px solid var(--line)}.scenario h4{margin:0 0 4px;display:flex;gap:8px;align-items:baseline;flex-wrap:wrap}.scenario em{font-style:normal;font-size:12px;color:var(--muted)}
.checks{font-size:14px;color:var(--muted)}.steps{padding-left:20px;display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px 16px;list-style-position:inside}.steps li{margin:0}.steps img{max-width:100%}.steps small{display:block;color:var(--muted)}.steps li.st-failed>span,.steps li.st-failed small{color:var(--bad)}.steps li.st-blocked>span{color:var(--warn)}
table{border-collapse:collapse;width:100%;font-size:14px;margin:8px 0}td,th{border-bottom:1px solid var(--line);padding:6px 8px;text-align:left;vertical-align:top}details summary{cursor:pointer}.actions{margin:8px 0 0 12px}
@media (max-width:600px){main{padding:12px}.card{padding:16px}header h1{font-size:22px}img{max-width:100%}}`;
