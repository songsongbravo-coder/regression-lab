import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from '@playwright/test';
import {pageSnapshot} from '../src/page-snapshot.js';
import {explainActionError} from '../src/explore.js';

// UI libraries keep closed drawers and dialogs in the page, off-screen or faded out, and buttons inside often force
// visibility back on. The model must not see them, or it tries to close a dialog that is not there.
test('snapshots leave out closed, faded and covered dialogs, and restore the page afterwards',{timeout:60000},async()=>{
 const browser=await chromium.launch();
 try{
  const page=await browser.newPage({viewport:{width:1200,height:800}});
  await page.setContent(`<div id="app"><h1>员工</h1><button id="open">调用记录</button></div>
   <div class="ant-drawer" id="drawer" style="position:fixed;top:0;left:1200px;width:0;height:800px"><div style="position:absolute;width:400px"><button style="visibility:visible">Close</button><p>消费时间</p></div></div>
   <div role="dialog" id="faded" style="position:fixed;top:100px;left:100px;width:300px;height:200px;opacity:0"><button>确认删除</button></div>
   <div role="dialog" id="under" style="position:fixed;top:50px;left:50px;width:500px;height:400px;background:#fff"><p>下面那层</p></div>
   <div role="dialog" id="top" style="position:fixed;top:40px;left:40px;width:600px;height:500px;background:#fff"><p>最上面这层</p><button>确 定</button></div>
   <script>document.getElementById('open').onclick=()=>{const d=document.getElementById('drawer');d.style.left='800px';d.style.width='400px';};</script>`);
  let s=await pageSnapshot(page);
  for(const gone of ['Close','消费时间','确认删除','下面那层'])assert.ok(!s.includes(gone),gone+' should be left out:\n'+s);
  for(const kept of ['员工','调用记录','最上面这层','确 定'])assert.ok(s.includes(kept),kept+' should be in the snapshot:\n'+s);
  // Nothing of the page is changed by taking the snapshot.
  assert.deepEqual(await page.evaluate(()=>['drawer','faded','under','top'].map(id=>(document.getElementById(id) as HTMLElement).style.display)),['','','','']);
  assert.equal(await page.locator('[data-rl-closed]').count(),0);
  // An opened drawer (no longer covered) is seen.
  await page.evaluate(()=>{document.getElementById('top')!.remove();document.getElementById('under')!.remove();});
  await page.click('#open');s=await pageSnapshot(page);
  assert.ok(s.includes('Close')&&s.includes('消费时间'),s);
 }finally{await browser.close();}
});

test('action errors are explained in one line instead of the call log',()=>{
 const covered='TimeoutError: locator.click: Timeout 10000ms exceeded.\nCall log:\n  - waiting for locator(\'aria-ref=e5\')\n    - locator resolved to <span class="ant-radio-button">…</span>\n  - attempting click action\n    2 × waiting for element to be visible, enabled and stable\n      - element is visible, enabled and stable\n      - scrolling into view if needed\n      - done scrolling\n      - <div class="ant-modal-mask"></div> intercepts pointer events';
 assert.match(explainActionError(covered),/^点击被其他元素挡住（div\.ant-modal-mask）/);
 assert.match(explainActionError('TimeoutError: locator.click: Timeout 10000ms exceeded.\nCall log:\n  - waiting for element to be visible, enabled and stable\n    - element is not visible'),/一直不可见/);
 assert.match(explainActionError('Error: locator.fill: Error: Element is not an <input>, <textarea>, <select> or [contenteditable] and does not have a role allowing [aria-readonly]'),/不是输入框/);
 assert.equal(explainActionError(new Error('页面上找不到这一步对应的元素：点击保存')),'页面上找不到这一步对应的元素：点击保存');
});
