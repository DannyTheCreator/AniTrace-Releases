'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const respond=(data,status=200,seconds=0)=>({
  ok:status===200,status,json:async()=>data,headers:{get:()=>seconds?String(seconds):null}
});
const local=()=>({
  parts:{subject:{score:6.7,votes:49,summary:'本地简介',staff:[['导演','本地导演']]},
    characters:[{name:'角色',cast:'本地配音'}],subjects:[]},
  fresh:[],archived:['subject','characters'],date:'2026-12-22'
});
const settle=()=>new Promise(resolve=>setImmediate(resolve));

async function browser(snapshot=local()){
  const a={id:'66393',aid:'4200',title:'银河女警花 OVA',tags:[],aliases:[],related:[],eps:10,score:0};
  const calls=[],events={},timers=new Map(),paints=[];
  let now=100000,serial=0;
  class Clock extends Date{static now(){return now}}
  const target={dataset:{},addEventListener(name,fn){(events[name]??=[]).push(fn)}};
  const ctx=vm.createContext({Date:Clock,console,URLSearchParams,history:{},
    window:{...target,navigator:{onLine:true}},IntersectionObserver:class{},ResizeObserver:class{},
    document:{...target,querySelector:()=>target,getElementById:()=>target,querySelectorAll:()=>[]},
    fetch:async url=>respond(url==='/api/catalog'?[a]:{}),
    setTimeout(fn,delay){timers.set(++serial,{fn,delay});return serial},
    clearTimeout(id){timers.delete(id)}
  });
  const run=code=>vm.runInContext(code,ctx);
  for(const file of ['icons','discovery','crops','showcase','app']){
    await run(fs.readFileSync(path.join(__dirname,'..','public',file+'.js'),'utf8'));
    if(file==='showcase')ctx.route=()=>{};
  }
  run("page='detail';activeId='66393'");
  ctx.repaintDetails=()=>paints.push(ctx.detailBlock(a));
  ctx.live=async()=>respond({},502);
  ctx.fetch=async url=>{
    if(url==='/api/calendar')return respond({items:[],retryAfter:3600});
    const part=url.split('/').pop().split('?')[0];
    calls.push(part);
    return part==='local'?respond(snapshot):ctx.live(part);
  };
  const fire=async()=>{
    const [id,timer]=timers.entries().next().value;
    now+=timer.delay;
    timers.delete(id);
    timer.fn();
    await settle();
  };
  return {ctx,run,a,calls,events,timers,fire,paints};
}

test('only a confirmed regular episode count can replace the current season length',async()=>{
  const {a,ctx}=await browser();
  ctx.applySubject(a,{eps:13,epsConfirmed:false});
  assert.equal(a.eps,10);
  ctx.applySubject(a,{eps:1,epsConfirmed:true},true);
  assert.equal(a.eps,10);
  ctx.applySubject(a,{eps:11,epsConfirmed:true});
  assert.equal(a.eps,11);
});

test('the first detail paint shares one local read and does not wait for any remote response',async()=>{
  const {a,ctx,calls,paints,run}=await browser();
  const deferred=Promise.withResolvers();
  ctx.live=()=>deferred.promise;
  const lookups=['subject','characters','subjects','characters'].map(k=>ctx.part(a,k));
  await settle();
  assert.deepEqual(calls,['local','subject','characters','subjects']);
  assert.match(paints[0],/本地简介[\s\S]*本地配音[\s\S]*本地导演/);
  assert.match(ctx.sourceRating(a),/6\.7/);
  deferred.resolve(respond({},502));
  await Promise.all(lookups);
  const html=ctx.detailBlock(a);
  assert.match(html,/2026-12-22/);
  assert.equal((html.match(/data-do="retryDetails"/g)||[]).length,1);
  assert.doesNotMatch(html,/刷新重试|暂无简介|暂无评分/);
  assert.equal(run("detailURL(index['66393'])"),'/anime/4200');
});

test('a partial failure retains cached cast and manual retry only fetches the missing part',async()=>{
  const {ctx,a,calls,timers}=await browser();
  ctx.live=async k=>k==='subject'?respond({summary:'新版简介',score:7.1,votes:50}):respond({},502);
  await Promise.all([ctx.part(a,'subject'),ctx.part(a,'characters')]);
  assert.match(ctx.detailBlock(a),/新版简介[\s\S]*本地配音/);
  await ctx.part(a,'characters');
  assert.equal(calls.length,3);
  ctx.live=async()=>respond([{name:'新角色',cast:'动画配音'}]);
  ctx.retryDetails(a);
  ctx.retryDetails(a);
  await settle();
  assert.deepEqual(calls,['local','subject','characters','characters']);
  assert.match(ctx.detailBlock(a),/动画配音/);
  assert.equal(ctx.detailNotice(a),'');
  assert.equal(timers.size,0);
});

test('offline first open reconnects without reload and skips fresh cache entries including empty lists',async()=>{
  const data=local();
  data.fresh=['subject','subjects'];
  const {ctx,a,calls,events,timers}=await browser(data);
  ctx.window.navigator.onLine=false;
  await Promise.all(['subject','characters','subjects'].map(k=>ctx.part(a,k)));
  assert.deepEqual(calls,['local']);
  assert.equal(timers.size,0);
  ctx.live=async()=>respond([{name:'角色',cast:'在线配音'}]);
  ctx.window.navigator.onLine=true;
  for(const fn of events.online)fn();
  await settle();
  assert.deepEqual(calls,['local','characters']);
  assert.match(ctx.detailBlock(a),/在线配音/);
  assert.equal(ctx.detailNotice(a),'');
});

test('retry delays are bounded, respect server pauses and stop when the user leaves',async()=>{
  const {ctx,a,calls,timers,fire,run}=await browser();
  ctx.live=async()=>respond({},503,90);
  await ctx.part(a,'characters');
  assert.equal([...timers.values()][0].delay,90000);
  ctx.retryDetails(a);
  assert.equal(calls.length,2);
  ctx.live=async()=>respond({},502);
  await fire();
  assert.equal([...timers.values()][0].delay,15000);
  await fire();
  assert.equal([...timers.values()][0].delay,60000);
  await fire();
  assert.equal(timers.size,0);
  assert.match(ctx.detailNotice(a),/重试/);
  ctx.retryDetails(a);
  await settle();
  const before=calls.length;
  run("page='browse';activeId=''");
  await fire();
  assert.equal(calls.length,before);
  assert.equal(timers.size,0);
});

test('unknown data stays distinct from an empty entry and permission errors do not loop',async()=>{
  const {ctx,a,calls,timers}=await browser({parts:{},fresh:[],archived:[]});
  ctx.live=async()=>respond({},404);
  await ctx.part(a,'subject');
  assert.match(ctx.detailBlock(a),/简介暂未载入/);
  assert.match(ctx.sourceRating(a),/评分暂未载入/);
  assert.equal(timers.size,0);
  await ctx.part({id:'mal4200'},'subject');
  assert.equal(calls.length,2);
});
