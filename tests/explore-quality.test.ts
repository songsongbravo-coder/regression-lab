import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {chromium} from '@playwright/test';
import {testPoints,isUsefulObservation,isUnstatedValidationClaim} from '../src/explore.js';
import {ActionGuard,GuardError} from '../src/action-guard.js';

test('testPoints samples repeated product cards and keeps unique controls',()=>{
 const actions=[
  {role:'combobox',label:'Name (A to Z)'},
  {role:'link',label:'Shopping cart'},
  ...['Backpack','Bike Light','Bolt T-Shirt','Fleece Jacket','Onesie','T-Shirt Red'].flatMap(name=>[
   {role:'link',label:name},
   {role:'button',label:'Add to cart'},
   {role:'button',label:`View details for ${name}`}
  ])
 ];
 const pts=testPoints(actions,['加入购物车并结账']);
 const entries=new Set(pts.map(p=>p.entry));
 assert.ok(entries.has('功能流程'));
 assert.ok(entries.has('combobox Name (A to Z)'));
 assert.ok(entries.has('link Shopping cart'));
 assert.equal([...entries].filter(e=>e==='button Add to cart').length,1);
 assert.equal([...entries].filter(e=>e.startsWith('button View details for ')).length,2);
 assert.equal([...entries].filter(e=>e.startsWith('link ')&&e!=='link Shopping cart').length,2);
});

test('isUsefulObservation filters normal/no-issue noise while keeping real anomalies',()=>{
 assert.equal(isUsefulObservation(''),false);
 assert.equal(isUsefulObservation('空表单时点击 Continue 的必填校验在本场景早前步骤已通过，未发现异常。'),false);
 assert.equal(isUsefulObservation('关闭错误提示后再次提交空邮编，同一错误提示重新出现，与预期一致；未发现输入被清空或跳转的异常'),false);
 assert.equal(isUsefulObservation('拦截后购物车数量仍为 1，商品、单价 $29.99 与 Remove 按钮均保持不变，未见报错信息'),false);
 assert.equal(isUsefulObservation('点击顶部购物车按钮属于重复操作，为正常的无副作用行为，非缺陷'),false);
 assert.equal(isUsefulObservation('三个输入框全空时仅提示 First Name 缺失，属逐字段校验的预期表现，非缺陷'),false);
 assert.equal(isUsefulObservation('上一步加入失败是因为更早场景已加入购物车，属于前置状态而非页面缺陷'),false);
 assert.equal(isUsefulObservation('6 张说明各不相同的图片用的是同一张图，如果它们应该各有自己的图片，这是缺陷'),true);
 assert.equal(isUsefulObservation('点击 Generate PDF order 后页面快照没有任何可见变化，无法判断是否生效，需人工确认。'),true);
 assert.equal(isUsefulObservation('邮编未校验非法字符，但未见明显报错且跳转页行为可疑'),true);
});

test('isUnstatedValidationClaim catches unstated format checks without hiding real contradictions',()=>{
 assert.equal(isUnstatedValidationClaim('在邮编框填入非法字符后点 Continue 未触发校验错误，直接跳转下一页'),true);
 assert.equal(isUnstatedValidationClaim('输入非法格式后非法输入被接受并直接进入订单概览页'),true);
 assert.equal(isUnstatedValidationClaim('在「Last Name」填入「RL0903BC 测试」后，输入框里是「空」，填入的内容没有保留'),false);
 assert.equal(isUnstatedValidationClaim('点击商品名称进入详情页后页面显示 ITEM NOT FOUND'),false);
 assert.equal(isUnstatedValidationClaim('点击 Sauce Labs Onesie 后打开的详情页与所点击商品不一致'),false);
});

test('ActionGuard allows cart Remove after Add to cart (including forked workers) while keeping strict delete protection',{timeout:30000},async()=>{
 const server=http.createServer((req,res)=>{
  res.setHeader('Content-Type','text/html; charset=utf-8');
  if(req.url==='/cart.html'){
   res.end('<!doctype html><body><ul><li><span>Sauce Labs Backpack</span><button>Remove</button></li></ul></body>');
   return;
  }
  res.end(`<!doctype html><body>
   <ul>
    <li><span>Sauce Labs Backpack</span><button>Add to cart</button><button>Remove</button></li>
    <li><span>系统重要数据</span><button>Delete</button></li>
    <li><span>旧项目记录</span><button>移除</button></li>
    <li><span>RLTAG1 测试记录</span><button>Delete</button></li>
   </ul>
  </body>`);
 });
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const base='http://127.0.0.1:'+(server.address() as any).port;
 const browser=await chromium.launch({headless:true,channel:'chromium'});
 try{
  const page=await browser.newPage();
  await page.goto(base+'/');
  const guard=new ActionGuard({writes:true,runTag:'RLTAG1',aiQuota:10},base);
  const worker=guard.fork();
  // Before Add to cart, generic Remove on the inventory page is still blocked.
  await assert.rejects(()=>worker.check(page,{id:'1',description:'移出背包',action:'click'},page.getByRole('button',{name:'Remove'})),GuardError);
  // Clicking Add to cart marks cart touched across shared/forked guards.
  await guard.check(page,{id:'2',description:'加购背包',action:'click'},page.getByRole('button',{name:'Add to cart'}));
  await worker.check(page,{id:'3',description:'移出本次加购的背包',action:'click'},page.getByRole('button',{name:'Remove'}));
  // Non-cart destructive actions without runTag stay strictly blocked.
  await assert.rejects(()=>worker.check(page,{id:'4',description:'删除系统重要数据',action:'click'},page.getByRole('button',{name:'Delete'}).first()),GuardError);
  await assert.rejects(()=>worker.check(page,{id:'5',description:'移除旧项目记录',action:'click'},page.getByRole('button',{name:'移除'})),GuardError);
  // Tagged row Delete is still allowed.
  await worker.check(page,{id:'6',description:'删除测试记录',action:'click'},page.getByRole('button',{name:'Delete'}).nth(1));
  // Cart page allows Remove even in a fresh write guard, while read-only guard blocks it.
  await page.goto(base+'/cart.html');
  const cartGuard=new ActionGuard({writes:true,runTag:'RLTAG2',aiQuota:10},base);
  await cartGuard.check(page,{id:'7',description:'购物车移除',action:'click'},page.getByRole('button',{name:'Remove'}));
  const roGuard=new ActionGuard({writes:false,runTag:'RLTAG2',aiQuota:10},base);
  await assert.rejects(()=>roGuard.check(page,{id:'8',description:'只读移除',action:'click'},page.getByRole('button',{name:'Remove'})),GuardError);
 }finally{
  await browser.close();
  server.close();
 }
});
