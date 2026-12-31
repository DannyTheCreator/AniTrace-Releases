'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

function load(extra={}){
  const ctx=vm.createContext({seasons:['冬季','春季','夏季','秋季'],...extra});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'..','public','share.js'),'utf8'),ctx);
  return ctx;
}
const {sharePlan,sharePages,shareLines,paintShare}=load();
const entry=(id,fields={})=>({
  id,title:'作品 '+id,type:'TV',year:2023,q:3,status:'done',progress:12,eps:12,
  score:0,note:'私人文字 '+id,date:'',updated:new Date(2026,5,17).getTime(),...fields
});
const saved=[
  entry('a',{score:10,date:'2025-12-30'}),
  entry('b',{score:7,year:2018}),
  entry('c',{status:'watch',score:8,progress:4,note:'  '}),
  entry('d',{status:'wish',progress:0}),
  entry('e',{date:'2026-01-01'})
];
const ids=plan=>plan.entries.map(r=>r.id).join(',');

test('quarterly and watched lists respect personal statuses and exclude private text and scores',()=>{
  const season=sharePlan('season',saved,undefined,'2023-3');
  assert.equal(season.title,'2023 年秋季追番');
  assert.equal(ids(season),'a,c,e');
  assert.equal(season.stats.episodes,28);
  assert.equal(ids(sharePlan('season',saved,'2018-3','2023-3')),'b');
  const watched=sharePlan('watched',saved);
  assert.equal(ids(watched),'a,b,e');
  for(const plan of [season,watched]){
    assert.ok(plan.entries.every(r=>!r.review&&!r.score));
    assert.doesNotMatch(JSON.stringify(plan),/私人文字/);
  }
});

test('library share starts on an available season for a first watch, without exposing notes or ratings',()=>{
  const {libraryShareDefaults}=load();
  const first=entry('first',{status:'watch',progress:7,score:9});
  const other=entry('older',{status:'watch',year:2025,q:1,updated:first.updated-1});
  const wish=entry('wish',{year:2026,status:'wish',updated:first.updated+1});
  for(const kind of ['watched','season']){
    const rows=[wish,other,first];
    const initial=libraryShareDefaults(kind,rows,'2026-3');
    assert.equal(initial.kind,'season');
    assert.equal(initial.season,'2023-3');
    const plan=sharePlan(initial.kind,rows,initial.season,'2026-3');
    assert.equal(ids(plan),'first');
    assert.equal(plan.entries[0].review,'');
    assert.equal(plan.entries[0].score,0);
    assert.ok(plan.options.some(([v])=>v==='2026-3'));
    assert.equal(sharePlan('season',rows,'2026-3','2026-3').entries.length,0);
  }
  assert.equal(libraryShareDefaults('season',[first,other],'2025-1').season,'2025-1');
  assert.equal(libraryShareDefaults('watched',[first,entry('done')],'2026-3').kind,'watched');
  assert.equal(libraryShareDefaults('watched',[wish],'2026-3').kind,'watched');
  assert.equal(libraryShareDefaults('watched',[],'2026-3').kind,'watched');
});

test('the atlas full-year choice groups by broadcast year across quarters, independent of completion dates',()=>{
  const rows=[...saved,entry('winter',{year:2023,q:0,date:'2026-02-01'})];
  const full=sharePlan('season',rows,undefined,'2023-all');
  assert.equal(full.choice,'2023-all');
  assert.equal(full.title,'2023 全年追番');
  assert.equal(ids(full),'a,c,e,winter');
  assert.match(full.hint,/播出/);
  assert.ok(full.options.some(([key])=>key==='2023-0'));
  assert.equal(ids(sharePlan('season',rows,'2023-0','2023-all')),'winter');
  const quarter=sharePlan('season',rows,undefined,'2023-3');
  assert.ok(quarter.options.some(([key])=>key==='2023-all'));
  assert.equal(ids(sharePlan('season',rows,undefined,'2020-all')),'');
});

test('rating order is personal, with a single-work option, and only the chosen review includes a note',()=>{
  const rating=sharePlan('rating',saved);
  assert.equal(ids(rating),'a,c,b');
  assert.equal(rating.stats.average,'8.3');
  assert.doesNotMatch(JSON.stringify(rating),/私人文字/);
  assert.equal(ids(sharePlan('rating',saved,'b')),'b');
  const review=sharePlan('review',saved,'b');
  assert.equal(review.entries[0].review,'私人文字 b');
  assert.doesNotMatch(JSON.stringify(review),/私人文字 [ade]/);
  assert.equal(sharePlan('review',saved,'c').entries.length,0);
  assert.equal(sharePlan('review',saved,'missing').entries.length,0);
});

