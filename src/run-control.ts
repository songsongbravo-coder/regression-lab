import {AsyncLocalStorage} from 'node:async_hooks';
const context=new AsyncLocalStorage<AbortSignal|undefined>();
export const runSignal=()=>context.getStore();
export function withRunSignal<T>(signal:AbortSignal|undefined,task:()=>Promise<T>){return context.run(signal,task);}
export function checkStopped(){const signal=runSignal();if(signal?.aborted)throw signal.reason||Error('用户停止执行');}
export async function interruptible<T>(task:Promise<T>):Promise<T>{
 const signal=runSignal();if(!signal)return task;
 // Attach handlers to the operation even if the signal was already aborted.
 let onAbort!:()=>void;
 const stopped=new Promise<never>((_,reject)=>{onAbort=()=>reject(signal.reason||Error('用户停止执行'));signal.addEventListener('abort',onAbort,{once:true});if(signal.aborted)onAbort();});
 try{return await Promise.race([task,stopped]);}finally{signal.removeEventListener('abort',onAbort);}
}
