// Local captcha recognition (captchaMode "local"): ocr/recognize.py runs ddddocr in the project's .venv-ocr.
import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {runSignal} from './run-control.js';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const script=path.join(root,'ocr','recognize.py');
export const captchaCharsets=['digits','letters','alnum','any'] as const;
// Recognizer charsets also include arithmetic questions, which login settings select with captchaType.
export type RecognizerCharset=CaptchaCharset|'arithmetic';
export type CaptchaCharset=typeof captchaCharsets[number];
export const charsetLabels:Record<CaptchaCharset,string>={digits:'数字',letters:'字母',alnum:'数字和字母',any:'不限'};
const charsetPatterns:Record<CaptchaCharset,RegExp>={digits:/^[0-9]+$/,letters:/^[A-Za-z]+$/,alnum:/^[0-9A-Za-z]+$/,any:/^\S+$/u};
export const localOcrMissing='本地验证码识别环境未安装：请在服务目录执行 npm run setup:ocr';
// Keep in sync with setup-ocr.ts.
export const ocrPython=(env:NodeJS.ProcessEnv=process.env)=>env.OCR_PYTHON||path.join(root,'.venv-ocr',process.platform==='win32'?'Scripts/python.exe':'bin/python');

/** Why a recognized value must not be submitted; undefined when it fits the configured charset and length. */
export function invalidCaptcha(text:string,charset:CaptchaCharset,length?:number):'empty'|'charset'|'length'|undefined{
 if(!text)return 'empty';
 if(!charsetPatterns[charset].test(text))return 'charset';
 const count=[...text].length;if(length?count!==length:count>32)return 'length';
}

type PythonResult={code:number|null;stdout:string;stderr:string};
const lastLine=(text:string)=>text.trim().split('\n').pop()?.slice(0,300)||'无错误输出';
function runPython(args:string[],input:Buffer|undefined,env:NodeJS.ProcessEnv,timeoutMs:number,stop?:AbortSignal){
 return new Promise<PythonResult>((resolve,reject)=>{
  const controller=new AbortController();let timedOut=false,settled=false;
  const timer=setTimeout(()=>{timedOut=true;controller.abort();},timeoutMs);
  const onStop=()=>controller.abort();stop?.addEventListener('abort',onStop,{once:true});
  const finish=(error?:Error,result?:PythonResult)=>{if(settled)return;settled=true;clearTimeout(timer);stop?.removeEventListener('abort',onStop);if(error)reject(error);else resolve(result!);};
  const interrupted=()=>stop?.aborted?(stop.reason instanceof Error?stop.reason:Error('用户停止执行')):timedOut?Error('本地验证码识别超时（'+timeoutMs/1000+' 秒）'):undefined;
  // Pass only what Python needs: the worker environment also carries login and model secrets.
  const childEnv=Object.fromEntries(['PATH','HOME','TMPDIR','TEMP','TMP','SYSTEMROOT','LANG','LC_ALL'].flatMap(k=>env[k]?[[k,env[k]]]:[]));
  const child=spawn(ocrPython(env),['-I',script,...args],{cwd:root,env:childEnv,stdio:['pipe','pipe','pipe'],signal:controller.signal,windowsHide:true});
  let stdout='',stderr='';child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
  child.stdout.on('data',chunk=>{if(stdout.length<65536)stdout+=chunk;});child.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-4000);});
  child.stdin.on('error',()=>{}); // Python may exit before reading the whole image.
  child.on('error',(e:NodeJS.ErrnoException)=>finish(interrupted()||(e.code==='ENOENT'||e.code==='EACCES'?Error(localOcrMissing):Error('无法启动本地验证码识别：'+e.message))));
  child.on('close',code=>finish(interrupted(),{code,stdout,stderr}));
  if(stop?.aborted)onStop();else child.stdin.end(input);
 });
}

/** Recognizes one captcha image. The text is returned to the caller only, never logged. */
export async function recognizeCaptchaLocally(image:Buffer,charset:RecognizerCharset,env:NodeJS.ProcessEnv=process.env){
 const result=await runPython(['--charset',charset],image,env,20000,runSignal());
 if(result.code===3)throw Error(localOcrMissing);
 if(result.code!==0)throw Error('本地验证码识别失败：'+lastLine(result.stderr));
 let text:unknown;try{text=JSON.parse(result.stdout).text;}catch{}
 if(typeof text!=='string')throw Error('本地验证码识别返回格式无效');
 return text.trim();
}

export type LocalOcrStatus={installed:boolean;version?:string;message?:string};
let probe:{at:number;ttl:number;status:Promise<LocalOcrStatus>}|undefined;
/** Runs the recognizer self-test for the settings page; success is cached for 10 minutes, failure for 10 seconds. */
export function localOcrStatus(env:NodeJS.ProcessEnv=process.env):Promise<LocalOcrStatus>{
 if(probe&&Date.now()-probe.at<probe.ttl)return probe.status;
 const current={at:Date.now(),ttl:60000,status:runPython(['--self-test'],undefined,env,60000).then(result=>{
  if(result.code===3)return {installed:false,message:localOcrMissing};
  if(result.code!==0)return {installed:false,message:'本地验证码识别环境自检失败（'+lastLine(result.stderr)+'），请在服务目录重新执行 npm run setup:ocr'};
  const info=JSON.parse(result.stdout);return {installed:true,version:'ddddocr '+info.ddddocr+' · Python '+info.python};
 }).catch(e=>({installed:false,message:String((e as Error).message||e)}))};
 void current.status.then(status=>{current.ttl=status.installed?600000:10000;});
 probe=current;return current.status;
}
