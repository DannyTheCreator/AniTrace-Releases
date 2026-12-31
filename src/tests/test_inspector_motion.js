'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const script=fs.readFileSync(path.join(__dirname,'..','public','showcase.js'),'utf8');

function example({scrollHeight=3000,reduced=false}={}){
  const app=vm.createContext({
    window:{addEventListener(){},uiMotion:{expansion:opening=>reduced?undefined:{duration:opening?280:210,fill:'both'}}},
    document:{addEventListener(){},documentElement:{scrollHeight}},
    IntersectionObserver:class{},ResizeObserver:class{},matchMedia:()=>({matches:reduced}),scrollY:600,innerHeight:800
  });
  vm.runInContext(script,app);
  function element(top,height){
    return {
      getBoundingClientRect:()=>({top,height,bottom:top+height}),
      remove(){this.removed=true},
      animate(frames,options){
        return this.motion={frames,options,effect:{getComputedTiming:()=>({progress:.25})},
          cancel(){this.cancelled=true}};
      }
    };
  }
  const slot=element(300,400),shelf=element(100,600),next=element(720,250),far=element(1300,250);
  slot.parentElement=shelf;
  shelf.nextElementSibling=next;
  next.nextElementSibling=far;
  return {app,slot,shelf,next,far};
}

test('the inspector clips in place and shifts only the rows that can enter the viewport',()=>{
  const {app,slot,shelf,next,far}=example();
  app.moveInspector(slot,true);
  assert.deepEqual(Object.keys(slot.motion.frames),['clipPath']);
  assert.deepEqual([...next.motion.frames.transform],['translateY(-400px)','translateY(0px)']);
  assert.equal(shelf.motion,undefined);
  assert.equal(far.motion,undefined);
  slot.motion.onfinish();
  assert.ok(next.motion.cancelled);
  assert.ok(!slot.removed);
  app.moveInspector(slot,false);
  assert.deepEqual([...next.motion.frames.transform],['translateY(0px)','translateY(-400px)']);
  assert.equal(next.motion.options.duration,slot.motion.options.duration);
  slot.motion.onfinish();
  assert.ok(slot.removed&&next.motion.cancelled);
});

test('the last rows compensate for the lost scroll range before removal',()=>{
  const {app,slot,shelf,next}=example({scrollHeight:1600});
  app.moveInspector(slot,false);
  assert.equal(shelf.motion.frames.transform[1],'translateY(200px)');
  assert.equal(next.motion.frames.transform[1],'translateY(-200px)');
  app.finishInspectorMotion();
  assert.ok(slot.removed&&next.motion.cancelled&&shelf.motion.cancelled);
});

test('a short viewport absorbs the focus scroll into the closing motion',()=>{
  const {app,slot,shelf,next}=example();
  app.moveInspector(slot,false,715);
  assert.deepEqual([...shelf.motion.frames.transform],['translateY(-115px)','translateY(0px)']);
  assert.deepEqual([...next.motion.frames.transform],['translateY(-115px)','translateY(-400px)']);
});

test('reopening the same row carries over the remaining visible height',()=>{
  const {app,slot,shelf,next}=example();
  app.moveInspector(slot,false);
  const visible=app.finishInspectorMotion(shelf);
  assert.equal(visible,300);
  assert.ok(slot.removed);
  const replacement={...slot,removed:false};
  app.moveInspector(replacement,true,600,visible);
  assert.equal(replacement.motion.frames.clipPath[0],'inset(0 0 25% 0)');
  assert.equal(next.motion.frames.transform[0],'translateY(-100px)');
  replacement.motion.onfinish();
  assert.ok(!replacement.removed);
});

test('closing mid-reveal resumes from the visible fraction and leaves no pending transforms',()=>{
  const {app,slot,next}=example();
  app.moveInspector(slot,true);
  const opening=slot.motion,row=next.motion;
  app.moveInspector(slot,false);
  assert.ok(opening.cancelled&&row.cancelled&&!slot.removed);
  assert.equal(slot.motion.frames.clipPath[0],'inset(0 0 75% 0)');
  assert.equal(next.motion.frames.transform[0],'translateY(-300px)');
  slot.motion.oncancel();
  assert.ok(slot.removed&&next.motion.cancelled);
});

test('reduced motion and missing Web Animations remove the closing slot immediately',()=>{
  for(const reduced of [true,false]){
    const {app,slot,next}=example({reduced});
    if(!reduced)delete slot.animate;
    app.moveInspector(slot,true);
    assert.ok(!slot.motion&&!slot.removed);
    app.moveInspector(slot,false);
    assert.ok(slot.removed&&!next.motion);
  }
});
