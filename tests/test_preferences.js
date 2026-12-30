'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

// Run the actual pre-paint script before loading the rest of the app.
function preferences(values={}){
  const events={},target={addEventListener(){}},root={dataset:{},hasAttribute:()=>false};
  const media={matches:false,addEventListener(event,fn){this.changed=fn}};
  const ctx=vm.createContext({
    console,window:{...target,matchMedia:()=>media,navigator:{connection:{}}},
    localStorage:{getItem:key=>values[key]??null,setItem:(key,v)=>{values[key]=v}},
    document:{documentElement:root,getElementById:()=>target,querySelector:()=>target,querySelectorAll:()=>[],
      addEventListener(event,fn){(events[event]??=[]).push(fn)}},
    IntersectionObserver:class{},ResizeObserver:class{},history:{},URLSearchParams
  });
  const run=code=>vm.runInContext(code,ctx);
  const load=name=>run(fs.readFileSync(path.join(__dirname,'..','public',name+'.js'),'utf8'));
  load('preferences');
  async function start(item){
    for(const name of ['icons','discovery','crops','showcase'])load(name);
    ctx.fetch=async url=>({ok:true,json:()=>url==='/api/catalog'?[item]:{}});
    ctx.route=()=>{};
    await load('app');
  }
  return {ctx,root,media,run,start,events};
}

test('theme follows the OS only while system mode is active, preserving the selected accent',()=>{
  const {ctx,root,media}=preferences({appearance:'system'});
  root.dataset.palette='mint';
  assert.equal(root.dataset.theme,'dark');
  media.matches=true;media.changed();
  assert.equal(root.dataset.theme,'light');
  ctx.applyAppearance('light');
  media.matches=false;media.changed();
  assert.equal(root.dataset.theme,'light');
  assert.equal(root.dataset.palette,'mint');
  assert.equal(preferences({appearance:'unknown'}).root.dataset.theme,'dark');
});

const item=()=>({id:'123',title:'示例',type:'剧场版',tags:[],aliases:[],pic:'https://lain.bgm.tv/r/400/pic/cover/l/ab/cd/123.jpg'});

test('backup downloads use the product name and local date without changing the v1 format',async()=>{
  const {ctx,events,start,run}=preferences();
  await start(item());
  const link={click(){this.clicked=true}};
  let blob,imported;
  Object.assign(run('modal'),{open:true,firstElementChild:{querySelector:()=>null}});
  ctx.document.createElement=()=>link;
  Object.assign(ctx,{Blob,HTMLDialogElement:class{},URL:{createObjectURL(value){blob=value;return 'blob:test'}},
    setTimeout(){},localDate:()=>'2027-01-01',save:(changes,msg,options)=>{imported={changes,options}}});
  run("records={'123':{status:'watch',progress:1}}");
  ctx.fetch=async url=>{
    assert.equal(url,'/api/library');
    return {ok:true,json:()=>({'123':{status:'watch',progress:3}})};
  };
  const button={dataset:{do:'export'},matches:()=>false,closest:s=>s==='[data-do]'?button:null};
  for(const handler of events.click)await handler({target:button});
  assert.equal(link.clicked,true);
  assert.equal(link.download,'放課後-2027-01-01.json');
  const backup=await blob.text();
  assert.deepEqual(JSON.parse(backup),{app:'AniTrace',version:1,records:{'123':{status:'watch',progress:3}}});
  const input={id:'file',value:'backup.json',files:[{text:()=>backup}]};
  for(const handler of events.change)await handler({target:input});
  assert.equal(input.value,'');
  assert.equal(imported.options.importing,true);
  assert.deepEqual(JSON.parse(JSON.stringify(imported.changes)),JSON.parse(backup).records);
});

test('a failed library read cannot be exported as an empty backup',async()=>{
  const {ctx,start,run}=preferences();
  await start(item());
  let created=false,failure;
  Object.assign(run('modal'),{open:true,firstElementChild:{}});
  ctx.document.createElement=()=>{created=true};
  ctx.fetch=async()=>({ok:false,status:500,json:()=>({})});
  ctx.saveFailure=(_,message)=>{failure=message};
  await ctx.exportRecords();
  assert.equal(created,false);
  assert.match(failure,/未能读取最新收藏/);
});

