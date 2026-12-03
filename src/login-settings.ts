import fs from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';
import {captchaCharsets} from './local-ocr.js';
export const loginConfigSchema=z.object({enabled:z.boolean().default(false),username:z.string().trim().max(500).default(''),url:z.string().trim().max(2000).default(''),captchaMode:z.enum(['fixed','model','local','none']).default('fixed'),captchaType:z.enum(['text','arithmetic']).default('text'),captchaDigits:z.number().int().min(1).max(2).default(1),captchaCharset:z.enum(captchaCharsets).default('alnum'),captchaLength:z.number().int().min(1).max(12).optional(),usernameSelector:z.string().trim().max(1000).default(''),passwordSelector:z.string().trim().max(1000).default(''),captchaInputSelector:z.string().trim().max(1000).default(''),captchaImageSelector:z.string().trim().max(1000).default(''),submitSelector:z.string().trim().max(1000).default(''),successSelector:z.string().trim().max(1000).default('')}).strict();
export const loginInputSchema=loginConfigSchema.extend({password:z.string().max(8192).optional(),fixedCode:z.string().max(128).optional(),clearPassword:z.boolean().default(false),clearFixedCode:z.boolean().default(false)}).strict();
export type LoginConfig=z.infer<typeof loginConfigSchema>;
type Secrets={password:string;fixedCode:string};
export class LoginSettings{
 private secrets:Record<string,Secrets>={};private writes=Promise.resolve();
 constructor(private filename:string){}
 async load(){try{this.secrets=JSON.parse(await fs.readFile(this.filename,'utf8'));}catch(e){if((e as any).code!=='ENOENT')throw e;}}
 public(id:string,config?:LoginConfig){const s=this.secrets[id];return {...loginConfigSchema.parse(config||{}),hasPassword:!!s?.password,hasFixedCode:!!s?.fixedCode};}
 async save(id:string,input:unknown){const value=loginInputSchema.parse(input);const config=loginConfigSchema.parse(Object.fromEntries(Object.entries(value).filter(([k])=>!['password','fixedCode','clearPassword','clearFixedCode'].includes(k))));
 if(config.url&&!/^https?:\/\//i.test(config.url))throw Error('登录地址必须是 HTTP/HTTPS 地址');
 this.writes=this.writes.catch(()=>{}).then(async()=>{const old=this.secrets[id]||{password:'',fixedCode:''};const next={password:value.clearPassword?'':value.password||old.password,fixedCode:value.clearFixedCode?'':value.fixedCode||old.fixedCode};
 if(config.enabled&&(!config.username||!next.password))throw Error('启用自动登录时请填写账号和密码');if(config.enabled&&config.captchaMode==='fixed'&&!next.fixedCode)throw Error('请填写固定验证码');
 const secrets={...this.secrets,[id]:next};await fs.mkdir(path.dirname(this.filename),{recursive:true});await fs.writeFile(this.filename+'.tmp',JSON.stringify(secrets),{mode:0o600});await fs.chmod(this.filename+'.tmp',0o600);await fs.rename(this.filename+'.tmp',this.filename);this.secrets=secrets;});await this.writes;return config;
 }
 /** Forgets a deleted project's password and fixed code. */
 async remove(id:string){this.writes=this.writes.catch(()=>{}).then(async()=>{if(!(id in this.secrets))return;const secrets={...this.secrets};delete secrets[id];await fs.writeFile(this.filename+'.tmp',JSON.stringify(secrets),{mode:0o600});await fs.chmod(this.filename+'.tmp',0o600);await fs.rename(this.filename+'.tmp',this.filename);this.secrets=secrets;});return this.writes;}
 environment(id:string,config?:LoginConfig):NodeJS.ProcessEnv{if(!config?.enabled)return {};const s=this.secrets[id];if(!s?.password)throw Error('登录密码未配置');return {AI_USERNAME:config.username,AI_PASSWORD:s.password,REGRESSION_LOGIN_PASSWORD:s.password,REGRESSION_LOGIN_CODE:s.fixedCode||''};}
}
