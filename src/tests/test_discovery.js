'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.join(__dirname,'..');

// Load the actual browser scripts. Stop at routing so no browser or user library is needed.
async function app(catalog=[],library={},clock){
  const events={},target={addEventListener(){}};
  const inputEvents={},input={value:'',addEventListener(name,fn){inputEvents[name]=fn}};
  const data={'/api/catalog':catalog,'/api/library':library};
  const ctx=vm.createContext({
    console,window:target,history:{},URLSearchParams,
    document:{getElementById:()=>target,querySelector:q=>q==='#query'?input:target,querySelectorAll:()=>[],
      addEventListener(event,fn){(events[event]??=[]).push(fn)}},
    IntersectionObserver:class{},ResizeObserver:class{},
    fetch:async url=>({ok:true,json:()=>data[url]})
  });
  if(clock)ctx.Date=clock;
  const run=code=>vm.runInContext(code,ctx);
  const load=name=>run(fs.readFileSync(path.join(root,'public',name),'utf8'));
  load('icons.js');
  load('discovery.js');
  load('crops.js');
  load('showcase.js');
  let ready=false;
  ctx.route=()=>{ready=true};
  await load('app.js');
  assert.ok(ready);
  return {ctx,run,events,input,inputEvents};
}

function show(id,extra={}){
  return {id,title:'番剧 '+id,year:2023,q:0,date:'2023-01-01',type:'TV',eps:12,
    tags:[],related:[],aliases:[],votes:200,pic:'https://lain.bgm.tv/'+id+'.jpg',...extra};
}

async function libraryEditor(){
  const library={'1':{status:'watch',progress:1,note:'笔记'},'2':{status:'watch',progress:0}};
  const result=await app([show('1',{eps:4}),show('2',{eps:0})],library);
  const {ctx,run}=result,posts=[],notices=[];
  let current=library;
  const modal=run('modal');
  Object.assign(modal,{open:false,close(){this.open=false},querySelector:()=>null});
  Object.assign(ctx,{stripOffsets:()=>({}),render(){},toast:(message,undo)=>notices.push([message,undo]),
    fetch:async(url,params)=>{
      const payload=JSON.parse(params.body);
      posts.push({url,...payload});
      current={...current,...payload.changes};
      for(const key in current)if(!current[key])delete current[key];
      return {ok:true,json:()=>current};
    }
  });
  return {...result,modal,posts,notices};
}

test('rapid episode clicks use each preceding result, finish only once and undo the last step',async()=>{
  const {ctx,run,posts,notices}=await libraryEditor();
  await Promise.all(Array.from({length:5},()=>ctx.saveProgress('1',undefined,'')));
  assert.deepEqual(posts.map(p=>p.changes['1'].progress),[2,3,4]);
  assert.deepEqual(posts.map(p=>p.expected['1'].progress),[1,2,3]);
  assert.equal(run('records[1].status'),'done');
  assert.equal(run('records[1].note'),'笔记');
  assert.deepEqual(notices.at(-1),['已看完',true]);
  await run("save(undo.records,'已撤销',{reverse:undo})");
  assert.equal(run('records[1].progress'),3);
  assert.equal(run('records[1].status'),'watch');
  assert.equal(run('undo'),null);
});

test('mixed episode changes are ordered, including an unknown episode count',async()=>{
  const {ctx,run,posts,modal}=await libraryEditor();
  const writes=[ctx.saveProgress('2','42',''),ctx.saveProgress('1','3',''),ctx.saveProgress('2',undefined,'')];
  modal.open=true;
  modal.firstElementChild={};
  run("bulk=true;chosen.add('1')");
  await Promise.all(writes);
  assert.equal(posts.length,3);
  assert.equal(run('records[1].progress'),3);
  assert.equal(run('records[2].progress'),43);
  assert.equal(modal.open,true);
  assert.equal(run("bulk&&chosen.has('1')"),true);
});

test('double clicking an absolute episode or a batch keeps the original undo point',async()=>{
  const {ctx,run,posts}=await libraryEditor();
  await Promise.all([ctx.saveProgress('1','3',''),ctx.saveProgress('1','3','')]);
  assert.equal(posts.length,1);
  assert.equal(run('undo.records[1].progress'),1);
  const buttons=[{},{}];
  ctx.document.querySelectorAll=()=>buttons;
  run("bulk=true;chosen.add('1');chosen.add('2')");
  const first=ctx.commitBatch('done');
  assert.ok(buttons.every(b=>b.disabled));
  await Promise.all([first,ctx.commitBatch('done')]);
  assert.equal(posts.length,2);
  assert.ok(buttons.every(b=>!b.disabled));
  assert.equal(run('undo.records[1].status'),'watch');
  assert.equal(run('undo.records[2].status'),'watch');
  await run("save(undo.records,'已撤销',{reverse:undo})");
  assert.equal(run('records[1].progress'),3);
  assert.equal(run('records[2].status'),'watch');
});

test('a failed batch keeps the selection and unlocks both actions',async()=>{
  const {ctx,run}=await libraryEditor();
  const buttons=[{},{}];
  ctx.document.querySelectorAll=()=>buttons;
  run("bulk=true;chosen.add('1')");
  const send=ctx.fetch;
  ctx.fetch=async()=>{throw Error('offline')};
  await ctx.commitBatch('done');
  assert.ok(buttons.every(b=>!b.disabled));
  assert.equal(run("bulk&&chosen.has('1')"),true);
  ctx.fetch=send;
  await ctx.commitBatch('wish');
  assert.equal(run("records[1].status"),'wish');
  assert.equal(run('bulk'),false);
});

test('other tabs receive a change signal only after a successful write, without personal data',async()=>{
  const {ctx,run}=await libraryEditor();
  const signals=[];
  ctx.messages=signals;
  run('libraryChannel={postMessage:value=>messages.push(value)}');
  await ctx.saveProgress('1','2','');
  assert.deepEqual(signals,['changed']);
  ctx.fetch=async()=>({ok:false,status:500});
  await ctx.saveProgress('1','3','');
  assert.equal(signals.length,1);
});

test('tab sync defers during an edit or a batch and avoids redrawing unchanged records',async()=>{
  const {ctx,run,modal}=await libraryEditor();
  let draws=0,reads=0;
  const latest={'1':{status:'watch',progress:3}};
  ctx.fetch=async url=>{
    assert.equal(url,'/api/library');
    reads++;
    return {ok:true,json:()=>structuredClone(latest)};
  };
  ctx.render=()=>draws++;
  modal.open=true;
  await ctx.requestLibrarySync();
  assert.equal(reads,0);
  assert.equal(run('records[1].progress'),1);
  modal.open=false;
  run('bulk=true');
  await ctx.syncLibrary();
  assert.equal(reads,0);
  run('bulk=false');
  await ctx.syncLibrary();
  assert.equal(run('records[1].progress'),3);
  assert.equal(run('records[2]'),undefined);
  await ctx.requestLibrarySync();
  assert.equal(draws,1);
  assert.equal(reads,2);
});

test('a delayed tab refresh cannot replace a newer local save or undo a remote edit',async()=>{
  const {ctx,run}=await libraryEditor();
  const old=run('records'),submit=ctx.fetch;
  let finish;
  ctx.fetch=(url,params)=>params?submit(url,params):new Promise(resolve=>{finish=resolve});
  const pending=ctx.requestLibrarySync();
  await ctx.saveProgress('1','3','');
  const saved=run('records');
  ctx.fetch=async()=>({ok:true,json:()=>saved});
  finish({ok:true,json:()=>old});
  await pending;
  assert.equal(run('records[1].progress'),3);
  assert.equal(run('undo.records[1].progress'),1);
  const latest={...saved,'1':{...saved['1'],progress:2}};
  ctx.fetch=async()=>({ok:true,json:()=>latest});
  ctx.document.querySelector=()=>null;
  await ctx.requestLibrarySync();
  assert.equal(run('records[1].progress'),2);
  assert.equal(run('undo'),null);
});

test('a conflicting editor preserves the draft and refreshes untouched fields',async()=>{
  const {ctx}=await libraryEditor();
  const original={status:'watch',progress:1,note:'旧笔记',date:'',score:8};
  const latest={...original,note:'另一窗口',progress:2,date:'2027-01-01',score:9};
  const draft={...original,note:'草稿',score:0};
  assert.deepEqual({...ctx.mergeDraft(original,draft,latest)},{...latest,note:'草稿',score:0});
  assert.equal(ctx.mergeDraft(original,draft,null),draft);
  assert.equal(ctx.mergeDraft(null,{...draft,note:''},latest).note,'另一窗口');
  const finished={...original,progress:4,status:'done'};
  assert.deepEqual({...ctx.mergeDraft(original,finished,latest)},{...latest,status:'done',progress:4});
  const watch={...original,progress:3};
  assert.deepEqual({...ctx.mergeDraft(original,watch,finished)},watch);
});

test('the conflict notice quotes the latest note literally and handles removal',async()=>{
  const {ctx,run}=await libraryEditor();
  run("records[1].note='<b>另一窗口</b>'");
  const notice=ctx.recordConflict('1');
  assert.match(notice,/&lt;b&gt;另一窗口&lt;\/b&gt;/);
  assert.match(notice,/采用最新记录/);
  assert.match(ctx.recordConflict('3'),/已移出收藏/);
});

test('a failed write stops queued actions and leaves the next manual retry usable',async()=>{
  const {ctx,run,notices}=await libraryEditor();
  const submit=ctx.fetch;
  let calls=0;
  ctx.fetch=async()=>{calls++;return {ok:false,status:500}};
  await Promise.all([ctx.saveProgress('1',undefined,''),ctx.saveProgress('1',undefined,'')]);
  assert.equal(calls,1);
  assert.match(notices.at(-1)[0],/未能保存/);
  assert.equal(run('records[1].progress'),1);
  assert.equal(run('pendingWrite'),null);
  ctx.fetch=submit;
  await ctx.saveProgress('1',undefined,'');
  assert.equal(run('records[1].progress'),2);
});

test('import undo uses the inserted IDs, and a later conflicting edit is preserved',async()=>{
  const {ctx,run,notices}=await libraryEditor();
  const saved={'1':{status:'watch',progress:2},'2':{status:'done',progress:5}};
  let url,body;
  ctx.fetch=async path=>{
    url=path;
    return {ok:true,json:()=>({records:saved,imported:['2'],invalid:0})};
  };
  await ctx.save({'1':{status:'wish'},'2':saved['2']},'',{importing:true});
  assert.equal(url,'/api/library/import');
  assert.equal(run('JSON.stringify(undo.records)'),'{"2":null}');
  assert.match(notices.at(-1)[0],/导入 1 部，跳过 1 部/);
  const latest={...saved,'2':{...saved['2'],note:'新笔记'}};
  ctx.fetch=async(path,params)=>{
    body=JSON.parse(params.body);
    return {status:409,ok:false,json:()=>latest};
  };
  await run("save(undo.records,'已撤销',{reverse:undo})");
  assert.deepEqual(body,{changes:{'2':null},expected:{'2':saved['2']}});
  assert.equal(run('records[2].note'),'新笔记');
  assert.equal(run('undo'),null);
  assert.match(notices.at(-1)[0],/未生效/);
});

test('ratings include both 6 and 8 in the neutral range and prefer a personal score',async()=>{
  const {ctx:{previewRating}}=await app();
  for(const [score,mood] of [[5.9,'sad'],[6,'neutral'],[8,'neutral'],[8.1,'happy']]){
    assert.match(previewRating(score),new RegExp('faceScore '+mood));
  }
  assert.equal(previewRating(0),'');
  assert.equal(previewRating(undefined),'');
  assert.match(previewRating(9,5),/faceScore sad[\s\S]*我评 5/);
  assert.equal(previewRating(9,0),previewRating(9));
});

test('leaving a preview keeps keyboard navigation but releases a cancelled mouse click',async()=>{
  const {ctx,run,events}=await app();
  let keyboard,expire;
  Object.assign(ctx,{Node:class{},clearTimeout(){},setTimeout(fn){expire=fn}});
  const link=new ctx.Node(),preview=run('preview');
  Object.assign(preview,{hidden:false,dataset:{id:'1'},contains:node=>node===link,
    matches:selector=>selector===':focus-within'||(keyboard&&selector===':has(:focus-visible)')});
  run('previewEntry={removeAttribute(){}}');
  for(keyboard of [true,false]){
    for(const handler of events.pointerout)handler({pointerType:'mouse',target:link,relatedTarget:null});
    expire();
    assert.equal(preview.hidden,!keyboard);
    assert.equal(run('!!previewEntry'),keyboard);
  }
});

test('Escape on a clicked tile keeps the tab stop without pinning its focus ring',async()=>{
  const {ctx}=await app();
  let ring;
  const entry={
    matches:selector=>selector===':focus-visible'&&ring,
    blur(){ctx.document.activeElement=null},
    focus(options){
      if(ctx.document.activeElement===this)return;
      ctx.document.activeElement=this;
      ring=options.focusVisible!==false;
    },
    getBoundingClientRect:()=>({top:100,bottom:250})
  };
  Object.assign(ctx,{innerHeight:800,inspectorTile:()=>entry,revealTile(){}});
  for(const [fromPointer,focused] of [[true,entry],[false,entry],[true,{}]]){
    ring=true;
    ctx.document.activeElement=focused;
    ctx.focusTile({fromPointer});
    assert.equal(ctx.document.activeElement,entry);
    assert.equal(ring,!fromPointer||focused!==entry);
  }
});

test('returning to a shelf only scrolls if the whole tile is outside the visible area',async()=>{
  const {ctx}=await app();
  let bounds,scrolled;
  const entry={focus(){},getBoundingClientRect:()=>bounds,scrollIntoView(){scrolled=true}};
  ctx.document.querySelector=()=>({offsetHeight:72});
  Object.assign(ctx,{innerHeight:550,inspectorTile:()=>entry,revealTile(){}});
  for(const [top,bottom,hidden] of [[-10,104,false],[420,552,false],[-60,72,true],[550,690,true]]){
    bounds={top,bottom};
    scrolled=false;
    ctx.focusTile({fromPointer:true});
    assert.equal(scrolled,hidden);
  }
});

test('home inline entries prefetch on dwell without opening a second preview',async()=>{
  const a=show('42',{hasOfficialSite:true,studio:'Studio',tags:['动作']});
  const {ctx,run}=await app([a]);
  let dwell,description,prefetch;
  const preview=run('preview');
  Object.assign(preview,{hidden:true,dataset:{}});
  Object.assign(ctx,{clearTimeout(){},setTimeout(fn){dwell=fn},
    checkScene:(item,preload)=>prefetch=[item.id,preload],refreshPreview(){}});
  const entry={isConnected:true,dataset:{v:'42',do:'inspect'},closest:()=>null,
    setAttribute:(k,v)=>description=[k,v],removeAttribute(){}};
  run("page='home'");
  ctx.queuePreview(entry);
  dwell();
  assert.equal(preview.hidden,true);
  assert.equal(description,undefined);
  assert.deepEqual(prefetch,['42',true]);
  ctx.hidePreview();
  run("page='browse'");
  ctx.queuePreview(entry);
  dwell();
  assert.equal(preview.hidden,false);
  assert.deepEqual(description,['aria-describedby','cardPreview']);
});

