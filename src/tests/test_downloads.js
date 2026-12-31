'use strict';
// Exercise the release list without opening a browser, contacting feeds or downloading files.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const context=vm.createContext({resourceModal:{addEventListener(){}},URLSearchParams});
const script=name=>fs.readFileSync(path.join(__dirname,'..','public',name),'utf8');
vm.runInContext(script('icons.js'),context);
vm.runInContext(script('app.js').split('const names=')[0],context);
vm.runInContext(fs.readFileSync(path.join(__dirname,'..','public','downloads.js'),'utf8'),context);
const {releaseRows,releaseTags}=context;
const row=(id,title,extra={})=>({title,magnet:'magnet:?xt=urn:btih:'+id.repeat(40),...extra});

test('all four source search links use the correct term, preserve punctuation and encode it once',()=>{
  const a={title:'甲 &乙 +?',roman:'A+B & C'};
  for(const query of ['','第三季 01 &中文+#']){
    for(const [site,host,key] of [
      ['dmhy','share.dmhy.org','keyword'],['mikan','mikanani.me','searchstr'],
      ['nyaa','nyaa.si','q'],['garden','animes.garden','search']]){
      const url=new URL(context.sourceSearch(site,{a,query}));
      assert.equal(url.origin,'https://'+host);
      assert.equal(url.searchParams.getAll(key).join(' '),query||(site==='nyaa'?a.roman:a.title));
      assert.equal(url.hash,'');
      if(site==='garden')assert.equal(url.searchParams.get('type'),'动画');
    }
  }
});

test('every source keeps its own status, refresh action and original search even on failure',()=>{
  const a={title:'<番名>'};
  for(const site of ['dmhy','mikan','nyaa','garden']){
    const v={a,site,pending:new Set([site]),groups:{[site]:[]},errors:{}};
    const status=()=>context.sourceNote(site,v,releaseRows(v));
    assert.match(status(),/正在查询/);
    assert.match(status(),/aria-disabled="true"/);
    v.pending.clear();
    assert.match(status(),/暂无结果/);
    v.groups[site]=[row('1','标题')];
    assert.match(status(),site==='garden'?/ · API/:/ · RSS/);
    assert.match(status(),new RegExp('data-do="retrySource" data-v="'+site+'"'));
    v.errors[site]={direct:'timeout'};
    const html=status();
    assert.match(html,/连接超时，保留上次结果/);
    assert.match(html,/重试/);
    assert.match(html,/原站搜索/);
    assert.match(html,/noopener noreferrer/);
    assert.doesNotMatch(html,/<番名>/);
  }
});

test('the combined tab reports partial results and a failed mirror refresh remains visible',()=>{
  const v={a:{title:'番名'},pending:new Set(),site:'all',errors:{nyaa:{direct:'dns'}},
    groups:{dmhy:[row('b','旧标题',{mirror:'garden',directError:'timeout'})]}};
  const note=site=>context.sourceNote(site,v,releaseRows(v));
  assert.match(note('all'),/3 \/ 4 个来源可用/);
  assert.match(note('all'),/刷新全部/);
  assert.doesNotMatch(note('all'),/原站搜索/);
  assert.match(note('dmhy'),/AnimeGarden 镜像/);
  v.errors.dmhy={direct:'dns',mirror:'timeout'};
  assert.match(note('dmhy'),/保留上次镜像结果/);
  assert.match(note('dmhy'),/重试直连/);
  assert.match(note('all'),/2 \/ 4 个来源可用/);
});

