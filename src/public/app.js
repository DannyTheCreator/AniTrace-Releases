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
let all=[],index={},records={},years=[],tagNames=[],page='home',hero=0,year=currentYear,q=currentQ,limit=30,query='',status='',type='',selectedTags=[],browseYear='',sort='rank',bulk=false,chosen=new Set(),visible=[],undo=null,timer,pendingWrite=null;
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
function resetResults(){limit=30;chosen.clear()}
function reset(){
  resetResults();
  status=type=browseYear=browseStudio='';selectedTags=[];sort='rank';bulk=false;
}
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
  // Weekly cells are 49–62 CSS pixels wide. Upgrade only if the display needs it.
  if(mode==='card'&&page==='schedule'&&!singleDay&&coverMode!=='original')small=true;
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
function poster(a,mode='detail',previewSource=''){
  const source=coverURL(a,mode==='preview',mode);
  const attr=mode==='card'?'data-pending-src':'src';
  const showPreview=source?.startsWith('/original/')?!a.cachedOriginal:
    source?.startsWith('/cover/')&&(mode==='detail'||a.cachedThumb);
  const low=previewSource&&previewSource!==source?previewSource:showPreview&&coverURL(a,true);
  const preview=low?'<img class="coverPreview" '+attr+'="'+esc(low)+'" referrerpolicy="no-referrer" alt="">':'';
  const behavior=mode==='detail'||mode==='scene'?'loading="eager" fetchpriority="high"':'decoding="async" loading="lazy"';
  return `<div class="fallback" aria-hidden="true">${icon('clapperboard',32)}<span>${esc(a.title)}</span></div>${preview}${source?'<img '+attr+'="'+esc(source)+'" '+behavior+' referrerpolicy="no-referrer" alt="" data-cover="'+a.id+'">':''}`;
}
const cardImages='.card .poster img[data-cover],.mini img[data-cover],.slideImage';
const cardRequests=new WeakMap();
async function sharpenCard(image){
  if(cardLoadingPaused)return;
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
  const filters=page==='browse'&&$('#browseFilters');
  if(filters&&+filters.dataset.slots!==browseSlots())updateHeading(main.firstElementChild,browseHeading());
  const tags=page==='detail'&&$('.titleCopy .tags');
  if(tags&&tags.classList.contains('titleTags')!==!!browseSlots())tags.outerHTML=detailTagList(index[activeId]);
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
  if(!im.isConnected||!im.matches?.('img')||im.dataset.pausedSrc)return;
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
    if(src.startsWith('/thumb/')&&!im.dataset.triedCover&&standardCover(a)?.startsWith('/cover/')){
      im.dataset.triedCover='1';
      im.src=standardCover(a);
      return;
    }
    if(original||src.startsWith('/cover/')){
      if(!original)im.dataset.triedCover='1';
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
  ${wide?'<div class="wideEntry">':''}
  <${bulk?'button':'a href="'+detailURL(a)+'"'} class="entry" data-do="${bulk?'toggle':'open'}" data-v="${a.id}" aria-label="${esc(a.title)}">
    <div class="poster">${poster(a,'card')}
    ${r?`<span class="flag ${r.status}">${icon(stateIcons[r.status],13)}${r.status==='watch'?r.progress+' / '+(a.eps||'–')+' 集':sname(a.id)}</span>`:''}
    ${r?.status==='watch'&&a.eps?`<span class="watchLine" style="width:${Math.min(100,r.progress/a.eps*100)}%"></span>`:''}
    ${bulk?'<div class="tick">'+(checked?icon('check',19):'')+'</div>':''}</div>
    <h3${wide?' title="'+esc(a.title)+'"':''}>${esc(a.title)}</h3>
    <div class="desc">${cardLine(a)}</div>
  </${bulk?'button':'a'}>
  ${wide?cardFacts(a)+'</div>':''}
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
function filteredTitles(tags,search=searchTerms(query),matches){
  const studio=browseStudio&&studioKey(browseStudio);
  return all.filter(a=>{
    if(type&&a.type!==type||browseYear&&a.year!==+browseYear)return false;
    if(page==='movies'&&a.type!=='剧场版')return false;
    if(page==='atlas'&&(!inSeason(a)||(!full&&!choose(a))))return false;
    if(page==='library'||status){
      const r=records[a.id];
      if(page==='library'&&!r)return false;
      if(status&&(status==='none'?r:r?.status!==status))return false;
    }
    if(search.term){
      const rank=searchRank(a,search);
      if(rank===Infinity)return false;
      matches?.set(a,rank);
    }
    for(const tag of tags)if(!hasTag(a,tag))return false;
    return !studio||studioParts(a.studio).has(studio)||studios(a).has(studio);
  });
}
function list(){
  const search=searchTerms(query);
  const matches=search.term&&sort==='rank'&&page!=='movies'?new Map():null;
  const arr=filteredTitles(selectedTags,search,matches);
  if(page==='movies'){
    const direction=sort==='old'?1:-1;
    return arr.sort((a,b)=>direction*a.date.localeCompare(b.date)||a.id.localeCompare(b.id));
  }
  if(sort==='new')return arr.sort((a,b)=>b.date.localeCompare(a.date));
  if(sort==='old')return arr.sort((a,b)=>a.date.localeCompare(b.date));
  if(matches)return arr.sort((a,b)=>matches.get(a)-matches.get(b)||(b.type==='TV')-(a.type==='TV')||
    (b.initialVotes||0)-(a.initialVotes||0)||ranked(a,b));
  if(sort==='rank')return arr.sort(page==='library'?(a,b)=>records[b.id].updated-records[a.id].updated:ranked);
  const field=sort==='score'?'score':'initialScore';
  return arr.sort((a,b)=>(b[field]||0)-(a[field]||0)||b.date.localeCompare(a.date));
}
function empty(msg){
  return `<div class="empty">${icon('library-big',38)}<h3>${msg}</h3>${btn('nav','atlas','浏览季度番剧','primary')}</div>`;
}
function libraryHead(){
  const rec=Object.values(records);
  return `<div class="tabs libraryTabs">${Object.entries({'':'全部',...states}).map(([k,t])=>choiceButton('state',k,t+' <small>'+rec.filter(r=>!k||r.status===k).length+'</small>',status===k)).join('')}</div>`;
}
const pending=new Set(),queue=new Map();
let cardLoadingPaused=false;
// A grid of slow covers can occupy all six Chrome connections to our HTTP/1 server.
// Leave decoded posters in place and resume the exact pending URLs after the dialog.
function pauseCardLoading(){
  cardLoadingPaused=true;
  for(const image of main.querySelectorAll('.card .poster img[src]')){
    const src=image.getAttribute('src');
    if(image.complete||!/^\/(cover|thumb|original|keyart|scene)\//.test(src))continue;
    image.dataset.pausedSrc=src;
    image.removeAttribute('src');
  }
}
function resumeCardLoading(){
  if(!cardLoadingPaused)return;
  cardLoadingPaused=false;
  for(const image of main.querySelectorAll('img[data-paused-src]')){
    if(!image.hasAttribute('src'))image.src=image.dataset.pausedSrc;
    delete image.dataset.pausedSrc;
  }
  for(const card of main.querySelectorAll('.card:has(img[data-pending-src])'))coverObserver?.observe(card);
  nextInfo();
  watchCardImages();
  upgradeLandscapes();
}
function nextInfo(){
  if(cardLoadingPaused)return;
  while(queue.size&&pending.size<2){
    const [id,a]=queue.entries().next().value;
    queue.delete(id);
    if(!a.fetched&&!pending.has(id))loadInfo(a);
  }
}
let observer,coverObserver,landscapeObserver,landscapeTimer;
const landscapeCards=new Set(),landscapeRequests=new Set(),landscapeRetry=new Map();
// Leave the cover in place while a reviewed horizontal composition decodes.
// Only visible PC cards qualify, independently of the full-library preloader.
function upgradeLandscapes(){
  if(cardLoadingPaused||!landscapeCards.size||document.hidden||!window.matchMedia?.('(min-width: 901px)').matches||
    !allowSceneDownload()||window.navigator?.connection?.saveData)return;
  for(const card of landscapeCards){
    if(landscapeRequests.size>=2)break;
    const a=index[card.dataset.id],art=a?.keyArt;
    if(!card.isConnected||!art?.tile||art.cached||art.unavailable||tileUsesBanner(a)||
       landscapeRequests.has(a.id)||landscapeRetry.get(a.id)>Date.now())continue;
    const generation=sceneGeneration,image=new Image();
    landscapeRequests.add(a.id);
    image.fetchPriority='low';
    image.src=keyArtURL(a);
    image.decode().then(()=>{
      if(generation===sceneGeneration&&a.keyArt===art)markKeyArtCached(a);
    }).catch(()=>landscapeRetry.set(a.id,Date.now()+90000)).finally(()=>{
      landscapeRequests.delete(a.id);
      if(generation===sceneGeneration)upgradeLandscapes();
    });
  }
}
function observeLandscapes(){
  landscapeObserver?.disconnect();
  landscapeCards.clear();
  if(!['home','stats'].includes(page))return;
  landscapeObserver=new IntersectionObserver(entries=>{
    for(const {target,intersectionRatio} of entries){
      if(intersectionRatio>=.5)landscapeCards.add(target);
      else landscapeCards.delete(target);
    }
    // Scrolling through a row should not request every poster along the way.
    window.clearTimeout(landscapeTimer);
    landscapeTimer=window.setTimeout(upgradeLandscapes,300);
  },{threshold:.5});
  for(const card of document.querySelectorAll('.film[data-id]')){
    if(!card.closest('.chart')&&index[card.dataset.id]?.keyArt?.tile)landscapeObserver.observe(card);
  }
}
window.addEventListener('online',upgradeLandscapes);
document.addEventListener('visibilitychange',upgradeLandscapes);
function startPoster(el,priority=false){
  if(cardLoadingPaused&&el.closest('.card'))return;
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
  observeLandscapes();
  watchCardImages();
  queue.clear();
  coverObserver=new IntersectionObserver(entries=>{
    for(const e of entries)if(e.isIntersecting){
      coverObserver.unobserve(e.target);
      startPoster(e.target);
    }
  },{rootMargin:page==='movies'||page==='schedule'&&!singleDay||coverMode==='original'?'0px':'0px 0px 350px'});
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
  const names=new Set();
  for(const raw of [a.title,a.jp,a.roman,...(a.aliases||[])]){
    if(raw)names.add(raw.normalize('NFKC').toLowerCase().trim());
  }
  a.search=Array.from(names,name=>[name,searchKey(name)]);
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
    if(info.animationStudio)indexStudios(a);
    if(activeId===a.id&&page==='detail')repaintDetails(a,'subject');
    refreshMetadata(a,previousPic);
  }catch{}finally{pending.delete(a.id);nextInfo()}
}
function refreshMetadata(a,previousPic){
  updateMetadataLinks(()=>paintMetadata(a,previousPic));
}
function paintMetadata(a,previousPic){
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
      if(old.dataset.pausedSrc)old.dataset.pausedSrc=source;
      else if(old.dataset.pendingSrc)old.dataset.pendingSrc=source;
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
  const quarters=new Map();
  for(const {year,q} of done){
    if(!quarters.has(year))quarters.set(year,[0,0,0,0]);
    quarters.get(year)[q]++;
  }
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
    [...quarters].sort(([a],[b])=>b-a).map(([y,counts])=>`<div class="heat"><b>${y}</b>${counts.map((count,i)=>
      btn('heat',y+'-'+i,seasons[i]+' '+count,'level'+Math.min(count,4))).join('')}</div>`).join(''):empty('标记看过后，就能在这里回顾每个番季'));
}
function restoreRatingFocus(previous){
  if(!previous)return;
  const link=$('.heroInfo .scoreLink,.titleCopy .sourceRating');
  if(link?.href===previous.href)link.focus({preventScroll:true});
}
function refreshView(action){
  render({},undefined,action);
}
function updateHeading(head,heading){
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
}
function render(offsets={},range,action=''){
  if(libraryDirty&&!bulk)syncLibrary();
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
    updateHeading(head,heading);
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
    const toggle=!navigating&&$('.moreTitleTags');
    const restoreToggle=toggle&&toggle===document.activeElement;
    main.innerHTML=detailView(a,!!toggle&&toggle.getAttribute('aria-expanded')==='true');
    if(restoreToggle)$('.moreTitleTags')?.focus({preventScroll:true});
    restoreEpisodeRange(a,range);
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
  else dialog.querySelector('.dialogHead .icon').focus({preventScroll:true});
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
  const studio=studioLinks(a,true);
  const description=descriptions[a.id]||a.summary||heroText[a.id]||shortStories[a.id];
  const rel=relatedWorks(a).slice(0,8);
  return `<div class="tags">${displayTags(a).slice(0,5).map(t=>tagLink(t,true)).join('')}</div>
    <div class="line"><span>首播</span><strong>${esc(a.date)}</strong></div>
    ${studio?'<div class="line"><span>制作</span><strong>'+studio+'</strong></div>':''}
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
function readDraft(form){
  const d=Object.fromEntries(new FormData(form));
  return {...d,score:Number(d.score||0),progress:+d.progress};
}
function mergeDraft(original,draft,latest){
  if(!latest)return draft;
  const base=original||{status:'wish',progress:0,score:0,date:'',note:''};
  const merged={...draft};
  // Status and episode count are one decision. Keep them together.
  for(const fields of [['status','progress'],['score'],['date'],['note']]){
    if(fields.every(k=>draft[k]===base[k]))for(const k of fields)merged[k]=latest[k];
  }
  return merged;
}
function recordConflict(id){
  const latest=records[id];
  if(!latest)return '<div class="recordConflict" role="alert">这部作品已移出收藏。草稿仍在，保存会重新加入收藏。</div>';
  const summary=[states[latest.status],latest.progress+' 集',latest.score?latest.score+' 分':'未评分',latest.date].filter(Boolean).join(' · ');
  return '<div class="recordConflict" role="alert">本机记录已更新。已保留你的修改，请核对后再保存。'+
    '<div class="line"><b>最新记录 · '+esc(summary)+'</b>'+btn('edit',id,'采用最新记录','plain')+'</div>'+
    '<div class="latestNote">'+esc(latest.note||'暂无随手记')+'</div></div>';
}
function editRecord(a,draft){
  if(!a.day&&!a.fetched&&!pending.has(a.id)&&/^\d+$/.test(a.id))loadInfo(a);
  const r=draft||records[a.id]||{};
  const art=a.banner?bannerURL(a):coverURL(a,false,'editor');
  // The quick panel can have a decoded image even before the catalogue knows
  // about a new thumbnail. Keep it visible until the larger cover arrives.
  const thumb=modal.open&&modal.querySelector('.quickTitle img[data-cover]');
  const preview=thumb?.naturalWidth&&thumb.dataset.cover===a.id?thumb.getAttribute('src'):'';
  popup('编辑记录',`<div class="recordBody">
    <div class="recordWork" ${artDirection(a)}>
      ${art?`<img class="workBackdrop backdrop" src="${esc(art)}" alt="" referrerpolicy="no-referrer">`:''}
      <div class="workCover"><div class="mini">${poster(a,'editor',preview)}</div></div>
      <div class="workIdentity">${workIdentity(a)}</div>
      <div class="workTools">
        <button type="button" data-do="workInfo" aria-expanded="false" aria-controls="workDetails">${icon('book-open',16)}作品资料${icon('chevron-down',14)}</button>
        ${btn('downloads',a.id,icon('download',16)+'磁力资源')}
      </div>
      <div id="workDetails" hidden>${workDetails(a)}</div>
    </div>
    <form id="entryForm" data-id="${a.id}">${draft?recordConflict(a.id):''}${recordFields(a,r)}</form>
  </div>
  <div class="end recordActions">
    ${records[a.id]?btn('remove',a.id,icon('trash-2',16)+'移出收藏','danger'):''}
    ${btn('close','','取消','secondary')}
    <button class="primary" type="submit" form="entryForm">${icon('check',18)}${draft?'确认保存':'保存记录'}</button>
  </div>`,'recordDialog');
  const form=$('#entryForm');
  form.baseRecord=records[a.id]||null;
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
function syncProgress(form,a,selected=false){
  const {progress,status}=form.elements;
  const total=a.eps;
  const saved=form.baseRecord;
  progress.max=Math.max(total||99999,saved?.progress||0);
  if(status.value==='done'&&total&&(selected||saved?.status!=='done'))progress.value=total;
  $('#episodeTotal').textContent=total?'/ '+total+' 集':'集';
  $('.stepper').style.setProperty('--watched',total?Math.min(1,Math.max(0,+progress.value/total)):0);
  $('.stepper').classList.toggle('longSeries',total>=1000);
  $('.stepper [data-v="-1"]').disabled=!+progress.value;
  $('.stepper [data-v="1"]').disabled=+progress.value>=(total||99999);
}
function editProgress(form){
  const a=index[form.dataset.id],{progress,status}=form.elements;
  // Only an actual episode edit infers the state. Changing a note or explicitly
  // picking a status afterwards must leave the user's choice intact.
  const count=+progress.value;
  if(a.eps&&count===a.eps)status.value='done';
  else if((a.eps&&status.value==='done')||
          (status.value==='wish'&&Number.isInteger(count)&&count>0&&count<=(a.eps||99999)))status.value='watch';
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
  const desktop=document.documentElement.dataset.desktop;
  const db=desktop?esc(desktop)+'/data/user.db':'data/user.db';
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
  ${desktop?'<p>Windows 启动器 · <a href="/licenses.txt" target="_blank">第三方许可</a></p><p>关闭标签页后服务仍会运行。右键任务栏中的黄猫，选择「停止服务并退出」。</p>':''}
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
function saveFailure(owner,message){
  if(!owner||!modal.open||owner!==modal.firstElementChild)return toast(message);
  owner.querySelector('.failure')?.remove();
  owner.insertAdjacentHTML('beforeend','<p class="failure" role="alert">'+esc(message)+'</p>');
  modal.scrollTop=0;
}
function save(changes,msg,options={}){
  // Build relative changes only after earlier writes have committed. A failure
  // stops the pending series of clicks until the user can review the result.
  const owner=modal.open?modal.firstElementChild:null;
  if(owner?.ariaBusy==='true')return;
  const form=owner&&modal.querySelector('#entryForm');
  if(owner)owner.ariaBusy='true';
  if(form)form.inert=true;
  const next=(pendingWrite||Promise.resolve(true))
    .then(ok=>ok&&writeLibrary(changes,msg,options,owner))
    .finally(()=>{
      if(pendingWrite===next)pendingWrite=null;
      if(owner)owner.ariaBusy='false';
      if(form)form.inert=false;
      if(libraryDirty)syncLibrary();
    });
  pendingWrite=next;
  return next;
}
async function writeLibrary(changes,msg,{importing,reverse,expected,batch},owner){
  if(typeof changes==='function')changes=changes();
  if(!changes)return true;
  const ids=Object.keys(changes);
  let previous=expected||Object.fromEntries(ids.map(id=>[id,records[id]||null]));
  const body=importing?changes:{changes,expected:previous};
  if(reverse&&ids.some(id=>changes[id]?.progress>(index[id]?.eps||99999)))body.restore=true;
  let saved;
  try{
    const res=await fetch(importing?'/api/library/import':'/api/library',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
    });
    if(res.status===409){
      records=await res.json();
      undo=null;
      render(stripOffsets());
      const form=owner&&modal.open&&owner===modal.firstElementChild&&modal.querySelector('#entryForm');
      if(form){
        const id=form.dataset.id;
        editRecord(index[id],mergeDraft(form.baseRecord,readDraft(form),records[id]));
      }else saveFailure(owner,'记录已有变化，本次操作未生效。请核对最新记录后重试。');
      return false;
    }
    if(!res.ok)throw Error();
    saved=await res.json();
  }catch{
    saveFailure(owner,'未能保存，请检查输入或本地服务。');
    return false;
  }
  if(importing){
    records=saved.records;
    previous=Object.fromEntries(saved.imported.map(id=>[id,null]));
    const count=saved.imported.length,skipped=ids.length-count;
    msg=count?'已导入 '+count+' 部':'没有需要导入的新记录';
    if(skipped)msg+='，跳过 '+skipped+' 部'+(saved.invalid?'（'+saved.invalid+' 条记录无效）':'');
  }else records=saved;
  if(!importing||saved.imported.length)libraryChannel?.postMessage('changed');
  if(owner&&modal.open&&owner===modal.firstElementChild)modal.close();
  if(batch&&batch.length===chosen.size&&batch.every(id=>chosen.has(id))){bulk=false;chosen.clear()}
  const restore=reverse?.origin;
  const before=inspector?captureInspector():restore;
  undo=!reverse&&Object.keys(previous).length?{records:previous}:null;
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
  toast(typeof msg==='function'?msg():msg,!!undo);
  return true;
}
function saveProgress(id,episode,title){
  return save(()=>{
    const progress=episode?+episode:(records[id]?.progress||0)+1;
    if(progress<1||progress>(index[id].eps||99999)||records[id]?.progress===progress)return;
    return {[id]:{...makeRecord(id,progress===index[id].eps?'done':'watch'),progress}};
  },()=>title+(records[id].status==='done'?'已看完':'已看到第 '+records[id].progress+' 集'));
}
async function commitBatch(state){
  if(!chosen.size)return toast('请先选择番剧');
  const buttons=document.querySelectorAll('#batch [data-do=commit]');
  if(buttons[0]?.disabled)return;
  const batch=[...chosen];
  for(const button of buttons)button.disabled=true;
  try{
    await save(()=>Object.fromEntries(batch.map(id=>[id,makeRecord(id,state)])),
      batch.length+' 部已标记为'+states[state],{batch});
  }finally{
    for(const button of buttons)button.disabled=false;
  }
}
async function readJSON(url){
  const res=await fetch(url);
  if(!res.ok)throw Error('读取失败 '+url);
  return res.json();
}
function recordMap(value){
  return value&&typeof value==='object'&&!Array.isArray(value);
}
// Signal a committed change only. The local service remains the source of truth
// across tabs, browser profiles and windows restored after the service restarts.
let libraryChannel,libraryDirty=false,libraryReading=false;
function requestLibrarySync(){
  libraryDirty=true;
  return syncLibrary();
}
function libraryBusy(){
  return !catalogReady||document.hidden||pendingWrite||bulk||$('dialog[open]')?.open;
}
async function syncLibrary(){
  if(!libraryDirty||libraryReading||libraryBusy())return;
  const before=records;
  libraryDirty=false;
  libraryReading=true;
  let latest;
  try{latest=await readJSON('/api/library')}
  catch{return} // Keep the last known records until the next activation.
  finally{libraryReading=false}
  // Another change may have committed, or an editor opened, during the read.
  if(libraryDirty||before!==records||libraryBusy())return requestLibrarySync();
  if(!recordMap(latest)||JSON.stringify(latest)===JSON.stringify(before))return;
  if(undo&&Object.keys(undo.records).some(id=>JSON.stringify(before[id])!==JSON.stringify(latest[id]))){
    undo=null;
    if($('#toast [data-do=undo]'))toast('另一页已更新这条记录');
  }
  const panel=inspector&&captureInspector();
  if(panel&&before[inspector.id]?.progress!==latest[inspector.id]?.progress)delete inspector.range;
  records=latest;
  render(stripOffsets());
  if(panel){restoreInspector(panel);syncURL()}
}
try{
  if(window.BroadcastChannel){
    libraryChannel=new window.BroadcastChannel('AniTrace.library');
    libraryChannel.onmessage=requestLibrarySync;
  }
}catch{} // Focus still works if the browser blocks cross-tab messaging.
window.addEventListener('focus',()=>{if(catalogReady&&!libraryReading)requestLibrarySync()});
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&catalogReady&&!libraryReading)requestLibrarySync()});
document.addEventListener('close',syncLibrary,true);
async function exportRecords(){
  const owner=modal.firstElementChild;
  try{
    if(pendingWrite&&!await pendingWrite)throw Error();
    const latest=await readJSON('/api/library');
    if(!recordMap(latest))throw Error();
    if(!modal.open||owner!==modal.firstElementChild)return;
    const link=document.createElement('a');
    link.href=URL.createObjectURL(new Blob([JSON.stringify({app:backupId,version:1,records:latest},null,2)],{type:'application/json'}));
    link.download=appName+'-'+localDate()+'.json';
    link.click();setTimeout(()=>URL.revokeObjectURL(link.href),2000);
    owner.querySelector('.failure')?.remove();
  }catch{saveFailure(owner,'未能读取最新收藏，请检查本地服务后再导出。')}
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
  if(el.dataset.do==='retryStart')return location.reload();
  if(!catalogReady)return;
  switch(el.dataset.do){
    case 'nav':return navigate(v);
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
    case 'curate':if(full===(v==='1'))return;full=v==='1';resetResults();break;
    case 'format':if(type===v)return;type=v;resetResults();break;
    case 'browseTag':return navigate('browse','',true,{tags:[v]});
    case 'browseStudio':return navigate('browse','',true,{studio:v});
    case 'clearStudio':browseStudio='';resetResults();break;
    case 'detailTags':return openTagPicker();
    case 'toggleTitleTags':{
      const extra=$('#extraTitleTags');
      const toggle=()=>{
        extra.hidden=!extra.hidden;
        el.setAttribute('aria-expanded',String(!extra.hidden));
      };
      return window.uiMotion?window.uiMotion.resize(extra.parentElement,toggle):toggle();
    }
    case 'sourceTag':case 'audienceTag':case 'tag':
      selectedTags=!v&&!browseSlots()?[]:changeTags(selectedTags,v,el.dataset.do);
      resetResults();break;
    case 'year':if(browseYear===v)return;browseYear=v;resetResults();break;
    case 'foldFilters':return toggleBrowseFilters(el);
    case 'resetBrowse':reset();break;
    case 'clearSearch':
      searchInput.value='';searchInput.focus();return searchCatalog();
    case 'unfilter':reset();full=true;break;
    case 'back':return history.state?.fromApp?history.back():navigate('home');
    case 'edit':
      if(modal.open&&window.uiMotion)return window.uiMotion.switchDialog(modal,()=>editRecord(index[v]));
      return editRecord(index[v]);
    case 'workInfo':{
      const more=$('#workDetails');
      const expand=el.getAttribute('aria-expanded')==='false';
      el.setAttribute('aria-expanded',String(expand));
      const draw=()=>{more.hidden=!expand};
      if(!window.uiMotion?.desktop.matches)return draw();
      return window.uiMotion.replace(more.parentElement,expand?'expand':'collapse',draw);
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
    case 'rate':case 'mark':return quickPanel(index[v]);
    case 'setRate':{
      const [id,n]=v.split(':');
      return save(()=>({[id]:{...(records[id]||makeRecord(id,'watch')),score:+n,updated:Date.now()}}),+n?'我的评分 · '+n+' 分':'评分已清除');
    }
    case 'follow':return save(()=>!records[v]&&{[v]:makeRecord(v,'watch')},'《'+index[v].title+'》已加入在看');
    case 'advance':case 'watchedTo':{
      const [id,episode]=v.split(':');
      const title=el.closest('.progressBox')?'':'《'+index[id].title+'》';
      return saveProgress(id,episode,title);
    }
    case 'heat':return navigate('atlas','',true,{full:true,period:v.split('-').map(Number)});
    case 'filters':{
      let field=(title,id,dict,val)=>`<label>${title}<select id="${id}">${options({'':'全部',...dict},val)}</select></label>`;
      let choices=items=>Object.fromEntries(items.map(t=>[t,t]));
      return popup('筛选番剧',`<div class="filters">
        ${page==='movies'?'':field('放送类型','type',choices(formats),type)}
        ${field('作品题材','tag',choices(tagNames),selectedTags[0])}
        ${field('观看状态','status',page==='library'?states:{none:'未标记',...states},status)}
      </div><div class="end">${btn('clear','','重置','secondary')}${btn('apply','','应用筛选','primary')}</div>`);
    }
    case 'apply':type=$('#type')?.value||'';selectedTags=$('#tag').value?[$('#tag').value]:[];status=$('#status').value;resetResults();modal.close();break;
    case 'clear':reset();modal.close();break;
    case 'state':if(status===v)return;status=v;resetResults();break;
    case 'bulk':bulk=!bulk;chosen.clear();break;
    case 'toggle':{
      if(chosen.has(v))chosen.delete(v);else chosen.add(v);
      el.closest('article').outerHTML=card(index[v]);hydrate();return batchBar();
    }
    case 'selectAll':
      if(chosen.size===Math.min(visible.length,limit))chosen.clear();else visible.slice(0,limit).forEach(a=>chosen.add(a.id));break;
    case 'commit':return commitBatch(v);
    case 'more':return appendResults(e.detail===0);
    case 'toTop':
      window.scrollTo({top:0,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
      if(e.detail===0)main.querySelector('button,select,.entry')?.focus({preventScroll:true});
      return;
    case 'open':return navigate('detail',v);
    case 'quick':{
      const [id,st]=v.split(':');return save(()=>({[id]:makeRecord(id,st)}),'已标记为'+states[st]);
    }
    case 'remove':{
      const form=$('#entryForm');
      return save({[v]:null},'已移出收藏',{expected:form?{[v]:form.baseRecord}:undefined});
    }
    case 'undo':if(undo&&!pendingWrite)return save(undo.records,'已撤销',{reverse:undo});return;
    case 'close':return el.closest('dialog').close();
    case 'settings':return settings();
    case 'export':return exportRecords();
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
  if(t.id==='browseYear'){browseYear=t.value;resetResults();refreshView('year')}
  if(t.id==='sort'){sort=t.value;resetResults();refreshView('sort')}
  if((t.id==='coverMode'||t.id==='movieQuality')&&Object.hasOwn(coverModes,t.value)){
    coverMode=t.value;
    try{localStorage.setItem('coverMode',t.value)}catch{}
    syncArtworkMode();
    render(stripOffsets());
    if(t.id==='movieQuality')$('#movieQuality').focus({preventScroll:true});
  }
  if(t.name==='palette'){
    previewTheme();
    try{localStorage.setItem('palette',t.value)}catch{}
  }
  if(t.name==='status')syncProgress(t.form,index[t.form.dataset.id],true);
  if(t.name==='score')updateScore(t.form);
  if(t.name==='date')t.parentElement.classList.toggle('hasDate',!!t.value);
  if(t.id==='file'&&t.files[0]){
    const file=t.files[0],owner=modal.firstElementChild;
    t.value='';
    let data;
    try{
      data=JSON.parse(await file.text());
      if(data.app!==backupId||data.version!==1||!recordMap(data.records))throw Error();
    }catch{return saveFailure(owner,'请选择'+appName+'导出的 JSON 备份')}
    if(modal.open&&owner===modal.firstElementChild)return save(data.records,'',{importing:true});
  }
});
document.addEventListener('input',e=>{
  const t=e.target;
  if(t.name==='progress')editProgress(t.form);
  if(t.name==='note')$('#noteLength').textContent=t.value.length;
});
document.addEventListener('submit',e=>{
  if(e.target.id!=='entryForm')return;
  e.preventDefault();
  const f=e.target,id=f.dataset.id;
  save({[id]:{...readDraft(f),updated:Date.now()}},'观看记录已保存',{expected:{[id]:f.baseRecord}});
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
  // An input committed during a pending navigation must win that race too.
  const draw=()=>{query=value;resetResults();window.scrollTo(0,0);render()};
  if(window.uiMotion)return window.uiMotion.page(draw,false);
  draw();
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
let dayTimer;
function checkLocalDay(){
  if(!catalogReady||document.hidden)return;
  window.clearTimeout?.(dayTimer);
  const date=new Date(),midnight=new Date(date.getFullYear(),date.getMonth(),date.getDate()+1);
  // Keep an open draft, an expanded preview or a batch selection in place.
  if(date.toDateString()!==now.toDateString()&&(bulk||inspector||document.querySelector('dialog[open]'))){
    dayTimer=window.setTimeout?.(checkLocalDay,30000);
    return;
  }
  dayTimer=window.setTimeout?.(checkLocalDay,midnight-date+50);
  if(updateLocalDay(date)&&['home','schedule','atlas'].includes(page)){
    render(stripOffsets());
    syncURL();
  }
}
window.addEventListener('focus',checkLocalDay);
document.addEventListener('visibilitychange',checkLocalDay);
document.addEventListener('close',checkLocalDay,true);
function registerTitle(a){
  a.related??=[];
  indexNames(a);
  indexStudios(a);
  indexRanking(a);
  if(a.aid&&!byAid.has(a.aid))byAid.set(a.aid,a);
  const rank=priority.indexOf(a.id);
  a.rank=rank<0?100:rank;
  index[a.id]=a;
}
function applyCalendar(items){
  // Keep existing objects alive for open cards, artwork and pending edits.
  if(!Array.isArray(items)||!items.length||items.some(d=>!d||!/^\d+$/.test(d.id)||
    !Number.isInteger(d.day)||d.day<1||d.day>7||!d.title||!Array.isArray(d.aliases)||!Array.isArray(d.tags)))return false;
  const current=new Set(items.map(d=>d.id));
  if(current.size!==items.length)return false;
  let moved=false;
  for(const a of all)if(a.day&&!current.has(a.id)){delete a.day;moved=true}
  for(const d of items){
    const a=index[d.id];
    if(!a){
      registerTitle(d);
      all.push(d);
      if(!years.includes(d.year))years=[...years,d.year].sort((x,y)=>y-x);
      moved=true;
      continue;
    }
    if(a.day!==d.day){a.day=d.day;moved=true}
    const renamed=a.title!==d.title||a.jp!==d.jp||JSON.stringify(a.aliases)!==JSON.stringify(d.aliases);
    if(renamed)syncNames(a,d);
    const pic=a.pic;
    let changed=renamed;
    for(const k of ['score','votes','eps','summary','pic','animationStudio']){
      if(d[k]&&d[k]!==a[k]){a[k]=d[k];changed=true}
    }
    if(d.subjectTags&&JSON.stringify(d.subjectTags)!==JSON.stringify(a.subjectTags)){
      a.subjectTags=d.subjectTags;changed=true;
    }
    if(changed){
      indexStudios(a);
      indexRanking(a);
      refreshMetadata(a,pic);
      if(page==='detail'&&a.id===activeId&&!modal.open)repaintDetails(a,'subject');
    }
  }
  if(moved&&!bulk&&!inspector&&!modal.open&&!resourceModal.open&&['schedule','home','atlas'].includes(page)){
    render(stripOffsets());
  }
  return true;
}
let calendarBusy=false,calendarTimer,calendarDue=0;
async function syncCalendar(){
  if(!catalogReady||calendarBusy||document.hidden||window.navigator?.onLine===false||Date.now()<calendarDue)return;
  calendarBusy=true;
  let retry=60;
  try{
    const res=await fetch('/api/calendar',{signal:window.AbortSignal?.timeout?.(15000)});
    if(!res.ok)return;
    const data=await res.json();
    if(applyCalendar(data.items))retry=Math.min(86400,Math.max(1,data.retryAfter||60));
  }catch{/* Keep the last complete schedule if the local service is restarting. */}
  finally{
    calendarBusy=false;
    calendarDue=Date.now()+retry*1000;
    window.clearTimeout?.(calendarTimer);
    calendarTimer=window.setTimeout?.(syncCalendar,retry*1000+50);
  }
}
window.addEventListener('online',syncCalendar);
document.addEventListener('visibilitychange',syncCalendar);
async function init(){
  syncArtworkMode();
  window.navigator?.connection?.addEventListener?.('change',syncArtworkMode);
  try{setPalette(localStorage.getItem('palette')||'amber')}catch{}
  for(const i of document.querySelectorAll('[data-icon]'))i.outerHTML=icon(i.dataset.icon,i.dataset.icon==='settings'?21:17);
  // Older local servers can still supply the basic catalogue without the tag index.
  const [catalog,library,groups]=await Promise.all([
    readJSON('/api/catalog'),readJSON('/api/library'),readJSON('/api/detail-tags').catch(()=>null)
  ]);
  all=catalog;records=library;
  if(!Array.isArray(all)||!recordMap(records))throw Error('资料格式有误');
  index={};
  all.forEach(registerTitle);
  if(groups)indexDetailTags(groups);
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
  if(libraryDirty)syncLibrary();
  checkLocalDay();
  window.setTimeout?.(syncCalendar,0);
  if(searchInput.value)searchCatalog();
}
init().catch(e=>{
  console.error(e);
  main.innerHTML='<div class="empty" role="alert">读取番剧库或收藏失败，请检查本地服务。'+btn('retryStart','','重新读取','secondary')+'</div>';
});