test('home dwell decodes only locally available artwork and the opened panel reuses its URL',async()=>{
  const {ctx,run}=await app();
  const seen=[];
  ctx.Image=class{async decode(){seen.push([this.src,this.fetchPriority])}};
  const a=show('1',{keyArt:{version:'art',frame:193,x:50,y:38}});
  ctx.prepareInspectorArt(a);
  assert.equal(seen.length,0);
  a.keyArt.cached=true;
  const b=show('2',{cachedOriginal:true});
  for(const item of [a,b]){
    ctx.prepareInspectorArt(item);
    assert.deepEqual(seen.at(-1),[ctx.inspectorSource(item),'low']);
    assert.ok(seen.at(-1)[0].endsWith('cached=1'));
  }
  run("coverMode='standard'");
  ctx.prepareInspectorArt(a);
  assert.equal(seen.length,2);
});

test('hover artwork is optional, local only and respects image preferences',async()=>{
  const {ctx,run}=await app();
  const a=show('42',{keyArt:{x:56,y:20,frame:193,version:'v2'},score:8.2,studio:'A & B'});
  assert.doesNotMatch(ctx.previewBody(a),/<img/);
  const poster={complete:true,naturalWidth:400,getAttribute:()=>'/cover/42'};
  assert.match(ctx.previewStill(a,poster),/src="\/cover\/42"/);
  assert.equal(ctx.previewStill(a,{...poster,complete:false}),'');
  assert.equal(ctx.previewStill(a,{...poster,getAttribute:()=>'https://outside.example/photo.jpg'}),'');
  a.keyArt.cached=true;
  assert.match(ctx.previewBody(a),/src="\/keyart\/42\?v=v2&amp;cached=1"/);
  a.keyArt.crop=[40,0,50,100];
  assert.match(ctx.previewStill(a),/--portion-x:0\.5;--portion-y:1;--offset-x:-80%;--offset-y:0%/);
  assert.doesNotMatch(ctx.previewStill({...a,keyArt:{...a.keyArt,cached:false}},poster),/--portion-x/);
  a.keyArt.unavailable=true;
  assert.equal(ctx.previewStill(a),'');
  a.banner=true;
  assert.match(ctx.previewStill(a),/\/art\/42\.jpg/);
  run("coverMode='standard'");
  assert.equal(ctx.previewStill(a),'');
});

test('large preview headings link directly to the detail URL and preserve formatted titles',async()=>{
  const a=show('42',{title:'A & B 第三季'});
  const {ctx}=await app([a]);
  for(const html of [ctx.masthead(a),ctx.filmTitle(a,'h2',true)]){
    assert.match(html,/class="titleLink" href="\/anime\/bgm-42" data-do="open" data-v="42"/);
    assert.match(html,/A &amp; B <em>第三季<\/em>/);
  }
  assert.doesNotMatch(ctx.detailView(a),/class="titleLink"/);
  assert.doesNotMatch(ctx.filmTitle(a,'h3'),/<a /);
});

test('the home edition uses the broadcast quarter once and keeps series lettering on the billboard',async()=>{
  const item=show('568244',{title:'药屋少女的呢喃 第三季',jp:'薬屋のひとりごと 第3期',q:3,year:2026});
  const {ctx,run}=await app([item]);
  run('year=2026;q=3');
  const html=ctx.heroInfo(item);
  assert.match(html,/本季推荐<span>2026 年秋季<\/span>/);
  assert.equal(html.split('2026 年秋季').length,2);
  assert.match(html,/class="filmTitle seal"[\s\S]*<em>第三季<\/em>/);
  assert.match(html,/lang="ja"><span>薬屋のひとりごと 第3期<\/span><svg class="hairpin"/);
  assert.doesNotMatch(ctx.filmTitle(item,'h2',true)+ctx.filmTitle(item,'h3'),/seal|--title-units|hairpin/);
  assert.match(ctx.filmMeta(item,false),/2026 年秋季/);
  run('year=2024;q=0');
  assert.match(ctx.heroInfo(item),/经典回顾<span>2026 年秋季<\/span>/);
});

test('the diary bookmark keeps its title link, original name and illustration on the home cover',async()=>{
  const tags=['恋爱','喜剧','剧情','校园','日常'];
  const item=show('493016',{title:'异国日记',jp:'違国日記',q:0,year:2026,tags,eps:13});
  const {ctx,run}=await app([item]);
  run('year=2026;q=0');
  const html=ctx.heroInfo(item);
  assert.match(html,/本季推荐<span>2026 年冬季<\/span>/);
  assert.match(html,/<h1 [^>]+><a class="titleLink" [^>]*data-v="493016"[^>]*>异国日记<\/a><\/h1>/);
  assert.match(html,/lang="ja"><span>違国日記<\/span>/);
  assert.match(html,/lang="en">Journal with Witch<\/span>\s*<svg [^>]*aria-hidden="true"/);
  assert.deepEqual([...html.matchAll(/data-do="browseTag"[^>]*>([^<]+)<\/a>/g)].map(m=>m[1]),['剧情','日常','校园']);
  assert.match(html,/槙生/);
  assert.doesNotMatch(ctx.filmTitle(item,'h2',true)+ctx.filmTitle(item,'h3'),/masthead|diaryNote|Journal with Witch/);
  assert.deepEqual(item.tags,['恋爱','喜剧','剧情','校园','日常']);
});

test('long seasons, repeated names and untrusted titles keep a single readable home heading',async()=>{
  const {ctx}=await app();
  const title='测试 & <电影> 第二&第三赛段';
  const heading=ctx.masthead(show('23',{title,jp:title}));
  assert.match(heading,/测试 &amp; &lt;电影&gt;<br><em>第二&amp;第三赛段<\/em>/);
  assert.doesNotMatch(heading,/originalName|seal|<电影>/);
  const translated=ctx.masthead(show('22',{title:'雨',jp:'風 & <雨>'}));
  assert.match(translated,/風 &amp; &lt;雨&gt;/);
  assert.doesNotMatch(translated,/hairpin|<雨>/);
});

test('a metadata refresh keeps keyboard focus on the title without stealing it from other controls',async()=>{
  const item=show('23',{title:'雨'}),{ctx,run}=await app([item]);
  run('heroItems=all;hero=0');
  const info={},art={setAttribute(){}};
  let focused=0;
  const title={focus(options){assert.equal(options.preventScroll,true);focused++}};
  ctx.document.querySelector=selector=>({
    '.heroInfo':info,'.storyArt':art,'.heroInfo .titleLink':title
  })[selector]||null;
  ctx.document.activeElement={closest:selector=>selector==='.heroInfo .titleLink'?title:null};
  ctx.refreshMetadata(item,item.pic);
  assert.equal(focused,1);
  ctx.document.activeElement={closest:()=>null};
  ctx.refreshMetadata(item,item.pic);
  assert.equal(focused,1);
});

test('numbered recommendations retain the actual slide targets, accessible names and pause control',async()=>{
  const {ctx,run}=await app([show('1',{title:'春'}),show('2',{title:'夏'})]);
  run('heroItems=all;hero=1');
  const html=ctx.feature();
  assert.match(html,/data-do="pauseHero"/);
  assert.match(html,/data-do="slide" data-v="0"[^>]*aria-label="展示春" aria-pressed="false"[\s\S]*?<b aria-hidden="true">01<\/b><i><\/i>/);
  assert.match(html,/data-do="slide" data-v="1"[^>]*aria-label="展示夏" aria-pressed="true"[\s\S]*?<b aria-hidden="true">02<\/b><i><\/i>/);
  run('heroItems=all.slice(0,1);hero=0');
  assert.doesNotMatch(ctx.feature(),/slideControls|pauseHero/);
});

test('only a horizontal touch on the billboard claims a swipe, leaving buttons, scroll and pinch alone',async()=>{
  const {ctx,run}=await app([show('1'),show('2')]);
  run('heroItems=all');
  Object.assign(run('spotlightObserver'),{disconnect(){},observe(){}});
  const stage={classList:{toggle(){},remove(){}}};
  const slides=[];
  ctx.document.querySelector=()=>stage;
  ctx.showSlide=i=>slides.push(i);
  ctx.watchSpotlight();
  function drag(x,y,{button=false,touches=1,cancel=false}={}){
    let claimed=false;
    const end={clientX:x,clientY:y,pointerId:1,type:cancel?'pointercancel':'pointerup'};
    stage.onpointerdown({pointerType:'touch',isPrimary:true,target:{closest:()=>button},
      clientX:100,clientY:100,pointerId:1});
    stage.ontouchmove({cancelable:true,touches:Array(touches).fill(end),preventDefault(){claimed=true}});
    stage.onpointerup(end);
    return claimed;
  }
  assert.equal(drag(97,180),false);
  assert.equal(drag(96,101),false);
  assert.equal(drag(8,101,{button:true}),false);
  assert.equal(drag(8,101,{touches:2,cancel:true}),false);
  assert.deepEqual(slides,[]);
  assert.equal(drag(8,101),true);
  assert.deepEqual(slides,[1]);
});