test('DMHY prefers official RSS and uses verified rows only on failure',()=>{
  const verified=row('a','Example',{provider:'dmhy'});
  const groups={garden:[verified,row('b','Other',{provider:'mikan'}),row('c','Unknown')]};
  for(const response of [{},{dmhy:[]}]){
    const pendingOrEmpty=releaseRows({site:'dmhy',groups:{...groups,...response},errors:{}});
    assert.equal(pendingOrEmpty.mirrored,false);
    assert.equal(pendingOrEmpty.rows.length,0);
  }
  {
    const errors={dmhy:{direct:'dns',mirror:'timeout'}};
    const result=releaseRows({site:'dmhy',groups,errors});
    assert.equal(result.rows.length,1);
    assert.equal(result.rows[0].magnet,verified.magnet);
    assert.equal(result.mirrored,true);
    assert.equal(result.errors.dmhy,undefined);
    assert.equal(result.total,3);
    assert.equal(verified.mirror,undefined);
  }
  groups.dmhy=[row('d','Direct')];
  const direct=releaseRows({site:'dmhy',groups,errors:{}});
  assert.equal(direct.rows.length,1);
  assert.equal(direct.rows[0].title,'Direct');
  assert.equal(direct.mirrored,false);
});

test('an empty mirror preserves the direct failure and a retry distinguishes a genuine empty RSS',()=>{
  const v={site:'dmhy',a:{title:'测试'},groups:{dmhy:[]},pending:new Set(),errors:{},dmhyMirrorReason:'timeout'};
  const status=()=>context.sourceNote('dmhy',v,releaseRows(v));
  assert.match(status(),/连接超时，AnimeGarden 镜像暂无结果/);
  assert.match(status(),/重试直连/);
  v.dmhyMirrorReason=null;
  assert.match(status(),/动漫花园 · 暂无结果/);
  assert.doesNotMatch(status(),/镜像/);
});

test('unverified data cannot mask a source error',()=>{
  const groups={garden:[row('b','Example',{provider:'other'})]};
  const result=releaseRows({site:'dmhy',groups,errors:{dmhy:{direct:'dns'}}});
  assert.equal(result.rows.length,0);
  assert.equal(result.errors.dmhy.direct,'dns');
  assert.equal(result.mirrored,false);
});

test('merged results preserve alternate titles, trackers, and source-specific filters',()=>{
  const direct=row('a','原名');
  const alternate=row('a','[星空] 译名 03 [1280x720][CHT]',{size:'275 MiB'});
  alternate.magnet+='&tr=udp://tracker.example.org';
  const groups={dmhy:[direct],mikan:[alternate,row('b','Other [1080p]')]};
  const filters={filter:'星空  ０３',sub:'繁中',quality:'720P'};
  const result=releaseRows({site:'all',groups,errors:{}},filters);
  assert.equal(result.total,2);
  assert.equal(result.rows.length,1);
  assert.equal(result.rows[0].magnet,alternate.magnet);
  assert.equal(result.rows[0].title,'原名');
  assert.equal(result.rows[0].size,'275 MiB');
  assert.equal(releaseRows({site:'dmhy',groups,errors:{}},filters).rows.length,0);
  assert.equal(releaseRows({site:'mikan',groups,errors:{}},filters).rows.length,1);
  assert.equal(direct.size,undefined);
});

test('picture and subtitle badges handle common release titles',()=>{
  assert.deepEqual([...releaseTags('[4K][簡繁內封]')],['2160P','简中','繁中']);
  assert.deepEqual([...releaseTags('[1920x1080][简日双语]')],['1080P','简中','双语']);
  assert.deepEqual([...releaseTags('[720p][CHS]')],['720P','简中']);
  assert.deepEqual([...releaseTags('简单生活 繁星 17201 4.2GB')],[]);
});

