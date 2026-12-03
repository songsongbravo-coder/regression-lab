// Playwright Test Agents (planner / generator / healer) for the AI 助手.
// Each project gets its own Playwright workspace under platform-data/playwright/<project>: a config pointing at the
// project's address, a seed test that restores the logged-in state, plans in specs/ and generated tests in tests/.
// The agents' instructions are Playwright's own agent definitions; the browser and test runner are Playwright's
// test MCP server, started per conversation with a whitelisted tool set.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
import ts from 'typescript';

export type AgentMode='chat'|'planner'|'generator'|'healer';
export const agentModes:AgentMode[]=['chat','planner','generator','healer'];
const require=createRequire(import.meta.url);
export const playwrightRoot=path.dirname(require.resolve('@playwright/test/package.json'));
const modulesDir=path.resolve(playwrightRoot,'..','..');
const cli=path.join(playwrightRoot,'cli.js');
const agentDir=path.join(path.dirname(require.resolve('playwright/package.json')),'lib','agents');

// Browser tools that can reach the page; the rest of the test MCP (cookies, storage, routes, run_code, evaluate,
// video, tracing, tabs, config, annotate) stays off. Write tools are wrapped by the platform before the model sees them.
const browserTools=['browser_snapshot','browser_click','browser_type','browser_fill_form','browser_select_option','browser_check','browser_uncheck','browser_press_key','browser_hover',
 'browser_navigate','browser_navigate_back','browser_wait_for','browser_handle_dialog','browser_verify_element_visible','browser_verify_text_visible','browser_verify_list_visible','browser_verify_value',
 'browser_generate_locator','browser_find','browser_console_messages','browser_network_requests','browser_take_screenshot'];
export const modeTools:Record<Exclude<AgentMode,'chat'>,string[]>={
 planner:['planner_setup_page','planner_save_plan',...browserTools.filter(n=>!n.startsWith('browser_verify')&&n!=='browser_generate_locator')],
 generator:['generator_setup_page','generator_read_log','generator_write_test','test_run',...browserTools],
 healer:['test_list','test_run','test_debug','browser_snapshot','browser_generate_locator','browser_console_messages','browser_network_requests','browser_find','browser_take_screenshot'],
};
export const modeNames:Record<AgentMode,string>={chat:'自由对话',planner:'生成测试计划',generator:'生成测试脚本',healer:'修复失败脚本'};

/** Instruction text of Playwright's own agent definition (playwright-test-<mode>.agent.md), front matter removed. */
export async function agentInstructions(mode:Exclude<AgentMode,'chat'>){
 const raw=await fs.readFile(path.join(agentDir,'playwright-test-'+mode+'.agent.md'),'utf8');
 return raw.replace(/^---\n[\s\S]*?\n---\n/,'').replace(/<example>[\s\S]*?<\/example>/g,'').trim();
}

export type Workspace={dir:string;config:string;seed:string;specs:string;tests:string;state:string};
export function workspace(dataDir:string,projectId:string):Workspace{
 const dir=path.join(dataDir,'playwright',projectId);
 return {dir,config:path.join(dir,'playwright.config.ts'),seed:path.join(dir,'tests','seed.spec.ts'),specs:path.join(dir,'specs'),tests:path.join(dir,'tests'),state:path.join(dir,'.auth','state.json')};
}
const q=JSON.stringify;
/**
 * Writes the project's config and seed. The browser goes through a proxy that does not exist, with the system under
 * test as the only bypass, so a page outside it never loads, the same way Playwright MCP's --allowed-origins works.
 */
/** The page the app shows after logging in (saved next to the login state), or undefined. */
export async function startPage(w:Workspace){try{const v=JSON.parse(await fs.readFile(path.join(path.dirname(w.state),'start.json'),'utf8')).url;return typeof v==='string'&&/^https?:/.test(v)?v:undefined;}catch{return undefined;}}
export async function saveStartPage(w:Workspace,url:string){await fs.mkdir(path.dirname(w.state),{recursive:true});await fs.writeFile(path.join(path.dirname(w.state),'start.json'),JSON.stringify({url}));}
/** A project's address is often its login page. With a saved login the scripts start where the app lands after
 * logging in, so the seed and relative page.goto('/…') never open the login page again. */
