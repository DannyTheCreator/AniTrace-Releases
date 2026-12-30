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
