import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from '@playwright/test';
import {clickRevealing} from '../src/browser.js';

// A delete button that only shows while its row is hovered (upload previews, table row actions) is clicked after its
// container is hovered; a button that never becomes clickable still fails.
test('click reveals hover-only buttons by hovering their containers',{timeout:60000},async()=>{
 const browser=await chromium.launch({headless:true,channel:'chromium'});
 try{
  const page=await browser.newPage();
  await page.setContent(`<style>.row .del{display:none}.row:hover .del{display:inline}</style>
   <div class="row"><span>图片.png</span><span class="tools"><button class="del" onclick="document.querySelector('#out').textContent='已删除'">删除</button></span></div><p id="out"></p>
   <button id="never" style="display:none">永远看不见</button>`);
  await clickRevealing(page.getByRole('button',{name:'删除',includeHidden:true}),4000);
  assert.equal(await page.locator('#out').textContent(),'已删除');
  await assert.rejects(clickRevealing(page.locator('#never'),1500),/Timeout/);
 }finally{await browser.close();}
});
