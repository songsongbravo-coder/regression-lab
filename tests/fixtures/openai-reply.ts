import type http from 'node:http';

type Message={role:'assistant';content:string|null;reasoning_content?:string;tool_calls?:{id:string;type:'function';function:{name:string;arguments:string}}[]};
type Usage={prompt_tokens:number;completion_tokens:number;total_tokens:number};

/** Answers a fake chat/completions request: plain JSON, or Server-Sent Events when the request asked for a stream.
 * In a stream the reasoning is sent piece by piece, `reasoningDelayMs` apart, so a test can watch it arrive. */
export async function reply(res:http.ServerResponse,body:{stream?:boolean},message:Message,finish:'stop'|'tool_calls',usage:Usage,opts:{reasoningDelayMs?:number;reasoningPieces?:number}={}){
 if(!body.stream){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({id:'x',choices:[{index:0,message,finish_reason:finish}],usage}));return;}
 res.setHeader('Content-Type','text/event-stream');
 const send=(delta:any,extra:any={})=>{if(!res.writableEnded&&!res.destroyed)res.write('data: '+JSON.stringify({id:'x',object:'chat.completion.chunk',created:0,model:'fixture',choices:[{index:0,delta,finish_reason:null}],...extra})+'\n\n');};
 send({role:'assistant'});
 if(message.reasoning_content){const t=message.reasoning_content;const n=Math.max(1,opts.reasoningPieces||1);const size=Math.ceil(t.length/n);
  for(let i=0;i<t.length;i+=size){send({reasoning_content:t.slice(i,i+size)});if(opts.reasoningDelayMs)await new Promise(r=>setTimeout(r,opts.reasoningDelayMs));if(res.destroyed)return;}}
 if(message.content)send({content:message.content});
 if(message.tool_calls)send({tool_calls:message.tool_calls.map((c,index)=>({index,...c}))});
 if(res.writableEnded||res.destroyed)return;
 res.write('data: '+JSON.stringify({id:'x',object:'chat.completion.chunk',created:0,model:'fixture',choices:[{index:0,delta:{},finish_reason:finish}]})+'\n\n');
 res.write('data: '+JSON.stringify({id:'x',object:'chat.completion.chunk',created:0,model:'fixture',choices:[],usage})+'\n\n');
 res.end('data: [DONE]\n\n');
}