const loginPath=/\/(login|signin|sign-in|auth)(\/|$|\?|#)/i;
export async function prepareWorkspace(w:Workspace,baseURL:string,opts:{anySite?:boolean}={}){
 const host=new URL(baseURL).hostname;
 const landed=await startPage(w);const hasState=await fs.stat(w.state).then(()=>true,()=>false);
 const start=hasState&&landed&&new URL(landed).hostname===host?landed:baseURL;
 if(hasState&&start===baseURL&&loginPath.test(new URL(baseURL).pathname+'/'))baseURL=new URL('/',baseURL).href;else if(start!==baseURL)baseURL=new URL('/',start).href;
 await fs.mkdir(path.join(w.tests,'generated'),{recursive:true});await fs.mkdir(w.specs,{recursive:true});await fs.mkdir(path.dirname(w.state),{recursive:true});
 // The config and tests import @playwright/test: resolve it from the platform's own node_modules.
 const link=path.join(w.dir,'node_modules');if(await fs.readlink(link).catch(()=>'')!==modulesDir){await fs.rm(link,{force:true,recursive:false}).catch(()=>{});await fs.symlink(modulesDir,link,'dir');}
 await fs.writeFile(path.join(w.dir,'package.json'),'{"private":true,"type":"module"}\n');
 const config=`// Written by Regression Lab for this project; regenerated before each agent run.
import {defineConfig} from '@playwright/test';
import fs from 'node:fs';
const state=${q(w.state)};
export default defineConfig({
 testDir:'tests',outputDir:'test-results',timeout:60000,expect:{timeout:8000},workers:1,
 reporter:[['line'],['json',{outputFile:'last-run.json'}]],
 use:{baseURL:${q(baseURL)},viewport:{width:1440,height:900},storageState:fs.existsSync(state)?state:undefined,trace:'retain-on-failure',screenshot:'only-on-failure',
${opts.anySite?'':`  proxy:{server:'http://127.0.0.1:9',bypass:${q(host)}},
`} },
});
`;
 await fs.writeFile(w.config,config);
 const seed=`import { test, expect } from '@playwright/test';

// The platform saves the logged-in state before each agent run, so tests start already logged in.
test.describe('Regression Lab', () => {
  test('seed', async ({ page }) => {
    await page.goto(${q(start===landed?start:baseURL)});
  });
});
`;
 if(await fs.readFile(w.seed,'utf8').catch(()=>'')!==seed)await fs.writeFile(w.seed,seed);
}

/** Generated tests may only drive the page with Playwright: no imports beyond @playwright/test, no Node APIs, no eval. */
export function checkTest(code:string):string|undefined{
 if(code.length>200000)return '测试代码过长';
 const src=ts.createSourceFile('t.ts',code,ts.ScriptTarget.ES2022,true,ts.ScriptKind.TS);
 const bad=new Set(['require','process','eval','Function','globalThis','child_process','fs','__dirname','__filename','module','exports','Deno','Bun','import','request','browser','playwright','context']);
 let problem:string|undefined;
 const visit=(n:ts.Node)=>{
  if(problem)return;
  if(ts.isImportDeclaration(n)){const m=(n.moduleSpecifier as ts.StringLiteral).text;if(m!=='@playwright/test')problem='只允许从 @playwright/test 导入，发现 '+m;}
  else if(ts.isImportEqualsDeclaration(n)||ts.isExportAssignment(n))problem='不允许 import = / export =';
  else if(ts.isCallExpression(n)&&n.expression.kind===ts.SyntaxKind.ImportKeyword)problem='不允许动态 import';
  else if(ts.isIdentifier(n)&&bad.has(n.text)&&!(ts.isPropertyAccessExpression(n.parent)&&n.parent.name===n)&&!(ts.isPropertyAssignment(n.parent)&&n.parent.name===n))problem='不允许使用 '+n.text;
  else if(ts.isPropertyAccessExpression(n)&&['evaluate','evaluateAll','evaluateHandle','addInitScript','exposeFunction','exposeBinding','route','routeFromHAR','request','context','setExtraHTTPHeaders','addCookies','storageState','waitForFunction','$eval','$$eval','use','newContext','newPage','launch','connect','connectOverCDP','constructor','__proto__','prototype'].includes(n.name.text))problem='不允许调用 '+n.name.text+'()';
  else if(ts.isElementAccessExpression(n)&&!ts.isNumericLiteral(n.argumentExpression))problem='不允许用 [] 动态访问属性（数组下标除外）';
  ts.forEachChild(n,visit);
 };
 visit(src);
 if(!problem&&!/\btest\s*\(/.test(code))problem='文件里没有 test()';
 return problem;
}
/** tests/generated/<name>.spec.ts only. */
export function testPath(w:Workspace,fileName:string){
 const base=path.basename(String(fileName).replace(/\\/g,'/')).replace(/[^\w一-龥.-]+/g,'-').replace(/^-+|-+$/g,'');
 const name=(base.replace(/(\.spec)?\.(ts|js)$/i,'')||'test').slice(0,80)+'.spec.ts';
 return {abs:path.join(w.tests,'generated',name),rel:'tests/generated/'+name};
}
export function specPath(w:Workspace,fileName:string){
 const base=path.basename(String(fileName||'plan')).replace(/[^\w一-龥.-]+/g,'-').replace(/\.md$/i,'').replace(/^-+|-+$/g,'')||'plan';
 return {abs:path.join(w.specs,base.slice(0,80)+'.md'),rel:'specs/'+base.slice(0,80)+'.md'};
}

export type ScriptInfo={name:string;file:string;tests:string[];updatedAt:string;bytes:number;last?:{status:'passed'|'failed'|'flaky'|'skipped';at:string;ms:number;error?:string}};
export type PlanInfo={name:string;file:string;updatedAt:string;bytes:number};
async function list(dir:string,ext:string){try{return (await fs.readdir(dir)).filter(n=>n.endsWith(ext)).sort();}catch{return [];}}
export async function listScripts(w:Workspace):Promise<ScriptInfo[]>{
 const results=await readResults(w);
 return Promise.all((await list(path.join(w.tests,'generated'),'.spec.ts')).map(async name=>{const f=path.join(w.tests,'generated',name);const [st,code]=await Promise.all([fs.stat(f),fs.readFile(f,'utf8')]);
  return {name,file:'tests/generated/'+name,tests:[...code.matchAll(/\btest\(\s*(['"`])((?:(?!\1).)*)\1/g)].map(m=>m[2]),updatedAt:st.mtime.toISOString(),bytes:st.size,last:results['tests/generated/'+name]};}));
}
export async function listPlans(w:Workspace):Promise<PlanInfo[]>{
 return Promise.all((await list(w.specs,'.md')).map(async name=>{const st=await fs.stat(path.join(w.specs,name));return {name,file:'specs/'+name,updatedAt:st.mtime.toISOString(),bytes:st.size};}));
}
const resultsFile=(w:Workspace)=>path.join(w.dir,'results.json');
async function readResults(w:Workspace):Promise<Record<string,NonNullable<ScriptInfo['last']>>>{try{return JSON.parse(await fs.readFile(resultsFile(w),'utf8'));}catch{return {};}}

/** Folds Playwright's JSON report into one status per file and remembers it next to the scripts. */
export async function recordRun(w:Workspace){
 let report:any;try{report=JSON.parse(await fs.readFile(path.join(w.dir,'last-run.json'),'utf8'));}catch{return [];}
 const per=new Map<string,{status:string;ms:number;error?:string}>();
 const walk=(suite:any)=>{for(const s of suite.specs||[]){const m=/(?:^|\/)generated\/([^/]+\.spec\.ts)$/.exec(String(s.file).split(path.sep).join('/'));const file=m?'tests/generated/'+m[1]:'';if(!file)continue;
  for(const t of s.tests||[]){const r=t.results?.at(-1);const status=t.status==='expected'?'passed':t.status==='flaky'?'flaky':t.status==='skipped'?'skipped':'failed';
   const cur=per.get(file)||{status:'passed',ms:0};cur.ms+=r?.duration||0;if(status==='failed'||(status==='flaky'&&cur.status==='passed')||(status==='skipped'&&cur.status==='passed'))cur.status=status;
   const err=r?.errors?.[0]?.message||r?.error?.message;if(err&&!cur.error)cur.error=String(err).replace(/\u001b\[[0-9;]*m/g,'').split('\n').slice(0,3).join(' ').slice(0,300);per.set(file,cur);}}
  for(const c of suite.suites||[])walk(c);};
 for(const s of report.suites||[])walk(s);
 const all=await readResults(w);const at=new Date().toISOString();
 for(const [file,v] of per)if(file.startsWith('tests/generated/'))all[file]={status:v.status as any,at,ms:v.ms,error:v.error};
 await fs.writeFile(resultsFile(w),JSON.stringify(all,null,1));
 return [...per].filter(([f])=>f.startsWith('tests/generated/')).map(([file,v])=>({file,...v}));
}

/** Runs generated tests with the Playwright CLI in the project workspace; resolves with the line reporter output. */
export function runTests(w:Workspace,files:string[],signal?:AbortSignal,env:NodeJS.ProcessEnv={}):Promise<{code:number;output:string}>{
 return new Promise((resolve,reject)=>{
  const args=[cli,'test','-c',w.config,...files];
  const child=spawn(process.execPath,args,{cwd:w.dir,env:{PATH:process.env.PATH,HOME:process.env.HOME,...env,PLAYWRIGHT_FORCE_TTY:'0',FORCE_COLOR:'0',CI:'1'},stdio:['ignore','pipe','pipe']});
  let out='';const add=(b:Buffer)=>{out+=b.toString();if(out.length>200000)out=out.slice(-150000);};child.stdout.on('data',add);child.stderr.on('data',add);
  const stop=()=>child.kill('SIGTERM');signal?.addEventListener('abort',stop,{once:true});
  child.on('error',reject);child.on('close',code=>{signal?.removeEventListener('abort',stop);resolve({code:code??1,output:out.replace(/\u001b\[[0-9;]*m/g,'')});});
 });
}
export const testMCPArgs=(w:Workspace)=>[cli,'run-test-mcp-server','--headless','-c',w.config];

/** Status per generated file from a line-reporter run (the test MCP's test_run output). */
export async function recordOutput(w:Workspace,output:string){
 const per=new Map<string,{status:'passed'|'failed'|'skipped';ms:number;error?:string}>();
 for(const m of output.matchAll(/^\s*(✓|✘|-|ok|x)\s+\d+\s+(?:\[id=[^\]]+\]\s+)?(tests\/generated\/[^:\s]+):\d+:\d+ › .*?(?:\((\d+(?:\.\d+)?)(ms|s|m)\))?\s*$/gm)){
  const status=m[1]==='✓'||m[1]==='ok'?'passed':m[1]==='-'?'skipped':'failed';const ms=m[3]?Number(m[3])*(m[4]==='s'?1000:m[4]==='m'?60000:1):0;
  const cur=per.get(m[2])||{status:'passed',ms:0};cur.ms+=ms;if(status==='failed'||(status==='skipped'&&cur.status==='passed'))cur.status=status;per.set(m[2],cur);}
 if(!per.size)return [];
 const firstError=/Error: (.+)/.exec(output)?.[1]?.slice(0,300);
 const all=await readResults(w);const at=new Date().toISOString();
 for(const [file,v] of per)all[file]={...v,at,error:v.status==='failed'?firstError:undefined};
 await fs.writeFile(resultsFile(w),JSON.stringify(all,null,1));
 return [...per].map(([file,v])=>({file,...v}));
}
/** A config for running the scripts elsewhere: no proxy, no saved login, address overridable with BASE_URL. */
export function portableConfig(baseURL:string){
 return `import {defineConfig} from '@playwright/test';
import fs from 'node:fs';
// Exported from Regression Lab. Run: npx playwright test   (another address: BASE_URL=http://... npx playwright test)
// If the system needs login, save a logged-in state to .auth/state.json first (npx playwright codegen --save-storage=.auth/state.json <address>).
export default defineConfig({
 testDir:'tests',timeout:60000,expect:{timeout:8000},workers:1,reporter:[['list'],['html',{open:'never'}]],
 use:{baseURL:process.env.BASE_URL||${q(baseURL)},viewport:{width:1440,height:900},storageState:fs.existsSync('.auth/state.json')?'.auth/state.json':undefined,trace:'retain-on-failure',screenshot:'only-on-failure'},
});
`;
}

// ---------- Case scripts (one Playwright test per case) ----------
// A case's automation is tests/generated/case-<id>.spec.ts. Every step is test.step('中文描述', …); assertion steps
// start with 「断言」 and name the expectation id they check (E1, E2…). An expectation that can only be judged by
// looking (colour, icon, layout) is a step titled 「断言 E2（需人工确认）…」 with no expect in it.
export type SpecStep={id:string;kind:'operation'|'assertion';text:string;expectationId?:string;manual?:boolean};
/** The file of a case's script: tests/generated/case-<id>.spec.ts, id made file-safe. */
export function caseSpecPath(w:Workspace,caseId:string){
 const base='case-'+String(caseId).replace(/[^\w一-龥-]+/g,'-').replace(/^-+|-+$/g,'').slice(0,70);return testPath(w,base);
}
/** Top-level test.step titles of a spec, in order, read from the syntax tree (never by running it). */
export function specSteps(code:string,expectationIds:string[]=[]):SpecStep[]{
 const src=ts.createSourceFile('t.ts',code,ts.ScriptTarget.ES2022,true,ts.ScriptKind.TS);const out:SpecStep[]=[];
 const isStep=(n:ts.Node):n is ts.CallExpression=>ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&n.expression.name.text==='step'&&ts.isIdentifier(n.expression.expression)&&n.expression.expression.text==='test';
 const visit=(n:ts.Node,depth:number)=>{
  if(isStep(n)){const a=n.arguments[0];const text=a&&(ts.isStringLiteral(a)||ts.isNoSubstitutionTemplateLiteral(a))?a.text:'';
   if(depth===0&&text){const assertion=/^\s*断言/.test(text);const ids=[...text.matchAll(/\bE\d+\b/g)].map(m=>m[0]);const eid=ids.find(x=>expectationIds.includes(x))||ids[0];
    out.push({id:'s'+(out.length+1),kind:assertion?'assertion':'operation',text:text.trim(),expectationId:assertion?eid:undefined,manual:assertion&&/需人工确认/.test(text)||undefined});}
   ts.forEachChild(n,c=>visit(c,depth+1));return;}
  ts.forEachChild(n,c=>visit(c,depth));};
 visit(src,0);return out;
}
/** Problems that make a written case script unacceptable: unsafe code, an expectation with no assertion step, an
 * assertion step without expect (unless marked 需人工确认), or — when healing — assertion steps changed. */
export function checkCaseSpec(code:string,expectationIds:string[],previous?:string):string|undefined{
 const base=checkTest(code);if(base)return base;
 const steps=specSteps(code,expectationIds);if(!steps.length)return '没有 test.step：每一步都要写成 test.step(\'中文描述\', async () => { … })';
 if(!steps.some(s=>s.kind==='operation'))return '至少要有一个操作步骤';
 const covered=new Set(steps.filter(s=>s.kind==='assertion').map(s=>s.expectationId));const missing=expectationIds.filter(id=>!covered.has(id));
 if(missing.length)return '这些预期没有对应的断言步骤：'+missing.join('、')+'（断言步骤标题以「断言 Ex」开头）';
 // Each automated assertion step must contain an expect(); a manual one must not pretend to check.
 const src=ts.createSourceFile('t.ts',code,ts.ScriptTarget.ES2022,true,ts.ScriptKind.TS);let problem:string|undefined;
 const visit=(n:ts.Node)=>{if(problem)return;
  if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&n.expression.name.text==='step'&&ts.isIdentifier(n.expression.expression)&&n.expression.expression.text==='test'){
   const a=n.arguments[0];const title=a&&(ts.isStringLiteral(a)||ts.isNoSubstitutionTemplateLiteral(a))?a.text:'';
   if(/^\s*断言/.test(title)){const body=n.arguments[1]?n.arguments[1].getText(src):'';const hasExpect=/\bexpect\s*(\.\s*soft\s*)?\(/.test(body);
    if(/需人工确认/.test(title)){if(hasExpect)problem='「'+title.slice(0,40)+'」标了需人工确认，就不要再写 expect';}
    else if(!hasExpect)problem='断言步骤「'+title.slice(0,40)+'」里没有 expect()';}}
  ts.forEachChild(n,visit);};
 visit(src);if(problem)return problem;
 // Values that change on their own (relative times, dates, counters) make a script fail tomorrow: never asserted.
 const volatile=volatileAssertion(code);if(volatile)return volatile;
 if(previous!==undefined){const was=assertionSignature(previous);const now=assertionSignature(code);
  if(was&&was!==now)return '修复时不能改断言：断言步骤的标题、数量、顺序，以及每个 expect 的判断方式和期望值都要和原来一致，只能改定位和等待';}
 return undefined;
}
/** An expect() whose expected text or locator text is a relative time, a date or time, or an "x/y" counter. */
function volatileAssertion(code:string){
 const src=ts.createSourceFile('t.ts',code,ts.ScriptTarget.ES2022,true,ts.ScriptKind.TS);let found:string|undefined;
 const bad=/^\s*(\d+\s*(秒|分钟|小时|天|周|个月|年)前|刚刚|昨天|前天|今天|\d{1,4}\s*\/\s*\d{1,4}|\d{4}[-/年]\d{1,2}[-/月]\d{1,2}|\d{1,2}:\d{2}(:\d{2})?)\s*$/;
 const strings=(n:ts.Node,out:string[])=>{if(ts.isStringLiteral(n)||ts.isNoSubstitutionTemplateLiteral(n))out.push(n.text);ts.forEachChild(n,c=>strings(c,out));};
 const visit=(n:ts.Node)=>{if(found)return;
  if(ts.isCallExpression(n)&&ts.isIdentifier(n.expression)&&n.expression.text==='expect'){
   // The whole assertion statement: expect(locator).matcher(value).
   let stmt:ts.Node=n;while(stmt.parent&&!ts.isExpressionStatement(stmt.parent)&&!ts.isBlock(stmt.parent))stmt=stmt.parent;
   const out:string[]=[];strings(stmt,out);const hit=out.find(x=>bad.test(x));
   if(hit)found='断言里写了会变的值「'+hit.trim()+'」（相对时间、日期或计数）：改成检查测试自己新建的数据，或者只检查列表不为空';}
  ts.forEachChild(n,visit);};
 visit(src);return found;
}
/** What an assertion step checks, without its locators: step titles plus each matcher with its expected values
 * (toContainText('标题重命名'), toHaveCount(3), not.toBeVisible()…). A healer may re-point locators, never change these. */
function assertionSignature(code:string){
 const src=ts.createSourceFile('t.ts',code,ts.ScriptTarget.ES2022,true,ts.ScriptKind.TS);const parts:string[]=[];
 const matchers=(n:ts.Node,out:string[])=>{if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&/^to[A-Z]/.test(n.expression.name.text)){
   let chain=n.expression.expression;const mods:string[]=[];while(ts.isPropertyAccessExpression(chain)){mods.unshift(chain.name.text);chain=chain.expression;}
   if(ts.isCallExpression(chain)&&ts.isIdentifier(chain.expression)&&chain.expression.text==='expect')out.push([...mods,n.expression.name.text].join('.')+'('+n.arguments.map(x=>x.getText(src).replace(/\s+/g,'')).join(',')+')');}
  ts.forEachChild(n,c=>matchers(c,out));};
 const visit=(n:ts.Node)=>{if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&n.expression.name.text==='step'&&ts.isIdentifier(n.expression.expression)&&n.expression.expression.text==='test'){
   const a=n.arguments[0];const title=a&&(ts.isStringLiteral(a)||ts.isNoSubstitutionTemplateLiteral(a))?a.text:'';
   if(/^\s*断言/.test(title)){const m:string[]=[];if(n.arguments[1])matchers(n.arguments[1],m);parts.push(title.trim()+' => '+m.join(' ; '));return;}}
  ts.forEachChild(n,visit);};
 visit(src);return parts.join('\n');
}
/**
 * A copy of a confirmed case script for one regression run: each top-level test.step leaves a screenshot attached as
 * 「rl-shot:<n>」, so the report has one picture per step. The copy is platform code written next to the original; the
 * original is never changed.
 */
export function instrumentSpec(code:string){
 const helper=`let __rlPage: any; let __rlN = 0;
test.beforeEach(async ({ page }) => { __rlPage = page; __rlN = 0; });
const __rlStep = (title: string, body: () => Promise<unknown>) => test.step(title, async () => {
  const n = ++__rlN;
  try { return await body(); }
  finally { try { const file = test.info().outputPath('rl-shot-' + n + '.png'); await __rlPage.screenshot({ path: file, fullPage: true }); await test.info().attach('rl-shot:' + n, { path: file, contentType: 'image/png' }); } catch {} }
});
`;
 const src=ts.createSourceFile('t.ts',code,ts.ScriptTarget.ES2022,true,ts.ScriptKind.TS);const edits:number[]=[];
 // Only top-level steps (the ones the report lists) take a picture.
 const visit=(n:ts.Node,depth:number)=>{if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&n.expression.name.text==='step'&&ts.isIdentifier(n.expression.expression)&&n.expression.expression.text==='test'){if(depth===0)edits.push(n.expression.getStart(src));ts.forEachChild(n,c=>visit(c,depth+1));return;}ts.forEachChild(n,c=>visit(c,depth));};
 visit(src,0);let out=code;for(const at of edits.sort((a,b)=>b-a))out=out.slice(0,at)+'__rlStep'+out.slice(at+'test.step'.length);
 const imp=[...src.statements].filter(ts.isImportDeclaration).at(-1);const cut=imp?imp.getEnd():0;
 return out.slice(0,cut)+'\n'+helper+out.slice(cut);
}
/** Config for one regression run: its own JSON report and output folder, so runs and assistant work never mix. */
export async function runConfig(w:Workspace,baseURL:string,runId:string,opts:{anySite?:boolean}={}){
 const host=new URL(baseURL).hostname;const landed=await startPage(w);
 if(landed&&new URL(landed).hostname===host)baseURL=new URL('/',landed).href;else if(loginPath.test(new URL(baseURL).pathname+'/'))baseURL=new URL('/',baseURL).href;const file=path.join(w.dir,'run-'+runId+'.config.ts');
 await fs.writeFile(file,`import {defineConfig} from '@playwright/test';
import fs from 'node:fs';
const state=${q(w.state)};
export default defineConfig({
 testDir:'tests/runs/${runId}',outputDir:'test-results/runs/${runId}',timeout:120000,expect:{timeout:10000},workers:1,
 reporter:[['line'],['json',{outputFile:'runs/${runId}.json'}]],
 use:{baseURL:${q(baseURL)},viewport:{width:1440,height:900},storageState:fs.existsSync(state)?state:undefined,trace:'retain-on-failure',screenshot:'only-on-failure',
${opts.anySite?'':`  proxy:{server:'http://127.0.0.1:9',bypass:${q(host)}},\n`} },
});
`);
 return file;
}
export function runSpecs(w:Workspace,config:string,signal?:AbortSignal){
 return new Promise<{code:number;output:string}>((resolve,reject)=>{
  const child=spawn(process.execPath,[cli,'test','-c',config],{cwd:w.dir,env:{PATH:process.env.PATH,HOME:process.env.HOME,PLAYWRIGHT_FORCE_TTY:'0',FORCE_COLOR:'0',CI:'1'},stdio:['ignore','pipe','pipe']});
  let out='';const add=(b:Buffer)=>{out+=b.toString();if(out.length>200000)out=out.slice(-150000);};child.stdout.on('data',add);child.stderr.on('data',add);
  const stop=()=>child.kill('SIGTERM');signal?.addEventListener('abort',stop,{once:true});
  child.on('error',reject);child.on('close',code=>{signal?.removeEventListener('abort',stop);resolve({code:code??1,output:out.replace(/\u001b\[[0-9;]*m/g,'')});});
 });
}
