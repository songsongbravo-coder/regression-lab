import {createHash} from 'node:crypto';
import {expect,type Locator} from '@playwright/test';
export type CaptchaImage={dataURL:string;bytes:Buffer;width:number;height:number;fingerprint:string;source:'original-image'|'canvas'};
export async function readCaptchaImage(image:Locator):Promise<CaptchaImage>{
 await expect.poll(()=>image.evaluate(element=>element instanceof HTMLImageElement?element.complete&&element.naturalWidth>0:element instanceof HTMLCanvasElement&&element.width>0&&element.height>0),{timeout:10000,intervals:[100,200,500]}).toBe(true);
 const raw=await image.evaluate(element=>{
  if(element instanceof HTMLCanvasElement)return {dataURL:element.toDataURL('image/png'),width:element.width,height:element.height,source:'canvas' as const};
  if(!(element instanceof HTMLImageElement)||!element.complete||!element.naturalWidth)throw Error('验证码原图尚未加载');
  const width=element.naturalWidth,height=element.naturalHeight,source=element.currentSrc||element.src;
  if(/^data:image\/png;base64,/i.test(source))return {dataURL:source,width,height,source:'original-image' as const};
  // Read already-loaded pixels at native resolution. Never refetch a URL that may generate a new challenge.
  const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;const context=canvas.getContext('2d');if(!context)throw Error('无法读取验证码原图');context.drawImage(element,0,0);
  return {dataURL:canvas.toDataURL('image/png'),width,height,source:'original-image' as const};
 });
 if(raw.width*raw.height>4000000)throw Error('验证码图片尺寸异常，请检查图片定位配置');
 const bytes=Buffer.from(raw.dataURL.slice(raw.dataURL.indexOf(',')+1),'base64');if(!bytes.length||bytes.length>8*1024*1024)throw Error('验证码图片内容异常');
 return {...raw,bytes,fingerprint:createHash('sha256').update(bytes).digest('hex')};
}
export async function refreshCaptcha(image:Locator,previous:string,{waitForApp=true,failure='验证码校验失败后图片未刷新，已停止，未重复提交旧验证码。'}={}){
 // After rejecting a code the application may already refresh the challenge; an unusable local result never triggers that.
 let changed=false;
 if(waitForApp)try{await expect.poll(async()=>{changed=(await readCaptchaImage(image)).fingerprint!==previous;return changed;},{timeout:1800,intervals:[100,200,400]}).toBe(true);}catch{}
 if(changed)return;
 await image.click({timeout:5000});
 try{await expect.poll(async()=>(await readCaptchaImage(image)).fingerprint!==previous,{timeout:5000,intervals:[100,200,500]}).toBe(true);}catch{throw Error(failure);}
}
