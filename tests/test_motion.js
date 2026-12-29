'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const script=fs.readFileSync(path.join(__dirname,'..','public','motion.js'),'utf8');

function example(){
  const media={matches:false,addEventListener(event,listener){this.change=listener}};
  const events=[],renders=[];
  function surface(){
    return {isConnected:true,dataset:{},animate(frames,options){
      const animation={frames,options,cancel(){this.cancelled=true;this.oncancel?.()}};
      events.push(animation);
      return animation;
    }};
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
  vm.runInNewContext(script,{window,document,matchMedia:()=>media,KeyframeEffect,DOMMatrixReadOnly,
    getComputedStyle:(button,pseudo)=>{
      assert.equal(pseudo,'::after');
      return {width:button.width+'px',transform:button.transform||'none'};
    }});
  return {motion:window.uiMotion,region,media,document,events,renders,surface};
}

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
