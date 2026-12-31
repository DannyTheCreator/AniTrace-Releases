'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const script=fs.readFileSync(path.join(__dirname,'..','public','motion.js'),'utf8');
const css=fs.readFileSync(path.join(__dirname,'..','public','motion.css'),'utf8');
const tokens=Object.fromEntries([...css.matchAll(/(--(?:ease|motion)-[a-z]+):([^;]+);/g)].map(([,key,val])=>[key,val]));

function example(desktop=true){
  const media={matches:false,addEventListener(event,listener){this.change=listener}};
  const events=[],renders=[];
  function surface(){
    return {isConnected:true,dataset:{},animate(frames,options){
      const animation={frames,options,cancel(){this.cancelled=true;this.oncancel?.()}};
      events.push(animation);
      return animation;
    }};
  }
  function dialog(){
    return Object.assign(new EventTarget(),surface(),{
      open:true,firstElementChild:{},width:462,height:436,
      getBoundingClientRect(){return {width:this.width,height:this.height}},
      close(){this.open=false;this.dispatchEvent(new Event('close'))}
    });
  }
  // Even a skipped View Transition runs its update callback. Run it manually
  // to exercise an interrupted capture without timers or a real browser.
  function startViewTransition(update){
    let finish;
    const transition={
      ready:Promise.resolve(),finished:new Promise(resolve=>{finish=resolve}),
      skipTransition(){this.skipped=true},
      commit(){update();finish()}
    };
    renders.push(transition);
    return transition;
  }
  const region={...surface(),startViewTransition};
  const document={documentElement:surface(),startViewTransition};
  class KeyframeEffect{get pseudoElement(){return null}}
  class DOMMatrixReadOnly{constructor(transform){Object.assign(this,transform)}}
  const window={KeyframeEffect,DOMMatrixReadOnly};
  vm.runInNewContext(script,{window,document,matchMedia:q=>q.includes('pointer')?{matches:desktop}:media,KeyframeEffect,DOMMatrixReadOnly,
    getComputedStyle:(button,pseudo)=>{
      if(button===document.documentElement)return {getPropertyValue:key=>tokens[key]||''};
      assert.equal(pseudo,'::after');
      return {width:button.width+'px',transform:button.transform||'none'};
    }});
  return {motion:window.uiMotion,region,media,document,events,renders,surface,dialog};
}

test('a dialog swap keeps the same native modal and commits only the latest request',async()=>{
  const {motion,dialog,renders,events,document}=example(),box=dialog(),painted=[];
  motion.switchDialog(box,()=>painted.push('first'));
  motion.switchDialog(box,()=>painted.push('editor'));
  assert.equal(document.documentElement.dataset.motion,'dialog');
  assert.ok(renders[0].skipped);
  renders[1].commit();
  renders[0].commit();
  await renders[1].finished;
  assert.deepEqual(painted,['editor']);
  assert.equal(document.documentElement.dataset.motion,undefined);
  assert.equal(events.length,0);
  assert.equal(box.open,true);
  box.close();
  assert.ok(!renders[1].skipped,'finished transitions release their close listener');
});

test('a pending editor cannot reopen a dismissed dialog or replace another popup',async()=>{
  for(const reopen of [true,false]){
    const {motion,dialog,renders,document}=example(),box=dialog();
    motion.switchDialog(box,()=>assert.fail('stale editor'));
    box.close();
    assert.ok(renders[0].skipped);
    if(reopen){box.open=true;box.firstElementChild={}}
    renders[0].commit();
    await renders[0].finished;
    assert.equal(document.documentElement.dataset.motion,undefined);
  }
});

test('a browser without snapshots reveals the measured editor bounds without squeezing text',()=>{
  const {motion,document,dialog,events}=example(),box=dialog();
  delete document.startViewTransition;
  motion.switchDialog(box,()=>{box.width=844;box.height=594});
  assert.deepEqual([...events[0].frames.clipPath],['inset(79px 191px round 10px)','inset(0 round 10px)']);
  assert.equal(events[0].frames.transform,undefined);
  assert.equal(events[0].options.duration,motion.expansion(true).duration);
});

test('page transitions never double animate, and immediate navigation supersedes an old capture',async()=>{
  const {motion,region,renders,events,document}=example(),painted=[];
  motion.page(()=>{painted.push('detail');motion.enter(region,'page')},true);
  renders[0].commit();
  await renders[0].finished;
  assert.equal(events.length,0);
  motion.page(()=>painted.push('atlas'),true);
  motion.page(()=>painted.push('search'),false);
  assert.equal(document.documentElement.dataset.motion,undefined);
  assert.ok(renders[1].skipped);
  renders[1].commit();
  assert.deepEqual(painted,['detail','search']);
});

