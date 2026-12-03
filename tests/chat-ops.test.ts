import {test} from 'node:test';
import assert from 'node:assert/strict';
import {opsSince,stepUrl,type Entry,type OpStep} from '../src/chat-agent.js';

const click:OpStep={action:'click',description:'点击「保存」',target:{by:'ref',value:'e1'}};
const tool=(status:'ok'|'error',step?:OpStep):Entry=>({kind:'tool',at:'t',name:'click',label:'点击',status,ms:0,...(step&&{step})});

test('opsSince keeps ok tool entries with a step after the last case marker', ()=>{
 const entries:Entry[]=[
  tool('ok',click),                         // 0: before the previous case
  {kind:'case',at:'t',index:0},             // 1
  {kind:'user',at:'t',text:'再试一次'},      // 2
  tool('ok',{action:'goto',description:'打开',value:'https://example.test/'}), // 3
  tool('error',click),                      // 4: failed
  tool('ok'),                               // 5: no step
  tool('ok',click),                         // 6
 ];
 assert.deepEqual(opsSince(entries),[3,6]);
});

test('opsSince without a case marker starts at the beginning', ()=>{
 assert.deepEqual(opsSince([tool('ok',click),tool('error',click),tool('ok',click)]),[0,2]);
 assert.deepEqual(opsSince([]),[]);
});

test('stepUrl redacts secret-looking params and credentials, keeps the rest', ()=>{
 assert.equal(stepUrl('https://app.test/list?id=5&token=abc&Session_Id=x&page=2#access_token=y'),'https://app.test/list?id=5&token={{redacted}}&Session_Id={{redacted}}&page=2#access_token={{redacted}}');
 assert.equal(stepUrl('https://user:pass@app.test/home'),'https://app.test/home');
 assert.equal(stepUrl('https://app.test/a/b?id=5&page=2#top'),'https://app.test/a/b?id=5&page=2#top');
});
