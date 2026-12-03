import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {ScriptLibrary,shotFolder} from '../src/script-library.js';
import type {Case,Plan} from '../src/schema.js';

const kase:Case={id:'C-1',module:'登录',title:'登录成功',preconditions:'',instructions:'1. 登录',expectations:[{id:'E1',text:'进入首页'}],origin:'ai'};
const plan:Plan={caseId:'C-1',steps:[
 {id:'s1',action:'goto',description:'打开登录页',value:'https://example.test/login'},
 {id:'s2',action:'fill',description:'输入用户名',target:{by:'label',value:'用户名'},value:'alice'},
]};

async function setup(){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'step-shots-'));const lib=new ScriptLibrary(path.join(dir,'scripts'));
 const src=path.join(dir,'shot-1.png');await fs.writeFile(src,'png');return {dir,lib,src};
}

test('shotsFor drops only the shot of an edited step', async()=>{
 const {dir,lib,src}=await setup();
 await lib.adopt('p1',kase,plan,false);
 for(const st of plan.steps)await lib.putShot('p1',kase.id,st.id,src,st,'chat');
 const all=await lib.shotsFor('p1',kase.id,plan);
 assert.deepEqual(Object.keys(all).sort(),['s1','s2']);
 assert.equal(await fs.readFile(lib.shotPath('p1',all.s1),'utf8'),'png');
 const edited:Plan={...plan,steps:[plan.steps[0],{...plan.steps[1],value:'bob'}]};
 assert.deepEqual(Object.keys(await lib.shotsFor('p1',kase.id,edited)),['s1']);
 // A fresh library instance reads the recorded shots back from disk.
 assert.deepEqual(Object.keys(await new ScriptLibrary(path.join(dir,'scripts')).shotsFor('p1',kase.id,plan)).sort(),['s1','s2']);
});

test('staleShotsFor lists edited steps until a run stores a fresh shot', async()=>{
 const {dir,lib,src}=await setup();
 await lib.adopt('p1',kase,plan,false);
 for(const st of plan.steps)await lib.putShot('p1',kase.id,st.id,src,st,'chat');
 const edited:Plan={...plan,steps:[plan.steps[0],{...plan.steps[1],value:'bob'}]};
 assert.deepEqual(await lib.staleShotsFor('p1',kase.id,edited),['s2']);
 // Steps removed from the plan are not reported as stale.
 assert.deepEqual(await lib.staleShotsFor('p1',kase.id,{...plan,steps:[plan.steps[0]]}),[]);
 const fresh=path.join(dir,'run-2.png');await fs.writeFile(fresh,'new');
 await lib.putShot('p1',kase.id,'s2',fresh,edited.steps[1],'run');
 assert.deepEqual(await lib.staleShotsFor('p1',kase.id,edited),[]);
 const shots=await lib.shotsFor('p1',kase.id,edited);
 assert.deepEqual(Object.keys(shots).sort(),['s1','s2']);
 assert.equal(await fs.readFile(lib.shotPath('p1',shots.s2),'utf8'),'new');
});

test('shotPath rejects names that leave the shots folder', async()=>{
 const {lib}=await setup();
 for(const bad of ['../p2/C-1/s1-0123456789abcdef.png','C-1/../../x-0123456789abcdef.png','C-1/s1.png','/etc/passwd','C-1/s1-0123456789abcdef.png/../../a'])
  assert.throws(()=>lib.shotPath('p1',bad),/无效截图/,bad);
 assert.throws(()=>lib.shotPath('../p2','C-1/s1-0123456789abcdef.png'));
 assert.ok(lib.shotPath('p1','C-1/s1-0123456789abcdef.png').startsWith(lib.shotsDir('p1')+path.sep));
 assert.match(shotFolder('../evil'),/^c[0-9a-f]{16}$/);
});