test('desktop asks first, while the simple link and copy action remain available',()=>{
  const item=row('a','示例',{sources:['dmhy'],tags:[]});
  const button=context.releaseItem(item,5,false,true);
  assert.match(button,/popovertarget="download-5"/);
  assert.match(button,/data-do="copy" data-v="5"/);
  assert.doesNotMatch(button,/href="magnet:/);
  assert.match(context.releaseItem(item,5,false,false),/<a class="get" href="magnet:/);
  const options=context.downloadOptions(item);
  assert.match(options,/disabled>.*未提供种子/s);
  assert.match(options,/data-client="thunder"/);
  assert.match(options,/data-client="qbittorrent"/);
  assert.match(options,/class="defaultClient" href="magnet:/);
});

test('the browser option uses a matching torrent across tabs without changing the source title',()=>{
  const torrent='https://mikanani.me/Download/20261229/'+'a'.repeat(40)+'.torrent';
  const other='https://nyaa.si/download/123.torrent';
  const direct=row('a','原名');
  const groups={dmhy:[direct,row('b','另一集')],mikan:[row('a','译名',{torrent})],
    nyaa:[row('a','English',{torrent:other})]};
  for(const site of ['all','dmhy','mikan','nyaa']){
    const {rows}=releaseRows({groups,site,errors:{}});
    assert.equal(rows[0].torrent,site==='nyaa'?other:torrent);
    assert.ok(context.downloadOptions(rows[0]).includes('href="'+rows[0].torrent+'"'));
    if(site==='dmhy'){
      assert.equal(rows[0].title,'原名');
      assert.deepEqual([...rows[0].sources],['dmhy']);
      assert.equal(rows[1].torrent,'');
    }
  }
  assert.equal(direct.torrent,undefined);
  for(const url of ['javascript:alert(1)',torrent+'?redirect=1',other.replace('nyaa.si','nyaa.si.fake.example'),undefined]){
    assert.doesNotMatch(context.torrentOption(url),/href=/);
  }
});

test('a named choice sends one request for the original item, with no fallback on a missing client',async()=>{
  const requests=[],status={isConnected:true};
  const menu={hasAttribute:()=>!!menu.busy,setAttribute:()=>menu.busy=true,removeAttribute:()=>menu.busy=false,
    querySelector:()=>status,hidePopover:()=>assert.fail('keep other options open')};
  const choice={menu,row:row('b','示例')};
  context.fetch=async (url,request)=>{
    requests.push({url,...request});
    return {ok:false,status:404,json:async()=>({missing:true})};
  };
  try{
    await Promise.all([context.launchDownload(choice,'thunder'),context.launchDownload(choice,'thunder')]);
    assert.equal(requests.length,1);
    assert.equal(requests[0].url,'/api/download');
    assert.equal(requests[0].method,'POST');
    assert.equal(requests[0].priority,'high');
    assert.deepEqual(JSON.parse(requests[0].body),{client:'thunder',magnet:choice.row.magnet});
    assert.match(status.textContent,/未找到迅雷/);
    assert.equal(menu.busy,false);
  }finally{delete context.fetch}
});

test('a delayed feed can reorder the list without losing the receipt or launching Thunder twice',async()=>{
  const sent=row('a','第一话'),other=row('b','第二话');
  const timers=[],requests=[],labels=[{},{}];
  const buttons=labels.map((label,index)=>({dataset:{index},querySelector:()=>label}));
  const view={choose:true,shown:[sent,other]};
  context.view=view;
  vm.runInContext('releaseView=view',context);
  context.resourceModal.querySelectorAll=()=>buttons;
  context.setTimeout=fn=>timers.push(fn);
  let finish;
  context.fetch=(url,options)=>{
    requests.push(JSON.parse(options.body));
    return new Promise(resolve=>{finish=()=>resolve({ok:true,json:async()=>({opened:true})})});
  };
  function choice(item){
    const status={isConnected:true};
    const menu={hasAttribute:()=>false,setAttribute(){},removeAttribute(){},hidePopover(){},querySelector:()=>status};
    return {row:item,menu};
  }
  try{
    const original=choice(sent),request=context.launchDownload(original,'thunder');
    assert.equal(labels[0].textContent,'发送中');
    original.menu.querySelector().isConnected=false;
    const later={...sent,magnet:sent.magnet+'&tr=udp://tracker.example.org'};
    view.shown=[other,later];
    await context.launchDownload(choice(later),'thunder');
    finish();
    await request;
    assert.deepEqual(labels.map(item=>item.textContent),['下载','已发送']);
    await context.launchDownload(choice(later),'thunder');
    assert.deepEqual(requests,[{client:'thunder',magnet:sent.magnet}]);
    timers.shift()();
    assert.equal(labels[1].textContent,'下载');
  }finally{
    vm.runInContext('releaseView=null;deliveries.clear()',context);
    delete context.setTimeout;delete context.fetch;delete context.view;
    delete context.resourceModal.querySelectorAll;
  }
});