test('desktop tabs move in the selection direction and share timing with other panels',()=>{
  const {motion,surface,events}=example();
  const item=(mode,left)=>({...surface(),dataset:{mode},width:70,offsetHeight:40,
    getBoundingClientRect:()=>({left,top:0,width:70}),matches(){return this===selected}});
  const first=item('popular',0),last=item('category',100),content=surface();
  let selected=first;
  const tabs={querySelectorAll:()=>[selected]};
  for(const next of [last,first]){
    const move=motion.track(tabs);
    selected=next;
    move(content);
    const {frames,options}=events.at(-1);
    assert.equal(frames.translate[0],next===last?'8px 0':'-8px 0');
    assert.equal(options.easing,tokens['--ease-enter']);
    assert.equal(options.duration,parseFloat(tokens['--motion-panel']));
  }
  assert.ok(events[1].cancelled);
  assert.ok(motion.expansion(true).duration>motion.expansion(false).duration);
});

test('a wrapping row reverses from its current height, skipping unchanged sizes',()=>{
  const {motion,dialog,events}=example(),row=dialog();
  row.height=30;
  motion.resize(row,()=>{row.height=90});
  assert.deepEqual([...events[0].frames.height],['30px','90px']);
  row.height=64;
  motion.resize(row,()=>{row.height=30});
  assert.ok(events[0].cancelled);
  assert.deepEqual([...events[1].frames.height],['64px','30px']);
  motion.resize(row,()=>{});
  assert.equal(events.length,2);
});

test('reduced motion, a hidden document and touch layouts never wait for desktop captures',()=>{
  for(const mode of ['reduced','background','touch']){
    const {motion,dialog,media,document,events,renders}=example(mode!=='touch'),box=dialog();
    media.matches=mode==='reduced';
    document.hidden=mode==='background';
    const painted=[];
    motion.switchDialog(box,()=>painted.push('record'));
    motion.page(()=>painted.push('page'),true);
    motion.resize(box,()=>painted.push('tags'));
    assert.deepEqual(painted,['record','page','tags']);
    assert.equal(renders.length,0);
    assert.equal(events.length,mode==='touch'?1:0);
    if(mode!=='touch')assert.equal(motion.expansion(true),undefined);
  }
});

test('a rapid day/week switch cannot commit an older view or clear the current transition',async()=>{
  const {motion,region,renders}=example(),painted=[];
  motion.replace(region,'scope',()=>painted.push('week'));
  motion.replace(region,'nextDay',()=>painted.push('Tuesday'));
  assert.ok(renders[0].skipped);
  renders[0].commit();
  await renders[0].finished;
  assert.deepEqual(painted,[]);
  assert.equal(region.dataset.motion,'nextDay');
  renders[1].commit();
  await renders[1].finished;
  assert.deepEqual(painted,['Tuesday']);
  assert.equal(region.dataset.motion,undefined);
});

test('typing or leaving a page supersedes a pending filter without animating stale results',()=>{
  const {motion,region,renders,events}=example(),painted=[];
  motion.replace(region,'year',()=>painted.push('year'));
  motion.replace(region,'',()=>painted.push('search'));
  assert.equal(region.dataset.motion,undefined);
  renders[0].commit();
  motion.replace(region,'layout',()=>painted.push('wide'));
  region.isConnected=false;
  renders[1].commit();
  assert.deepEqual(painted,['search']);
  assert.equal(events.length,0);
});

test('missing or rejected browser support falls back to one synchronous render',()=>{
  for(const start of [undefined,()=>{throw Error('unavailable')}]){
    const {motion,region,events}=example();
    let count=0;
    region.startViewTransition=start;
    motion.replace(region,'scope',()=>count++);
    assert.equal(count,1);
    assert.equal(events.length,1);
    assert.equal(region.dataset.motion,undefined);
    delete region.animate;
    motion.replace(region,'layout',()=>count++);
    assert.equal(count,2);
  }
});

test('reduced motion cancels running effects but keeps the latest content and color selection',()=>{
  const {motion,region,media,events,renders,document}=example(),painted=[];
  motion.enter(region,'page');
  motion.replace(document,'theme',()=>painted.push('light'));
  motion.replace(document,'theme',()=>painted.push('dark'));
  media.matches=true;
  media.change();
  assert.ok(events[0].cancelled&&renders.every(t=>t.skipped));
  renders[1].commit();renders[0].commit();
  motion.replace(region,'scope',()=>painted.push('week'));
  motion.enter(region);
  assert.deepEqual(painted,['dark','week']);
  assert.equal(renders.length,2);
  assert.equal(events.length,1);
  assert.equal(motion.track(region),undefined);
});

test('the marker moves from its visible position and width without translating the tab label',()=>{
  const {motion,surface,events}=example();
  const item=(v,x,width)=>({...surface(),dataset:{do:'mine',v},width,offsetHeight:30,
    getBoundingClientRect:()=>({left:x,top:20,width}),matches(){return this===selected}});
  const first=item('featured',0,50),last=item('watch',170,100);
  let selected=first;
  const bar={querySelectorAll:()=>[selected]};
  const move=motion.track(bar);
  selected=last;
  move();
  assert.equal(events[0].options.pseudoElement,'::after');
  assert.equal(events[0].frames.transform[0],'translateX(-195px) scaleX(0.5)');
  last.transform={a:.75,e:-80};
  const reverse=motion.track(bar);
  selected=first;
  reverse();
  assert.ok(events[0].cancelled);
  assert.equal(events[1].frames.transform[0],'translateX(115px) scaleX(1.5)');
  motion.track(bar)();
  assert.equal(events.length,2);
});
