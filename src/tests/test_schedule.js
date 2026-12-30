'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

// Freeze a Tuesday in a week which straddles New Year. Use local dates in every time zone.
class Tuesday extends Date{
  constructor(...args){super(...(args.length?args:[2026,11,29,12]))}
}
function show(id,extra={}){
  return {id,title:'番剧 '+id,date:'2026-10-01',year:2026,q:3,type:'TV',votes:200,eps:12,
    tags:[],aliases:[],related:[],...extra};
}
async function scheduleApp(catalog,library={}){
  const target={dataset:{},addEventListener(){},scrollTo(){}};
  const ctx=vm.createContext({
    console,Date:Tuesday,window:target,history:{},location:{},URLSearchParams,
    document:{...target,getElementById:()=>target,querySelector:()=>target,querySelectorAll:()=>[]},
    IntersectionObserver:class{},ResizeObserver:class{},
    fetch:async url=>({ok:true,json:()=>url==='/api/catalog'?catalog:library})
  });
  const run=code=>vm.runInContext(code,ctx);
  const load=file=>run(fs.readFileSync(path.join(__dirname,'..','public',file),'utf8'));
  for(const file of ['icons.js','discovery.js','crops.js','showcase.js'])load(file);
  ctx.route=()=>{};
  await load('app.js');
  ctx.render=ctx.closePopups=()=>{};
  run("page='schedule'");
  return ctx;
}
const ids=html=>Array.from(html.matchAll(/data-meta="([^"]+)"/g),m=>m[1]);
const select=(ctx,action,v)=>ctx.changeSchedule({dataset:{do:action,v}});

test('a completed calendar refresh merges titles and day changes without replacing local state',async()=>{
  const kept=show('1',{day:2,score:6,cachedOriginal:true,keyArt:{cached:true}});
  const dropped=show('2',{day:3});
  const ctx=await scheduleApp([kept,dropped],{'2':{status:'watch',progress:4}});
  let paints=0;
  ctx.render=()=>paints++;
  assert.equal(ctx.applyCalendar([]),false);
  assert.equal(ctx.applyCalendar([show('1',{day:8})]),false);
  assert.equal(dropped.day,3);
  const update=[show('1',{day:4,title:'新译名',score:7.8,votes:260}),show('3',{day:5})];
  assert.equal(ctx.applyCalendar(update),true);
  assert.equal(kept.day,4);
  assert.equal(kept.score,7.8);
  assert.equal(kept.keyArt.cached,true);
  assert.equal(kept.cachedOriginal,true);
  assert.equal(kept.search[0][0],'新译名');
  assert.equal(dropped.day,undefined);
  assert.equal(vm.runInContext("records['2'].progress",ctx),4);
  assert.equal(ctx.applyCalendar(update),true);
  assert.equal(vm.runInContext("index['3'].day",ctx),5);
  assert.equal(vm.runInContext('all.length',ctx),3);
  assert.equal(paints,1);
});

test('a window left open over New Year follows today into the new quarter',async()=>{
  const ctx=await scheduleApp([show('1',{year:2027,q:0,day:5})]);
  select(ctx,'channel','today');
  const jan1=new Date(2027,0,1,0,1);
  assert.equal(ctx.updateLocalDay(jan1),true);
  assert.match(ctx.url(),/year=2027&q=0/);
  assert.match(ctx.schedule(),/今天 星期五 1\/1/);
  assert.equal(vm.runInContext('channel',ctx),5);
  assert.equal(ctx.updateLocalDay(new Date(2027,0,1,17,30)),false);
  assert.equal(ctx.scheduleDate(7),'1/3');
});

test('changing the local day keeps a chosen weekday and a historical quarter',async()=>{
  const ctx=await scheduleApp([]);
  select(ctx,'channel','7');
  ctx.updateLocalDay(new Date(2026,11,30));
  assert.match(ctx.url(),/day=7&view=day/);
  vm.runInContext('year=2024;q=2;channel=3',ctx);
  ctx.updateLocalDay(new Date(2027,0,1));
  assert.match(ctx.url(),/year=2024&q=2&day=3/);
  assert.doesNotMatch(ctx.schedule(),/今天|aria-current="date"/);
});

