import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {chromium} from '@playwright/test';
import {resolveActionTarget} from '../src/action-target.js';
import {createVisualAgent,saveVisualReport} from '../src/visual-agent.js';

test('duplicate menus resolve to the hit-testable item; true ambiguity is preserved',async()=>{
 const browser=await chromium.launch({headless:true,channel:'chromium'});
 try{const page=await browser.newPage();await page.setContent('<div style="position:fixed;left:0;top:0;width:250px;height:500px;overflow:hidden"><ul><li role="menuitem" id="real" style="height:40px" onclick="document.body.dataset.clicked=this.id">写作</li></ul><div style="position:absolute;left:260px;width:250px"><ul><li role="menuitem" id="clipped" style="height:40px" onclick="document.body.dataset.clicked=this.id">写作</li></ul></div></div>');
  const matches=page.getByRole('menuitem',{name:'写作',exact:true});assert.equal(await matches.count(),2);assert.equal(await matches.nth(1).isVisible(),true);
  const resolved=await resolveActionTarget(matches);assert.equal(resolved.visibleCount,2);assert.equal(resolved.reachableCount,1);assert.ok(resolved.target);await resolved.target.click();assert.equal(await page.locator('body').getAttribute('data-clicked'),'real');
  await page.setContent('<button>写作</button><button>写作</button>');const ambiguous=await resolveActionTarget(page.getByRole('button',{name:'写作',exact:true}));assert.equal(ambiguous.target,undefined);assert.equal(ambiguous.reachableCount,2);
 }finally{await browser.close();}
});

test('installed B-mode engine initializes and exports an inline report to the attempt directory',{timeout:20000},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'visual-report-'));const browser=await chromium.launch({headless:true,channel:'chromium'});
 try{const page=await browser.newPage();await page.setContent('<h1>B mode initialization</h1>');const agent=createVisualAgent(page);try{await agent.recordToReport('Initialization screenshot');await saveVisualReport(agent,dir);const html=await fs.readFile(path.join(dir,'midscene.html'),'utf8');assert.ok(html.includes('Initialization screenshot'));assert.ok(html.length>1000);assert.ok(!agent.reportFileName?.includes('/'));}finally{await agent.destroy();}}finally{await browser.close();await fs.rm(dir,{recursive:true,force:true});}
});