test('year uses completion date before update time and counts only finished records',()=>{
  const plan=sharePlan('year',saved);
  assert.equal(plan.choice,'2026');
  assert.equal(ids(plan),'b,e');
  assert.equal(plan.stats.average,'7.0');
  assert.equal(plan.stats.episodes,24);
  assert.equal(plan.stats.estimated,1);
  assert.doesNotMatch(JSON.stringify(plan),/私人文字/);
  const old=sharePlan('year',saved,'2025');
  assert.equal(ids(old),'a');
  assert.equal(old.stats.estimated,0);
  assert.equal(sharePlan('year',[entry('x',{updated:0})]).entries.length,0);
});

const measure={measureText:s=>({width:Array.from(s).length*40})};
test('pagination retains the final title and all lines of a long review including complex emoji',()=>{
  const plan=sharePlan('watched',Array.from({length:13},(_,i)=>entry('id'+i)));
  const pages=sharePages(measure,plan);
  assert.equal(pages.length,3);
  assert.equal(pages[2].rows[0].id,'id12');
  const note='第一行\n\n'+'片段🎈'.repeat(450);
  const review=sharePages(measure,sharePlan('review',[entry('1',{note})]));
  assert.ok(review.length>1);
  assert.equal(review.flatMap(p=>p.lines).join(''),note.replaceAll('\n',''));
  assert.equal(review[0].lines[1],'');
  assert.equal(shareLines(measure,'👨‍👩‍👧‍👦好',40)[0],'👨‍👩‍👧‍👦');
  for(const k of ['watched','rating','review','year','season']){
    assert.equal(sharePages(measure,sharePlan(k,[],undefined,'2024-0')).length,0);
  }
});

test('PNG drawing fits a numbered fallback and discloses shortened titles',()=>{
  const output=[];
  const ctx={...measure,fillText:s=>output.push(String(s)),fillRect(){},save(){},beginPath(){},roundRect(){},clip(){},restore(){}};
  const canvas={getContext:()=>ctx};
  const plan=sharePlan('year',[entry('1',{title:'长标题'.repeat(30),score:9})]);
  assert.ok(paintShare(canvas,plan,sharePages(ctx,plan),0,[null],true,'放課後'));
  assert.equal(canvas.width,1080);
  assert.ok(output.includes('01'));
  assert.match(output.join(' '),/含 1 部按记录更新年份统计/);
  assert.doesNotMatch(output.join(' '),/私人文字/);
});

test('covers use only local routes and recover when the requested size is missing',async()=>{
  const requests=[];
  const {shareCover}=load({
    fetch:async(path,opts)=>{
      requests.push({path,opts});
      return {ok:path.startsWith('/thumb/'),blob:async()=>42};
    },
    createImageBitmap:n=>n
  });
  const job=new AbortController();
  assert.equal(await shareCover('400602',true,job.signal),42);
  assert.deepEqual(requests.map(r=>r.path),['/cover/400602','/thumb/400602']);
  assert.ok(requests.every(r=>r.opts.mode==='same-origin'&&r.opts.redirect==='error'));
  job.abort();
  assert.equal(await shareCover('400602',false,job.signal),null);
  assert.equal(requests.length,2);
});

test('an existing original is read from disk only, even if the catalog flag has gone stale',async()=>{
  const requests=[];
  let missing=false;
  const {shareCover}=load({
    fetch:async path=>{
      requests.push(path);
      return {ok:path.startsWith('/thumb/')||!missing,blob:async()=>path};
    },
    createImageBitmap:path=>path
  });
  const row=sharePlan('watched',[entry('123',{cachedOriginal:true})]).entries[0];
  assert.equal(row.cachedOriginal,true);
  const {signal}=new AbortController();
  assert.equal(await shareCover(row.id,false,signal,row.cachedOriginal),'/original/123?cached=1');
  missing=true;
  assert.equal(await shareCover(row.id,false,signal,row.cachedOriginal),'/thumb/123');
  assert.deepEqual(requests,['/original/123?cached=1','/original/123?cached=1','/thumb/123']);
});