test('the current week uses calendar then Mikan then the local premiere day, and marks only estimates',async()=>{
  const ctx=await scheduleApp([
    show('1',{day:2,mday:6}),show('2',{mday:3}),show('3'),show('4',{year:1999,day:7}),
    show('5',{type:'剧场版'}),show('6',{type:'OVA'}),show('7',{year:2025})
  ]);
  const html=ctx.schedule();
  assert.deepEqual(ids(html),['1','2','3','4']);
  assert.equal(html.match(/aria-current="date"/g).length,1);
  assert.equal(html.match(/class="estimated"/g).length,1);
  assert.match(html,/1 部按首播日推算/);
  assert.match(html,/今天 星期二 12\/29/);
  assert.match(html,/星期五 1\/1/);
  assert.match(html,/data-do="nav" data-v="movies"/);
  assert.equal(ctx.scheduleDate(7),'1/3');
});

test('a past quarter ignores the live calendar and never labels historical dates as today',async()=>{
  const ctx=await scheduleApp([show('1',{year:2025,day:2,mday:7}),show('2',{day:7})]);
  ctx.location.pathname='/schedule';
  ctx.location.search='?year=2025&q=3&day=7&view=day';
  ctx.navigate('schedule','',false);
  // navigate() handles day and filters. The outer route handles the period.
  vm.runInContext('year=2025',ctx);
  const html=ctx.schedule();
  assert.deepEqual(ids(html),['1']);
  assert.doesNotMatch(html,/今天|aria-current="date"|12\/29/);
  assert.match(html,/10\/01 首播/);
});

test('watching series come first with progress, without changing the order of home shelves',async()=>{
  const ctx=await scheduleApp([
    show('1',{day:2,votes:999}),show('2',{day:2,eps:0}),show('3',{day:3}),show('4',{day:2,votes:0})
  ],{1:{status:'wish'},2:{status:'watch',progress:4},3:{status:'done'}});
  const html=ctx.schedule();
  assert.deepEqual(ids(html),['2','1','3']);
  assert.match(html,/4 \/ – 集/);
  assert.match(html,/data-do="advance"/);
  assert.deepEqual(Array.from(ctx.scheduleItems(false,false),a=>a.id).slice(0,1),['1']);
  select(ctx,'mine','all');
  assert.deepEqual(ids(ctx.schedule()),['2','1','4','3']);
  select(ctx,'mine','saved');
  assert.match(ctx.url(),/mine=1/);
  assert.deepEqual(ids(ctx.schedule()),['2','1','3']);
  select(ctx,'mine','watch');
  assert.deepEqual(ids(ctx.schedule()),['2']);
  assert.match(ctx.url(),/mine=watch/);
});

test('single day, watching and legacy saved URLs survive reload with a useful empty state',async()=>{
  const ctx=await scheduleApp([show('1',{day:2}),show('2',{day:2})],
    {1:{status:'watch',progress:1},2:{status:'wish'}});
  select(ctx,'mine','watch');
  select(ctx,'channel','3');
  const link=ctx.url();
  assert.match(link,/day=3&view=day&mine=watch/);
  ctx.location.search=new URL(link,'http://localhost').search;
  ctx.navigate('schedule','',false);
  assert.match(ctx.schedule(),/星期三没有在看的番剧/);
  assert.match(ctx.schedule(),/查看全周/);
  select(ctx,'channel','today');
  assert.deepEqual(ids(ctx.schedule()),['1']);
  ctx.location.search='?day=2&mine=1&view=day';
  ctx.navigate('schedule','',false);
  assert.deepEqual(ids(ctx.schedule()),['1','2']);
});
