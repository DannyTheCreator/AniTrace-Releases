'use strict';
const $=q=>document.querySelector(q);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const icon=(n,size=18)=>`<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${shapes[n]}</svg>`;
function btn(act,v,html,cls='',title='',pressed){
  const label=title?` aria-label="${esc(title)}" title="${esc(title)}"`:'';
  const state=pressed===undefined?'':` aria-pressed="${pressed}"`;
  return `<button type="button" class="${cls}" data-do="${act}" data-v="${esc(v)}"${label}${state}>${html}</button>`;
}
const choiceButton=(act,v,html,active,title)=>btn(act,v,html,active?'active':'',title,active);
const names={home:'首页',atlas:'季度',schedule:'放送表',browse:'全部番剧',library:'我的收藏',stats:'统计'};
const states={wish:'想看',watch:'在看',done:'看过'};
const palettes={amber:'日落黄',cinema:'影院红',mint:'薄荷青',sky:'晴空蓝',sakura:'樱花粉'};
const stateIcons={wish:'bookmark',watch:'play',done:'circle-check'};
const seasons=['冬季','春季','夏季','秋季'];
const seasonsIcons=['snowflake','flower-2','sun','leaf'];
const featured=['400602','420628','411427'];
const priority=[...featured,'415779','419846','390980','217021','424372','407332','397808','424379','426239','442523','362255','374648','289102','416534'];
const descriptions={
  400602:'勇者一行结束了十年的冒险。多年后，精灵魔法使芙莉莲再次出发，沿着昔日的旅途，慢慢读懂那些曾与她同行的人。',
  420628:'精通药理的少女猫猫在后宫当差。一次出于好奇的调查，让她的才华被宦官壬氏发现，也让她卷入一桩桩宫廷谜案。',
  411427:'为了各自的秘密，黄昏、约尔和阿尼亚继续扮演一家人。一场豪华邮轮之旅，给福杰家的日常带来了新的考验。'
};
const sorts={rank:'综合排序',score:'已载入评分优先',new:'最新开播',old:'最早开播'};
let all=[],index={},records={},years=[],tagNames=[],page='home',hero=0,year=currentYear,q=currentQ,limit=30,query='',status='',type='',selectedTags=[],browseYear='',sort='rank',bulk=false,chosen=new Set(),visible=[],undo=null,timer,busy=false;
const modal=$('#modal');
const resourceModal=$('#resourceModal');
const main=$('#main');
const appName=document.title?.split(' · ')[0]||'放課後';
const backupId='AniTrace'; // Version 1 files must also open in older releases.
const seasonName=a=>a.year+' 年'+seasons[a.q];
const ep=a=>a.eps?'全 '+a.eps+' 集':'集数待定';
const sname=id=>states[records[id]?.status]||'未标记';
const prefs=()=>{try{localStorage.setItem('discoveryPeriod',JSON.stringify({year,q}))}catch{}};
const options=(dict,selected)=>Object.entries(dict).map(([v,t])=>`<option value="${esc(v)}" ${String(selected)===v?'selected':''}>${esc(t)}</option>`).join('');
function reset(){
  limit=30;status=type=browseYear=browseStudio='';selectedTags=[];sort='rank';bulk=false;chosen.clear();
}
function go(next){navigate(next)}
const coverModes={smart:'智能加载',standard:'标准封面',original:'原图优先'};
let coverMode='smart';
try{
  const value=localStorage.getItem('coverMode');
  if(Object.hasOwn(coverModes,value))coverMode=value;
}catch{}
function standardCover(a,small=false){
  if(a.pic?.startsWith('https://lain.bgm.tv/'))return small?'/thumb/'+a.id:'/cover/'+a.id+'?bgm=1';
  if(a.cachedThumb||a.coverSource||a.pic?.startsWith('https://api.bgm.tv/'))return '/thumb/'+a.id;
  return a.pic;
}
function coverURL(a,small=false,mode='detail'){
  if(small||coverMode==='standard'||!/^\d+$/.test(a.id))return standardCover(a,small);
  const original='/original/'+a.id;
  if(window.navigator?.onLine===false)return a.cachedOriginal?original+'?cached=1':standardCover(a);
  if(coverMode==='original')return original;
  const large=mode==='scene'||(page==='movies'&&mode!=='editor')||(page==='detail'&&mode==='detail');
  const saveData=window.navigator?.connection?.saveData;
  if(large&&!saveData)return original;
  const standard=standardCover(a);
  // Start with a lightweight cover. Only visible, undersampled cards need
  // the full poster, which can be several thousand pixels wide.
  if((mode==='card'||mode==='editor')&&!large&&!saveData&&standard?.startsWith('/cover/'))return standard;
  // The catalog is a snapshot. A cache miss here must not start an original download.
  return a.cachedOriginal?original+'?cached=1':standard;
}
function poster(a,mode='detail'){
  const source=coverURL(a,mode==='preview',mode);
  const attr=mode==='card'?'data-pending-src':'src';
  const showPreview=source?.startsWith('/original/')?!a.cachedOriginal:
    source?.startsWith('/cover/')&&(mode==='detail'||a.cachedThumb);
  const low=showPreview&&coverURL(a,true);
  const preview=low?'<img class="coverPreview" '+attr+'="'+esc(low)+'" referrerpolicy="no-referrer" alt="">':'';
  const behavior=mode==='detail'||mode==='scene'?'loading="eager" fetchpriority="high"':'decoding="async" loading="lazy"';
  return `<div class="fallback" aria-hidden="true">${icon('clapperboard',32)}<span>${esc(a.title)}</span></div>${preview}${source?'<img '+attr+'="'+esc(source)+'" '+behavior+' referrerpolicy="no-referrer" alt="" data-cover="'+a.id+'">':''}`;
}
const cardImages='.card .poster img[data-cover],.mini img[data-cover],.slideImage';
const cardRequests=new WeakMap();
async function sharpenCard(image){
  const previous=image.getAttribute('src');
  const id=image.dataset.cover||image.closest('[data-do=slide]')?.dataset.id;
  const a=index[id];
  if(!a||!image.isConnected||coverMode==='standard'||image.dataset.originalFailed||
     !/^\/(cover|thumb)\//.test(previous)||cardRequests.get(image)===previous)return;
  // The rendered box includes the shelf's crop zoom. With object-fit:cover,
  // either axis can run out of pixels, especially on high-density displays.
  const {width,height}=image.getBoundingClientRect();
  const density=im=>Math.min(im.naturalWidth/width,im.naturalHeight/height);
  const ratio=window.devicePixelRatio||1;
  if(!width||!height||!image.naturalWidth||!image.naturalHeight)return;
  // Ignore fractional layout and the hover scale (up to 4.5%). Only a
  // deliberately zoomed crop gets extra headroom from a local original.
  const zoomed=a.cachedOriginal&&width>image.clientWidth*1.05;
  const current=density(image);
  if(current>=ratio*(zoomed?1.1:.95))return;
  const standard=standardCover(a),online=allowSceneDownload();
  // Derive the needed source width from the thumbnail's aspect ratio, so a
  // tall crop can skip a redundant 400px download on its way to the original.
  const neededWidth=image.naturalWidth*ratio*(zoomed?1.1:1)/current;
  let source;
  if(!/^\d+$/.test(id)){
    if(a.sceneArt?.poster&&a.sceneArt.w>image.naturalWidth)source=sceneURL(a);
  }else if(previous.startsWith('/thumb/')&&online&&standard?.startsWith('/cover/')&&neededWidth<=400)source=standard;
  else if(a.cachedOriginal)source='/original/'+id+'?cached=1';
  else if(online)source='/original/'+id;
  if(!source)return;
  cardRequests.set(image,previous);
  const generation=sceneGeneration;
  const candidate=new Image();
  candidate.fetchPriority='low';
  candidate.src=source;
  try{await candidate.decode()}catch{return}
  if(!image.isConnected||image.getAttribute('src')!==previous||generation!==sceneGeneration||
     cardRequests.get(image)!==previous||coverMode==='standard'||density(candidate)<=current)return;
  image.src=source;
}
const sharpCards=new IntersectionObserver(entries=>{
  for(const {target,isIntersecting} of entries)if(isIntersecting){
    sharpCards.unobserve(target);
    sharpenCard(target);
  }
});
function watchCardImage(image){
  if(coverMode!=='standard'&&image.isConnected&&image.matches?.(cardImages)&&
     /^\/(cover|thumb)\//.test(image.getAttribute('src')))sharpCards.observe(image);
}
function watchCardImages(){
  sharpCards.disconnect();
  for(const image of document.querySelectorAll(cardImages))watchCardImage(image);
}
let cardResize;
window.addEventListener('resize',()=>{
  clearTimeout(cardResize);
  cardResize=setTimeout(watchCardImages,120);
});
document.addEventListener('load',e=>{
  const im=e.target;
  watchCardImage(im);
  if(im.dataset?.cover&&im.getAttribute('src')?.startsWith('/original/')){
    const a=index[im.dataset.cover];
    if(a)a.cachedOriginal=true;
  }
},true);
document.addEventListener('error',e=>{
  const im=e.target;
  if(!im.isConnected||!im.matches?.('img'))return;
  if(im.closest('.cast')){im.outerHTML=icon('user-round',25);return}
  if(im.dataset.tileArt){
    const a=index[im.dataset.tileArt],frame=im.closest('.film .poster,picture');
    if(!a||!frame)return im.remove();
    // The user may have cleared the cache since the catalog was read.
    if(im.getAttribute('src')===keyArtURL(a,true))a.keyArt.cached=false;
    const slide=im.matches('.slideImage');
    frame.innerHTML=tileImage(a,slide);
    if(!slide)startPoster(frame);
    return;
  }
  if(im.dataset.sceneArt){
    const a=index[im.dataset.sceneArt],scene=im.closest('.scene');
    if(!a||!scene)return im.remove();
    const panel=scene.closest('.inspector');
    if(a.sceneArt&&im.getAttribute('src')!==sceneURL(a)){
      scene.outerHTML=inspectorArt(a);
      return;
    }
    delete a.sceneArt;
    delete a.nextSceneCheck;
    scene.outerHTML=screenArt(a);
    if(panel)upgradeInspector(a,panel);
    return;
  }
  if(im.dataset.keyArt){
    const a=index[im.dataset.keyArt],scene=im.closest('.scene');
    if(!a||!scene||scene.closest('.outgoing'))return im.remove();
    const panel=scene.closest('.inspector');
    if(a.keyArt){
      a.keyArt.cached=false;
      if(panel&&!(im.getAttribute('src')?.endsWith('&cached=1')&&allowSceneDownload()))a.keyArt.unavailable=true;
    }
    const copy=!panel&&matchingSceneURL(a);
    if(copy){
      if(im.getAttribute('src')!==copy){im.src=copy;return}
      delete a.sceneArt;
    }
    // The inspector can reuse a collected local image after a failed key visual.
    scene.outerHTML=panel?inspectorArt(a):screenArt(a);
    if(panel)upgradeInspector(a,panel);
    return;
  }
  if(im.dataset.banner){
    const a=index[im.dataset.banner];
    if(!a)return im.remove();
    a.banner=false;
    const scene=im.closest('.scene');
    if(scene){scene.outerHTML=screenArt(a,!!scene.closest('.titleBanner'));return}
    const frame=im.closest('.film .poster');
    if(frame){frame.innerHTML=tileImage(a);startPoster(frame);return}
  }
  if(im.matches('.slideImage')&&im.getAttribute('src')?.startsWith('/art/')){
    const a=index[im.closest('[data-do=slide]')?.dataset.id];
    const fallback=a&&coverURL(a,true);
    if(fallback){im.src=fallback;return}
  }
  if(im.matches('.backdrop,.panorama,.coverPreview,.slideImage,.peekStill'))return im.remove();
  if(im.dataset?.cover){
    const a=index[im.dataset.cover];
    if(!a)return im.remove();
    const src=im.getAttribute('src')||'',original=src.startsWith('/original/');
    if(original||src.startsWith('/cover/')){
      if(original){
        delete a.cachedOriginal;
        if(src.endsWith('?cached=1')&&im.closest('.inspector')&&allowSceneDownload()){
          im.src='/original/'+a.id;
          return;
        }
        im.dataset.originalFailed='1';
      }else if(!im.dataset.originalFailed&&coverMode==='smart'&&page!=='movies'&&/^\d+$/.test(a.id)&&im.closest('.card')){
        // Background collection can finish after the catalog was loaded.
        im.dataset.standardFailed='1';
        im.src='/original/'+a.id+'?cached=1';
        return;
      }
      const fallback=standardCover(a,!original||!!im.dataset.standardFailed);
      if(!fallback)return im.remove();
      const preview=im.parentElement?.querySelector('.coverPreview');
      if(preview?.getAttribute('src')!==fallback){im.src=fallback;return}
      // Reuse the thumbnail, including its crop, whether it finished before or after the error.
      im.remove();
      preview.classList.remove('coverPreview');
      preview.dataset.cover=a.id;
      const scene=preview.closest('.scene.fromPoster');
      if(scene&&preview.complete&&preview.naturalWidth)paintScene(scene,preview);
    }
    else if(a.pic&&im.src!==a.pic&&!im.dataset.retry){im.dataset.retry='1';im.src=a.pic}
    else im.remove();
  }
},true);
function toolbar(){
  const order=page==='movies'?{rank:'按年份倒序',old:'按年份正序'}:sorts;
  const filters=[type,...selectedTags,page==='library'?'':states[status]||status].filter(Boolean);
  return `<div class="tools">
    <div class="viewMode" role="group" aria-label="显示方式">${choiceButton('layout','grid',icon('layout-grid',16),!expandedCards,'封面视图')}${choiceButton('layout','wide',icon('rows-3',16),expandedCards,'图文视图')}</div>
    <label class="picker">${icon('arrow-down-wide-narrow',17)}${order[sort]}${icon('chevron-down',14)}<select id="sort" aria-label="排序">${options(order,sort)}</select></label>
    ${page==='browse'?'':btn('filters','',icon('sliders-horizontal',16)+'筛选'+(filters.length?' ('+filters.length+')':''),filters.length?'active':'')}
    ${btn('bulk','',icon('square-check-big',16)+(bulk?'退出批量':'批量标记'),bulk?'active':'')}
  </div>`;
}
function cardLine(a){
  if(page==='schedule')return scheduleLine(a);
  const info=a.type==='剧场版'?a.date.slice(0,4)+' · 剧场版':
    a.type+' · '+(a.eps?a.eps+' 集':a.year+' '+seasons[a.q]);
  return previewRating(a.score,page==='stats'?records[a.id]?.score:0)+'<span>'+esc(info)+'</span>';
}
function card(a){
  const r=records[a.id],checked=chosen.has(a.id);
  const wide=expandedCards&&['atlas','movies','browse','library'].includes(page);
  return `<article data-meta="${a.id}" class="card ${bulk&&checked?'selected':''}">
  <${bulk?'button':'a href="'+detailURL(a)+'"'} class="entry" data-do="${bulk?'toggle':'open'}" data-v="${a.id}" aria-label="${esc(a.title)}">
    <div class="poster">${poster(a,'card')}
    ${r?`<span class="flag ${r.status}">${icon(stateIcons[r.status],13)}${r.status==='watch'?r.progress+' / '+(a.eps||'–')+' 集':sname(a.id)}</span>`:''}
    ${r?.status==='watch'&&a.eps?`<span class="watchLine" style="width:${Math.min(100,r.progress/a.eps*100)}%"></span>`:''}
    ${bulk?'<div class="tick">'+(checked?icon('check',19):'')+'</div>':''}</div>
    <h3${wide?' title="'+esc(a.title)+'"':''}>${esc(a.title)}</h3>
    <div class="desc">${cardLine(a)}</div>
    ${wide?cardFacts(a):''}
  </${bulk?'button':'a'}>
  ${bulk?'':quickBar(a,wide)}
  </article>`;
}
// Keep the literal spelling for titles such as K-ON! and K-ON!!, then try
// the same compact spelling for typed text, original names and aliases.
function searchKey(value){
  return value.replace(/[\s\p{P}\p{S}]+/gu,'')
    .replace(/第([一二三四五六七八九十])(?=季|期|部)/g,(_,n)=>'第'+'〇一二三四五六七八九十'.indexOf(n));
}
function searchTerms(value){
  const term=value.trim().normalize('NFKC').toLowerCase();
  const key=searchKey(term),words=term.split(/\s+/).map(searchKey).filter(Boolean);
  // Do not turn a short, punctuated title like K-ON! into every "kon" in a romanization.
  const literal=!key||(/^[a-z]{1,3}$/.test(key)&&/[\p{P}\p{S}]/u.test(term));
  const season=key.match(/^(.+?)(?:s|第)?([1-9]\d?)$/u);
  return {term,key,words,literal,season:season&&season[1]+'第'+season[2]+'季'};
}
function searchRank(a,{term,key,words,literal,season}){
  // Lower is better. Prefer whole names, then prefixes, substrings and
  // separated words. Within each group the display title precedes aliases.
  const needle=literal?term:key;
  let best=Infinity;
  for(let i=0;i<a.search.length;i++){
    const [name,compact]=a.search[i];
    const alias=i===0?0:1;
    if(name===term)return alias;
    if((key&&compact===key)||(season&&compact===season)){
      best=Math.min(best,2+alias);
      continue;
    }
    const field=literal?name:compact,at=field.indexOf(needle);
    if(at===0)best=Math.min(best,4+alias+(1-needle.length/field.length));
    else if(at>0||(season&&compact.includes(season)))best=Math.min(best,6+alias);
    else if(words.length>1&&words.every(word=>compact.includes(word)))best=Math.min(best,8+alias);
  }
  return best;
}
function list(){
  const search=searchTerms(query),term=search.term,matches=new Map();
  const studio=browseStudio&&studioKey(browseStudio);
  const arr=all.filter(a=>{
    const r=records[a.id];
    if(term){
      const rank=searchRank(a,search);
      if(rank===Infinity)return false;
      matches.set(a,rank);
    }
    if(page==='library'&&!r)return false;
    if(page==='movies'&&a.type!=='剧场版')return false;
    if(page==='atlas'&&(!inSeason(a)||(!full&&!choose(a))))return false;
    if(browseYear&&a.year!==+browseYear)return false;
    if(studio&&!studios(a).has(studio))return false;
    return (!status||(status==='none'?!r:r?.status===status))&&(!type||a.type===type)&&selectedTags.every(t=>a.tags.includes(t));
  });
  return arr.sort((a,b)=>{
    if(page==='movies')return (sort==='old'?1:-1)*a.date.localeCompare(b.date)||a.id.localeCompare(b.id);
    if(sort==='new')return b.date.localeCompare(a.date);
    if(sort==='old')return a.date.localeCompare(b.date);
    if(sort==='rank'){
      if(page==='library'&&!term)return records[b.id].updated-records[a.id].updated;
      if(!term)return ranked(a,b);
      return matches.get(a)-matches.get(b)||(b.type==='TV')-(a.type==='TV')||
        (b.initialVotes||0)-(a.initialVotes||0)||ranked(a,b);
    }
    if(sort==='score')return (b.score||0)-(a.score||0)||b.date.localeCompare(a.date);
    return (b.initialScore||0)-(a.initialScore||0)||b.date.localeCompare(a.date);
  });
}
function empty(msg){
  return `<div class="empty">${icon('library-big',38)}<h3>${msg}</h3>${btn('nav','atlas','浏览季度番剧','primary')}</div>`;
}
function libraryHead(){
  const rec=Object.values(records);
  return `<div class="tabs libraryTabs">${Object.entries({'':'全部',...states}).map(([k,t])=>choiceButton('state',k,t+' <small>'+rec.filter(r=>!k||r.status===k).length+'</small>',status===k)).join('')}</div>`;
}
const pending=new Set(),queue=new Map();
function nextInfo(){
  while(queue.size&&pending.size<2){
    const [id,a]=queue.entries().next().value;
    queue.delete(id);
    if(!a.fetched&&!pending.has(id))loadInfo(a);
  }
}
let observer,coverObserver;
function startPoster(el,priority=false){
  for(const image of el.querySelectorAll('img[data-pending-src]')){
    // Cache contents and data saving can change while the card is offscreen.
    const a=index[image.dataset.cover];
    const source=a?coverURL(a,false,'card'):image.dataset.pendingSrc;
    if(!source){image.remove();continue}
    if(source.startsWith('/original/')&&image.parentElement.querySelector('.coverPreview'))image.fetchPriority='low';
    else if(priority||image.classList.contains('coverPreview'))image.fetchPriority='high';
    image.loading='eager';
    image.src=source;
    delete image.dataset.pendingSrc;
  }
}
function hydrate(){
  observer?.disconnect();
  coverObserver?.disconnect();
  watchCardImages();
  queue.clear();
  coverObserver=new IntersectionObserver(entries=>{
    for(const e of entries)if(e.isIntersecting){
      coverObserver.unobserve(e.target);
      startPoster(e.target);
    }
  },{rootMargin:page==='movies'||coverMode==='original'?'0px':'0px 0px 350px'});
  observer=new IntersectionObserver(entries=>{
    for(const e of entries)if(e.isIntersecting){
      observer.unobserve(e.target);
      const a=index[e.target.dataset.meta];
      if(a&&!a.fetched&&!pending.has(a.id)&&/^\d+$/.test(a.id)&&!a.day)queue.set(a.id,a);
    }
    nextInfo();
  },{rootMargin:'50px'});
  observeCards(document.querySelectorAll('[data-meta]'));
  watchResultEnd();
}
function observeCards(cards){
  for(const [i,el] of cards.entries()){
    if(i<6&&el.getBoundingClientRect().top<innerHeight&&el.offsetWidth&&el.getBoundingClientRect().bottom>0){
      startPoster(el,i===0);
    }else coverObserver.observe(el);
    observer.observe(el);
  }
}
function indexNames(a){
  const names=[a.title,a.jp,a.roman,...(a.aliases||[])].filter(Boolean);
  const unique=new Set(names.map(name=>name.normalize('NFKC').toLowerCase().trim()));
  a.search=Array.from(unique,name=>[name,searchKey(name)]);
}
function syncNames(a,d){
  if(!d.title)return;
  const previous=a.title;
  a.title=d.title;a.jp=d.jp;a.aliases=d.aliases;
  indexNames(a);
  if(previous!==a.title){
    for(const card of document.querySelectorAll('[data-meta="'+a.id+'"]')){
      for(const text of card.querySelectorAll('h3,.fallback span')){
        if(text.classList.contains('filmTitle')){text.outerHTML=filmTitle(a,'h3');continue}
        text.textContent=a.title;
        if(text.title)text.title=a.title;
      }
      for(const el of card.querySelectorAll('.entry,button[title]')){
        if(el.matches('.entry'))el.setAttribute('aria-label',a.title);
        else{
          el.title=el.title.replace(previous,()=>a.title);
          if(el.hasAttribute('aria-label'))el.setAttribute('aria-label',el.title);
        }
      }
    }
  }
}
async function loadInfo(a){
  pending.add(a.id);
  try{
    const local=window.navigator?.onLine===false?'?local=1':'';
    const res=await fetch('/api/bgm/'+a.id+local,{priority:'low'});
    if(!res.ok)return;
    const {title,jp,aliases,...info}=await res.json();
    if(detailParts.get(a.id)?.subject)return;
    syncNames(a,{title,jp,aliases});
    const previousPic=a.pic;
    Object.assign(a,info);a.fetched=true;
    if(activeId===a.id&&page==='detail')render();
    refreshMetadata(a,previousPic);
  }catch{}finally{pending.delete(a.id);nextInfo()}
}
function refreshMetadata(a,previousPic){
  refreshPreview(a);
  if(page==='home'&&heroItems[hero]===a){
    // Keep the artwork, focus and the eight-second countdown intact as ratings arrive.
    const rating=document.activeElement?.closest?.('.heroInfo .scoreLink');
    const title=document.activeElement?.closest?.('.heroInfo .titleLink');
    $('.heroInfo').innerHTML=heroInfo(a);
    if(title)$('.heroInfo .titleLink')?.focus({preventScroll:true});
    else restoreRatingFocus(rating);
    $('.storyArt').setAttribute('aria-label',a.title);
    paintCover($('.spotlight .storyArt > .scene.fromPoster'));
  }
  function paintCover(el){
    // A ratings update must not retry a failed original over a working fallback.
    if(!el||previousPic===a.pic||!a.pic)return;
    const old=el.querySelector('img[data-cover]');
    const mode=el.classList.contains('scene')?'scene':el.classList.contains('poster')?'card':'editor';
    const source=coverURL(a,false,mode);
    if(old&&source?.startsWith('/')&&old.getAttribute('src')!==source){
      cardRequests.delete(old);
      if(old.dataset.pendingSrc)old.dataset.pendingSrc=source;
      else old.src=source;
    }
    if(!el.querySelector('img')){
      const im=document.createElement('img');im.alt='';im.dataset.cover=a.id;
      im.src=source;
      el.appendChild(im);
    }
  }
  document.querySelectorAll('[data-meta="'+a.id+'"]').forEach(el=>{
    paintCover(el.querySelector('.poster'));
    const facts=el.querySelector('.cardFacts');if(facts)facts.outerHTML=cardFacts(a);
    const desc=el.querySelector('.desc');if(desc)desc.innerHTML=cardLine(a);
  });
  const form=$('#entryForm');
  if(form?.dataset.id===a.id&&modal.open){
    paintCover($('.recordWork .mini'));
    $('.workIdentity').innerHTML=workIdentity(a);
    $('#workDetails').innerHTML=workDetails(a);
    syncProgress(form,a);
  }
}
function shareButton(kind,label,id=''){
  const shareIcon='<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="6" cy="12" r="3"/><circle cx="18" cy="5" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 10.5 6.8-4m-6.8 7 6.8 4"/></svg>';
  return `<button type="button" class="shareButton" data-do="share" data-v="${kind}" data-id="${esc(id)}">${shareIcon}${label}</button>`;
}
function statistics(){
  const saved=all.filter(a=>records[a.id]), done=saved.filter(a=>records[a.id].status==='done');
  const rated=saved.filter(a=>records[a.id].score).sort((a,b)=>records[b.id].score-records[a.id].score||records[b.id].updated-records[a.id].updated);
  const metrics={
    '我的收藏':saved.length,'正在追番':saved.filter(a=>watched(a)==='watch').length,
    '累计看过':done.length,'看过的剧场版':done.filter(a=>a.type==='剧场版').length,
    '已看集数':saved.reduce((n,a)=>n+records[a.id].progress,0).toLocaleString(),
    '我的平均分':rated.length?(rated.reduce((s,a)=>s+records[a.id].score,0)/rated.length).toFixed(1):'—'
  };
  const reviews=rated.length?`<section class="shelf"><div class="dayHead"><h2>我的评分</h2><span>从高到低 · ${Math.min(24,rated.length)} 部</span><hr></div>
    ${strip('我的评分',rated,'myScores')}</section>`:'';
  return '<div class="pageTop shareHeading"><h2>数据统计</h2>'+shareButton('year','分享年度总结')+'</div><div class="metrics">'+Object.entries(metrics).map(([k,v])=>`<div>${k}<strong>${v}</strong></div>`).join('')+'</div>'+reviews+
    (done.length?'<h2>按播出季度回顾</h2><p class="muted">格内数字为看过的部数，点击查看对应季度。</p>'+
    [...new Set(done.map(a=>a.year))].sort((a,b)=>b-a).map(y=>`<div class="heat"><b>${y}</b>${seasons.map((s,i)=>{
      let count=done.filter(a=>a.year===y&&a.q===i).length;
      return btn('heat',y+'-'+i,s+' '+count,'level'+Math.min(count,4))}).join('')}</div>`).join(''):empty('标记看过后，就能在这里回顾每个番季'));
}
function restoreRatingFocus(previous){
  if(!previous)return;
  const link=$('.heroInfo .scoreLink,.titleCopy .sourceRating');
  if(link?.href===previous.href)link.focus({preventScroll:true});
}
function refreshView(action){
  render({},undefined,action);
}
function render(offsets={},range,action=''){
  const from=document.body.dataset.page;
  const navigating=from!==page||page==='detail'&&$('.titlePoster')?.dataset.v!==activeId;
  const rating=document.activeElement?.closest?.('.heroInfo .scoreLink,.titleCopy .sourceRating');
  const progress=page==='detail'&&$('.titlePoster')?.dataset.v===activeId&&
    document.activeElement?.closest?.('.progressBox button,.progressBox select');
  hidePreview();
  document.body.dataset.page=page;
  document.title=(query?'搜索':page==='detail'?index[activeId].title:page==='movies'?'剧场版':names[page])+' · '+appName;
  if(from!==page){
    const nav=$('nav'),move=window.uiMotion?.track(nav);
    if(!nav.childElementCount)nav.innerHTML=Object.entries(names).map(([k,t])=>btn('nav',k,t)).join('');
    for(const button of nav.children){
      const active=button.dataset.v===page;
      button.classList.toggle('active',active);
      if(active)button.setAttribute('aria-current','page');
      else button.removeAttribute('aria-current');
    }
    move?.();
  }
  // Keep the result region mounted. Controls, focus and history update immediately,
  // independent of how long the browser needs to capture the outgoing list.
  let region;
  function collection(heading,content){
    if(navigating||!$('#results'))main.innerHTML='<div class="collectionHead"></div><div id="results"></div>';
    const head=main.firstElementChild;
    const move=action?window.uiMotion?.track(head):null;
    const active=document.activeElement;
    const focused=head.contains(active)||active?.matches('.dayLink,#results .empty button')?active:null;
    const offset=head.querySelector('.tabs')?.scrollLeft;
    head.innerHTML=heading;
    const tabs=head.querySelector('.tabs');
    if(tabs&&offset)tabs.scrollLeft=offset;
    if(focused){
      const next=[...head.querySelectorAll('button,select')].find(el=>!el.closest('[hidden]')&&
        (focused.id?el.id===focused.id:el.dataset.do===focused.dataset.do&&el.dataset.v===focused.dataset.v));
      (next||head.querySelector('.facetSwitch,.periodButton,.tabs .active'))?.focus({preventScroll:true});
    }
    move?.();
    region=main.lastElementChild;
    // Until the new list is drawn the outgoing cards still belong to the old filter.
    if(action)region.inert=true;
    const draw=()=>{
      region.innerHTML=content;
      region.inert=false;
      hydrate();
    };
    if(window.uiMotion)window.uiMotion.replace(region,action,draw);
    else draw();
  }
  if(page==='stats')main.innerHTML=statistics();
  else if(page==='home')main.innerHTML=homepage();
  else if(page==='schedule'){schedule(collection);syncURL()}
  else if(page==='detail'){
    const a=index[activeId];
    main.innerHTML=detailView(a);
    if(range!==undefined&&$('#episodeRange')&&+range<a.eps){
      $('#episodeRange').value=range;
      $('.episodeNumbers').innerHTML=episodeNumbers(a,+range);
    }
    for(const k of ['subject','characters','subjects'])part(a,k);
    const subject=detailParts.get(a.id)?.subject;
    if(subject!==undefined&&!subject?.staff?.length)part(a,'persons');
  }else{
    visible=list();
    if(page==='browse'){
      collection(browseHeading(),results());
      syncURL();
    }else{
      const heading=page==='library'?'<div class="pageTop shareHeading"><h2>我的收藏</h2>'+shareButton(status==='watch'?'season':'watched','生成分享图')+'</div><div class="bar">'+libraryHead()+toolbar()+'</div>':toolbarHeading();
      const summary=[page==='atlas'?'':type,...selectedTags,status&&page!=='library'?(states[status]||'未标记'):''].filter(Boolean);
      collection(heading+(summary.length?btn('clear','',summary.map(esc).join(' · ')+'　'+icon('x',15),'chip'):''),results());
      if(page==='library'||page==='atlas')syncURL();
    }
  }
  batchBar();
  if(!region)hydrate();
  setupShowcase(offsets);
  if((from&&navigating)||(page==='home'&&action==='period'))window.uiMotion?.enter(main,'page');
  restoreRatingFocus(rating);
  if(progress){
    const next=[...main.querySelectorAll('.progressBox :is(button,select):enabled')].find(el=>
      el.tagName===progress.tagName&&el.dataset.do===progress.dataset.do&&el.dataset.v===progress.dataset.v);
    (next||$('.nextWatch')||$('.editWatch'))?.focus({preventScroll:true});
  }
}
function batchBar(){
  const bar=$('#batch'),count='已选 '+chosen.size+' 部';
  if(!bulk)return bar.replaceChildren();
  if(bar.firstElementChild){bar.querySelector('span').textContent=count;return}
  bar.innerHTML=`<div class="floating"><span role="status">${count}</span>${btn('selectAll','','全选已显示','plain')}${btn('commit','wish','想看','secondary')}${btn('commit','done',icon('check-check')+'看过','primary')}${btn('bulk','',icon('x'),'icon','退出批量')}</div>`;
  window.uiMotion?.enter(bar.firstElementChild);
}

function popup(title,html,cls='',dialog=modal,context=''){
  const label=dialog.id+'Title';
  dialog.className=cls;
  dialog.innerHTML=`<div class="dialogHead"><h2 id="${label}">${esc(title)}</h2>${context}${btn('close','',icon('x',20),'icon','关闭')}</div>${html}`;
  dialog.setAttribute('aria-labelledby',dialog.querySelector('#workTitle')?label+' workTitle':label);
  if(!dialog.open)dialog.showModal();
  else{
    dialog.querySelector('.dialogHead .icon').focus({preventScroll:true});
    window.uiMotion?.enter(dialog);
  }
  dialog.scrollTop=0;
}
function closePopups(){
  $('#shareDialog')?.close();
  resourceModal.close();
  modal.close();
}
// Abort work when the dialog closes, but keep its last frame through the exit.
function afterDialogClose(dialog,dispose){
  const exit=dialog.getAnimations?.().find(a=>a.transitionProperty==='display');
  const cleanup=()=>{if(!dialog.open)dispose()};
  if(exit)exit.finished.then(cleanup,cleanup);
  else cleanup();
}
function workIdentity(a){
  const subtitle=a.jp!==a.title?a.jp:a.roman;
  const rating=a.score?`<span>${icon('star',15)} ${a.score.toFixed(1)}</span>`:'';
  const source=/^\d+$/.test(a.id)?`<a href="https://bgm.tv/subject/${a.id}" target="_blank" rel="noreferrer">Bangumi ${icon('external-link',12)}</a>`:'';
  return `<h3 id="workTitle" class="${a.title.length>16?'longName':''}" title="${esc(a.title)}">${esc(a.title)}</h3>
    ${subtitle?`<p title="${esc(subtitle)}">${esc(subtitle)}</p>`:''}
    <div class="workMeta">${a.year} ${seasons[a.q]} · ${esc(a.type)} · ${ep(a)}</div>
    ${rating||source?`<div class="workScore">${rating}${source}</div>`:''}`;
}
function workDetails(a){
  const studio=studioName(a);
  const description=descriptions[a.id]||a.summary||heroText[a.id]||shortStories[a.id];
  const rel=relatedWorks(a).slice(0,8);
  return `<div class="tags">${displayTags(a).slice(0,5).map(t=>'<span>'+esc(t)+'</span>').join('')}</div>
    <div class="line"><span>首播</span><strong>${esc(a.date)}</strong></div>
    ${studio?'<div class="line"><span>制作</span><strong>'+esc(studio)+'</strong></div>':''}
    ${rel.length?'<h4>关联作品</h4>'+rel.map(x=>btn('open',x.id,esc(x.title)+icon('chevron-right',15),'relation')).join(''):''}
    ${description?'<h4>作品简介</h4><p>'+esc(description)+'</p>':''}`;
}
function recordFields(a,r){
  const score=r.score||0;
  return `<fieldset><legend>观看状态</legend>
    <div class="markOptions">${Object.entries(states).map(([k,t])=>
      `<label><input type="radio" name="status" value="${k}" ${(r.status||'wish')===k?'checked':''}>${icon(stateIcons[k],17)}${t}</label>`
    ).join('')}</div>
    </fieldset>
    <div class="progressDate">
      <div><label id="seenLabel" for="seenCount">已看集数</label>
        <div class="stepper">${btn('step',-1,icon('minus',17),'','减少一集')}
          <label><input id="seenCount" name="progress" type="number" inputmode="numeric" min="0" max="${a.eps||99999}" value="${r.progress||0}" required aria-labelledby="seenLabel" aria-describedby="episodeTotal"><span id="episodeTotal"></span></label>
          ${btn('step',1,icon('plus',17),'','增加一集')}
        </div>
      </div>
      <div><label for="finishedOn">看完日期 <small>可选</small></label>
        <div class="dateField">${icon('calendar-days',17)}<input id="finishedOn" name="date" type="date" value="${esc(r.date||'')}"><span>选择日期</span></div>
      </div>
    </div>
    <fieldset class="ratingField"><legend>个人评分</legend>
      <div class="scoreValue"><span aria-live="polite">${score?score+' 分':'未评分'}</span>
        <button type="button" data-do="clearScore" title="清除评分" aria-label="清除评分" ${score?'':'hidden'}>${icon('x',14)}</button></div>
      <div class="rateLine">${Array.from({length:10},(_,i)=>
        `<label><input type="radio" name="score" value="${i+1}" aria-label="${i+1} 分" ${score===i+1?'checked':''}>${icon('star',23)}<span>${i+1}</span></label>`
      ).join('')}</div>
    </fieldset>
    <label class="noteField">随手记 <small><span id="noteLength">${(r.note||'').length}</span> / 2000</small>
      <textarea name="note" maxlength="2000" placeholder="写下喜欢的片段，或此刻的感受…">${esc(r.note)}</textarea>
    </label>`;
}
function editRecord(a){
  if(!a.day&&!a.fetched&&!pending.has(a.id)&&/^\d+$/.test(a.id))loadInfo(a);
  const r=records[a.id]||{};
  const art=a.banner?bannerURL(a):coverURL(a,false,'editor');
  popup('编辑记录',`<div class="recordBody">
    <div class="recordWork" ${artDirection(a)}>
      ${art?`<img class="workBackdrop backdrop" src="${esc(art)}" alt="" referrerpolicy="no-referrer">`:''}
      <div class="workCover"><div class="mini">${poster(a,'editor')}</div></div>
      <div class="workIdentity">${workIdentity(a)}</div>
      <div class="workTools">
        <button type="button" data-do="workInfo" aria-expanded="false" aria-controls="workDetails">${icon('book-open',16)}作品资料${icon('chevron-down',14)}</button>
        ${btn('downloads',a.id,icon('download',16)+'磁力资源')}
      </div>
      <div id="workDetails" hidden>${workDetails(a)}</div>
    </div>
    <form id="entryForm" data-id="${a.id}">${recordFields(a,r)}</form>
  </div>
  <div class="end recordActions">
    ${r.status?btn('remove',a.id,icon('trash-2',16)+'移出收藏','danger'):''}
    ${btn('close','','取消','secondary')}
    <button class="primary" type="submit" form="entryForm">${icon('check',18)}保存记录</button>
  </div>`,'recordDialog');
  const form=$('#entryForm');
  syncProgress(form,a);
  form.elements.date.parentElement.classList.toggle('hasDate',!!r.date);
  // Don't preview a rating just because the new dialog opened under the pointer.
  const stars=form.querySelector('.rateLine');
  stars.onpointermove=e=>{
    if(e.pointerType!=='mouse'||e.target.name!=='score')return;
    if(e.target.checked)delete stars.parentElement.dataset.preview;
    else stars.parentElement.dataset.preview=e.target.value+' 分';
  };
  stars.onpointerleave=stars.onkeydown=()=>delete stars.parentElement.dataset.preview;
}
function syncProgress(form,a){
  const {progress,status}=form.elements;
  const total=a.eps;
  progress.max=total||99999;
  if(status.value==='done'&&total)progress.value=total;
  $('#episodeTotal').textContent=total?'/ '+total+' 集':'集';
  $('.stepper').style.setProperty('--watched',total?Math.min(1,Math.max(0,+progress.value/total)):0);
  $('.stepper').classList.toggle('longSeries',total>=1000);
  $('.stepper [data-v="-1"]').disabled=!+progress.value;
  $('.stepper [data-v="1"]').disabled=+progress.value>=+progress.max;
}
function editProgress(form){
  const a=index[form.dataset.id],{progress,status}=form.elements;
  if(a.eps&&status.value==='done'&&+progress.value!==a.eps)status.value='watch';
  syncProgress(form,a);
}
function updateScore(form){
  const n=form.elements.score.value;
  delete form.querySelector('.ratingField').dataset.preview;
  $('.scoreValue span').textContent=n?n+' 分':'未评分';
  $('.scoreValue button').hidden=!n;
}
function setPalette(value){
  if(!Object.hasOwn(palettes,value))return;
  const root=document.documentElement;
  root.dataset.palette=value;
  $('meta[name=theme-color]').content=getComputedStyle(root).backgroundColor;
}
function settings(){
  const desktop=document.documentElement.hasAttribute('data-desktop');
  const db=desktop?'%LOCALAPPDATA%/AniTrace/data/user.db':'data/user.db';
  const current=document.documentElement.dataset.palette||'amber';
  const appearance=document.documentElement.dataset.appearance||'dark';
  popup('设置与备份',`<div class="settingsTabs tabs" role="group" aria-label="设置分类">
    <button type="button" data-settings="looks" class="active" aria-pressed="true">外观</button>
    <button type="button" data-settings="storage" aria-pressed="false">缓存管理</button>
    <button type="button" data-settings="backup" aria-pressed="false">资料与备份</button>
  </div>
  <div class="settingsBody"><section id="looks">
  <fieldset class="themePicker"><legend>明暗主题</legend>
    ${Object.entries({light:'浅色',dark:'深色',system:'跟随系统'}).map(([k,t])=>`<button type="button" data-appearance="${k}" aria-pressed="${appearance===k}">
      <i aria-hidden="true"></i>${icon(({light:'sun',dark:'moon',system:'tv'})[k],16)}${t}</button>`).join('')}
  </fieldset>
  <fieldset class="palettePicker"><legend>界面配色</legend>
    ${Object.entries(palettes).map(([k,t])=>`<label data-palette="${k}">
      <input type="radio" name="palette" value="${k}" ${current===k?'checked':''}>
      <span>${icon('check',13)}</span>${t}</label>`).join('')}
  </fieldset>
  <label class="qualityPicker">封面画质<select id="coverMode" aria-describedby="qualityNote">${options(coverModes,coverMode)}</select></label>
  <p id="qualityNote">智能加载会根据卡片大小和屏幕像素密度补充高清图，展开卡片时优先使用。「标准封面」暂停高清图搜集，首页仍可复用已缓存的官方图。「原图优先」会为普通列表直接加载原图。</p>
  </section>
  <section id="storage" hidden>
    <div class="storageTitle"><h4>图片缓存 <strong id="cacheTotal"></strong></h4>
      <button type="button" class="plain" data-cache="refresh">${icon('refresh-ccw',14)}刷新</button></div>
    <div id="cacheUsage"></div>
    <div class="storageTitle"><h4>自动预加载</h4><button type="button" class="plain" id="pausePreload" hidden></button></div>
    <div id="cacheProgress">正在检查封面…</div>
    <p>暂停时只加载浏览需要的图片。开启后会在后台补齐近十年的缩略图，按画质设置搜集全库高清图，可能占用数 GB 流量和磁盘空间。下次启动会沿用你的选择。</p>
    <div id="cacheConfirm" hidden></div>
    <div id="cacheNotice" role="status"></div>
    <button type="button" class="danger" data-clear="all" disabled>${icon('trash-2',16)}清空图片缓存</button>
  </section>
  <section id="backup" hidden>
  <h4>${icon('hard-drive')} 本地资料库</h4><p>已收录 ${all.length.toLocaleString()} 部番剧，个人收藏 ${Object.keys(records).length} 部。观看记录仅保存到本机的 ${db}。</p>
  ${desktop?'<p>Windows 桌面版 · <a href="/licenses.txt" target="_blank">第三方许可</a></p>':''}
  <div class="actions">${btn('export','',icon('download')+'导出记录','primary')}${btn('import','',icon('upload')+'导入记录','secondary')}</div>
  <input type="file" id="file" accept=".json" hidden>
  <p>导入后合并到现有收藏，同一作品优先保留本机记录。</p>
  <details class="credits"><summary>关于${esc(appName)}与数据来源 ${icon('chevron-down',17)}</summary><p>日历、公开评分和主要封面来自 <a href="https://bgm.tv" target="_blank" rel="noreferrer">Bangumi</a>，缺图时采用其他来源并在番剧信息中标注。未获取的评分留空。番季、题材及集数参考
  <a href="https://github.com/manami-project/anime-offline-database" target="_blank" rel="noreferrer">Anime Offline Database</a>（ODbL 1.0 / DbCL 1.0），标题与日期来自
  <a href="https://github.com/bangumi-data/bangumi-data" target="_blank" rel="noreferrer">bangumi-data</a>（CC BY 4.0）。目录为合并、筛选后的离线快照，首播日与所属番季可能不同。</p><p>季度收录参考 <a href="https://yuc.wiki/" target="_blank" rel="noreferrer">Yuc</a> 和 <a href="https://mikanani.me/" target="_blank" rel="noreferrer">蜜柑计划</a>。图片由第三方站点提供，版权归原权利人所有。图标来自 <a href="/lucide-LICENSE" target="_blank">Lucide</a>。</p></details></section></div>`,'settingsDialog');
}
function toast(msg,allowUndo=false){
  clearTimeout(timer);
  const host=$('#toast');
  host.innerHTML=`<div class="floating">${esc(msg)}${allowUndo?btn('undo','',icon('rotate-ccw',15)+'撤销','plain'):''}</div>`;
  // Keep Undo out of the way of repeat clicks on the episode controls.
  const panel=$('.progressBox')?.getBoundingClientRect();
  if(panel){
    const notice=host.firstElementChild,box=notice.getBoundingClientRect();
    if(box.top<panel.bottom&&box.bottom>panel.top&&box.left<panel.right&&box.right>panel.left){
      if(innerWidth-panel.right>=box.width+24)notice.classList.add('besideProgress');
      else{
        notice.classList.add('aboveProgress');
        notice.style.setProperty('--space-above',panel.top-box.height-10+'px');
      }
    }
  }
  timer=setTimeout(()=>host.innerHTML='',6500);
}
function makeRecord(id,st){
  const old=records[id]||{};
  return {...old,status:st,progress:st==='done'&&index[id].eps?index[id].eps:(old.progress||0),updated:Date.now()};
}
async function save(changes,msg,rev=true){
  if(busy)return;
  busy=true;
  const previous=Object.fromEntries(Object.keys(changes).map(id=>[id,records[id]||null]));
  try{
    const res=await fetch('/api/library',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(changes)});
    if(!res.ok)throw Error();
    records=await res.json();
    modal.close();bulk=false;chosen.clear();
    const restore=!rev&&undo?.origin;
    const before=inspector?captureInspector():restore;
    undo=rev?{records:previous}:null;
    if(restore&&!inspector)inspector=restore.selection;
    if(inspector&&Object.hasOwn(previous,inspector.id)&&previous[inspector.id]?.progress!==records[inspector.id]?.progress){
      delete inspector.range;
    }
    render(stripOffsets());
    if(before){
      if(!inspector&&undo)undo.origin=before;
      restoreInspector(before);
      syncURL();
    }
    toast(msg,rev);
  }catch{
    if(modal.open){
      modal.querySelector('.failure')?.remove();
      const head=modal.querySelector('.dialogHead');
      head.insertAdjacentHTML('beforeend','<p class="failure" role="alert">未能保存，请检查输入或本地服务。</p>');
      modal.scrollTop=0;
    }else toast('保存失败，请检查本地服务');
  }finally{busy=false}
}
document.addEventListener('click',e=>{
  if(e.target instanceof HTMLDialogElement){
    const b=e.target.getBoundingClientRect();
    if(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom)e.target.close();
  }
  const el=e.target.closest('[data-do]');
  if(!el)return;
  if(el.matches('a[href]')){
    if(e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)return;
    e.preventDefault();
  }
  const v=el.dataset.v;
  switch(el.dataset.do){
    case 'nav':return go(v);
    case 'shelf':return navigate(v,'',true,{
      library:{status:'watch'},schedule:{singleDay:true},atlas:{sort:'score',full:false}
    }[v]);
    case 'channel':{
      const previous=channel,dayView=singleDay;
      if(dayView&&el.getAttribute('aria-pressed')==='true')return window.scrollTo(0,0);
      changeSchedule(el);
      return refreshView(dayView===singleDay?(channel<previous?'previousDay':'nextDay'):'scope');
    }
    case 'mine':
      if(el.getAttribute('aria-pressed')==='true')return;
      changeSchedule(el);break;
    case 'scope':
      if(singleDay===(v==='day'))return;
      singleDay=v==='day';break;
    case 'artwork':return openArtwork(index[v]);
    case 'share':return openShare(v,el.dataset.id);
    case 'downloads':return downloads(index[v]);
    case 'site':case 'find':case 'aliasSearch':case 'retrySource':case 'copy':case 'loadReleases':
    case 'clearReleases':return releaseAction(el.dataset.do,v,el);
    case 'slide':return showSlide(+v);
    case 'resume':return inspectTile(el.closest('.film').querySelector('.entry'),'progress',e.detail>0);
    case 'mixGems':return mixGems();
    case 'allYear':return navigate('browse','',true,{year:v,sort:'score'});
    case 'inspect':return inspectTile(el,'overview',e.detail>0);
    case 'collapse':return closeInspector();
    case 'shelfTab':return showInspectorTab(v);
    case 'roll':return rollRail(v);
    case 'pauseHero':return toggleSlides();
    case 'layout':
      if(expandedCards===(v==='wide'))return;
      expandedCards=v==='wide';
      try{localStorage.setItem('cardView',v)}catch{}
      refreshView('layout');$('.viewMode .active').focus({preventScroll:true});return;
    case 'period':{
      const m=$('.periodMenu');m.hidden=!m.hidden;
      if(!m.hidden){
        delete m.dataset.pinned;
        fillQuarters(year);
        if(m.getBoundingClientRect().bottom>innerHeight)m.scrollIntoView({block:'nearest'});
      }
      return;
    }
    case 'pickYear':$('.periodMenu').dataset.pinned='1';return fillQuarters(+v);
    case 'pickSeason':return changePeriod(menuYear,+v);
    case 'curate':if(full===(v==='1'))return;full=v==='1';limit=30;chosen.clear();break;
    case 'format':if(type===v)return;type=v;limit=30;chosen.clear();break;
    case 'browseTag':return navigate('browse','',true,{tags:[v]});
    case 'browseStudio':return navigate('browse','',true,{studio:v});
    case 'clearStudio':browseStudio='';limit=30;chosen.clear();break;
    case 'tag':
      selectedTags=!v?[]:selectedTags.includes(v)?selectedTags.filter(t=>t!==v):[...selectedTags,v];
      limit=30;chosen.clear();break;
    case 'year':if(browseYear===v)return;browseYear=v;limit=30;chosen.clear();break;
    case 'foldFilters':return toggleBrowseFilters(el);
    case 'resetBrowse':reset();break;
    case 'clearSearch':
      searchInput.value='';searchInput.focus();return searchCatalog();
    case 'unfilter':reset();full=true;break;
    case 'back':if(history.state?.fromApp){history.back();return}return go('home');
    case 'edit':return editRecord(index[v]);
    case 'workInfo':{
      const more=$('#workDetails');
      more.hidden=!more.hidden;
      el.setAttribute('aria-expanded',String(!more.hidden));
      return;
    }
    case 'step':{
      const input=el.form.elements.progress;
      if(+v>0)input.stepUp();else input.stepDown();
      return editProgress(el.form);
    }
    case 'clearScore':{
      const rated=el.form.querySelector('[name=score]:checked');
      if(rated){rated.checked=false;rated.focus({preventScroll:true})}
      return updateScore(el.form);
    }
    case 'section':return showSection(v);
    case 'retryDetails':return retryDetails(index[v]);
    case 'rate':return quickPanel(index[v]);
    case 'setRate':{
      const [id,n]=v.split(':');
      return save({[id]:{...makeRecord(id,watched(index[id])||'watch'),score:+n}},+n?'我的评分 · '+n+' 分':'评分已清除');
    }
    case 'follow':return save({[v]:makeRecord(v,'watch')},'《'+index[v].title+'》已加入在看');
    case 'advance':case 'watchedTo':{
      const [id,episode]=v.split(':');
      const progress=episode?+episode:(records[id]?.progress||0)+1;
      const done=progress===index[id].eps;
      if(progress<1||progress>(index[id].eps||99999))return;
      const title=el.closest('.progressBox')?'':'《'+index[id].title+'》';
      return save({[id]:{...makeRecord(id,done?'done':'watch'),progress}},title+(done?'已看完':'已看到第 '+progress+' 集'));
    }
    case 'heat':{const [y,n]=v.split('-').map(Number);go('atlas');full=true;return changePeriod(y,n)}
    case 'filters':{
      let field=(title,id,dict,val)=>`<label>${title}<select id="${id}">${options({'':'全部',...dict},val)}</select></label>`;
      let choices=items=>Object.fromEntries(items.map(t=>[t,t]));
      return popup('筛选番剧',`<div class="filters">
        ${page==='movies'?'':field('放送类型','type',choices(formats),type)}
        ${field('作品题材','tag',choices(tagNames),selectedTags[0])}
        ${field('观看状态','status',page==='library'?states:{none:'未标记',...states},status)}
      </div><div class="end">${btn('clear','','重置','secondary')}${btn('apply','','应用筛选','primary')}</div>`);
    }
    case 'apply':type=$('#type')?.value||'';selectedTags=$('#tag').value?[$('#tag').value]:[];status=$('#status').value;limit=30;chosen.clear();modal.close();break;
    case 'clear':reset();modal.close();break;
    case 'state':if(status===v)return;status=v;limit=30;chosen.clear();break;
    case 'bulk':bulk=!bulk;chosen.clear();break;
    case 'toggle':{
      if(chosen.has(v))chosen.delete(v);else chosen.add(v);
      el.closest('article').outerHTML=card(index[v]);hydrate();return batchBar();
    }
    case 'selectAll':
      if(chosen.size===Math.min(visible.length,limit))chosen.clear();else visible.slice(0,limit).forEach(a=>chosen.add(a.id));break;
    case 'commit':
      if(!chosen.size)return toast('请先选择番剧');
      return save(Object.fromEntries([...chosen].map(id=>[id,makeRecord(id,v)])),chosen.size+' 部已标记为'+states[v]);
    case 'more':return appendResults(e.detail===0);
    case 'toTop':
      window.scrollTo({top:0,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
      if(e.detail===0)main.querySelector('button,select,.entry')?.focus({preventScroll:true});
      return;
    case 'open':return navigate('detail',v);
    case 'mark':return quickPanel(index[v]);
    case 'quick':{
      const [id,st]=v.split(':');return save({[id]:makeRecord(id,st)},'已标记为'+states[st]);
    }
    case 'remove':return save({[v]:null},'已移出收藏');
    case 'undo':if(undo)return save(undo.records,'已撤销',false);return;
    case 'close':return el.closest('dialog').close();
    case 'settings':return settings();
    case 'export':{
      const link=document.createElement('a');
      link.href=URL.createObjectURL(new Blob([JSON.stringify({app:backupId,version:1,records},null,2)],{type:'application/json'}));
      link.download=appName+'-'+localDate()+'.json';
      link.click();setTimeout(()=>URL.revokeObjectURL(link.href),2000);return;
    }
    case 'import':return $('#file').click();
  }
  refreshView(el.dataset.do);
});
document.addEventListener('change',async e=>{
  const t=e.target;
  if(t.id==='episodeRange'){
    $('.episodeNumbers').innerHTML=episodeNumbers(index[t.dataset.id],+t.value);
    window.uiMotion?.enter($('.episodeNumbers'));
    if(inspector){inspector.range=t.value;syncURL()}
  }
  if(t.id==='browseYear'){browseYear=t.value;limit=30;chosen.clear();refreshView('year')}
  if(t.id==='sort'){sort=t.value;limit=30;chosen.clear();refreshView('sort')}
  if((t.id==='coverMode'||t.id==='movieQuality')&&Object.hasOwn(coverModes,t.value)){
    coverMode=t.value;
    try{localStorage.setItem('coverMode',t.value)}catch{}
    syncArtworkMode();
    render(stripOffsets());
    if(t.id==='movieQuality')$('#movieQuality').focus({preventScroll:true});
  }
  if(t.name==='palette'){
    setPalette(t.value);
    try{localStorage.setItem('palette',t.value)}catch{}
  }
  if(t.name==='status')syncProgress(t.form,index[t.form.dataset.id]);
  if(t.name==='score')updateScore(t.form);
  if(t.name==='date')t.parentElement.classList.toggle('hasDate',!!t.value);
  if(t.id==='file'&&t.files[0]){
    try{
      const data=JSON.parse(await t.files[0].text());
      if(data.app!==backupId||data.version!==1||!data.records||typeof data.records!=='object'||Array.isArray(data.records))throw Error();
      const changes=Object.fromEntries(Object.entries(data.records).filter(([k,r])=>Object.hasOwn(index,k)&&!records[k]&&r));
      if(!Object.keys(changes).length){modal.close();return toast('没有需要导入的新记录')}
      await save(changes,'已导入 '+Object.keys(changes).length+' 部');
    }catch{modal.close();toast('请选择'+appName+'导出的 JSON 备份')}
  }
});
document.addEventListener('input',e=>{
  const t=e.target;
  if(t.name==='progress')editProgress(t.form);
  if(t.name==='note')$('#noteLength').textContent=t.value.length;
});
document.addEventListener('submit',e=>{
  e.preventDefault();
  const f=e.target,id=f.dataset.id,d=Object.fromEntries(new FormData(f));
  if(d.status==='done'&&index[id].eps)d.progress=index[id].eps;
  save({[id]:{...d,score:Number(d.score||0),progress:+d.progress,updated:Date.now()}},'观看记录已保存');
});
const searchInput=$('#query');
let catalogReady=false,composingSearch=false;
function syncSearchInput(){
  // The first route can arrive while the user is typing into the header.
  if(!catalogReady&&(composingSearch||searchInput.value))return;
  if(searchInput.value!==query)searchInput.value=query;
}
function searchCatalog(e){
  const value=searchInput.value;
  if(composingSearch||e?.isComposing)return;
  if(!catalogReady){
    const loading=$('#catalogLoading');
    if(loading)loading.textContent=value.trim()?'正在载入番剧库，稍后显示搜索结果…':'正在整理番剧图鉴…';
    return;
  }
  if(value===query)return;
  if(page!=='browse')return navigate('browse','',true,{query:value});
  query=value;limit=30;chosen.clear();window.scrollTo(0,0);render();
}
// An IME may send its last input while isComposing is still true. Register
// compositionend as a real listener. The value check deduplicates a final input.
searchInput.addEventListener('input',searchCatalog);
searchInput.addEventListener('compositionstart',()=>{composingSearch=true});
searchInput.addEventListener('compositionend',()=>{
  composingSearch=false;
  searchCatalog();
});
searchInput.addEventListener('keydown',e=>{
  if(e.key==='Enter'&&e.keyCode!==229)searchCatalog(e);
});
document.addEventListener('keydown',e=>{
  if(modal.open||resourceModal.open||e.isComposing||e.metaKey||e.ctrlKey||e.altKey)return;
  if(e.defaultPrevented)return;
  if(e.key==='/'&&e.target!==searchInput){e.preventDefault();searchInput.focus();searchInput.select()}
  if(e.key==='Escape'&&bulk){bulk=false;chosen.clear();render()}
});
async function init(){
  syncArtworkMode();
  window.navigator?.connection?.addEventListener?.('change',syncArtworkMode);
  try{setPalette(localStorage.getItem('palette')||'amber')}catch{}
  for(const i of document.querySelectorAll('[data-icon]'))i.outerHTML=icon(i.dataset.icon,i.dataset.icon==='settings'?21:17);
  [all,records]=await Promise.all(['/api/catalog','/api/library'].map(url=>fetch(url).then(r=>r.json())));
  index=Object.fromEntries(all.map(a=>{
    indexNames(a);
    a.initialScore=a.score;a.initialVotes=a.votes;
    if(a.aid&&!byAid.has(a.aid))byAid.set(a.aid,a);
    a.rank=priority.includes(a.id)?priority.indexOf(a.id):100;
    return [a.id,a];
  }));
  const counts=new Map();
  for(const a of all)for(const t of a.tags)counts.set(t,(counts.get(t)||0)+1);
  tagNames=[...counts.keys()].sort((a,b)=>counts.get(b)-counts.get(a));
  years=[...new Set(all.map(a=>a.year))].sort((a,b)=>b-a);
  try{
    const pref=JSON.parse(localStorage.getItem('discoveryPeriod'));
    if(pref&&pref.year>=currentYear-9&&pref.year<=currentYear&&years.includes(pref.year)&&[-1,0,1,2,3].includes(pref.q)){year=pref.year;q=pref.q}
  }catch{}
  route();
  catalogReady=true;
  if(searchInput.value)searchCatalog();
}
init().catch(e=>{console.error(e); main.innerHTML='<div class="empty">读取番剧库失败，请检查本地服务并刷新页面。</div>'});
