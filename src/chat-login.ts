// Login for AI 助手 conversations that are not tied to a project. The user fills a form (address, account, password);
// the model only sees that a login exists. A captcha is read by the vision model; when that fails or is refused, the
// captcha picture is shown in the conversation and the user types the code.
import type {Page,Locator} from '@playwright/test';
import {readCaptchaImage,refreshCaptcha} from './captcha.js';
import {askJSON} from './model.js';
import {parseArithmetic} from './arithmetic.js';

export type ChatLogin={url:string;username:string;password:string;captcha:'auto'|'none'|'manual'};
export type LoginEvents={
 /** Shows the captcha image to the user and waits for the typed code (undefined when they cancel or stop). */
 askCode:(image:Buffer,why:string)=>Promise<string|undefined>;
 note:(text:string)=>void;
};

const account='input[autocomplete="username"],input[placeholder*="账号"],input[placeholder*="用户名"],input[name="username"],input[name="account"],input[type="email"],input[placeholder*="邮箱"],input[placeholder*="手机"],input[placeholder*="account" i],input[placeholder*="user" i],input[type="text"]';
const captchaInput='input[placeholder*="验证码"],input[placeholder*="captcha" i],input[name*="captcha" i],input[id*="captcha" i],input[name*="verify" i],input[id*="verify" i],input[placeholder*="校验码"]';
const captchaImage=['img[alt*="captcha" i],img[alt*="验证码"]','img[src*="captcha" i],img[class*="captcha" i],img[id*="captcha" i],canvas[class*="captcha" i]','img[src^="data:image"]'];
const submit='button[type="submit"],button:has-text("登录"),button:has-text("登 录"),button:has-text("Log in"),button:has-text("Sign in"),input[type="submit"]';

async function visible(page:Page,selectors:string[],ms=4000):Promise<Locator|undefined>{
 const end=Date.now()+ms;
 while(Date.now()<end){for(const s of selectors)for(const el of await page.locator(s).all())if(await el.isVisible().catch(()=>false))return el;await page.waitForTimeout(150);}
}

/** Reads a captcha with the vision model: plain characters, or an arithmetic question the platform answers. */
export async function readCaptchaWithModel(bytes:Buffer,env:NodeJS.ProcessEnv):Promise<{code?:string;why?:string}>{
 const modelEnv={MODEL_BASE_URL:env.MIDSCENE_MODEL_BASE_URL,MODEL_NAME:env.MIDSCENE_MODEL_NAME,MODEL_API_KEY:env.MIDSCENE_MODEL_API_KEY,MODEL_TIMEOUT_MS:env.MIDSCENE_MODEL_TIMEOUT||'60000'};
 if(!modelEnv.MODEL_BASE_URL||!modelEnv.MODEL_NAME)return {why:'没有配置视觉模型'};
 try{
  const raw:any=await askJSON('This image is a login verification code. If it shows an arithmetic question such as "6 - 2 = ?", return the question exactly as shown in "text" and set "arithmetic" true, without solving it. Otherwise return the characters in order, preserving case, with "arithmetic" false. Return JSON {"text":"...","arithmetic":boolean} only.',['data:image/png;base64,'+bytes.toString('base64')],modelEnv);
  const text=typeof raw?.text==='string'?raw.text.trim():'';
  if(!text||text.length>32)return {why:'模型没有读出验证码'};
  if(raw.arithmetic||/[=＝?？]/.test(text)){const q=parseArithmetic(text,1)||parseArithmetic(text,2);return q?{code:String(q.answer)}:{why:'模型读出的算式无法计算'};}
  if(/\s/.test(text))return {why:'模型读出的验证码含空格'};
  return {code:text};
 }catch(e){const m=String((e as Error).message||e);
  // A refusal ("I can't help solve CAPTCHAs") or prose instead of JSON: the model did not read it.
  if(e instanceof SyntaxError||/JSON/.test(m))return {why:'模型没有读出验证码（可能拒绝识别验证码）'};
  return {why:'模型识别失败：'+m.split('\n')[0].slice(0,120)};}
}

/**
 * Opens the login page, fills account and password, handles a captcha and submits. Throws with a short reason
 * when the page has no login form or the login is refused; the password is never part of an error message.
 */
export async function chatLogin(page:Page,login:ChatLogin,env:NodeJS.ProcessEnv,events:LoginEvents){
 await page.goto(login.url,{waitUntil:'domcontentloaded',timeout:30000});
 const pwd=await visible(page,['input[type="password"]'],10000);if(!pwd)throw Error('登录页上没有找到密码输入框');
 const user=await visible(page,[account]);if(!user)throw Error('登录页上没有找到账号输入框');
 const button=await visible(page,[submit]);if(!button)throw Error('登录页上没有找到登录按钮');
 await user.fill(login.username);await pwd.fill(login.password);
 const codeBox=login.captcha==='none'?undefined:await visible(page,[captchaInput],2500);
 const image=codeBox?await visible(page,captchaImage,2500):undefined;
 for(let attempt=0;attempt<3;attempt++){
  if(codeBox){
   let code:string|undefined;let why='';let shot:Buffer;
   if(image){const original=await readCaptchaImage(image);shot=original.bytes;
    if(login.captcha!=='manual'){const r=await readCaptchaWithModel(original.bytes,env);code=r.code;why=r.why||'';}
    else why='已设置为手动输入';}
   else{shot=await codeBox.screenshot().catch(()=>Buffer.alloc(0));why='没有找到验证码图片';}
   if(!code){code=await events.askCode(shot,why);if(!code)throw Error('没有输入验证码，已停止登录');}
   await codeBox.fill(code);
  }
  await button.click({timeout:10000});
  const gone=await pwd.waitFor({state:'hidden',timeout:15000}).then(()=>true,()=>false);
  if(gone){await page.waitForLoadState('domcontentloaded',{timeout:10000}).catch(()=>{});return;}
  const alert=await visible(page,['.ant-message-error','.el-message--error','.ant-form-item-explain-error','[role=alert]'],1500);
  const message=alert?(await alert.innerText().catch(()=>'')).trim().slice(0,120):'';
  if(!codeBox)throw Error('登录没有成功'+(message?'：'+message:''));
  events.note('登录没有成功'+(message?'（'+message+'）':'')+'，换一张验证码重试');
  if(image)await refreshCaptcha(image,(await readCaptchaImage(image)).fingerprint).catch(()=>{});
  await user.fill(login.username);await pwd.fill(login.password);await codeBox.fill('');
 }
 throw Error('登录 3 次都没有成功，请检查账号密码或验证码');
}