test('switching seasons replaces the local banner with the selected season’s full cover',async()=>{
  const {ctx,run}=await app([
    show('1',{banner:true}),show('2',{q:1,date:'2023-04-01',cachedThumb:true})
  ]);
  run('year=2023;q=0');
  ctx.homepage();
  assert.match(ctx.feature(),/src="\/art\/1\.jpg"/);
  run('q=1');
  ctx.homepage();
  const next=ctx.feature();
  assert.doesNotMatch(next,/\/art\/1\.jpg/);
  assert.match(next,/src="\/original\/2"/);
  assert.doesNotMatch(next,/src="\/cover\/2\b/);
  assert.match(next,/src="\/thumb\/2"/);
});

test('every slide uses the original independently of list quality, with explicit data-saving overrides',async()=>{
  const items=Array.from({length:4},(_,i)=>show(String(200+i)));
  const {ctx,run}=await app(items);
  run('year=2023;q=0');
  ctx.homepage();
  for(let n=0;n<4;n++){
    const id=run('hero='+n+';heroItems[hero].id');
    const scene=ctx.feature().split('class="heroCopy"')[0];
    assert.match(scene,new RegExp('src="/original/'+id+'"'));
    assert.match(scene,/fetchpriority="high"/);
    assert.doesNotMatch(ctx.filmCard(items[n],'picked'),/\/original\//);
  }
  ctx.window.navigator={connection:{saveData:true}};
  assert.doesNotMatch(ctx.feature(),/\/original\//);
  run("coverMode='original'");
  assert.match(ctx.feature(),/\/original\//);
  run("coverMode='standard'");
  assert.doesNotMatch(ctx.feature(),/\/original\//);
  assert.doesNotMatch(ctx.screenArt(show('mal700')),/\/original\//);
});

test('all ten years of seasonal and annual recommendations have official art without a local cache',async()=>{
  const art=JSON.parse(fs.readFileSync(path.join(root,'data','hero_art.json')));
  const catalog=JSON.parse(fs.readFileSync(path.join(root,'data','catalog.json')));
  const sources=JSON.parse(fs.readFileSync(path.join(root,'data','season_index.json')));
  for(const a of catalog){
    Object.assign(a,sources[a.id]);
    const entry=art[a.id];
    if(entry)a.keyArt={...entry,version:entry.sha256.slice(0,16)};
  }
  // The current quarter has an extra classic. Freeze the catalog snapshot so
  // switching calendar years cannot hide a missing recommendation in this test.
  class SnapshotDate extends Date{
    constructor(...args){super(...(args.length?args:[2026,11,29]))}
  }
  const {ctx,run}=await app(catalog,{},SnapshotDate);
  const seen=new Set();
  let slots=0;
  for(let y=2017;y<=2026;y++)for(let quarter=-1;quarter<=3;quarter++){
    run(`year=${y};q=${quarter};hero=0;homepage()`);
    const items=run('heroItems');
    assert.ok(items.length,`${y} Q${quarter}`);
    slots+=items.length;
    if(y===2025&&quarter===0)assert.deepEqual(Array.from(items,a=>a.id).sort(),['430699','471578','471793','486347']);
    if(y===2026&&quarter===0){
      assert.equal(items[0].id,'493016');
      assert.deepEqual(Array.from(items.slice(1),a=>a.id).sort(),['443106','515759','517057','525565']);
    }
    for(const [i,a] of items.entries()){
      seen.add(a.id);
      assert.ok(art[a.id],a.title);
      run('hero='+i);
      assert.ok(ctx.feature().includes(`src="/keyart/${a.id}?v=${art[a.id].sha256.slice(0,16)}"`));
    }
  }
  assert.equal(slots,196);
  assert.equal(seen.size,156);
  // Shelf-only selections outside the ten-year carousel also need reviewed
  // landscape art. Do not let them silently switch back to a tiny poster.
  const classics=['975','43558','85631','113292','150490','277554','373247','386195','348335','331535','389571'];
  for(const key of classics){
    const a=catalog.find(item=>item.id===key);
    assert.equal(a.keyArt.shelfOnly,true);
    assert.ok(a.keyArt.w>=1280&&a.keyArt.h>=720&&a.keyArt.w>a.keyArt.h);
    assert.match(ctx.inspectorArt(a),new RegExp('/keyart/'+key+'\\?v='+art[key].sha256.slice(0,16)));
  }
  assert.deepEqual([...seen].sort(),Object.keys(art).filter(id=>!art[id].shelfOnly).sort());
});

test('a collected copy keeps the reviewed crop only when its file version matches',async()=>{
  const version='015831ba30e88f25';
  const item=show('493016',{keyArt:{version,x:50,y:46,frame:130},sceneArt:{version}});
  const {ctx,run,events}=await app([item]);
  const work=run('index["493016"]');
  run("coverMode='standard'");
  assert.match(ctx.billboard(work),/--key-position:50% 46%[\s\S]*src="\/scene\/493016\?v=015831ba30e88f25"/);
  work.sceneArt.version='another-file';
  assert.doesNotMatch(ctx.billboard(work),/keyVisual|\/scene\/|\/keyart\//);
  work.sceneArt.version=version;
  work.keyArt.cached=true;
  const scene={closest:()=>null};
  const image={isConnected:true,dataset:{keyArt:work.id},src:ctx.keyArtURL(work),
    getAttribute:()=>image.src,matches:q=>q==='img',closest:q=>q==='.scene'?scene:null};
  assert.match(image.src,/^\/keyart\/493016/);
  for(const fn of events.error)fn({target:image});
  assert.equal(image.src,'/scene/493016?v='+version);
  assert.equal(scene.outerHTML,undefined);
  for(const fn of events.error)fn({target:image});
  assert.match(scene.outerHTML,/fromPoster/);
  assert.doesNotMatch(ctx.billboard(work),/keyVisual/);
});

test('a billboard uses its own crop and caps both axes in physical pixels',async()=>{
  const {ctx}=await app();
  const a=show('42',{banner:true,keyArt:{version:'v1',x:100,y:15,frame:134,crop:[60,5,40,80]}});
  assert.match(ctx.billboard(a),/--portion-x:0\.4;--portion-y:0\.8;--offset-x:-150%;--offset-y:-6\.25%/);
  assert.match(ctx.billboard(a),/data-key-art="42"/);
  assert.doesNotMatch(ctx.billboard(a),/\/art\/42|\/original\/42|coverPreview/);
  assert.doesNotMatch(ctx.screenArt(a,true),/keyart/);
  const style={},states=new Set();
  const image={naturalWidth:1920,naturalHeight:1080,dataset:{keyArt:'42'},
    closest:()=>({clientWidth:1692,clientHeight:647}),
    parentElement:{style:{setProperty:(k,v)=>style[k]=v}},
    classList:{add:name=>states.add(name),toggle:(name,value)=>value?states.add(name):states.delete(name)}};
  for(const dpr of [1.5,2,1]){
    ctx.window.devicePixelRatio=dpr;
    ctx.sizeBillboard(image);
    assert.equal(style['--source-width'],1920/dpr+'px');
    assert.equal(style['--source-height'],1080/dpr+'px');
    assert.ok(states.has('sized'));
    assert.equal(states.has('shortArt'),dpr===2);
  }
});

test('every expandable home shelf shares the HD path while tiles keep ordinary covers',async()=>{
  const a=show('622288',{score:6.5,sceneArt:{version:'30521b3e081f6d06',w:1200,h:1200}});
  const {ctx,run}=await app([a]);
  const panel={isConnected:false},track={querySelector:()=>null,classList:{add(){}},
    insertAdjacentHTML:(where,markup)=>panel.html=markup};
  ctx.inspectorTile=()=>({closest:()=>track,setAttribute(){}});
  ctx.revealTile=ctx.pointToTile=ctx.showInspectorTab=()=>{};
  ctx.document.querySelector=()=>panel;
  for(const key of ['picked','library','schedule','annual','movies','atlas','gems','classics']){
    const tile=ctx.filmCard(a,key);
    assert.match(tile,/data-do="inspect"/);
    assert.doesNotMatch(tile,/\/scene\/|\/original\/|\/keyart\//);
    run("inspector={id:'622288',tab:'overview',key:'"+key+"'}");
    ctx.mountInspector();
    assert.match(panel.html,/src="\/scene\/622288\?v=30521b3e081f6d06"/);
    assert.doesNotMatch(panel.html,/\/original\//);
  }
  // The season carousel alone retains its curated selection.
  assert.doesNotMatch(ctx.billboard(a),/\/scene\//);
  a.keyArt={version:'reviewed',x:50,y:20,frame:134};
  assert.match(ctx.inspectorArt(a),/src="\/keyart\/622288\?v=reviewed"/);
  await ctx.upgradeInspector(a,{isConnected:true});
  assert.match(ctx.inspectorArt(show('91')),/src="\/original\/91"/);
  assert.match(ctx.inspectorArt(show('mal123',{sceneArt:a.sceneArt})),/\/scene\/mal123/);
});

test('collection follows the service quality policy without a per-page limit on manual requests',async()=>{
  const shows=Array.from({length:9},(_,i)=>show(String(i+1),{hasOfficialSite:true}));
  const {ctx,run}=await app(shows);
  const calls=[],options=[];
  ctx.fetch=async(url,request)=>{
    if(url==='/api/cache')options.push(JSON.parse(request.body));
    else calls.push(url);
    return {ok:true,json:()=>({})};
  };
  ctx.window.navigator={connection:{saveData:true}};
  await ctx.syncArtworkMode();
  ctx.window.navigator.connection.saveData=false;
  run("coverMode='standard'");
  await ctx.syncArtworkMode();
  run("coverMode='smart'");
  await ctx.syncArtworkMode();
  assert.deepEqual(options,[{action:'quality',hd:false},{action:'quality',hd:false},{action:'quality',hd:true}]);
  assert.deepEqual(calls,[]);
  for(const a of shows)await ctx.checkScene(a);
  assert.deepEqual(calls,shows.map(a=>'/api/scene/'+a.id));
});

test('a paused background check cannot swallow an explicit click on the same card',async()=>{
  const a=show('622288'),{ctx}=await app([a]);
  const calls=[];
  ctx.fetch=async url=>{
    calls.push(url);
    return {ok:true,json:()=>url.includes('?')?{paused:true}:{}};
  };
  await Promise.all([ctx.checkScene(a,true),ctx.upgradeInspector(a,{isConnected:true})]);
  assert.deepEqual(calls,['/api/scene/622288?preload=1','/api/scene/622288']);
});

test('a pending lookup is shared and cannot replace a closed panel or refill after clearing',async()=>{
  const a=show('622288'),{ctx}=await app([a]);
  let finish,count=0;
  ctx.fetch=()=>{
    count++;
    return new Promise(resolve=>{finish=()=>resolve({ok:true,json:()=>({version:'30521b3e081f6d06'})})});
  };
  const panel={isConnected:true};
  const warm=ctx.checkScene(a,true),click=ctx.upgradeInspector(a,panel);
  assert.equal(count,1);
  panel.isConnected=false;
  finish();
  await Promise.all([warm,click]);
  assert.equal(a.sceneArt.version,'30521b3e081f6d06');
  await ctx.checkScene(a);
  assert.equal(count,1);
  ctx.forgetScenes();
  const next=ctx.checkScene(a);
  assert.equal(count,2);
  ctx.forgetScenes();
  finish();
  await next;
  assert.equal(a.sceneArt,undefined);
  assert.equal(a.nextSceneCheck,undefined);
});

// Model the existing visible scene and the detached scene used for decoding.
// Derive image URLs from the real markup, including the crop of a key visual.
function inspectorPanel(ctx,src=''){
  const panel={isConnected:true,swaps:[],decodes:[],querySelector:q=>q==='.scene'?panel.scene:null};
  function scene(url,markup=''){
    const img={getAttribute:k=>k==='src'?url:null,async decode(){
      panel.decodes.push(url);
      await panel.onDecode?.(url);
    }};
    return {markup,querySelector:()=>url?img:null,replaceWith(next){panel.scene=next;panel.swaps.push(next)}};
  }
  panel.scene=scene(src);
  ctx.document.createElement=()=>({
    set innerHTML(markup){
      const tag=markup.match(/<img [^>]*data-(?:scene-art|key-art|cover)="[^"]+"[^>]*>/)?.[0];
      const url=tag?.match(/ src="([^"]+)"/)?.[1].replaceAll('&amp;','&');
      this.firstElementChild=scene(url,markup);
    }
  });
  ctx.paintScene=(next,image)=>{
    assert.equal(panel.scene,next);
    assert.equal(next.querySelector(),image);
  };
  return panel;
}

test('expanded artwork is decoded off screen, then swapped only while the same panel is open',async()=>{
  const a=show('1'),{ctx}=await app([a]);
  const version='abcdef1212345678';
  ctx.fetch=async()=>({ok:true,json:()=>({version})});
  const panel=inspectorPanel(ctx);
  panel.onDecode=url=>{
    assert.equal(url,'/scene/1?v='+version);
    if(panel.decodes.length===1)panel.isConnected=false;
    if(panel.decodes.length===2)throw Error('bad image');
  };
  await ctx.upgradeInspector(a,panel);
  panel.isConnected=true;
  await ctx.upgradeInspector(a,panel);
  assert.equal(panel.swaps.length,0);
  await ctx.upgradeInspector(a,panel);
  assert.equal(panel.swaps.length,1);
  assert.match(panel.scene.markup,/data-scene-art="1"/);
  // A restored panel already showing that image needs no second decode.
  await ctx.upgradeInspector(a,panel);
  assert.equal(panel.decodes.length,3);
});

test('a background retry can fill an earlier miss before its remote retry deadline',async()=>{
  const a=show('622288'),{ctx}=await app([a]);
  const calls=[],version='30521b3e081f6d06',due=Date.now()+604800000;
  ctx.fetch=async url=>{
    calls.push(url);
    return {ok:true,json:()=>url.startsWith('/api/artwork/')?{sceneArt:{version},nextSceneCheck:due}:{}};
  };
  await ctx.checkScene(a,true);
  assert.ok(a.nextSceneCheck>Date.now());
  const panel=inspectorPanel(ctx,'/original/622288');
  await ctx.upgradeInspector(a,panel);
  assert.deepEqual(calls,['/api/scene/622288?preload=1','/api/artwork/622288']);
  assert.deepEqual(panel.decodes,['/scene/622288?v='+version]);
  assert.equal(a.nextSceneCheck,due);
  const restored=inspectorPanel(ctx,ctx.sceneURL(a));
  await ctx.upgradeInspector(a,restored);
  assert.equal(calls.length,2);
  assert.deepEqual(restored.decodes,[]);
});

test('offline, standard and data saving expansions find new local scenes without a remote request',async()=>{
  for(const mode of ['offline','standard','saving']){
    const a=show('mal123',{pic:'',coverSource:'TMDB'}),{ctx,run}=await app([a]);
    if(mode==='standard')run("coverMode='standard'");
    ctx.window.navigator={onLine:mode!=='offline',connection:{saveData:mode==='saving'}};
    const calls=[],version='abababababababab';
    ctx.fetch=async url=>{
      calls.push(url);
      return {ok:true,json:()=>({sceneArt:{version},nextSceneCheck:Date.now()+3600000})};
    };
    await ctx.checkScene(a,true);
    assert.deepEqual(calls,[]);
    const panel=inspectorPanel(ctx,'/thumb/mal123');
    await ctx.upgradeInspector(a,panel);
    assert.deepEqual(calls,['/api/artwork/mal123']);
    assert.deepEqual(panel.decodes,['/scene/mal123?v='+version]);
    assert.equal(panel.swaps.length,1);
  }
});

test('a late reviewed visual retains its frame and a late poster respects standard mode',async()=>{
  const a=show('1',{keyArt:{version:'reviewed',frame:175,x:50,y:20}}),b=show('2');
  const {ctx,run}=await app([a,b]);
  ctx.window.navigator={connection:{saveData:true}};
  ctx.fetch=async()=>({ok:true,json:()=>({cachedKeyArt:true,cachedOriginal:true})});
  const panel=inspectorPanel(ctx,'/cover/1?bgm=1');
  await ctx.upgradeInspector(a,panel);
  assert.deepEqual(panel.decodes,['/keyart/1?v=reviewed&cached=1']);
  assert.match(panel.scene.markup,/--frame:175cqh/);
  const poster=inspectorPanel(ctx,'/cover/2?bgm=1');
  await ctx.upgradeInspector(b,poster);
  assert.deepEqual(poster.decodes,['/original/2?cached=1']);
  run("coverMode='standard'");
  const plain=inspectorPanel(ctx,'/cover/2?bgm=1');
  await ctx.upgradeInspector(b,plain);
  assert.deepEqual(plain.decodes,[]);
});

test('a bad cached file cannot hide a second usable local image',async()=>{
  const a=show('1',{keyArt:{version:'reviewed',frame:150,x:50,y:20}}),{ctx}=await app([a]);
  ctx.window.navigator={onLine:false};
  const calls=[];
  ctx.fetch=async url=>{
    calls.push(url);
    return {ok:true,json:()=>({cachedKeyArt:true,cachedOriginal:true,
      sceneArt:{version:'30521b3e081f6d06'},nextSceneCheck:Date.now()+60000})};
  };
  const key='/keyart/1?v=reviewed&cached=1',collected='/scene/1?v=30521b3e081f6d06',poster='/original/1?cached=1';
  for(const broken of [[key],[key,collected],[key,collected,poster]]){
    const panel=inspectorPanel(ctx,'/cover/1?bgm=1');
    panel.onDecode=url=>{if(broken.includes(url))throw Error('corrupt cached file')};
    await ctx.upgradeInspector(a,panel,true);
    assert.deepEqual(panel.decodes,[key,collected,poster].slice(0,broken.length+1));
    assert.equal(panel.swaps.length,broken.length===3?0:1);
  }
  assert.deepEqual(calls,Array(3).fill('/api/artwork/1'));
});

test('a delayed local result cannot overwrite a newer scene or restore a cleared cache',async()=>{
  const a=show('1'),{ctx}=await app([a]);
  ctx.window.navigator={onLine:false};
  const panel=inspectorPanel(ctx);
  let finish,calls=0;
  ctx.fetch=()=>{
    calls++;
    return new Promise(resolve=>{finish=()=>resolve({ok:true,json:()=>({
      cachedOriginal:true,sceneArt:{version:'1234567890abcdef'},nextSceneCheck:Date.now()+60000
    })})});
  };
  const first=ctx.upgradeInspector(a,panel),second=ctx.upgradeInspector(a,panel);
  assert.equal(calls,1);
  ctx.forgetScenes();
  finish();
  await Promise.all([first,second]);
  assert.equal(a.sceneArt,undefined);
  assert.equal(a.cachedOriginal,undefined);
  const last=ctx.upgradeInspector(a,panel);
  a.sceneArt={version:'9999999999999999'};
  finish();
  await last;
  assert.deepEqual(panel.decodes,['/scene/1?v=9999999999999999']);
  const during=inspectorPanel(ctx);
  during.onDecode=()=>ctx.forgetScenes();
  const check=ctx.upgradeInspector(a,during);
  finish();
  await check;
  assert.equal(during.decodes.length,1);
  assert.equal(during.swaps.length,0);
});

test('only a visible, low-resolution panel checks for background completion, with backoff',async()=>{
  const a=show('622288'),{ctx}=await app([a]);
  const panel=inspectorPanel(ctx,'/original/622288'),timers=new Map(),calls=[];
  panel.dataset={id:a.id};
  let visible=true;
  panel.classList={contains:()=>visible};
  ctx.document.querySelector=q=>q==='#inspector'?panel:null;
  ctx.setTimeout=(fn,ms)=>{timers.set(fn,ms);return fn};
  ctx.clearTimeout=fn=>timers.delete(fn);
  ctx.fetch=async url=>{
    calls.push(url);
    return {ok:true,json:()=>calls.length<3?{cachedOriginal:true}:
      {sceneArt:{version:'30521b3e081f6d06'},nextSceneCheck:Date.now()+60000}};
  };
  const tick=async ms=>{
    assert.equal(timers.size,1);
    const [[fn,delay]]=timers;
    assert.equal(delay,ms);
    timers.delete(fn);
    await fn();
  };
  ctx.scheduleInspectorCheck();
  ctx.document.hidden=true;
  await tick(30000);
  assert.deepEqual(calls,[]);
  ctx.scheduleInspectorCheck();
  assert.equal(timers.size,0);
  ctx.document.hidden=false;
  visible=false;
  ctx.scheduleInspectorCheck();
  assert.equal(timers.size,0);
  visible=true;
  ctx.scheduleInspectorCheck();
  await tick(30000);
  await tick(60000);
  assert.deepEqual(panel.decodes,[]);
  ctx.paintScene=(next,img)=>Object.assign(img,{naturalWidth:1200,naturalHeight:1200});
  await tick(120000);
  assert.deepEqual(calls,Array(3).fill('/api/artwork/622288'));
  assert.deepEqual(panel.decodes,['/scene/622288?v=30521b3e081f6d06']);
  assert.equal(timers.size,0);
  panel.isConnected=false;
  ctx.scheduleInspectorCheck();
  assert.equal(timers.size,0);
});

test('nearly transparent scene layers fall back once without losing the weekly deadline',async()=>{
  const due=Date.now()+604800000;
  const a=show('536270',{cachedOriginal:true,nextSceneCheck:due,sceneArt:{version:'0123456789abcdef'}});
  const {ctx}=await app([a]);
  const pixels=new Uint8ClampedArray(24*24*4);
  let samples=0,requests=0;
  ctx.document.createElement=()=>({getContext:()=>({drawImage(){},getImageData(){
    samples++;
    return {data:pixels};
  }})});
  ctx.fetch=()=>{requests++;return Promise.resolve({ok:false})};
  const url=ctx.sceneURL(a);
  const image={dataset:{sceneArt:a.id},currentSrc:url,getAttribute:()=>url,closest:()=>null};
  const panel={style:{setProperty(){}}};
  // A full-size PNG with just a few opaque letters is still an empty panel.
  for(let i=0;i<48;i++)pixels[i*4+3]=255;
  ctx.paintScene(panel,image);
  assert.match(panel.outerHTML,/\/original\/536270/);
  assert.equal(a.sceneArt,undefined);
  assert.equal(a.nextSceneCheck,due);
  assert.doesNotMatch(ctx.inspectorArt(a),/\/scene\//);
  await ctx.checkScene(a);
  assert.equal(requests,0);
  ctx.fetch=async()=>({ok:true,json:()=>({sceneArt:{version:'0123456789abcdef'},nextSceneCheck:due})});
  await ctx.requestArtwork(a,'local');
  assert.equal(a.sceneArt,undefined);
  assert.equal(a.nextSceneCheck,due);
  a.sceneArt={version:'aaaaaaaaaaaaaaaa'};
  ctx.paintScene(panel,image);
  assert.equal(samples,1);
  assert.equal(a.sceneArt.version,'aaaaaaaaaaaaaaaa');
  assert.match(panel.outerHTML,/\/scene\/536270\?v=aaaaaaaaaaaaaaaa/);
  // Transparent margins around a complete illustration are fine.
  for(let i=0;i<360;i++)pixels[i*4+3]=255;
  image.currentSrc=ctx.sceneURL(a);
  assert.equal(ctx.coverHue(image),188);
  assert.equal(samples,2);
  pixels.fill(0);
  assert.equal(ctx.coverHue({dataset:{banner:a.id},currentSrc:'/art/536270.jpg'}),188);
});

test('the carousel only preloads its next visible, unpaused slide',async()=>{
  const items=['1','2','3'].map(id=>show(id,{keyArt:{version:'rev'+id}}));
  const {ctx,run}=await app(items);
  run('year=2023;q=0;homepage()');
  const requests=[];
  ctx.Image=class{set src(url){requests.push(url)}};
  let visible=false,reduced=false;
  ctx.matchMedia=()=>({matches:reduced});
  let loading=true;
  const stage={isConnected:true,dataset:{},classList:{contains:()=>visible},querySelector:()=>loading};
  const prepare=()=>ctx.prepareNextArtwork(stage);
  prepare();
  visible=true;reduced=true;prepare();
  reduced=false;run('slidesPaused=true');prepare();
  run('slidesPaused=false');ctx.document.hidden=true;prepare();
  assert.deepEqual(requests,[]);
  ctx.document.hidden=false;prepare();
  assert.deepEqual(requests,[]);
  loading=false;prepare();prepare();
  assert.deepEqual(requests,['/keyart/2?v=rev2']);
  run('hero=2');prepare();
  assert.equal(requests.at(-1),'/keyart/1?v=rev1');
});

test('a short wide banner is only replaced after a sharper original loads',async()=>{
  const {ctx}=await app([show('350',{banner:true})]);
  const replacements=[];
  const scene={closest:sel=>sel.includes('spotlight'),querySelector:()=>null,
    append:image=>replacements.push(image),classList:{replace(){},contains:()=>true},style:{setProperty(){}}};
  const banner={dataset:{banner:'350'},isConnected:true,closest:()=>scene,remove(){this.isConnected=false},
    naturalWidth:3840,naturalHeight:2160,clientWidth:1400,clientHeight:650};
  ctx.window.devicePixelRatio=1.5;
  ctx.coverHue=()=>180;
  ctx.Image=class{
    constructor(){this.dataset={};this.classList={remove(){}};this.clientWidth=800;this.clientHeight=650}
    remove(){this.removed=true}
  };
  ctx.checkBanner(banner);
  assert.equal(replacements.length,0);
  Object.assign(banner,{naturalWidth:1900,naturalHeight:400});
  for(const [w,h] of [[400,560],[1400,2000]]){
    ctx.checkBanner(banner);
    const candidate=replacements.at(-1);
    assert.equal(candidate.src,'/original/350');
    assert.ok(banner.isConnected);
    Object.assign(candidate,{naturalWidth:w,naturalHeight:h});
    candidate.onload();
    assert.equal(banner.isConnected,w===400);
    assert.equal(!!candidate.removed,w===400);
  }
});

test('an empty historical quarter never borrows a billboard from another season',async()=>{
  const year=new Date().getFullYear()-1;
  const {ctx,run}=await app([show('567896',{year,q:2,date:year+'-07-01',banner:true})]);
  run('year=currentYear-1;q=1');
  const home=ctx.homepage();
  assert.equal(ctx.feature(),'');
  assert.doesNotMatch(home,/\/art\/567896\.jpg/);
});

test('resizing a banner after a cache miss does not repeatedly request the same artwork',async()=>{
  const a=show('130',{banner:true,cachedOriginal:true});
  const {ctx}=await app([a]);
  const candidates=[];
  ctx.Image=class{ remove(){this.removed=true} };
  ctx.window.navigator={connection:{saveData:true}};
  const scene={closest:s=>s.includes('spotlight'),querySelector:()=>null,append:i=>candidates.push(i)};
  const banner={dataset:{banner:a.id},closest:()=>scene,naturalWidth:1900,naturalHeight:400,clientWidth:1500,clientHeight:700};
  ctx.checkBanner(banner);
  assert.equal(candidates[0].src,'/original/130?cached=1');
  candidates[0].onerror();
  assert.equal(a.cachedOriginal,undefined);
  ctx.checkBanner(banner);
  assert.equal(candidates.length,1);
  ctx.window.navigator.connection.saveData=false;
  ctx.checkBanner(banner);
  assert.equal(candidates[1].src,'/original/130');
  candidates[1].onerror();
  ctx.checkBanner(banner);
  assert.equal(candidates.length,2);
});

test('shelf cards keep a full detail link and use local art only for works with a banner',async()=>{
  const banner=show('1',{banner:true,aid:'42'}),plain=show('2',{cachedThumb:true});
  const {ctx}=await app([banner,plain]);
  const card=ctx.filmCard(banner,'picked');
  assert.match(card,/href="\/anime\/42"/);
  assert.match(card,/data-do="inspect"/);
  assert.match(card,/aria-expanded="false"/);
  assert.match(card,/\/art\/1\.jpg/);
  const poster=ctx.filmCard(plain,'picked');
  assert.match(poster,/href="\/anime\/bgm-2"/);
  assert.doesNotMatch(poster,/\/art\//);
  assert.match(poster,/\/(?:thumb|cover)\/2\b/);
  const row=ctx.strip('季度精选',[banner,plain],'picked');
  assert.equal((row.match(/data-banner=/g)||[]).length,1);
  assert.equal((row.match(/<h3 class="filmTitle/g)||[]).length,2);
});

test('only reviewed cached key art replaces a landscape tile, never a chart poster',async()=>{
  const a=show('106207',{score:8.4,keyArt:{x:50,y:34,frame:193,version:'fresh',shelfOnly:true,cached:true}});
  const {ctx,run}=await app([a]);
  for(const [tile,cached,unavailable] of [[false,true,false],[true,false,false],[true,true,true]]){
    Object.assign(a.keyArt,{tile,cached,unavailable});
    assert.doesNotMatch(ctx.filmCard(a,'gems'),/\/keyart\//);
    assert.match(ctx.filmCard(a,'gems'),/\/cover\/106207/);
  }
  Object.assign(a.keyArt,{tile:true,unavailable:false,crop:[10,19,23,56]});
  const card=ctx.filmCard(a,'gems');
  assert.match(card,/data-pending-src="\/keyart\/106207\?v=fresh&amp;cached=1"/);
  assert.match(card,/--portion-x:0\.23;--portion-y:0\.56/);
  assert.doesNotMatch(card,/data-cover=|data-banner=/);
  assert.match(ctx.tileImage(a,true),/class="slideImage".*src="\/keyart\/106207\?v=fresh&amp;cached=1"/);
  assert.doesNotMatch(ctx.filmCard(a,'annual'),/data-tile-art/);
  assert.match(ctx.filmCard(a,'annual'),/data-cover="106207"/);
  run("coverMode='standard'");
  a.banner=true;
  assert.match(ctx.filmCard(a,'picked'),/data-banner="106207"/);
});

test('positions are relative to the usable art, including when the title panel is on the left',async()=>{
  const a=show('42',{keyArt:{version:'reviewed',frame:134,x:50,y:75,crop:[60,10,40,80],
    tile:true,tileX:0,tileY:25,cached:true}});
  const {ctx}=await app([a]);
  assert.equal(ctx.keyPosition(a.keyArt),'80% 70%');
  assert.equal(ctx.keyPosition(a.keyArt,true),'60% 30%');
  assert.match(ctx.inspectorArt(a),/--key-position:80% 70%/);
  assert.match(ctx.tileImage(a),/--key-position:60% 30%/);
  assert.match(ctx.tileImage(a,true),/--key-position:60% 30%/);
  assert.match(ctx.previewStill(a),/object-position:60% 30%/);
  assert.equal(ctx.keyPosition({...a.keyArt,crop:undefined},true),'0% 25%');
});

test('a tall pair of leads can keep more height on the shelf without changing other frames',async()=>{
  const a=show('42',{score:8,keyArt:{version:'pair',frame:128,x:50,y:37,crop:[0,0,40,100],
    tile:true,tileY:52,tileWidth:73,cached:true}});
  const {ctx}=await app([a]);
  const card=ctx.tileImage(a);
  assert.match(card,/class="framedTile".*--portrait-width:73%/);
  assert.match(card,/--key-position:20% 52%/);
  assert.match(card,/data-pending-src="\/keyart\/42\?v=pair&amp;cached=1"/);
  assert.doesNotMatch(card,/\ssrc=/);
  assert.doesNotMatch(ctx.tileImage(a,true)+ctx.inspectorArt(a)+ctx.filmCard(a,'annual'),/framedTile/);
  a.keyArt.cached=false;
  assert.doesNotMatch(ctx.tileImage(a),/framedTile|\/keyart\//);
});

test('small previews smooth the local original at device density and keep its crop',async()=>{
  const {ctx}=await app();
  let desktop=true,draws=0,lost;
  ctx.matchMedia=()=>({matches:desktop});
  ctx.window.devicePixelRatio=1.25;
  const image={clientWidth:320,clientHeight:180,naturalWidth:1920,naturalHeight:1080,
    style:{cssText:'--key-position:75% 34%;--portion-x:0.5'},after(el){this.nextElementSibling=el}};
  const context={drawImage(src,x,y,w,h){
    assert.equal(src,image);
    assert.equal(this.imageSmoothingQuality,'high');
    assert.deepEqual([x,y,w,h],[0,0,400,225]);
    draws++;
  }};
  ctx.document.createElement=type=>{
    assert.equal(type,'canvas');
    return {style:{},setAttribute(){},getContext:()=>context,matches:q=>q==='.tilePreview',
      addEventListener(name,fn){if(name==='contextlost')lost=fn},
      remove(){image.nextElementSibling=null}};
  };
  ctx.sampleTile(image);
  assert.equal(image.nextElementSibling.style.cssText,image.style.cssText);
  ctx.sampleTile(image);
  assert.equal(draws,1);
  lost();
  assert.equal(image.nextElementSibling,null);
  ctx.sampleTile(image);
  ctx.window.devicePixelRatio=4;
  ctx.sampleTile(image);
  assert.equal(image.nextElementSibling,null);
  ctx.window.devicePixelRatio=1.25;
  desktop=false;
  ctx.sampleTile(image);
  assert.equal(draws,2);
  assert.equal(image.naturalWidth,1920);
});

test('visible desktop tiles upgrade two at a time and respect bandwidth and cache changes',async()=>{
  const items=['1','2','3'].map(id=>show(id,{keyArt:{tile:true,version:id}}));
  const {ctx,run}=await app(items);
  const decoders=[];
  ctx.Image=class{decode(){const d=Promise.withResolvers();decoders.push(d);return d.promise}};
  ctx.window.navigator={onLine:true,connection:{saveData:true}};
  ctx.window.matchMedia=()=>({matches:true});
  run("for(const a of all)landscapeCards.add({isConnected:true,dataset:{id:a.id}})");
  ctx.upgradeLandscapes();
  assert.equal(decoders.length,0);
  ctx.window.navigator.connection.saveData=false;
  ctx.window.matchMedia=()=>({matches:false});
  ctx.upgradeLandscapes();
  assert.equal(decoders.length,0);
  ctx.window.matchMedia=()=>({matches:true});
  run("coverMode='standard'");
  ctx.upgradeLandscapes();
  assert.equal(decoders.length,0);
  run("coverMode='smart'");
  ctx.upgradeLandscapes();
  ctx.upgradeLandscapes();
  assert.equal(decoders.length,2);
  decoders[0].resolve();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(decoders.length,3);
  assert.equal(items[0].keyArt.cached,true);
  ctx.forgetScenes();
  decoders[1].resolve();
  decoders[2].reject(new Error('image unavailable'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(!!items[1].keyArt.cached,false);
  assert.equal(!!items[2].keyArt.cached,false);
  assert.equal(run('landscapeRequests.size'),0);
});

test('detail posters sample at physical size, replace stale pixels and keep the zoom source',async()=>{
  const {ctx,run,events}=await app();
  const original='http://127.0.0.1:8756/original/517057';
  const image={clientWidth:234,clientHeight:330,naturalWidth:1445,naturalHeight:2048,
    isConnected:true,currentSrc:original,dataset:{cover:'517057'},style:{cssText:''},
    matches:q=>q.includes('.titlePoster'),after(node){this.nextElementSibling=node}};
  ctx.location={origin:'http://127.0.0.1:8756'};
  ctx.matchMedia=()=>({matches:true});
  ctx.window.devicePixelRatio=1.5;
  const observed=[],draws=[];
  run('tileSizes').unobserve=()=>{};
  Object.assign(run('visibleTiles'),{observe:im=>observed.push(im),unobserve(){}});
  ctx.document.createElement=()=>({
    style:{},setAttribute(){},addEventListener(){},matches:q=>q==='.tilePreview',
    remove(){image.nextElementSibling=null},
    getContext:()=>({drawImage(...args){draws.push(args)}})
  });
  ctx.watchPosterSample(image);
  assert.deepEqual(observed,[image]);
  const box={width:234,height:330};
  ctx.sampleTile(image,box);
  const canvas=image.nextElementSibling;
  assert.deepEqual([canvas.width,canvas.height],[351,495]);
  const [source,x,y,w,h]=draws[0];
  assert.equal(source,image);
  assert.equal(x,0);
  assert.equal(2*y+h,495);
  assert.equal(w,351);
  assert.equal(image.currentSrc,original);
  image.currentSrc=original+'?cached=1';
  ctx.watchPosterSample(image);
  assert.equal(image.nextElementSibling,null);
  ctx.sampleTile(image,box);
  assert.equal(draws.length,2);
  for(const handler of events.error)handler({target:image});
  assert.equal(image.nextElementSibling,null);
  image.naturalWidth=400;image.naturalHeight=567;
  ctx.sampleTile(image,box);
  assert.equal(draws.length,2);
});

test('the first successful visual refreshes visible tiles and keeps offscreen copies lazy',async()=>{
  const a=show('42',{keyArt:{version:'reviewed',frame:134,x:50,y:10,tile:true}});
  const {ctx}=await app([a]);
  const frame=(lazy=false,rank=false)=>({innerHTML:'old',closest:()=>rank,matches:()=>false,
    querySelector:q=>q==='[data-pending-src]'&&lazy});
  const visible=frame(),pending=frame(true),chart=frame(false,true),starts=[];
  ctx.document.querySelectorAll=()=>[visible,pending,chart];
  ctx.startPoster=node=>starts.push(node);
  ctx.markKeyArtCached(a);
  ctx.markKeyArtCached(a);
  assert.deepEqual(starts,[visible]);
  assert.match(visible.innerHTML,/data-tile-art="42"/);
  assert.match(pending.innerHTML,/data-pending-src="\/keyart\/42\?v=reviewed&amp;cached=1"/);
  assert.equal(chart.innerHTML,'old');
});

test('file-specific framing follows the original cover and is not inherited by another visual',async()=>{
  const {ctx,run}=await app([show('486347')]);
  const files=JSON.parse(fs.readFileSync(path.join(root,'data','posters.json')));
  const positions=run('Object.entries(coverPositions)');
  for(const [file,hint] of positions){
    const id=file.split('_')[0],values=Array.isArray(hint)?hint:[hint];
    assert.ok(files[id]?.endsWith('/'+file+'.jpg'),file);
    assert.ok(values.length===1||values.length===2);
    assert.ok(values.every(n=>Number.isInteger(n)&&n>=0&&n<=100),file);
    if(values.length===2)assert.ok(values[1]>0);
  }
  const [file,y]=positions.find(([,v])=>typeof v==='number');
  const id=file.split('_')[0],a=show(id,{pic:'https://lain.bgm.tv/r/400/pic/cover/l/'+files[id]});
  assert.equal(ctx.posterPosition(a),y);
  assert.equal(ctx.posterPosition({...a,pic:'https://lain.bgm.tv/'+id+'_new.jpg'}),undefined);
  ctx.location={origin:'http://local'};
  ctx.sampleCrop=(_img,ratio)=>ratio===1.5?71:10;
  const scene={dataset:{scene:'486347'},closest:()=>null};
  const image={currentSrc:'http://local/scene/486347?v=other',dataset:{sceneArt:'486347'},
    naturalWidth:1200,naturalHeight:1800,clientWidth:750,clientHeight:500,
    style:{setProperty(k,v){this[k]=v}}};
  ctx.framePoster(image,scene);
  assert.equal(image.style['--crop'],'71%');
  assert.match(ctx.filmCard(show('486347'),'picked'),/--tile-crop:5%/);
  assert.equal(run('measuredCrops.size'),0);
});

test('a stale tile cache uses the framed main poster without disabling a future billboard download',async()=>{
  const a=show('173849',{keyArt:{tile:true,cached:true,version:'v1',x:50,y:38}});
  const {ctx,events}=await app([a]);
  const frame={querySelectorAll:()=>[]};
  const image={isConnected:true,dataset:{tileArt:a.id},getAttribute:()=>'/keyart/173849?v=v1&cached=1',
    matches:q=>q==='img',closest:q=>q.includes('.poster')?frame:null};
  for(const fn of events.error)fn({target:image});
  assert.match(frame.innerHTML,/data-cover="173849"/);
  assert.equal(a.keyArt.cached,false);
  assert.equal(ctx.keyArtURL(a),'/keyart/173849?v=v1');
  for(const [id,position] of [['93739',7],['106207',74],['173849',0]]){
    assert.ok(ctx.filmCard(show(id),'gems').includes('--tile-crop:'+position+'%;'));
  }
});

test('only the home billboard decorates particles, while every title keeps the season together',async()=>{
  const {ctx}=await app();
  for(const item of [show('568244',{title:'药屋少女的呢喃 第三季'}),show('137',{title:'远方的星空 第三季'})]){
    assert.match(ctx.masthead(item),/<small>的<\/small>.+ <em>第三季<\/em>/);
    for(const title of [ctx.filmTitle(item),ctx.filmTitle(item,'h2',true),ctx.filmTitle(item,'h3')]){
      assert.ok(title.includes(item.title.replace('第三季','<em>第三季</em>')));
      assert.doesNotMatch(title,/<small>/);
    }
  }
});

test('wide covers position the six sample compositions independently of the billboard',async()=>{
  const {ctx}=await app();
  for(const [id,focus] of [['471578',62],['486347',5],['454684',48],['473497',61],['491915',53],['508588',38]]){
    const html=ctx.filmCard(show(id),'picked');
    assert.ok(html.includes('--tile-crop:'+focus+'%'));
    assert.ok(!html.includes('--crop:'+focus+'%'));
    assert.match(html,/<div class="poster">.*<h3 class="filmTitle/s);
  }
  const title=ctx.filmTitle(show('1',{title:'测试 第二&第三赛段'}));
  assert.match(title,/测试<br><em>第二&amp;第三赛段<\/em>/);
  assert.match(ctx.filmTitle(show('2',{title:'测试 最终季 完结篇 后篇'})),/测试<br><em>最终季 完结篇 后篇<\/em>/);
  assert.match(ctx.filmTitle(show('3',{title:'测试 最终章 第4话'})),/测试<br><em>最终章 第4话<\/em>/);
  assert.doesNotMatch(ctx.filmTitle(show('4',{title:'最后的学前篇'})),/<em>/);
});

test('reviewed positions reach every shelf and the small slide preview, including zero and non-Bangumi IDs',async()=>{
  const {ctx,run}=await app([show('899'),show('tmdbtv-286359')]);
  const presets=run('Object.entries(posterCrops)');
  for(const [id,y] of presets){
    assert.match(id,/^[a-zA-Z0-9-]+$/);
    assert.ok(Number.isInteger(y)&&y>=0&&y<=100,id);
  }
  run('heroItems=all');
  for(const a of run('heroItems')){
    const crop='--tile-crop:'+run('tileFocus["'+a.id+'"]')+'%;';
    assert.ok(ctx.feature().includes('data-id="'+a.id+'" data-letter="block" style="'+crop));
    for(const rail of ['picked','library','schedule','movies','atlas','gems','classics','myScores']){
      assert.ok(ctx.filmCard(a,rail).includes(crop),rail);
    }
  }
  assert.match(ctx.feature(),/--tile-crop:0%;/);
});

test('automatic wide crops follow high-contrast detail and keep it clear of the caption',async()=>{
  const {ctx}=await app();
  const w=80,h=116,span=Math.round(w*9/16);
  const pixels=new Uint8ClampedArray(w*h*4);
  assert.equal(ctx.chooseCrop(pixels,w,span),50);
  assert.equal(ctx.chooseCrop(pixels,w,h),22);
  for(const center of [23,47,74]){
    pixels.fill(0);
    for(let y=center-4;y<=center+4;y++)for(let x=30;x<50;x+=2){
      pixels.set([230,192,176,255],4*(w*y+x));
    }
    const top=ctx.chooseCrop(pixels,w,h)*(h-span)/100;
    assert.ok(center-top>span*.25&&center-top<span*.6);
  }
});

test('only local shelf images taller than the frame without a curated position need sampling',async()=>{
  const {ctx}=await app();
  let samples=0;
  ctx.location={origin:'http://local'};
  ctx.document.createElement=()=>({getContext:()=>({drawImage(){samples++},getImageData:()=>({data:new Uint8ClampedArray(80*120*4)})})});
  const tile={dataset:{id:'111'},style:{setProperty(k,v){this[k]=v}},closest:()=>null};
  const image={dataset:{},closest:()=>tile,currentSrc:'http://local/thumb/111',naturalWidth:400,naturalHeight:600};
  ctx.framePoster(image);
  assert.equal(tile.style['--tile-crop'],'22%');
  ctx.framePoster({...image,currentSrc:'http://local/cover/111'});
  tile.dataset.id='112';
  ctx.framePoster({...image,currentSrc:'https://external.test/cover'});
  ctx.framePoster({...image,naturalWidth:1200});
  ctx.framePoster({...image,currentSrc:'http://local/art/112.jpg'});
  ctx.framePoster({...image,dataset:{banner:'112'}});
  ctx.framePoster({...image,dataset:{tileArt:'112'}});
  assert.equal(samples,1);
  ctx.framePoster({...image,naturalWidth:850});
  assert.equal(samples,2);
  tile.dataset.id='486347';
  ctx.framePoster(image);
  tile.dataset.id='113';
  tile.closest=()=>({});
  ctx.framePoster(image);
  assert.equal(samples,2);
});

test('the best available poster frames all copies, even when a thumbnail finishes last',async()=>{
  const {ctx,run}=await app([show('111')]);
  ctx.location={origin:'http://local'};
  let samples=0;
  ctx.chooseCrop=()=>++samples===1?9:67;
  ctx.document.createElement=()=>({getContext:()=>({drawImage(){},getImageData:()=>({data:[]})})});
  const tile=()=>({dataset:{id:'111'},style:{setProperty(k,v){this[k]=v}},closest:()=>null});
  const first=tile(),second=tile(),scene=tile(),old=tile(),rank=tile();
  old.closest=()=>old;
  rank.closest=()=>rank;
  ctx.document.querySelectorAll=selector=>selector.startsWith('.scene')?[scene,old]:[first,second,rank];
  const image={dataset:{cover:'111'},closest:()=>first,currentSrc:'http://local/thumb/111',naturalWidth:120,naturalHeight:180};
  ctx.framePoster(image);
  assert.equal(first.style['--tile-crop'],'9%');
  ctx.framePoster({...image,currentSrc:'http://local/cover/111',naturalWidth:400,naturalHeight:600,closest:()=>second});
  ctx.framePoster(image);
  for(const copy of [first,second])assert.equal(copy.style['--tile-crop'],'67%');
  assert.equal(scene.style['--crop'],'67%');
  assert.equal(rank.style['--tile-crop'],undefined);
  assert.equal(old.style['--crop'],undefined);
  assert.match(run('artDirection(index[111])'),/--tile-crop:67%;/);
  assert.equal(samples,2);
});

test('Bangumi ratings link the correct numeric subject and keep personal scores separate',async()=>{
  const a=show('112',{title:'夏 & "风"',score:7.5,votes:7785});
  const {ctx}=await app([a],{112:{status:'watch',progress:7,score:9}});
  for(const html of [ctx.detailView(a),ctx.previewBody(a),ctx.heroInfo(a)]){
    assert.match(html,/href="https:\/\/bgm.tv\/subject\/112" target="_blank" rel="noopener noreferrer"/);
    assert.match(html,/夏 &amp; &quot;风&quot;/);
    assert.match(html,/7\.5/);
  }
  assert.match(ctx.previewBody(a),/我评 9/);
  assert.match(ctx.sourceRating(a),/7,785 人评分/);
  assert.match(ctx.sourceRating(show('2',{votes:0})),/暂无评分/);
  assert.doesNotMatch(ctx.previewBody(show('mal123')),/bgm\.tv\/subject\//);
});

test('watch controls cover unseen, complete, unnumbered and long-running shows',async()=>{
  const {ctx}=await app([],{1:{status:'watch',progress:24},2:{status:'done',progress:12}});
  const long=ctx.progressPanel(show('1',{eps:75}));
  assert.match(long,/value="24" selected>25 – 48 集/);
  assert.match(long,/看完第 25 集/);
  assert.equal((long.match(/data-do="watchedTo"/g)||[]).length,24);
  assert.doesNotMatch(ctx.progressPanel(show('2')),/data-do="advance"/);
  assert.match(ctx.progressPanel(show('3',{eps:1})),/看过了/);
  const unknown=ctx.progressPanel(show('4',{eps:0}));
  assert.match(unknown,/看完第 1 集/);
  assert.doesNotMatch(unknown,/episodeNumbers|NaN|Infinity/);
  assert.match(unknown,/data-do="edit"/);
});

test('result batches keep film years in order, no redundant short-list footer',async()=>{
  const {ctx,run}=await app();
  run("page='movies'");
  const groups=ctx.resultGroups([show('1'),show('2'),show('3',{date:'2021-12-02'})]);
  assert.deepEqual(Array.from(groups,([year,items])=>[year,items.length]),[['2023',2],['2021',1]]);
  assert.equal(ctx.resultEnd(18,18),'');
  assert.match(ctx.resultEnd(60,78),/再显示 18 部/);
  assert.doesNotMatch(ctx.resultEnd(78,78),/data-do="more"/);
  assert.match(ctx.resultEnd(78,78),/回到顶部/);
});

test('the outgoing list cannot consume the next batch of a new filter',async()=>{
  const items=Array.from({length:60},(_,i)=>show(String(i+1)));
  const {ctx,run}=await app(items);
  run("page='browse';visible=all;limit=30");
  const end={parentElement:{inert:true}};
  ctx.document.querySelector=selector=>selector==='.resultEnd'?end:null;
  ctx.appendResults();
  assert.equal(run('limit'),30);
  assert.equal((ctx.results().match(/data-meta=/g)||[]).length,30);
});

test('a dialog keeps its last frame through exit and a quick reopen prevents stale cleanup',async()=>{
  const {ctx}=await app();
  let release,disposed=0;
  const dispose=()=>disposed++;
  const dialog={open:false,getAnimations:()=>[{
    transitionProperty:'display',finished:new Promise(resolve=>{release=resolve})
  }]};
  ctx.afterDialogClose(dialog,dispose);
  assert.equal(disposed,0);
  dialog.open=true;
  release();
  await Promise.resolve();
  assert.equal(disposed,0);
  dialog.open=false;
  ctx.afterDialogClose(dialog,dispose);
  release();
  await Promise.resolve();
  assert.equal(disposed,1);
  ctx.afterDialogClose({open:false},dispose);
  assert.equal(disposed,2);
});

test('title and synopsis are escaped in shelf artwork and hero copy',async()=>{
  const item=show('1',{title:'夏「"」 & <海> 第二季',summary:'旅途 <开始> & 归来\n[简介原文]\n另一版本'});
  const {ctx}=await app([item]);
  const card=ctx.filmCard(item,'picked'),hero=ctx.heroInfo(item);
  for(const html of [card,hero]){
    assert.match(html,/夏「&quot;」 &amp; &lt;海&gt;/);
    assert.match(html,/第二季/);
    assert.doesNotMatch(html,/<海>/);
  }
  assert.match(hero,/旅途 &lt;开始&gt; &amp; 归来/);
  assert.doesNotMatch(hero,/<开始>|另一版本/);
});

test('the shelf and inline actions follow saved progress, including shows without a known total',async()=>{
  const item=show('1'),unknown=show('2',{eps:0}),done=show('3'),newShow=show('4');
  const {ctx}=await app([item,unknown,done,newShow],{
    1:{status:'watch',progress:4,score:9},2:{status:'watch',progress:2},3:{status:'done',progress:12}
  });
  const card=ctx.filmCard(item,'library');
  assert.match(card,/data-do="resume"/);
  assert.match(card,/下一集 · 第 5 集/);
  assert.equal(ctx.nextEpisode(unknown),'下一集 · 第 3 集');
  assert.equal(ctx.nextEpisode(done),'');
  assert.equal(ctx.nextEpisode({...item,eps:4}),'已追完');
  assert.equal(ctx.nextEpisode({...item,eps:1}),'');
  assert.match(card,/4\s*\/\s*12\s*集/);
  assert.match(card,/data-do="advance"/);
  assert.match(ctx.filmCard(item,'myScores'),/我评 9/);
  const waiting=ctx.filmCard(unknown,'library');
  assert.match(waiting,/data-do="advance"/);
  assert.doesNotMatch(waiting,/NaN|Infinity|\/\s*0\s*集/);
  assert.doesNotMatch(ctx.filmCard(done,'picked'),/data-do="advance"/);
  assert.match(ctx.filmActions(newShow),/data-do="follow"/);
  const actions=ctx.filmActions(item);
  for(const name of ['edit','mark','rate','downloads'])assert.ok(actions.includes('data-do="'+name+'"'),name);
});

test('live scores leave default order stable until a calendar refresh reindexes a title',async()=>{
  const first=show('1',{score:6,day:1,related:undefined}),second=show('2',{score:7,day:1});
  const {ctx,run}=await app([first,second]);
  ctx.refreshMetadata=()=>{};
  const ids=()=>Array.from(ctx.list(),a=>a.id);
  run("page='browse'");
  assert.deepEqual(ids(),['2','1']);
  first.score=9;
  assert.deepEqual(ids(),['2','1']);
  run("sort='score'");
  assert.deepEqual(ids(),['1','2']);
  run("sort='rank'");
  assert.ok(ctx.applyCalendar([show('1',{day:1,score:8}),show('3',{day:2,score:7.5})]));
  assert.deepEqual(ids(),['1','3','2']);
});

test('quarter statistics count finished works by broadcast date and leave empty quarters clickable',async()=>{
  const titles=[show('1'),show('2'),show('3',{year:2024,q:3}),show('4',{q:1}),show('5',{q:2})];
  const done={status:'done',date:'2026-01-01',progress:12};
  const {ctx}=await app(titles,{1:done,2:done,3:done,4:{status:'watch',progress:1},5:{status:'wish',progress:0}});
  const html=ctx.statistics();
  const cells=Array.from(html.matchAll(/data-do="heat" data-v="([^"]+)">([^<]+)</g),m=>[m[1],m[2]]);
  assert.deepEqual(cells,[['2024-0','冬季 0'],['2024-1','春季 0'],['2024-2','夏季 0'],['2024-3','秋季 1'],
    ['2023-0','冬季 2'],['2023-1','春季 0'],['2023-2','夏季 0'],['2023-3','秋季 0']]);
});

test('annual picks use only loaded, sufficiently rated titles from the selected year',async()=>{
  const {ctx,run}=await app([
    show('1',{score:7.3,votes:30}),show('2',{score:9.5,votes:29}),show('3',{score:8.1}),
    show('4',{score:8.1,votes:201}),show('5',{score:9.2,year:2022}),show('6',{score:6.9}),show('7')
  ]);
  run('year=2023');
  const html=ctx.annualChart();
  assert.match(html,/2023 年 · 仅统计已载入评分/);
  assert.deepEqual(Array.from(html.matchAll(/data-meta="(\d+)"/g),m=>m[1]),['4','3','1']);
  assert.match(html,/第 1 名，番剧 4，8.1 分/);
  run('year=2022');
  assert.equal(ctx.annualChart(),'');
});

test('completed recommendations rotate without unverified dates or invented scores',async()=>{
  const ended=Array.from({length:16},(_,i)=>show(String(i),{score:7+i/10,end:'2023-03-21'}));
  const {ctx,run}=await app([...ended,show('17',{score:10}),show('18',{end:'2999-01-01',score:10}),
    show('19',{end:'2022-12-01',score:10}),show('20',{end:'2023-01-05',score:10,type:'剧场版'})]);
  assert.match(ctx.gems(),/完结佳作/);
  const first=Array.from(ctx.gemBatch(),x=>x.id);
  run('gemsOffset=8');
  const second=Array.from(ctx.gemBatch(),x=>x.id);
  assert.deepEqual([...first,...second],ended.map(x=>x.id).reverse());
  const short=await app(ended.slice(0,9));
  assert.match(short.ctx.gems(),/换一批/);
  const page=Array.from(short.ctx.gemBatch(),a=>a.id);
  short.run('gemsOffset+=gemsPool.size');
  assert.equal(page.length,4);
  assert.ok(short.ctx.gemBatch().every(a=>!page.includes(a.id)));
  const offline=await app([show('1',{end:'2023-03-01'}),show('2',{end:''})]);
  const html=offline.ctx.gems();
  assert.match(html,/完结补番/);
  assert.doesNotMatch(html,/完结佳作|换一批|data-meta="2"/);
});

test('studio links match entire credits and co-productions, escape markup and survive URL navigation',async()=>{
  const items=[show('1',{studio:'J.C. Staff / j.c.staff co., ltd.'}),show('2',{studio:'j.c.staff / OLM, inc.'}),
    show('3',{studio:'J.C. Staff Extra'}),show('4',{studio:'A & B "<test>"'})];
  const {ctx,run}=await app(items);
  assert.equal(ctx.studios(items[0]).size,1);
  assert.equal(ctx.studios(items[1]).size,2);
  assert.match(ctx.studioLinks(items[3]),/A &amp; B &quot;&lt;test&gt;&quot;/);
  run("page='browse';browseStudio='J.C. Staff'");
  assert.deepEqual(Array.from(ctx.list(),a=>a.id).sort(),['1','2']);
  assert.equal(new URL(ctx.url(),'http://localhost').searchParams.get('studio'),'J.C. Staff');
  assert.equal(ctx.routeState().browseStudio,'J.C. Staff');
  run('reset()');
  assert.equal(ctx.list().length,4);
  assert.equal(ctx.url(),'/browse');
});

test('tag-only studio is clickable before opening details and remains in its own filtered results',async()=>{
  const item=show('664389',{subjectTags:['2026年10月','漫画改','TV','战斗','SILVERLINK.','恋爱','2026','漫改']});
  const {ctx,run}=await app([item,show('411276',{studio:'silver link.'}),
    show('517027',{animationStudio:'SILVER LINK.×BLADE'}),
    show('2',{studio:'Silver Link. Extra'}),show('3',{studio:'st.silver / silver co. ltd.'})]);
  const link=/href="\/browse\?studio=SILVERLINK\." data-do="browseStudio" data-v="SILVERLINK\."[^>]*>SILVERLINK\.<\/a>/;
  const detail=ctx.detailView(item),preview=ctx.previewBody(item);
  assert.match(detail.split('<div class="tags">')[1].split('</div>')[0],link);
  assert.match(detail.split('<section class="facts">')[1],link);
  assert.match(preview,link);
  assert.doesNotMatch(preview,/class="peekTags"[^<]*SILVERLINK/);
  assert.match(ctx.shelfCredits(item),link);
  run("section='staff'");
  assert.match(ctx.detailBlock(item),link);
  assert.match(ctx.detailBlock(item),/制作公司（标签）/);
  assert.deepEqual(Array.from(ctx.displayTags(item)),['漫画改','战斗','恋爱','漫改']);
  assert.deepEqual(item.tags,[]);
  run("page='browse';browseStudio='ＳＩＬＶＥＲ ＬＩＮＫ．'");
  assert.deepEqual(Array.from(ctx.list(),a=>a.id).sort(),['411276','517027','664389']);
  run("browseStudio='BLADE'");
  assert.deepEqual(Array.from(ctx.list(),a=>a.id),['517027']);
});

test('each genre is a separate link in the hover card, detail header and wide list',async()=>{
  const tags=['喜剧','剧情','校园','日常'];
  const item=show('622288',{title:'FX战士久留美',tags,studio:'パッショーネ'});
  const {ctx,run}=await app([item]);
  run("page='browse';expandedCards=true");
  for(const html of [ctx.previewBody(item),ctx.detailView(item),ctx.card(item)]){
    assert.deepEqual([...html.matchAll(/data-do="browseTag" data-v="([^"]+)"/g)].map(m=>m[1]),tags);
    for(const t of tags)assert.ok(html.includes('href="/browse?tag='+encodeURIComponent(t)+'"'));
    assert.match(html,/data-do="browseStudio" data-v="パッショーネ"/);
    assert.doesNotMatch(html,/target="_blank"[^>]*>校园/);
  }
  assert.match(ctx.card(item),/class="entry"[\s\S]*?<\/a>\s*<div class="cardFacts">[\s\S]*?data-do="browseTag"/);
  assert.match(ctx.workDetails(item),/href="\/browse\?tag=[^"]+" target="_blank" rel="noopener"[^>]*>校园/);
  run('bulk=true');
  assert.doesNotMatch(ctx.card(item),/tagLink|studioLink/);
  assert.match(ctx.card(item),/<span>校园<\/span>/);
});

test('Bangumi tag links include titles with catalog genres, combine with other filters, and remain removable',async()=>{
  const item=show('664389',{subjectTags:['2026年10月','漫画改','战斗','SILVERLINK.','恋爱','漫改']});
  const {ctx,run}=await app([item,show('622288',{studio:'passione',tags:['校园'],subjectTags:['漫画改','投资']}),
    show('3',{studio:'SILVER LINK.',tags:['恋爱','校园']}),show('4',{tags:['剧情']})]);
  ctx.window.scrollTo=ctx.render=ctx.closePopups=ctx.history.pushState=ctx.history.replaceState=()=>{};
  for(const html of [ctx.previewBody(item),ctx.detailView(item)]){
    assert.deepEqual([...html.matchAll(/data-do="browseTag" data-v="([^"]+)"/g)].map(m=>m[1]),['漫画改','战斗','恋爱','漫改']);
    assert.match(html,/data-do="browseStudio" data-v="SILVERLINK\."/);
  }
  ctx.navigate('browse','',false,{tags:['漫画改','漫画改','未收录的标签','']});
  assert.deepEqual(Array.from(ctx.list(),a=>a.id).sort(),['622288','664389']);
  assert.deepEqual(new URL(ctx.url(),'http://localhost').searchParams.getAll('tag'),['漫画改']);
  assert.match(ctx.browseHeading(),/data-do="tag" data-v="漫画改" aria-pressed="true"/);
  assert.match(ctx.browseHeading(),/取消筛选「漫画改」/);
  assert.doesNotMatch(ctx.browseHeading(),/投资|未收录的标签/);
  assert.deepEqual(Array.from(run('tagNames')).sort(),['恋爱','校园','剧情'].sort());
  ctx.navigate('browse','',false,{tags:['漫画改','校园']});
  assert.deepEqual(Array.from(ctx.list(),a=>a.id),['622288']);
  ctx.navigate('browse','',false,{tags:['恋爱'],studio:'SILVER LINK.'});
  assert.deepEqual(Array.from(ctx.list(),a=>a.id).sort(),['3','664389']);
  run('reset()');
  assert.doesNotMatch(ctx.browseHeading(),/漫画改/);
});

test('detailed tags count each work once, intersect with studio, year, status and text, and work offline',async()=>{
  const titles=[
    show('1',{title:'回声',tags:['校园'],studio:'Studio',subjectTags:['社团','社团']}),
    show('2',{title:'回声 二',studio:'Studio',subjectTags:['社团']}),
    show('3',{title:'回声 三',studio:'Studio',year:2024}),
    show('4',{title:'回声 四',studio:'Other'}),
    show('5',{title:'其他',studio:'Studio'}),
    show('6',{title:'回声 六',studio:'Studio'})
  ];
  const {ctx,run}=await app(titles,{'6':{status:'watch'}});
  const before=ctx.weight(titles[0]);
  ctx.indexDetailTags({'青春生活':{'社团':['1','3','4','5','6'],'职场':['2']},'兴趣文化':{'乐队':['1']}});
  assert.equal(ctx.weight(titles[0]),before);
  assert.deepEqual(Array.from(run('tagNames')),['校园']);
  assert.deepEqual(Array.from(ctx.displayTags(titles[0])),['校园']);
  ctx.window.matchMedia=()=>({matches:true});
  ctx.window.innerWidth=1366;
  assert.match(ctx.detailTagList(titles[0]),/data-do="browseTag" data-v="乐队"/);
  assert.doesNotMatch(ctx.detailBlock(titles[0]),/data-do="browseTag" data-v="乐队"/);
  run("page='browse';query='回声';browseStudio='Studio';browseYear='2023';status='none';selectedTags=['校园']");
  assert.match(ctx.browseHeading(),/title="浏览 3 个标签">详细标签<svg/);
  const pool=ctx.filteredTitles([]);
  const preview=ctx.previewTagsForSelection(pool,['社团']);
  assert.equal(preview.total,2);
  assert.deepEqual(Object.fromEntries(preview.counts),{'乐队':1,'社团':2,'职场':1});
  assert.equal(ctx.previewTagsForSelection(pool,['校园','社团','乐队']).total,1);
  assert.equal(ctx.previewTagsForSelection(pool,['乐队','职场']).total,0);
  assert.deepEqual(Array.from(run('selectedTags')),['校园']);
  run("selectedTags=browseTags(['社团','乐队','乐队','不存在'])");
  assert.deepEqual(Array.from(ctx.list(),a=>a.id),['1']);
  assert.deepEqual(new URL(ctx.url(),'http://localhost').searchParams.getAll('tag'),['社团','乐队']);
  assert.match(ctx.browseHeading(),/取消筛选「乐队」/);
  run("detailParts.set('1',{subject:{tags:['新标签']}})");
  assert.equal(ctx.hasTag(titles[0],'乐队'),true);
  assert.equal(ctx.hasTag(titles[0],'新标签'),true);
});

test('popular tags use distinct Bangumi titles, cap the list and fall back to local matches',async()=>{
  const titles=[show('1',{tags:['校园']}),show('2',{tags:['校园']}),show('3',{tags:['校园']})];
  const {ctx}=await app(titles);
  const rest=Array.from({length:22},(_,i)=>'题材'+i);
  ctx.indexDetailTags({
    '类型':{'校园':[],'音乐':['1','2'],'日常':['1'],...Object.fromEntries(rest.map(t=>[t,['1']]))},
    _bangumi:{'1':['日常','日常','日常','音乐',...rest],'2':['音乐']}
  });
  const hot=Array.from(ctx.popularTags(titles));
  assert.deepEqual(hot,['音乐','日常',...rest.slice(0,18)]);
  assert.deepEqual(Array.from(ctx.popularTags([titles[2]])),['校园']);
  assert.deepEqual(Array.from(ctx.popularTags([])),[]);
  assert.deepEqual(Array.from(ctx.searchTags('题材21')),['题材21']);
});

test('search across categories normalizes aliases, avoids duplicates and finds whole groups',async()=>{
  const {ctx,run}=await app([]);
  ctx.indexDetailTags({'原作来源':{'漫画改':[],'原创':[]},'改编细分':{'视觉小说改':[],'网漫改':[]},
    '类型':{'治愈':[],'BL':[]},_aliases:{'漫改':'漫画改','GAL改':'视觉小说改','治愈系':'治愈'}});
  const normalize=run('tagTerm');
  const search=term=>Array.from(ctx.searchTags(normalize(term)));
  assert.deepEqual(search('漫改'),['漫画改','网漫改']);
  assert.deepEqual(search('  ｇＡｌ改 '),['视觉小说改']);
  assert.deepEqual(search('原作来源'),['漫画改','原创']);
  assert.deepEqual(search('治愈'),['治愈']);
  assert.deepEqual(search('bl'),['BL']);
  assert.deepEqual(search('未收录'),[]);
});

test('desktop details keep all topic links in one expandable list and production credits separate',async()=>{
  const item=show('1',{title:'异国日记',tags:['恋爱','剧情','日常'],studio:'朱夏',subjectTags:['漫改','日常','朱夏']});
  const {ctx}=await app([item]);
  ctx.window.matchMedia=()=>({matches:true});
  ctx.window.innerWidth=1440;
  ctx.indexDetailTags({'原作来源':{'漫画改':['1']},'基础题材':{'日常':[],'治愈':['1']},'青春生活':{'家庭':['1'],'育儿':['1']},
    _aliases:{'漫改':'漫画改'},_bangumi:{'1':['漫画改','日常','治愈']}});
  const details=ctx.detailView(item),tags=ctx.detailTagList(item);
  assert.equal(details.split('aria-label="作品标签"').length,2);
  assert.doesNotMatch(ctx.detailBlock(item),/subjectDetails|browseTag/);
  assert.doesNotMatch(tags,/朱夏|browseStudio/);
  assert.match(details.split('<section class="facts">')[1],/data-do="browseStudio" data-v="朱夏"/);
  const names=html=>[...html.matchAll(/data-do="browseTag" data-v="([^"]+)"/g)].map(m=>m[1]);
  assert.deepEqual(names(tags.split('<div id="extraTitleTags" hidden>')[0]),['漫画改','日常','治愈']);
  assert.deepEqual(names(tags),['漫画改','日常','治愈','恋爱','剧情','家庭','育儿']);
  assert.match(tags,/aria-expanded="false" aria-controls="extraTitleTags"/);
  assert.match(tags,/全部 7 个标签/);
  const opened=ctx.detailView(item,true);
  assert.match(opened,/aria-expanded="true" aria-controls="extraTitleTags"/);
  assert.doesNotMatch(opened,/id="extraTitleTags" hidden/);
  assert.doesNotMatch(ctx.detailTagList(show('2',{tags:['校园','日常']})),/moreTitleTags|extraTitleTags/);
  assert.doesNotMatch(ctx.detailTagList(show('3')),/<a |<button/);
});

test('desktop Bangumi categories switch independently, count alternatives and keep all other filters',async()=>{
  const titles=[show('1',{tags:['校园'],subjectTags:['漫改','原创']}),
    show('2',{tags:['校园']}),show('3',{tags:['校园']}),show('4',{tags:['音乐']})];
  const {ctx,run}=await app(titles);
  ctx.window.matchMedia=()=>({matches:true});
  ctx.window.innerWidth=1706;
  ctx.indexDetailTags({
    '原作来源':{'漫画改':['1','3'],'原创':['2','4']},'受众':{'少年向':['1','2'],'少女向':['3','4']},
    '基础题材':{'校园':[],'音乐':[]},'风格氛围':{'催泪':['1','4']},
    _aliases:{'漫改':'漫画改'},_bangumi:{'1':['漫画改','催泪','校园']}
  });
  assert.deepEqual(Array.from(ctx.titleTags(titles[0])),['漫画改','催泪','校园']);
  assert.deepEqual(Array.from(ctx.displayTags(titles[0])),['校园']);
  assert.equal(ctx.hasTag(titles[0],'原创'),false);
  const tags=ctx.browseTags(['漫改','漫画改','校园','少年向']);
  assert.deepEqual(Array.from(tags),['漫画改','校园','少年向']);
  const preview=ctx.previewTagsForSelection(titles,tags);
  assert.equal(preview.total,1);
  assert.deepEqual(Object.fromEntries(preview.counts),{'漫画改':1,'原创':1,'少年向':1,'少女向':1,'校园':1,'催泪':1});
  const next=ctx.changeTags(tags,'原创');
  assert.deepEqual(Array.from(ctx.filteredTitles(next),a=>a.id),['2']);
  assert.deepEqual(Array.from(ctx.changeTags(next,'漫画改')),Array.from(tags));
  assert.deepEqual(Array.from(ctx.changeTags(next,'','tag')),['原创','少年向']);
  assert.deepEqual(Array.from(ctx.changeTags(next,'','sourceTag')),['校园','少年向']);
  assert.deepEqual(Array.from(ctx.changeTags(next,'','audienceTag')),['原创','校园']);
  run("page='browse';selectedTags=browseTags(['漫改','校园','少年向'])");
  const html=ctx.browseHeading();
  assert.match(html,/data-do="sourceTag" data-v="漫画改" aria-pressed="true"/);
  assert.match(html,/data-do="audienceTag" data-v="少年向" aria-pressed="true"/);
  assert.doesNotMatch(html,/class="extraTags"|详细标签<small>/);
  assert.deepEqual(new URL(ctx.url(),'http://localhost').searchParams.getAll('tag'),Array.from(tags));
  ctx.window.matchMedia=()=>({matches:false});
  assert.deepEqual(Array.from(ctx.titleTags(titles[0])),['校园']);
  assert.doesNotMatch(ctx.browseHeading(),/data-do="(?:source|audience)Tag"/);
  assert.match(ctx.browseHeading(),/class="extraTags"/);
});

test('a clickable cached tag always leads back to its title, including on a live metadata update',async()=>{
  const titles=[show('1',{subjectTags:['游戏改','漫改','校园','治愈系']}),show('2',{subjectTags:['轻改']})];
  const {ctx,run}=await app(titles);
  ctx.window.matchMedia=()=>({matches:true});
  ctx.window.innerWidth=1440;
  ctx.indexDetailTags({'原作来源':{'漫画改':['1'],'游戏改':[],'小说改':['2'],'轻小说改':[]},
    '基础题材':{'治愈':[]},_aliases:{'漫改':'漫画改','轻改':'轻小说改','治愈系':'治愈'}});
  assert.deepEqual(Array.from(ctx.displayTags(titles[0])),['漫改','校园','治愈系']);
  assert.deepEqual(Array.from(ctx.titleTags(titles[0])),['漫画改','校园','治愈']);
  assert.equal(ctx.hasTag(titles[0],'游戏改'),false);
  assert.equal(ctx.hasTag(titles[1],'轻小说改'),true);
  for(const a of titles)for(const t of ctx.titleTags(a))assert.ok(ctx.hasTag(a,t),t);
  run("detailParts.set('1',{subject:{tags:['科幻','游戏改']}})");
  assert.equal(ctx.hasTag(titles[0],'校园'),false);
  assert.equal(ctx.hasTag(titles[0],'科幻'),true);
  assert.doesNotMatch(ctx.detailView(titles[0]),/data-v="游戏改"/);
});

test('a missing or malformed tag index leaves the regular catalogue usable',async()=>{
  const {ctx,run}=await app([show('1',{tags:['科幻']})]);
  for(const data of [undefined,[],{broken:{'无效':null}}])ctx.indexDetailTags(data);
  run("page='browse';selectedTags=['科幻']");
  assert.doesNotMatch(ctx.browseHeading(),/class="moreTags"/);
  assert.equal(ctx.list().length,1);
});

test('the download dialog pauses unfinished covers and resumes pending work without overwriting new sources',async()=>{
  const {ctx,run}=await app([]);
  function cover(src,complete=false){
    return {src,complete,dataset:{},getAttribute(){return this.src},
      hasAttribute(){return !!this.src},removeAttribute(){delete this.src}};
  }
  const images=[cover('/cover/1?bgm=1'),cover('/original/2?cached=1'),cover('/thumb/3',true),cover('/art/4.jpg')];
  const jobs=[];
  run('main').querySelectorAll=selector=>selector.includes('paused-src')?images.filter(i=>i.dataset.pausedSrc):
    selector.includes('pending-src')?[]:images;
  ctx.watchCardImages=ctx.upgradeLandscapes=()=>{};
  ctx.loadInfo=a=>jobs.push(a.id);
  ctx.pauseCardLoading();
  run("queue.set('1',{id:'1'});nextInfo()");
  assert.deepEqual(jobs,[]);
  assert.deepEqual(images.map(im=>im.src),[undefined,undefined,'/thumb/3','/art/4.jpg']);
  images[1].src='/thumb/2';
  ctx.resumeCardLoading();
  assert.deepEqual(jobs,['1']);
  assert.deepEqual(images.map(im=>im.src),['/cover/1?bgm=1','/thumb/2','/thumb/3','/art/4.jpg']);
  assert.ok(images.every(im=>!im.dataset.pausedSrc));
});

test('a newly loaded tag escapes markup, round trips punctuation and never becomes a status label',async()=>{
  const item=show('1'),tag='A & B+"<tag>" # /';
  const {ctx,run}=await app([item]);
  run("detailParts.set('1',{subject:{tags:[]}})").get('1').subject.tags=[tag,tag,'watch','  '];
  const html=ctx.previewBody(item);
  assert.equal((html.match(/data-do="browseTag"/g)||[]).length,2);
  assert.match(html,/A &amp; B\+&quot;&lt;tag&gt;&quot;/);
  assert.doesNotMatch(html,/<tag>/);
  const url=new URL(html.match(/href="(\/browse\?tag=[^"]+)"/)[1],'http://localhost');
  assert.equal(url.searchParams.get('tag'),tag);
  assert.deepEqual(Array.from(ctx.browseTags([tag,'watch'])),[tag,'watch']);
  run("page='browse';selectedTags=browseTags(subjectTags(all[0]))");
  assert.equal(ctx.list().length,1);
  assert.match(ctx.browseHeading(),/data-v="watch" aria-pressed="true">watch<\/button>/);
  assert.doesNotMatch(ctx.browseHeading(),/<tag>/);
});

test('joint credits link independently, preserving original source roles and company punctuation',async()=>{
  const item=show('1',{studio:'madhouse inc. / production i.g., inc.'});
  const {ctx,run}=await app([item,show('2',{studio:'production i.g'}),show('3',{studio:'MADHOUSE'})]);
  run(`detailParts.set('1',{subject:{staff:[['动画制作','MADHOUSE×Production I.G'],['制作','电影制作委员会']]}})`);
  for(const html of [ctx.detailBlock(item),ctx.shelfCredits(item)]){
    assert.equal((html.match(/data-do="browseStudio"/g)||[]).length,2);
    assert.match(html,/data-v="MADHOUSE"/);
    assert.match(html,/data-v="Production I.G"/);
    assert.match(html,/电影制作委员会/);
  }
  run(`detailParts.set('1',{persons:[{role:'动画制作',name:'MADHOUSE'},{role:'动画制作',name:'Production I.G'}]})`);
  assert.equal((ctx.detailBlock(item).match(/data-do="browseStudio"/g)||[]).length,2);
  for(const separator of ['／','/','×','、','・']){
    assert.equal(ctx.creditParts('MADHOUSE'+separator+'Production I.G').size,2);
  }
  for(const name of ['3×Cube','A・C・G・T','A & B','Production +h.','GAINAX（Death / Rebirth）']){
    assert.deepEqual(Array.from(ctx.creditParts(name).values()),[name]);
  }
});

test('only whole known company tags fill missing credits, including aliases and late metadata',async()=>{
  const item=show('1'),other=show('2',{studio:'dōga kōbō / doga kobo'});
  const {ctx,run}=await app([item,other,show('3',{animationStudio:'動画工房'}),show('4',{studio:'萌 / N/A'})]);
  run(`detailParts.set('1',{subject:{staff:[['制作','委员会']],tags:['萌','TV','动画工房作品','未知公司','2023']}})`);
  assert.equal(ctx.studios(item).size,0);
  run(`detailParts.get('1').subject.tags.push('动画工房');page='browse';browseStudio='動画工房'`);
  assert.deepEqual(Array.from(ctx.list(),a=>a.id).sort(),['1','2','3']);
  assert.equal(ctx.studios(other).size,1);
  run(`detailParts.get('1').subject.staff.push(['动画制作','Studio A'])`);
  assert.equal(ctx.studioName(item),'Studio A');
  assert.deepEqual(Array.from(ctx.list(),a=>a.id).sort(),['2','3']);
  assert.match(ctx.detailBlock(item),/data-v="Studio A"/);
});

test('late tags and a studio join an active hover preview without replacing existing links',async()=>{
  const item=show('1');
  const {ctx,run}=await app([item,show('2',{studio:'Studio KAI'})]);
  const preview=run('preview');
  let added='';
  Object.assign(preview,{hidden:false,dataset:{id:'1'},matches:()=>true,
    querySelector:s=>s==='.peekContent'?{insertAdjacentHTML:(_,html)=>added+=html}:added});
  ctx.positionPreview=()=>{};
  run(`previewEntry={isConnected:true,dataset:{v:'1'}};detailParts.set('1',{subject:{tags:['StudioKAI','漫画改']}})`);
  ctx.refreshPreview(item);
  ctx.refreshPreview(item);
  assert.equal((added.match(/data-do="browseStudio"/g)||[]).length,1);
  assert.match(added,/data-v="StudioKAI"/);
  assert.equal((added.match(/data-do="browseTag"/g)||[]).length,1);
  assert.match(added,/data-v="漫画改"/);
});

test('wide cards keep company links outside the main link and batch selection, editors retain drafts',async()=>{
  const item=show('1',{studio:'DONGWOO A&E'});
  const {ctx,run}=await app([item]);
  run("page='browse';expandedCards=true");
  assert.match(ctx.card(item),/class="entry"[\s\S]*?<\/a>\s*<div class="cardFacts">[\s\S]*?data-do="browseStudio"/);
  assert.match(ctx.workDetails(item),/href="\/browse\?studio=DONGWOO%20A%26E" target="_blank" rel="noopener"/);
  run('bulk=true');
  assert.doesNotMatch(ctx.card(item),/studioLink/);
  assert.match(ctx.card(item),/DONGWOO A&amp;E/);
});

test('a metadata response mid-click cannot replace the pressed link before the native click',async()=>{
  const item=show('622288',{tags:['校园'],studio:'パッショーネ'});
  const {ctx,run,events}=await app([item]);
  const changes=[],timers=[];
  Object.assign(run('preview'),{contains:()=>false,dataset:{}});
  ctx.clearTimeout=()=>{};
  ctx.setTimeout=fn=>timers.push(fn);
  ctx.paintDetails=()=>changes.push('detail');
  ctx.paintMetadata=()=>changes.push('card');
  events.pointerdown.forEach(fn=>fn({isPrimary:true,target:{closest:()=>true}}));
  ctx.refreshMetadata(item,item.pic);
  ctx.repaintDetails(item,'subject');
  assert.deepEqual(changes,[]);
  ctx.finishLinkPress();
  changes.push('click');
  timers.forEach(fn=>fn());
  assert.deepEqual(changes,['click','card','detail']);
  ctx.repaintDetails(item,'persons');
  assert.equal(changes.length,4);
});

test('keyboard focus stays on the same tag or company occurrence after a delayed update',async()=>{
  const {ctx}=await app();
  const href='/browse?studio=SILVERLINK.';
  const link={href,matches:()=>true,isConnected:true};
  const focused=[];
  ctx.document.links=[{href},link];
  ctx.document.activeElement=link;
  ctx.updateMetadataLinks(()=>{
    link.isConnected=false;
    ctx.document.links=['title','credits'].map(name=>({href,focus:opts=>focused.push([name,opts.preventScroll])}));
  });
  assert.deepEqual(focused,[['credits',true]]);
});

test('recommendations deduplicate official links, prefer them and distinguish genre matches',async()=>{
  const item=show('1',{tags:['冒险','奇幻'],related:['1','2','99']});
  const {ctx,run}=await app([item,show('2',{tags:['奇幻']}),show('3',{tags:['冒险','奇幻']}),show('4',{tags:['运动']})]);
  run("detailParts.set('1',{subjects:['2']})");
  assert.deepEqual(Array.from(ctx.recommendations(item),a=>a.id),['2','3']);
  const links=Array.from(ctx.shelfRecommendations(item).matchAll(/<a [^>]*data-v="(\d+)"[^>]*>([\s\S]*?)<\/a>/g));
  const labels=Object.fromEntries(links.map(([,id,body])=>[id,body]));
  assert.match(labels['2'],/关联作品/);
  assert.match(labels['3'],/冒险|奇幻/);
  assert.doesNotMatch(labels['3'],/关联作品/);
});

test('the five recommendation slots retain official links and the best later matches including ties',async()=>{
  const a=show('1',{tags:['奇幻','冒险'],related:['2','3']});
  const titles=[a,show('2'),show('3'),show('4',{tags:['日常']}),show('5',{tags:['奇幻'],score:9})];
  for(const id of ['9','8','7','6'])titles.push(show(id,{tags:['奇幻','冒险'],score:6}));
  titles.push(show('10',{tags:['奇幻','冒险'],score:8}));
  const {ctx,run}=await app(titles);
  const ids=()=>Array.from(ctx.recommendations(a),item=>item.id);
  assert.deepEqual(ids(),['2','3','10','6','7']);
  run("detailParts.set('1',{subjects:['5','7','8','3','2','4']})");
  assert.deepEqual(ids(),['5','7','8','3','2']);
});

test('the amber default and all previous palettes restore the selected color',async()=>{
  const {ctx}=await app();
  ctx.document.documentElement={dataset:{},hasAttribute:()=>false};
  ctx.getComputedStyle=()=>({backgroundColor:'#141414'});
  ctx.cacheProgress=()=>{};
  let html;
  ctx.popup=(_,body)=>{html=body};
  for(const theme of [null,'mint','sky','sakura','cinema','amber']){
    if(theme)ctx.setPalette(theme);
    ctx.settings();
    const active=html.match(/<input[^>]+\bchecked\b[^>]*>/g)||[];
    assert.equal(active.length,1);
    assert.ok(active[0].includes('value="'+(theme||'amber')+'"'));
  }
});

test('movies stay in the home and schedule views without a dedicated top navigation item',async()=>{
  const {ctx,run}=await app([show('1'),show('2',{banner:true}),show('3',{type:'剧场版'}),
    show('4',{type:'剧场版',q:1,date:'2023-04-08',banner:true})]);
  run('year=2023;q=0');
  assert.equal(run('Object.hasOwn(names,"movies")'),false);
  const home=ctx.homepage();
  function ids(key){
    const row=home.split('data-strip="'+key+'"')[1]?.split('data-strip=')[0]||'';
    return Array.from(row.matchAll(/data-meta="([^"]+)"/g),m=>m[1]).sort();
  }
  assert.deepEqual(ids('picked'),['1','2','3']);
  assert.deepEqual(ids('movies'),['3']);
  assert.doesNotMatch(home,/\/art\/4\.jpg/);
  assert.match(ctx.schedule(),/data-do="nav" data-v="movies"/);
});

test('a supplemental studio and descriptive tags appear without duplicate date or format labels',async()=>{
  const item=show('1',{score:7.5});
  const {ctx,run}=await app([item]);
  run(`detailParts.set('1',{subject:{staff:[['动画制作','Studio A']],
       tags:['2023年1月','奇幻','TV','2023','Studio A','冒险']}})`);
  assert.equal(ctx.studioName(item),'Studio A');
  assert.deepEqual(Array.from(ctx.displayTags(item)),['奇幻','冒险']);
  assert.match(ctx.cardFacts(item),/Studio A/);
  assert.match(ctx.heroInfo(item),/奇幻[\s\S]*冒险/);
  assert.deepEqual(item.tags,[]);
});

test('IME commits are searched once even when the final input is still composing',async()=>{
  const {ctx,run,input,inputEvents}=await app([show('975',{title:'航海王',aliases:['海贼王']})]);
  const renders=[];
  ctx.render=()=>renders.push(run('query'));
  ctx.closePopups=ctx.window.scrollTo=()=>{};
  ctx.history.pushState=ctx.history.replaceState=()=>{};
  inputEvents.compositionstart();
  input.value='haizei';inputEvents.input({isComposing:true});
  input.value='海贼王';inputEvents.input({isComposing:true});
  inputEvents.keydown({key:'Enter',keyCode:229});
  assert.equal(run('page'),'home');
  inputEvents.compositionend();
  inputEvents.input({isComposing:false});
  inputEvents.keydown({key:'Enter'});
  assert.deepEqual(renders,['海贼王']);
  assert.equal(run('page'),'browse');
  assert.equal(ctx.list()[0].id,'975');
  input.value='航海王';inputEvents.keydown({key:'Enter'});
  input.value='';inputEvents.input({});
  assert.deepEqual(renders,['海贼王','航海王','']);
});

test('search in the current catalogue supersedes a pending route without dropping its filters',async()=>{
  const {ctx,run,input,inputEvents}=await app();
  run("page='browse';selectedTags=['奇幻']");
  let pending;
  ctx.window.uiMotion={page(draw,animate){
    pending=animate?draw:null;
    if(!animate)draw();
  }};
  ctx.render=ctx.window.scrollTo=()=>{};
  ctx.navigate('atlas');
  assert.equal(typeof pending,'function');
  input.value='葬送';inputEvents.input({});
  assert.equal(pending,null);
  assert.equal(run('page'),'browse');
  assert.equal(run('query'),'葬送');
  assert.deepEqual(Array.from(run('selectedTags')),['奇幻']);
});

test('the first route can neither erase a pending IME selection nor show false zero results',async()=>{
  const {ctx,run,input,inputEvents}=await app();
  run("catalogReady=false;query='old';page='browse'");
  inputEvents.compositionstart();
  input.value='haizei';
  inputEvents.input({isComposing:true});
  ctx.syncSearchInput();
  assert.equal(input.value,'haizei');
  input.value='海贼王';inputEvents.compositionend();
  assert.equal(run('query'),'old');
  assert.match(run("$('#catalogLoading').textContent"),/载入番剧库/);
  ctx.window.scrollTo=ctx.render=()=>{};
  run('catalogReady=true;searchCatalog()');
  assert.equal(run('query'),'海贼王');
});

test('search ranks a whole title or alias before partial hits and respects explicit sorting',async()=>{
  const {ctx,run}=await app([
    show('1',{title:'海贼王女',votes:9999,score:9}),
    show('2',{title:'航海王',jp:'ONE PIECE',aliases:['海贼王'],votes:5,score:7}),
    show('3',{title:'孤独摇滚！',score:5}),
    show('4',{title:'剧场总集篇孤独摇滚！ Re:',votes:9999,score:9})
  ]);
  const ids=value=>{run('page="browse";query='+JSON.stringify(value));return Array.from(ctx.list(),a=>a.id)};
  assert.deepEqual(ids('海贼王'),['2','1']);
  assert.deepEqual(ids(' ＯＮＥｐｉｅｃｅ '),['2']);
  assert.deepEqual(ids('孤独摇滚'),['3','4']);
  run('sort="score"');
  assert.deepEqual(ids('海贼王'),['1','2']);
  ctx.syncNames(run('index[2]'),{title:'航海王',aliases:['草帽团']});
  assert.deepEqual(ids('草帽团'),['2']);
});

test('season numbers, punctuation and separated keywords match within one name',async()=>{
  const {ctx,run}=await app([
    show('1',{title:'排球少年 乌野高校 VS 白鸟泽学园高校',aliases:['排球少年 第三季']}),
    show('2',{title:'虫师 续章 第2部分',roman:'Mushishi Zoku Shou'}),
    show('3',{title:'JOJO的奇妙冒险 黄金之风'}),
    show('4',{title:'轻音少女',aliases:['K-ON!']}),
    show('5',{title:'轻音少女 第二季',aliases:['K-ON!!']}),
    show('6',{title:'其他',roman:'Kono sekai'})
  ]);
  for(const [id,values] of [['1',['排球少年第三季','排球少年第３季','排球少年3','排球少年 S3']],
    ['2',['虫师续章','虫师续章第二部分','mushishizokushou']],['3',['jojo  黄金之风','黄金之风 jojo']]]){
    for(const value of values){
      run('query='+JSON.stringify(value));
      assert.deepEqual(Array.from(ctx.list(),a=>a.id),[id],value);
    }
  }
  run('query="k-on!!"');
  assert.deepEqual(Array.from(ctx.list(),a=>a.id),['5','4']);
  run('query="虫师 Zoku"');
  assert.equal(ctx.list().length,0);
});

test('empty filtered searches can drop the filters while keeping the query',async()=>{
  const {ctx,run}=await app([show('1',{title:'乒乓'})]);
  run('page="browse";query="乒乓";type="OVA";visible=list()');
  assert.match(ctx.results(),/data-do="resetBrowse".*在全部番剧中搜索/);
  assert.match(ctx.browseHeading(),/aria-expanded="false"/);
  ctx.reset();
  assert.equal(run('query'),'乒乓');
  assert.equal(ctx.list().length,1);
  run('query="不存在";visible=list()');
  assert.match(ctx.results(),/data-do="clearSearch".*清空搜索/);
});

test('catalog search combines an alias with every selected tag and preserves both tags in the URL',async()=>{
  const {ctx,run}=await app([
    show('1',{aliases:['Alias'],tags:['奇幻','冒险']}),
    show('2',{aliases:['Alias'],tags:['奇幻']}),
    show('3',{tags:['奇幻','冒险']})
  ]);
  run('page="browse";query="alias";selectedTags=["奇幻","冒险"]');
  assert.deepEqual(Array.from(ctx.list(),a=>a.id),['1']);
  const params=new URL(ctx.url(),'http://localhost').searchParams;
  assert.deepEqual(params.getAll('tag'),['奇幻','冒险']);
  assert.equal(params.get('q'),'alias');
});

test('the editor keeps the visible quick mark thumbnail while the larger cover loads',async()=>{
  const item=show('17',{fetched:true});
  const {ctx}=await app([item]);
  const image={naturalWidth:180,dataset:{cover:'17'},getAttribute:()=>'/thumb/17'};
  ctx.window.open=true;
  ctx.window.querySelector=()=>image;
  ctx.document.querySelector=()=>({
    elements:{date:{parentElement:{classList:{toggle(){}}}}},querySelector:()=>({})
  });
  ctx.syncProgress=()=>{};
  let body;
  ctx.popup=(_,html)=>{body=html};
  ctx.editRecord(item);
  assert.match(body,/class="coverPreview" src="\/thumb\/17"[^>]*><img src="\/cover\/17\?bgm=1"/);
  image.dataset.cover='18';
  ctx.editRecord(item);
  assert.doesNotMatch(body,/class="coverPreview"/);
});

test('the editor restores status, ten-point rating, date and escaped notes without changing the saved record',async()=>{
  const item=show('17',{eps:24});
  const {ctx}=await app([item]);
  const saved=Object.freeze({status:'watch',progress:7,score:8,date:'2026-07-09',note:'<夏> & </textarea>'});
  const html=ctx.recordFields(item,saved);
  assert.equal(html.match(/name="status"/g).length,3);
  assert.match(html,/name="status" value="watch" checked/);
  assert.match(html,/name="progress"[^>]+max="24" value="7"/);
  assert.equal(html.match(/name="score"/g).length,10);
  assert.match(html,/name="score" value="8"[^>]+checked/);
  assert.match(html,/name="date"[^>]+value="2026-07-09"/);
  assert.match(html,/&lt;夏&gt; &amp; &lt;\/textarea&gt;/);
  const blank=ctx.recordFields(item,{});
  assert.match(blank,/name="status" value="wish" checked/);
  assert.doesNotMatch(blank,/name="score"[^>]+checked/);
  assert.match(blank,/未评分/);
});

test('typing or stepping through episodes starts a new watch and completes the last episode',async()=>{
  const item=show('71',{eps:12}),ongoing=show('72',{eps:0});
  const {ctx}=await app([item,ongoing]);
  ctx.document.querySelector=()=>({classList:{toggle(){}},style:{setProperty(){}}});
  const status={value:'wish'},progress={value:'0'};
  const form={dataset:{id:item.id},elements:{status,progress}};
  for(const [value,expected] of [['0','wish'],['4','watch'],['12','done'],['11','watch'],['0','watch']]){
    progress.value=value;
    ctx.editProgress(form);
    assert.equal(status.value,expected);
    assert.equal(+progress.value,+value);
  }
  // A deliberate state choice after the edit takes precedence.
  progress.value='4';
  status.value='wish';
  ctx.syncProgress(form,item,true);
  assert.equal(status.value,'wish');
  assert.equal(+progress.value,4);
  form.dataset.id=ongoing.id;
  ctx.editProgress(form);
  assert.equal(status.value,'watch');
  assert.equal(+progress.value,4);
});

test('editor progress fills a known total, permits corrections, and leaves unknown totals editable',async()=>{
  const item=show('17'),unlisted=show('18',{eps:0});
  const {ctx}=await app([item,unlisted]);
  const elements={status:{value:'done'},progress:{value:3}};
  const form={dataset:{id:item.id},elements};
  const fields={};
  ctx.document.querySelector=q=>fields[q]??={classList:{toggle(){}},style:{setProperty(k,v){this[k]=v}}};
  ctx.syncProgress(form,item);
  assert.equal(elements.progress.value,12);
  assert.equal(fields['.stepper'].style['--watched'],1);
  assert.equal(fields['.stepper [data-v="1"]'].disabled,true);
  elements.progress.value=11;
  ctx.editProgress(form);
  assert.equal(fields['.stepper'].style['--watched'],11/12);
  assert.equal(elements.status.value,'watch');
  assert.equal(fields['.stepper [data-v="1"]'].disabled,false);
  form.dataset.id=unlisted.id;
  elements.status.value='done';
  ctx.editProgress(form);
  assert.equal(elements.progress.value,11);
  assert.equal(elements.progress.max,99999);
  assert.equal(elements.status.value,'done');
  form.baseRecord={status:'done',progress:13};
  elements.progress.value=13;
  ctx.syncProgress(form,item);
  assert.equal(elements.progress.value,13);
  assert.equal(elements.progress.max,13);
  ctx.syncProgress(form,item,true);
  assert.equal(elements.progress.value,12);
});

test('work info merges related titles and excludes the current, duplicate and unavailable items',async()=>{
  const item=show('17',{related:['18','19','17'],title:'测试 & 记录',jp:'测试 & 记录'});
  const {ctx,run}=await app([item,show('18'),show('19')]);
  run("detailParts.set('17',{subjects:['19','20']})");
  assert.deepEqual(Array.from(ctx.relatedWorks(item),a=>a.id),['19','18']);
  assert.equal(ctx.workDetails(item).match(/data-do="open"/g).length,2);
  const info=ctx.workIdentity(item);
  assert.match(info,/测试 &amp; 记录/);
  assert.doesNotMatch(info,/<p>/);
});