function coverImage(a,src,preview=null){
  return {dataset:a?{cover:a.id}:{},src,isConnected:true,getAttribute(key){return this[key]},
    matches:s=>s==='img',closest:()=>null,parentElement:{querySelector:()=>preview},
    classList:{contains:()=>false,remove(){}},remove(){this.isConnected=false}};
}

test('official art respects data saving and only uses a cached file in standard mode',async()=>{
  const a={...item(),keyArt:{version:'abc',cached:false}};
  const {ctx,start,run}=preferences();
  await start(a);
  assert.equal(ctx.keyArtURL(a),'/keyart/123?v=abc');
  ctx.window.navigator.connection.saveData=true;
  assert.equal(ctx.keyArtURL(a),'');
  a.keyArt.cached=true;
  assert.equal(ctx.keyArtURL(a),'/keyart/123?v=abc&cached=1');
  run("coverMode='original'");
  assert.equal(ctx.keyArtURL(a),'/keyart/123?v=abc');
  run("coverMode='standard'");
  ctx.window.navigator.connection.saveData=false;
  assert.equal(ctx.keyArtURL(a),'/keyart/123?v=abc&cached=1');
  a.keyArt.cached=false;
  assert.equal(ctx.keyArtURL(a),'');
  assert.doesNotMatch(ctx.billboard(a),/keyart|original\//);
});

test('unavailable official art falls back to the poster without re-requesting key art',async()=>{
  const a={...item(),keyArt:{version:'abc',cached:true}};
  const {start,events}=preferences();
  await start(a);
  const scene={closest:()=>null};
  const image=coverImage(null,'/keyart/123?v=abc');
  image.dataset.keyArt=a.id;
  image.closest=selector=>selector==='.scene'?scene:null;
  for(const fn of events.error)fn({target:image});
  assert.equal(a.keyArt.cached,false);
  assert.match(scene.outerHTML,/class="scene fromPoster"/);
  assert.match(scene.outerHTML,/src="\/original\/123"/);
  assert.doesNotMatch(scene.outerHTML,/keyart/);
});

test('a missing reviewed image in a panel can still use the collected local version while offline',async()=>{
  const a={...item(),keyArt:{version:'abc',cached:true},sceneArt:{version:'12345678abcdef00'}};
  const {start,events}=preferences({coverMode:'standard'});
  await start(a);
  const panel={isConnected:true,querySelector:()=>scene};
  const scene={closest:s=>s==='.inspector'?panel:null,querySelector:()=>({getAttribute:()=>'/scene/123?v=12345678abcdef00'})};
  const image=coverImage(null,'/keyart/123?v=abc&cached=1');
  image.dataset.keyArt=a.id;
  image.closest=s=>s==='.scene'?scene:null;
  for(const fn of events.error)fn({target:image});
  assert.match(scene.outerHTML,/\/scene\/123\?v=12345678abcdef00/);
  assert.doesNotMatch(scene.outerHTML,/\/keyart\//);
});

test('no HD requests in standard or data saving mode, but existing local scenes can be reused',async()=>{
  const a=item(),{ctx,run,start,events}=preferences({coverMode:'standard'});
  await start(a);
  let calls=0;
  ctx.fetch=async()=>{calls++;return {ok:true,json:()=>({})}};
  for(const mode of ['standard','smart']){
    run("coverMode='"+mode+"'");
    ctx.window.navigator.connection.saveData=mode==='smart';
    await ctx.checkScene(a);
    await ctx.checkScene(a,true);
    assert.equal(calls,0);
    assert.doesNotMatch(ctx.inspectorArt(a),/original\/|scene\/|keyart\//);
    a.sceneArt={version:'12345678abcdef00'};
    assert.match(ctx.inspectorArt(a),/\/scene\/123\?v=12345678abcdef00/);
    const scene={closest:()=>null},image=coverImage(null,'/scene/123?v=12345678abcdef00');
    image.dataset.sceneArt=a.id;
    image.closest=selector=>selector==='.scene'?scene:null;
    for(const handler of events.error)handler({target:image});
    assert.equal(a.sceneArt,undefined);
    assert.match(scene.outerHTML,/\/cover\/123/);
    assert.doesNotMatch(scene.outerHTML,/\/scene\/|\/original\//);
  }
  run("coverMode='original'");
  await ctx.checkScene(a);
  assert.equal(calls,1);
});

test('smart shelf and list cards start with a standard cover after the original is preloaded',async()=>{
  const a={...item(),cachedOriginal:true,cachedThumb:true};
  const {ctx,run,start}=preferences();
  await start(a);
  for(const page of ['home','atlas','browse','library','stats','detail']){
    run("page='"+page+"'");
    const markup=ctx.poster(a,'card');
    assert.match(markup,/data-pending-src="\/thumb\/123"/);
    assert.match(markup,/data-pending-src="\/cover\/123\?bgm=1"/);
    assert.doesNotMatch(markup,/\/original\//);
    const image=coverImage(a);
    image.dataset.pendingSrc='/original/123?cached=1';
    ctx.startPoster({querySelectorAll:()=>[image]});
    assert.equal(image.src,'/cover/123?bgm=1');
  }
  assert.equal(ctx.coverURL(a),'/original/123');
  run("page='schedule';singleDay=false");
  assert.equal(ctx.coverURL(a,false,'card'),'/thumb/123');
  assert.doesNotMatch(ctx.poster(a,'card'),/\/cover\/|\/original\//);
  run('singleDay=true');
  assert.equal(ctx.coverURL(a,false,'card'),'/cover/123?bgm=1');
  run("singleDay=false;coverMode='original'");
  assert.equal(ctx.coverURL(a,false,'card'),'/original/123');
  run("coverMode='smart'");
  run("page='home'");
  assert.equal(ctx.coverURL(a,false,'scene'),'/original/123');
  assert.equal(ctx.coverURL(a,true,'preview'),'/thumb/123');
  ctx.window.navigator.onLine=false;
  assert.equal(ctx.coverURL(a,false,'card'),'/original/123?cached=1');
  ctx.window.navigator.onLine=true;
  const api={...a,pic:'https://api.bgm.tv/v0/subjects/123/image?type=common'};
  assert.equal(ctx.coverURL(api,false,'card'),'/original/123?cached=1');
  run("page='movies'");
  assert.equal(ctx.coverURL(a,false,'card'),'/original/123');
  run("page='home';coverMode='original'");
  assert.equal(ctx.coverURL(a,false,'card'),'/original/123');
});

function cardImage(a,width,height,src='/cover/'+a.id+'?bgm=1'){
  return Object.assign(coverImage(a,src),{naturalWidth:400,naturalHeight:566,clientWidth:Math.round(width),
    getBoundingClientRect:()=>({width,height}),matches:s=>s.includes('.card .poster')});
}

test('smart cards wait for visibility and decode a sharper cached poster for a zoomed crop',async()=>{
  const a={...item(),id:'537738',cachedOriginal:true},requests=[];
  const {ctx,start,run,events}=preferences();
  ctx.IntersectionObserver=class{
    constructor(fn){this.update=fn}
    observe(target){this.target=target}
    unobserve(){this.target=null}
  };
  await start(a);
  let finish;
  ctx.Image=class{
    decode(){
      requests.push([this.src,this.fetchPriority]);
      this.naturalWidth=1414;this.naturalHeight=2000;
      return new Promise(resolve=>{finish=resolve});
    }
  };
  await ctx.sharpenCard(cardImage(a,357,201));
  await ctx.sharpenCard({...cardImage(a,400*1.045,225),clientWidth:400});
  const target={...cardImage(a,357*1.48,201*1.48),clientWidth:357};
  for(const handler of events.load)handler({target});
  const observer=run('sharpCards');
  assert.equal(observer.target,target);
  observer.update([{target,isIntersecting:false}]);
  assert.equal(requests.length,0);
  observer.update([{target,isIntersecting:true}]);
  assert.equal(observer.target,null);
  await ctx.sharpenCard(target);
  assert.deepEqual(requests,[['/original/537738?cached=1','low']]);
  assert.equal(target.src,'/cover/537738?bgm=1');
  finish();
  await new Promise(setImmediate);
  assert.equal(target.src,'/original/537738?cached=1');
});

test('card resolution considers both axes and display density without upgrading hover-size differences',async()=>{
  const a=item(),requests=[],{ctx,start,run}=preferences();
  await start(a);
  ctx.Image=class{
    async decode(){requests.push(this.src);this.naturalWidth=900;this.naturalHeight=1400}
  };
  await ctx.sharpenCard(cardImage(a,400*1.045,225));
  ctx.window.devicePixelRatio=2;
  await ctx.sharpenCard(cardImage(a,120,170));
  const large=cardImage(a,270,152);
  run("coverMode='standard'");
  await ctx.sharpenCard(large);
  run("coverMode='smart'");
  ctx.window.navigator.connection.saveData=true;
  await ctx.sharpenCard(large);
  ctx.window.navigator.connection.saveData=false;
  ctx.window.navigator.onLine=false;
  await ctx.sharpenCard(large);
  assert.deepEqual(requests,[]);
  ctx.window.navigator.onLine=true;
  await ctx.sharpenCard(large);
  assert.equal(large.src,'/original/123');
  const short=cardImage(a,180,340);
  await ctx.sharpenCard(short);
  assert.equal(short.src,'/original/123');
  const slide=cardImage(a,160,90,'/thumb/123');
  slide.dataset={};
  slide.closest=()=>({dataset:{id:a.id}});
  slide.naturalWidth=120;
  await ctx.sharpenCard(slide);
  assert.equal(slide.src,'/cover/123?bgm=1');
});

test('recommendations and record dialogs share responsive previews without inheriting full-size page artwork',async()=>{
  const a={...item(),cachedOriginal:true},requests=[],{ctx,start,run}=preferences();
  await start(a);
  let quick;
  ctx.popup=(_,body)=>{quick=body};
  for(const page of ['movies','detail']){
    run("page='"+page+"'");
    assert.match(ctx.poster(a,'editor'),/src="\/cover\/123\?bgm=1"/);
    ctx.quickPanel(a);
    assert.match(quick,/src="\/thumb\/123"/);
    assert.doesNotMatch(quick,/\/original\//);
  }
  assert.match(run('cardImages'),/\.mini img\[data-cover\]/);
  ctx.Image=class{
    async decode(){requests.push(this.src);this.naturalWidth=1000;this.naturalHeight=1414}
  };
  ctx.window.devicePixelRatio=2;
  for(const width of [62,145,240]){
    const image=cardImage(a,width,width/.71,'/thumb/123');
    image.naturalWidth=120;image.naturalHeight=170;
    await ctx.sharpenCard(image);
  }
  assert.deepEqual(requests,['/cover/123?bgm=1','/original/123?cached=1']);
  assert.equal(ctx.previewStill(a),'');
  a.sceneArt={version:'fedcba9876543210',w:1200,h:800};
  assert.match(ctx.previewStill(a),/src="\/scene\/123\?v=fedcba9876543210"/);
});

test('a non-Bangumi card accepts only a larger copy of its poster, never an unrelated site visual',async()=>{
  const a={...item(),id:'mal123',pic:'',coverSource:'TMDB',sceneArt:{version:'0123456789abcdef',w:1920,h:1080}};
  const {ctx,start}=preferences();
  await start(a);
  ctx.window.navigator.onLine=false;
  let decodes=0;
  ctx.Image=class{async decode(){decodes++;this.naturalWidth=900;this.naturalHeight=1200}};
  const image=cardImage(a,540,760,'/thumb/mal123');
  await ctx.sharpenCard(image);
  Object.assign(a.sceneArt,{poster:true,w:400,h:566});
  await ctx.sharpenCard(image);
  assert.equal(decodes,0);
  Object.assign(a.sceneArt,{w:900,h:1200});
  await ctx.sharpenCard(image);
  assert.equal(image.src,'/scene/mal123?v=0123456789abcdef');
});

test('unsuccessful or out-of-date card upgrades leave the working image visible',async()=>{
  const a=item(),{ctx,start}=preferences();
  await start(a);
  for(const result of ['smaller','error','replaced','cleared']){
    let decodes=0;
    const image=cardImage(a,520,290);
    ctx.Image=class{
      async decode(){
        decodes++;
        if(result==='error')throw Error();
        this.naturalWidth=result==='smaller'?320:800;this.naturalHeight=1000;
        if(result==='replaced')image.src='/art/123.jpg';
        if(result==='cleared')ctx.forgetScenes();
      }
    };
    await ctx.sharpenCard(image);
    await ctx.sharpenCard(image);
    assert.equal(decodes,1);
    assert.equal(image.src,result==='replaced'?'/art/123.jpg':'/cover/123?bgm=1');
  }
});

test('a failed standard card can use a local original, then its thumbnail, without a download loop',async()=>{
  const a={...item(),cachedOriginal:true};
  const {start,events,run}=preferences();
  await start(a);
  run("page='home'");
  const image=coverImage(a,'/cover/123?bgm=1');
  image.closest=s=>s==='.card'?{}:null;
  const fail=()=>{for(const fn of events.error)fn({target:image})};
  fail();
  assert.equal(image.src,'/original/123?cached=1');
  fail();
  assert.equal(image.src,'/thumb/123');
  assert.equal(a.cachedOriginal,undefined);
  const late=coverImage(a,'/cover/123?bgm=1');
  late.closest=image.closest;
  for(const fn of events.error)fn({target:late});
  assert.equal(late.src,'/original/123?cached=1');
  run("coverMode='standard'");
  a.cachedOriginal=true;
  const standard=coverImage(a,'/cover/123?bgm=1');
  standard.closest=image.closest;
  for(const fn of events.error)fn({target:standard});
  assert.equal(standard.src,'/thumb/123');
});

test('a stale original on an offline card never retries the failed original after trying standard',async()=>{
  const a={...item(),cachedOriginal:true};
  const {ctx,start,events,run}=preferences();
  await start(a);
  run("page='library'");
  ctx.window.navigator.onLine=false;
  const image=coverImage(a,ctx.coverURL(a,false,'card'));
  image.closest=s=>s==='.card'?{}:null;
  const fail=()=>{for(const fn of events.error)fn({target:image})};
  assert.equal(image.src,'/original/123?cached=1');
  fail();
  assert.equal(image.src,'/cover/123?bgm=1');
  fail();
  assert.equal(image.src,'/thumb/123');
});

test('smart movies load a lazy preview plus an original, and honor data saving and the explicit quality setting',async()=>{
  const a=item(),{ctx,start,run}=preferences();
  await start(a);
  run("page='movies'");
  const html=ctx.poster(a,'card');
  assert.match(html,/data-pending-src="\/thumb\/123"/);
  assert.match(html,/data-pending-src="\/original\/123"/);
  assert.doesNotMatch(ctx.poster(a,'preview'),/\/original\//);
  ctx.window.navigator.connection.saveData=true;
  assert.match(ctx.coverURL(a),/^\/cover\//);
  ctx.window.navigator.connection.saveData=false;
  run("page='detail'");
  assert.equal(ctx.coverURL(a),'/original/123');
  assert.doesNotMatch(ctx.poster(a,'card'),/\/original\//);
  run("page='library'");
  assert.match(ctx.coverURL(a),/^\/cover\//);
  assert.equal(ctx.coverURL({...a,pic:'https://api.bgm.tv/v0/subjects/123/image?type=common'}),'/thumb/123');
  run("coverMode='original'");
  assert.equal(ctx.coverURL(a),'/original/123');
  assert.equal(ctx.coverURL({...a,id:'local-123',pic:'',coverSource:'TMDB'}),'/thumb/local-123');
});

test('a failed original falls back to the standard cover, preserving any loaded preview',async()=>{
  const a=item(),{start,events,run,ctx}=preferences({coverMode:'standard'});
  await start(a);
  run("page='movies'");
  assert.match(ctx.coverURL(a),/^\/cover\//);
  const scene={},preview=coverImage(null,'/thumb/123');
  Object.assign(preview,{complete:true,naturalWidth:160,closest:()=>scene});
  const painted=[];
  ctx.paintScene=(surface,img)=>painted.push([surface,img]);
  const image=coverImage(a,'/original/123',preview);
  for(const fn of events.error)fn({target:image});
  assert.match(image.src,/^\/cover\/123/);
  assert.ok(image.isConnected);
  for(const fn of events.error)fn({target:image});
  assert.ok(!image.isConnected);
  assert.equal(preview.dataset.cover,a.id);
  assert.deepEqual(painted,[[scene,preview]]);
});

test('a missing slide banner switches to the thumbnail once without fetching another original',async()=>{
  const a={...item(),banner:true},{start,events}=preferences();
  await start(a);
  const image=coverImage(null,'/art/123.jpg');
  image.matches=s=>s==='img'||s.includes('.slideImage');
  image.closest=s=>s==='[data-do=slide]'?{dataset:{id:'123'}}:null;
  for(const fn of events.error)fn({target:image});
  assert.equal(image.src,'/thumb/123');
  assert.ok(image.isConnected);
  for(const fn of events.error)fn({target:image});
  assert.ok(!image.isConnected);
});

test('smart data saving only reads cached originals, even if a stored cache flag is stale',async()=>{
  const a={...item(),cachedOriginal:true},{ctx,start,run,events}=preferences();
  await start(a);
  ctx.window.navigator.connection.saveData=true;
  for(const [page,mode] of [['home','scene'],['movies','card'],['detail','detail'],['library','card']]){
    run("page='"+page+"'");
    assert.equal(ctx.coverURL(a,false,mode),'/original/123?cached=1');
    assert.equal(ctx.coverURL(a,true,mode),'/thumb/123');
  }
  const image=coverImage(a,ctx.coverURL(a));
  for(const fn of events.error)fn({target:image});
  assert.equal(image.src,'/cover/123?bgm=1');
  assert.ok(!a.cachedOriginal);
  assert.equal(ctx.coverURL(a,false,'scene'),image.src);
  run("coverMode='original'");
  assert.equal(ctx.coverURL(a),'/original/123');
  run("coverMode='standard'");
  assert.equal(ctx.coverURL({...a,cachedOriginal:true}),image.src);
});

test('a transient offline network prevents HD downloads without changing the saved policy',async()=>{
  const a={...item(),keyArt:{version:'v1'}},{ctx,start,run}=preferences();
  await start(a);
  const calls=[];
  ctx.fetch=async(url,settings)=>{calls.push([url,JSON.parse(settings.body)]);return {ok:true}};
  ctx.window.navigator.onLine=false;
  for(const mode of ['smart','original']){
    run("coverMode='"+mode+"'");
    await ctx.syncArtworkMode();
    await ctx.checkScene(a);
    assert.equal(ctx.keyArtURL(a),'');
    assert.equal(ctx.coverURL(a,false,'scene'),'/cover/123?bgm=1');
    assert.equal(ctx.coverURL({...a,cachedOriginal:true},false,'scene'),'/original/123?cached=1');
  }
  assert.deepEqual(calls,Array(2).fill(['/api/cache',{action:'quality',hd:true}]));
  ctx.window.navigator.onLine=true;
  assert.equal(ctx.keyArtURL(a),'/keyart/123?v=v1');
  assert.equal(ctx.coverURL(a,false,'scene'),'/original/123');
});

test('a late error from the previous image keeps the new version and its check date',async()=>{
  const due=Date.now()+60000;
  const a={...item(),sceneArt:{version:'12345678abcdef00'},nextSceneCheck:due};
  const {start,events}=preferences();
  await start(a);
  const scene={closest:()=>null},image=coverImage(null,'/scene/123?v=00000000abcdef00');
  image.dataset.sceneArt=a.id;
  image.closest=selector=>selector==='.scene'?scene:null;
  for(const handler of events.error)handler({target:image});
  assert.equal(a.sceneArt.version,'12345678abcdef00');
  assert.equal(a.nextSceneCheck,due);
  assert.match(scene.outerHTML,/\/scene\/123\?v=12345678abcdef00/);
});

test('lazy movie cards recheck data saving when they enter the viewport',async()=>{
  const a=item(),{ctx,start,run}=preferences();
  await start(a);
  run("page='movies'");
  const image=coverImage(a);
  image.dataset.pendingSrc=ctx.coverURL(a,false,'card');
  assert.equal(image.dataset.pendingSrc,'/original/123');
  ctx.window.navigator.connection.saveData=true;
  ctx.startPoster({querySelectorAll:()=>[image]});
  assert.equal(image.src,'/cover/123?bgm=1');
  assert.equal(image.dataset.pendingSrc,undefined);
});

test('a rating refresh preserves a downgraded billboard but a new picture can replace it',async()=>{
  const a={...item(),year:2025,q:1,eps:12},{ctx,start,run,events}=preferences();
  await start(a);
  run('heroItems=all');
  const image=coverImage(a,ctx.coverURL(a,false,'scene'));
  const scene={querySelector:()=>image,classList:{contains:name=>name==='scene'}};
  const copy={setAttribute(){},querySelector:()=>null};
  ctx.document.querySelector=q=>q.includes('.scene')?scene:q==='.heroInfo'||q==='.storyArt'?copy:null;
  for(const fn of events.error)fn({target:image});
  assert.equal(image.src,'/cover/123?bgm=1');
  ctx.fetch=async()=>({ok:true,json:()=>({score:7.4,pic:a.pic})});
  await ctx.loadInfo(a);
  assert.match(copy.innerHTML,/7\.4/);
  assert.equal(image.src,'/cover/123?bgm=1');
  ctx.fetch=async()=>({ok:true,json:()=>({pic:'https://lain.bgm.tv/r/400/pic/cover/l/ab/cd/123_new.jpg'})});
  await ctx.part(a,'subject');
  assert.equal(image.src,'/original/123');
});

test('cached image usage is formatted consistently across size units',()=>{
  const {ctx}=preferences();
  for(const [n,expected] of [[0,'0 B'],[1024,'1.0 KB'],[1572864,'1.5 MB'],[2**30,'1.0 GB']])
    assert.equal(ctx.cacheSize(n),expected);
});

test('artwork progress separates checked titles, HD hits and deferred attempts',()=>{
  const {ctx}=preferences();
  const stats={total:21,checked:11,cached:7,missing:3,retry:1,phase:'running'};
  const html=ctx.artworkProgress(stats);
  assert.match(html,/全库高清图/);
  assert.match(html,/已检查 11 \/ 21/);
  assert.match(html,/已缓存高清 7 部/);
  assert.match(html,/暂无高清 3 部/);
  assert.match(html,/待重试 1 部/);
  assert.match(html,/max="21" value="11"/);
  assert.match(ctx.artworkProgress({...stats,phase:'paused'}),/已暂停/);
  assert.match(ctx.artworkProgress({...stats,phase:'disabled'}),/画质或省流/);
  assert.equal(ctx.artworkProgress(undefined),'');
});

test('cache progress survives outages and never repeats a mutation after a lost response',async()=>{
  const {ctx}=preferences();
  const elements={},calls=[],timers=new Map();
  ctx.modal={open:true};
  ctx.$=selector=>elements[selector]??={
    dataset:{},textContent:'',isConnected:true,hidden:false,innerHTML:'',
    querySelector(){return this.innerHTML.includes('<progress')},
    setAttribute(name){this[name]=true},removeAttribute(name){delete this[name]}
  };
  ctx.setTimeout=(fn,ms)=>{timers.set(fn,ms);return fn};
  ctx.clearTimeout=fn=>timers.delete(fn);
  const tick=async expected=>{
    assert.equal(timers.size,1);
    const [[fn,delay]]=timers;
    assert.equal(delay,expected);
    timers.delete(fn);
    await fn();
  };
  let online=true;
  const hd={total:50,checked:21,cached:18,missing:2,retry:1,phase:'running'};
  const data={hd,year:2026,total:42,cached:42,phase:'idle',paused:false};
  ctx.fetch=async(url,opts)=>{
    calls.push((opts.method||'GET')+' '+url);
    if(!online)throw Error('interrupted');
    const usage=Object.fromEntries(['thumbs','covers','originals'].map(k=>[k,{count:1,bytes:1024}]));
    return {ok:true,json:()=>url.endsWith('?usage=1')?{...data,usage}:data};
  };
  const progress=ctx.$('#cacheProgress'),notice=ctx.$('#cacheNotice');
  await ctx.cacheProgress();
  assert.match(progress.innerHTML,/已检查 21 \/ 50/);
  assert.equal(ctx.$('#cacheTotal').textContent,'3.0 KB');
  online=false;
  for(const ms of [3000,5000,10000,20000,40000,60000])await tick(ms);
  assert.match(progress.innerHTML,/已检查 21 \/ 50/);
  assert.match(notice.textContent,/自动重试/);
  online=true;
  hd.checked++;
  await tick(60000);
  assert.equal(notice.textContent,'');
  assert.match(progress.innerHTML,/已检查 22 \/ 50/);
  online=false;
  await ctx.cacheProgress({action:'clear',scope:'originals'});
  assert.equal(ctx.$('#storage').inert,undefined);
  assert.match(notice.textContent,/未能确认/);
  online=true;
  data.paused=true;
  hd.phase='paused';
  await tick(5000);
  assert.equal(calls.filter(c=>c.startsWith('POST')).length,1);
  assert.equal(calls.at(-1),'GET /api/cache?usage=1');
  assert.equal(timers.size,0);
  assert.match(progress.innerHTML,/已暂停/);
  assert.equal(ctx.$('#pausePreload').dataset.cache,'resume');
  assert.equal(ctx.$('#pausePreload').textContent,'开启预加载');
  online=false;
  await ctx.cacheProgress();
  ctx.$('#storage').hidden=true;
  const count=calls.length;
  await tick(5000);
  assert.equal(calls.length,count);
  assert.equal(timers.size,0);
});
