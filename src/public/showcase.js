'use strict';

// Position the billboard independently from the 16:9 shelf and slide thumbnails.
const coverFocus={
  486347:4,471578:12,454684:31,473497:17,491915:41,508588:25,430699:33,
  400602:29,420628:33,411427:27,567896:39,555605:24,568244:36,569116:48,
  554779:20,537738:14,622288:61,513878:22,661692:37,665390:32,624085:21,
  616808:36,624923:33,511936:51,412008:43,548156:26,646154:22,486456:43,
  623249:50,418229:38,657656:24,584847:24,657778:41,536270:87,634587:49
};
// The optional presets and measured crops both use CSS object-position.
const tileFocus=typeof posterCrops==='undefined'?{}:posterCrops;
// A replacement poster can have an entirely different composition. Keep the
// filename-specific hints separate from the hand-picked positions above.
function coverFraming(a){
  if(!a?.pic?.startsWith('https://lain.bgm.tv/')||typeof coverPositions==='undefined')return;
  const file=a.pic.match(/\/(\d+(?:_[a-zA-Z0-9]+)?)\.jpg(?:[?#]|$)/)?.[1];
  if(file&&file.split('_')[0]===a.id)return coverPositions[file];
}
function posterPosition(a){
  const hint=tileFocus[a.id]??coverFraming(a);
  return (Array.isArray(hint)?hint[0]:hint)??measuredCrops.get(a.id)?.position;
}
// Don't zoom a narrow strip into a 16:9 close-up.
const preferPosterTiles=new Set(['567896','568244','639938','555605']);
function tileUsesBanner(a){
  return a.banner&&(!preferPosterTiles.has(a.id)||!standardCover(a));
}
function tileImage(a,slide=false){
  // Share only the reviewed version with a shelf. Never start a download
  // just to fill a row, including when an old cache entry is missing.
  const banner=tileUsesBanner(a);
  const key=!banner&&a.keyArt?.tile&&!a.keyArt.unavailable&&keyArtURL(a,true);
  const source=key||(banner?bannerURL(a):slide&&coverURL(a,true));
  if(!source)return slide?'':poster(a,'card');
  const attr=slide?'class="slideImage" loading="lazy" referrerpolicy="no-referrer" src':'data-pending-src';
  const crop=key?`--key-position:${keyPosition(a.keyArt,true)};${keyCropStyle(a.keyArt.crop)}`:'';
  const art=key?`data-tile-art="${a.id}" style="${crop}"`:banner&&!slide?`data-banner="${a.id}"`:'';
  const image=`<img ${art} ${attr}="${esc(source)}" alt="">`;
  // Some pairs of leads are too far apart vertically for a full-width crop.
  // Keep the art at its own aspect ratio and soften the edges with the same file.
  if(!key||slide||!a.keyArt.tileWidth)return image;
  return `<span class="framedTile" style="${crop};--portrait-width:${a.keyArt.tileWidth}%;--portrait-bg:url('${esc(key)}')"><span>${image}</span></span>`;
}
// A first visit can finish loading a featured poster after its thumbnails
// were laid out. Keep off-screen cards lazy and leave the ranking vertical.
function refreshTiles(a){
  if(tileUsesBanner(a))return;
  for(const frame of document.querySelectorAll(`.film[data-id="${a.id}"] .poster,[data-do=slide][data-id="${a.id}"] picture`)){
    if(frame.closest('.chart')||frame.querySelector('[data-tile-art]'))continue;
    const slide=frame.matches('picture'),pending=frame.querySelector('[data-pending-src]');
    frame.innerHTML=tileImage(a,slide);
    if(!slide&&!pending)startPoster(frame);
  }
}
function markKeyArtCached(a){
  const art=a.keyArt;
  if(art.cached&&!art.unavailable)return;
  art.cached=true;
  delete art.unavailable;
  if(art.tile)refreshTiles(a);
}
// A poster several times the size of its card can lose fine ink lines when
// the compositor samples it directly. Keep the original and the CSS crop,
// and resample only small, visible previews at the current display density.
function sampleTile(image,box){
  const previous=image.nextElementSibling?.matches('.tilePreview')?image.nextElementSibling:null;
  if(!image.naturalWidth||!image.naturalHeight||!image.clientWidth||!image.clientHeight){
    previous?.remove();
    return;
  }
  const ratio=window.devicePixelRatio||1;
  const w=Math.round((box?.width??image.clientWidth)*ratio);
  const h=Math.round((box?.height??image.clientHeight)*ratio);
  const scale=Math.max(w/image.naturalWidth,h/image.naturalHeight);
  // Centre ordinary covers directly in the physical pixel grid. A second
  // fractional fit would soften the lines. Shelf artwork keeps its CSS focus.
  const centered=image.matches?.('.titlePoster img,.card:not(.film) .poster img,.chart .poster img,.mini img:not(.workCover img)');
  const sw=image.naturalWidth*scale,sh=image.naturalHeight*scale;
  const width=centered?w:Math.round(sw),height=centered?h:Math.round(sh);
  if(!width||!height||scale>.5||width*height>1200000||!matchMedia('(min-width:571px)').matches){
    previous?.remove();
    return;
  }
  if(previous?.width===width&&previous.height===height&&previous.previewSrc===image.currentSrc)return;
  const canvas=document.createElement('canvas');
  canvas.width=width;
  canvas.height=height;
  canvas.className='tilePreview';
  canvas.previewSrc=image.currentSrc;
  canvas.setAttribute('aria-hidden','true');
  canvas.style.cssText=image.style.cssText;
  const ctx=canvas.getContext('2d');
  if(!ctx){previous?.remove();return}
  canvas.addEventListener('contextlost',()=>canvas.remove(),{once:true});
  ctx.imageSmoothingQuality='high';
  if(centered){
    canvas.style.objectFit='fill';
    ctx.drawImage(image,(width-sw)/2,(height-sh)/2,sw,sh);
  }else ctx.drawImage(image,0,0,width,height);
  if(previous)previous.replaceWith(canvas);
  else image.after(canvas);
}
const tileSizes=new ResizeObserver(entries=>{
  for(const {target:image,contentRect} of entries){
    if(!image.isConnected)tileSizes.unobserve(image);
    else sampleTile(image,contentRect);
  }
});
const visibleTiles=new IntersectionObserver(entries=>{
  for(const {target:image,isIntersecting} of entries){
    if(isIntersecting)tileSizes.observe(image,'devicePixelContentBoxSize' in ResizeObserverEntry.prototype?
      {box:'device-pixel-content-box'}:undefined);
    else{
      tileSizes.unobserve(image);
      if(image.nextElementSibling?.matches('.tilePreview'))image.nextElementSibling.remove();
      if(!image.isConnected)visibleTiles.unobserve(image);
    }
  }
},{rootMargin:'160px'});
// Detail, grid and editor posters can use the same large source as the shelf.
// A thumbnail upgrade can change the pixels without resizing the element.
function watchPosterSample(image){
  if(!image.isConnected||!image.matches?.(':is(.titlePoster,.poster,.mini) img[data-cover]'))return;
  if(image.nextElementSibling?.matches('.tilePreview'))image.nextElementSibling.remove();
  tileSizes.unobserve(image);
  visibleTiles.unobserve(image);
  if(image.naturalWidth&&image.currentSrc.startsWith(location.origin+'/'))visibleTiles.observe(image);
}
document.addEventListener('load',e=>watchPosterSample(e.target),true);
document.addEventListener('error',e=>{
  if(e.target.dataset?.cover&&e.target.nextElementSibling?.matches('.tilePreview'))e.target.nextElementSibling.remove();
},true);
const measuredCrops=new Map();
// Look for fine detail surrounded by light warm tones. Isolated bright strokes
// (e.g. printed credits) carry little weight. Leave space below for the caption.
function chooseCrop(pixels,w,h,aspect=16/9){
  const height=Math.max(1,Math.round(w/aspect)),travel=h-height;
  if(travel<2)return 50;
  const rows=new Float32Array(h);
  const warm=new Uint8Array(w*h);
  for(let i=0;i<w*h;i++){
    const p=4*i,r=pixels[p],g=pixels[p+1],b=pixels[p+2];
    warm[i]=r>125&&g>90&&b>65&&r-g>=4&&r-g<80&&g-b>=-12&&g-b<55&&r-b>10;
  }
  for(let y=2;y<h-2;y++){
    for(let x=2;x<w-2;x++){
      const i=y*w+x,p=4*i,g=pixels[p+1];
      const contrast=Math.max(g-pixels[p-3],g-pixels[p+5],g-pixels[p-w*4+1],g-pixels[p+w*4+1]);
      if(contrast<12)continue;
      const support=warm[i]&&(warm[i-1]+warm[i+1]+warm[i-w]+warm[i+w]+warm[i-w-1]+warm[i-w+1]+warm[i+w-1]+warm[i+w+1]);
      const score=(support*support/25*Math.min(80,contrast-12)+(contrast<20?0:.15*Math.min(110,contrast)))*(1-Math.abs(x/w-.5)*.72);
      rows[y]+=score;
    }
  }
  let best=0,position=22;
  for(let top=0;top<=travel;top++){
    let score=0;
    for(let i=0;i<height;i++){
      const d=(i/height-.4)/.39;
      score+=rows[top+i]*Math.max(-.1,1-d*d);
    }
    score*=1-.72*Math.abs(top/travel-.27);
    if(score>best){best=score;position=Math.round(100*top/travel)}
  }
  return position;
}
function sampleCrop(image,aspect){
  const ratio=image.naturalHeight/image.naturalWidth;
  const canvas=document.createElement('canvas');
  const w=canvas.width=Math.max(1,Math.min(80,Math.round(160/ratio))),h=canvas.height=Math.max(1,Math.min(160,Math.round(w*ratio)));
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  ctx.drawImage(image,0,0,w,h);
  return chooseCrop(ctx.getImageData(0,0,w,h).data,w,h,aspect);
}
function framePoster(image,scene){
  const tile=scene||image.closest('.film,[data-do=slide]');
  if(!tile||tile.closest('.chart,.outgoing')||image.dataset.banner||image.dataset.tileArt||image.currentSrc.startsWith(location.origin+'/art/'))return;
  const id=scene?(image.dataset.cover||scene.dataset.scene):tile.dataset.id;
  if(!id||!image.currentSrc.startsWith(location.origin+'/'))return;
  const width=image.naturalWidth,ratio=image.naturalHeight/width;
  if(!width||!ratio)return;
  // A new visual can have completely different artwork from its Bangumi
  // cover. Scope its measurement to the image, never the title or shelf.
  if(image.dataset.sceneArt&&!index[id]?.sceneArt?.poster){
    const aspect=image.clientHeight?image.clientWidth/image.clientHeight:1.4;
    const position=ratio*aspect>1?sampleCrop(image,aspect):50;
    image.style.setProperty('--crop',position+'%');
    return;
  }
  if(tileFocus[id]!==undefined||ratio<=9/16)return;
  const hint=coverFraming(index[id]);
  if(hint!==undefined){
    // Extreme close-ups need more vertical room than a full-bleed 16:9
    // frame can give them. Reuse the decoded local file behind the sides.
    if(Array.isArray(hint)&&!scene&&tile.matches('.film')){
      const frame=image.parentElement;
      frame.style.setProperty('--portrait-width',hint[1]+'%');
      frame.style.setProperty('--portrait-bg','url('+JSON.stringify(image.currentSrc)+')');
      frame.classList.add('widePortrait');
    }
    return;
  }
  let crop=measuredCrops.get(id);
  // A thumbnail can finish before or after its full-size counterpart. Only a
  // sharper sample may supersede an existing position across the shelves.
  if(!crop||width>crop.width){
    const position=sampleCrop(image);
    if(crop&&crop.position!==position){
      for(const copy of document.querySelectorAll(`.film[data-id="${id}"],[data-do=slide][data-id="${id}"]`)){
        if(!copy.closest('.chart'))copy.style.setProperty('--tile-crop',position+'%');
      }
      if(coverFocus[id]===undefined)for(const copy of document.querySelectorAll(`.scene.fromPoster[data-scene="${id}"]`)){
        if(!copy.closest('.outgoing'))copy.style.setProperty('--crop',position+'%');
      }
    }
    crop={position,width};
    measuredCrops.set(id,crop);
  }
  if(!scene||coverFocus[id]===undefined)tile.style.setProperty(scene?'--crop':'--tile-crop',crop.position+'%');
}
const lettering={
  400602:'elven',420628:'silk',486347:'silk',568244:'silk',411427:'block',567896:'blackletter',
  555605:'sport',639938:'sport',569116:'surf',554779:'comic',537738:'neon',
  622288:'comic',513878:'electric',661692:'noir',665390:'ice',548156:'ice',493016:'diary'
};
const shortStories={
  430699:'明浦路司曾在冰场上受挫。遇见一心想学花滑的结束祈后，他决定当她的教练，陪她去争那枚金牌。',
  471793:'失恋一百次后，恋太郎去神社许了个愿。恋爱之神却说，高中三年里，会有一百个命中注定的人在等他。',
  471578:'石化的幕后黑手藏在月球。为了从零造出一艘宇宙飞船，千空一行扬帆出海，第一站是美洲。',
  486347:'玉叶妃有孕，猫猫回到翡翠宫试毒。壬氏遇袭的案子还没查清，来自异国的商队和使节又进了宫。',
  493016:'十五岁的朝在车祸中失去了父母。独居的小说家槙生收留了外甥女。她们开始分享餐桌，也分享沉默。',
  454684:'丰川祥子组建的乐队 Ave Mujica 一举成名。今夜，五个人再次戴上面具，把过去留在舞台之外。',
  508588:'独自流落异世界的健一发现，熟悉的网购商城竟然还能下单。他打算靠这门生意，在森林里过上悠闲日子。',
  554779:'为了避免留级，水之江梅听从老师的建议加入学生会。进了这扇门，他才知道，最需要操心的可能是学生会的成员们。',
  537738:'学园都市里，能力等级决定了学生的前途。在这座科学之城的阴影中，四名少女组成暗部组织「道具」，接受不为人知的任务。',
  622288:'久留美想把母亲在外汇市场亏掉的两千万日元赚回来。盯着屏幕上跳动的数字，她相信自己能在最合适的时候收手。',
  661692:'厚厚的云层遮住阳光，地球陷入漫长的寒冬。植物几近灭绝，人们开始把种子植入临终者体内，称之为「转花」。',
  665390:'习惯独处的冰川小雪，渐渐发现自己喜欢上了曾经避之不及的雨宫凑。她想再靠近一点，却又舍不得打破眼下的平衡。'
};
function artDirection(a){
  const style=lettering[a.id]||(a.tags.includes('运动')?'sport':
    a.tags.some(t=>['历史','奇幻','悬疑','治愈'].includes(t))?'serif':'block');
  const hue=[...a.id].reduce((n,c)=>(n*31+c.charCodeAt(0))%360,0);
  const focus=posterPosition(a);
  const crop=focus===undefined?'':'--tile-crop:'+focus+'%;';
  return `data-id="${a.id}" data-letter="${style}" style="${crop}--crop:${coverFocus[a.id]??focus??22}%;--hue:${hue}"`;
}
function titleLink(a,copy){
  return `<a class="titleLink" href="${detailURL(a)}" data-do="open" data-v="${a.id}" aria-label="查看《${esc(a.title)}》详情">${copy}</a>`;
}
function filmTitle(a,tag='h1',linked=false){
  const finale=a.title.match(/^(.+?)\s+((?:最终季|最终章|完结篇)(?: 完结篇)?(?: [前后]篇| 第\d+[话章])?)$/u);
  const numbered=a.title.match(/^(.+?)\s*(第[一二三四五六七八九十\d]+(?:[&＆]第[一二三四五六七八九十\d]+)?(?:季|赛段|部分))$/u);
  const [,name,season]=finale||numbered||['',a.title];
  const size=name.length>16?'long':name.length>9?'medium':'';
  const home=tag==='h1'&&linked;
  const particle=home?esc(name).replace(/^(.{2,4})的(.{2,3})$/u,'$1<small>的</small>$2'):esc(name);
  const copy=season?particle+(season.length>5?'<br>':' ')+'<em>'+esc(season)+'</em>':particle;
  const seal=home&&season?.length===3&&!size;
  let fit='';
  if(home){
    // Budget full-width characters and Latin text separately. The long suffix
    // has its own line, while the short season mark sits beside the title.
    const width=[...name].reduce((n,c)=>n+(/[ -~]/.test(c)?0.6:1),0);
    const suffix=!season||season.length>5?0:seal?0.9:0.55*season.length+0.3;
    fit=' style="--title-units:'+(width+suffix).toFixed(1)+'"';
  }
  return `<${tag} class="filmTitle ${seal?'seal':size}"${fit}${tag==='h3'?'':' title="'+esc(a.title)+'"'}>${linked?titleLink(a,copy):copy}</${tag}>`;
}
function story(a){
  const text=heroText[a.id]||descriptions[a.id]||shortStories[a.id]||a.summary||'';
  return text.split(/\s*\[简介原文\]/)[0].replace(/\s+/g,' ').trim()||a.jp||'';
}
function screenArt(a,detail=false){
  const banner=`<img class="backdrop" data-banner="${a.id}" src="/art/${a.id}.jpg" alt="" fetchpriority="high">`;
  // The detail page already has a full-size cover. Its background just takes the colour.
  return `<div class="scene ${a.banner?'hasArt':'fromPoster'}" data-scene="${a.id}" aria-hidden="true">${a.banner?banner:detail?'':poster(a,'scene')}</div>`;
}
// Official artwork is composed independently of the shelf and the detail poster.
// The file version also invalidates a browser's previously cached artwork.
function keyArtURL(a,cacheOnly=false){
  const art=a.keyArt;
  if(!art)return '';
  const offline=cacheOnly||!allowSceneDownload();
  if(offline&&!art.cached)return '';
  return '/keyart/'+a.id+'?v='+art.version+(offline?'&cached=1':'');
}
function artworkEnabled(){
  return coverMode==='original'||(coverMode==='smart'&&!window.navigator?.connection?.saveData);
}
function allowSceneDownload(){
  return artworkEnabled()&&window.navigator?.onLine!==false;
}
// The local service owns the collection queue, even when the browser is closed.
// Do not persist a transient loss of connectivity as a change of preference.
function syncArtworkMode(){
  return fetch('/api/cache',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({action:'quality',hd:artworkEnabled()})}).catch(()=>{});
}
// Keep a broadcaster's adjacent title panel out of both sizes of preview.
function keyCropStyle([left,top,w,h]=[0,0,100,100]){
  return `--portion-x:${w/100};--portion-y:${h/100};--offset-x:${-100*left/w}%;--offset-y:${-100*top/h}%`;
}
// object-position acts on the entire image, including the part hidden by
// the frame. Convert a focus inside the usable rectangle to that space.
function keyPosition(art,tile=false){
  const [left,top,w,h]=art.crop||[0,0,100,100];
  const x=tile?art.tileX??art.x:art.x,y=tile?art.tileY??art.y:art.y;
  return (100*left+w*x)/100+'% '+(100*top+h*y)/100+'%';
}
// A collected visual may be the exact same file as a later curated cover.
// Only identical versions can safely share the reviewed framing.
function matchingSceneURL(a){
  return a.sceneArt?.version&&a.sceneArt.version===a.keyArt?.version?sceneURL(a):'';
}
function billboard(a,src=keyArtURL(a)||matchingSceneURL(a)){
  if(!src)return screenArt(a);
  const {frame}=a.keyArt,crop=keyCropStyle(a.keyArt.crop);
  return `<div class="scene keyVisual${frame>150?' landscape':''}" data-scene="${a.id}" aria-hidden="true" style="--key-position:${keyPosition(a.keyArt)};--frame:${frame}cqh;${crop}">
    <span class="keyFrame"><img data-key-art="${a.id}" src="${esc(src)}" alt="" loading="eager" fetchpriority="high"></span>
  </div>`;
}
// CSS pixels are not device pixels. Cap both axes before painting, since
// object-fit:cover can otherwise magnify a narrow strip or a tiny fallback.
function sizeBillboard(image){
  const scene=image.closest?.('.spotlight .scene,.inspector .scene');
  if(!scene||!image.naturalWidth||!image.naturalHeight)return;
  const ratio=window.devicePixelRatio||1;
  const width=Math.floor(image.naturalWidth/ratio),height=Math.floor(image.naturalHeight/ratio);
  const target=image.dataset.keyArt?image.parentElement:image;
  target.style.setProperty('--source-width',width+'px');
  target.style.setProperty('--source-height',height+'px');
  image.classList.toggle('smallArt',!image.dataset.keyArt&&(width<Math.min(850/ratio,scene.clientWidth*.29,scene.clientHeight*.86)
    ||height<Math.min(570/ratio,scene.clientHeight*.62)));
  image.classList.toggle('shortArt',(target.clientHeight||height)<scene.clientHeight);
  image.classList.add('sized');
}
function prepareNextArtwork(stage){
  if(!stage?.isConnected||slidesPaused||document.hidden||heroItems.length<2||
     !stage.classList.contains('inView')||matchMedia('(prefers-reduced-motion: reduce)').matches||
     stage.querySelector('.storyArt > .keyVisual img:not(.sized)'))return;
  const next=heroItems[(hero+1)%heroItems.length];
  const src=keyArtURL(next);
  if(!src||stage.dataset.prepared===src)return;
  stage.dataset.prepared=src;
  const image=new Image();
  image.fetchPriority='low';
  image.src=src;
}
// object-fit:cover scales by the more constrained axis. A 1900 × 400 strip
// can be much softer than a portrait even though it has more horizontal pixels.
function artDensity(image){
  return Math.min(image.naturalWidth/image.clientWidth,image.naturalHeight/image.clientHeight);
}
function checkBanner(banner){
  const scene=banner.closest('.scene');
  if(!scene?.closest('.spotlight,.inspector')||!banner.naturalWidth||scene.closest('.outgoing'))return;
  if(artDensity(banner)>=(window.devicePixelRatio||1)||scene.querySelector('.candidate'))return;
  const a=index[banner.dataset.banner],source=coverURL(a,false,'scene');
  if(!source?.startsWith('/original/')||banner.dataset.failedSource===source)return;
  // Keep the local artwork visible until a sharper replacement is decoded.
  const image=new Image();
  image.className='candidate';
  image.alt='';
  image.fetchPriority='high';
  image.onerror=()=>{
    banner.dataset.failedSource=source;
    if(source.endsWith('?cached=1'))delete a.cachedOriginal;
    image.remove();
  };
  image.onload=()=>{
    if(!banner.isConnected||scene.closest('.outgoing'))return image.remove();
    a.cachedOriginal=true;
    if(artDensity(image)<=artDensity(banner))return image.remove();
    scene.classList.replace('hasArt','fromPoster');
    image.dataset.cover=a.id;
    image.classList.remove('candidate');
    banner.remove();
    paintScene(scene,image);
  };
  scene.append(image);
  image.src=source;
}
window.addEventListener('resize',()=>{
  for(const image of document.querySelectorAll('.scene.hasArt .backdrop'))checkBanner(image);
  for(const image of document.querySelectorAll('.spotlight .scene img:not(.candidate),.inspector .scene img:not(.candidate)'))sizeBillboard(image);
});
function formatLine(a){
  const name=({TV:'动画剧集',ONA:'网络动画',OVA:'特别篇',剧场版:'剧场版'})[a.type]||a.type;
  return `<div class="filmKind">${esc(name)}</div>`;
}
// Use the work's broadcast quarter even when browsing a whole year or a classic.
function heroEdition(a){
  const symbol=icon(seasonsIcons[a.q],18);
  return `<div class="heroEdition">${symbol}${inSeason(a)?'本季推荐':'经典回顾'}<span>${esc(seasonName(a))}</span></div>`;
}
// The book, desert and two birds are a margin drawing. Keep both titles as text.
function diaryHeading(title,original){
  const jp=original?'<div class="originalName" lang="ja"><span>'+esc(original)+'</span></div>':'';
  return `<div class="masthead">${title}${jp}</div>
    <div class="diaryNote"><span lang="en">Journal with Witch</span>
      <svg aria-hidden="true" viewBox="0 0 152 103" width="152" height="103" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="99" cy="40" r="16.2" fill="var(--diary-sun)" stroke="none"/>
        <path d="M67 28q5-1 9 3 1-5 7-7m-1-9q4-.5 6.5 2.5Q90 14 94 13"/>
        <path d="M46 72l-.8-20Q31 51 33 34c.5-5 5-5 5.5.5.9 6 .2 10.6 6.4 11l-.4-23q.1-7 4.1-6.8 3-.1 3.3 6l.2 16q7 .3 7-12c.1-5 5.4-4.3 5.5.3.4 10.1-2.8 16.8-12.4 18.3l.3 26.4"/>
        <path d="M48.4 23.6l.4 20.7m.1 6.2.2 14M40 42l-1.7 1.4m5.6-16-2-.7m11.2 4.8 2-.6m-1.8 23.3 2.2-1m-11 6.6-1.8-1M47 13.8l1-2"/>
        <path d="M19 72q18-3 38 0 13 2 20 9 17-13 52-11l9 14q-31-4-60 7-30-9-69-4zM77 81l1 10"/>
        <path d="M10 83l-6 7q43-3 71 4 3 3 7-.5 28-10 61-6l-5-8M18 78q22-2 36 1m-32 2q13-1 20 0m49-.2q11-4 22-4.5m-5 3.9 18-.9"/>
        <path d="M102 88l8 10 1-5.5 6.2.7-6.4-7" fill="var(--diary-sun)" stroke="none"/>
        <path d="M80 69q16-9 28-8 13 1 23 3m-27 0q9-2 25-8l10-1m-117 7.5 12 2.3m29 3 6-2" stroke-width="1.4"/>
      </svg>
    </div>`;
}
function masthead(a){
  const title=filmTitle(a,'h1',true),original=a.jp?.trim();
  if(lettering[a.id]==='diary')return diaryHeading(title,original);
  if(!original||original===a.title||original.length>38)return title;
  // Keep the original name legible as text. The small ornaments have no label.
  const sprig=lettering[a.id]==='elven'?`<svg viewBox="0 0 84 17" width="84" height="17" fill="currentColor" aria-hidden="true">
    <path d="M0 9Q47 7 84 9 47 10 0 9ZM40 8Q46 2 55 4 48 9 40 8ZM49 10Q56 9 64 15 55 15 49 10ZM58 8Q65 1 72 1 69 6 58 8Z"/>
    <circle cx="79" cy="9" r="1.7"/></svg>`:'';
  const pin=lettering[a.id]==='silk'?`<svg class="hairpin" viewBox="0 0 172 26" width="172" height="26" fill="currentColor" aria-hidden="true">
    <path d="M0 11.5 123 10l10 1.5-10 1.2ZM117 9Q109 2 102 4q5 5 15 5Zm-6 5q-10 1-14 6 9-1 14-6ZM142 10h22l6 1.5-6 1.5h-22Z"/>
    <path d="M136 7c-7-10 7-10 0 0m4 2c7-11 12 1 0 0m-1 5c13 4 3 13 0 0m-6 0c-2 13-13 5 0 0m-1-5c-12 1-7-11 0 0"/>
    <circle cx="136" cy="11" r="2.6"/><path d="M157 12v8" stroke="currentColor"/><circle cx="157" cy="22" r="3"/>
  </svg>`:'';
  return `<div class="masthead">${title}<div class="originalName${original.length>20?' extended':''}" lang="ja">${sprig}<span>${esc(original)}</span>${sprig||pin}</div></div>`;
}
function heroTags(a){
  const tags=displayTags(a);
  if(lettering[a.id]==='diary')return ['剧情','日常','校园'].filter(tag=>tags.includes(tag));
  return tags.slice(0,3);
}
function filmMeta(a,home){
  const score=a.score?bangumiLink(a,`<strong aria-label="Bangumi ${a.score.toFixed(1)} 分，${(a.votes||0).toLocaleString()} 人评分">${icon('star',16)}${a.score.toFixed(1)}</strong>`,'scoreLink'):'';
  const tags=home?heroTags(a).map(t=>'<span>'+tagLink(t)+'</span>').join(''):'';
  const date=home?'':'<span>'+seasonName(a)+'</span>';
  return `<div class="filmMeta">${score}${date}<b>${esc(a.type)}</b>
    <span>${a.eps?ep(a):releaseStatus(a)}</span>${tags}</div>`;
}
function filmActions(a,home=false){
  const r=records[a.id];
  const edit=`<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="m3 21 5-1L21 7l-4-4L4 16zM14 6l4 4"/></svg>`;
  const arrow='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12h18m-8-8 8 8-8 8"/></svg>';
  const lead=home?btn('open',a.id,'查看详情'+arrow,'primary'):btn('edit',a.id,edit+'编辑记录','primary');
  const count=home&&r?.status==='watch'?`<small>${r.progress}${a.eps?' / '+a.eps:''} 集</small>`:'';
  const mark=btn(r?'mark':'follow',a.id,icon(r?'check':'plus',23)+(r?sname(a.id):'追番')+count,'listAction',r?'管理追番':'加入在看');
  const rate=btn('rate',a.id,icon('star',19)+(r?.score?`<span>${r.score}</span>`:''),'circleAction'+(r?.score?' rated':''),r?.score?'我的评分 · '+r.score+' 分':'个人评分');
  const resource=home?'':btn('downloads',a.id,icon('download',19),'circleAction','磁力资源');
  return `<div class="actions filmActions">${lead}${mark}${rate}${resource}</div>`;
}
function heroInfo(a){
  const summary=story(a);
  return heroEdition(a)+masthead(a)+filmMeta(a,true)+
    (summary&&summary!==a.jp?'<p>'+esc(summary)+'</p>':'');
}
function feature(){
  const a=heroItems[hero]||heroItems[0];
  if(!a)return '';
  const control=heroItems.length>1?`<div class="slideControls heroRail" role="group" aria-label="切换推荐">
    ${pauseButton()}
    ${heroItems.map((x,i)=>{
      const image=tileImage(x,true);
      return `<button type="button" data-do="slide" data-v="${i}" ${artDirection(x)} class="${i===hero?'selected on':''}"
        aria-label="展示${esc(x.title)}" aria-pressed="${i===hero}">
        <span>${image?'<picture>'+image+'</picture>':''}${esc(x.title)}</span>
        <b aria-hidden="true">${String(i+1).padStart(2,'0')}</b><i></i></button>`;
    }).join('')}</div>`:'';
  return `<section class="hero spotlight" ${artDirection(a)} aria-label="首页推荐">
    <a class="storyArt" data-do="open" data-v="${a.id}" href="${detailURL(a)}" aria-label="${esc(a.title)}">${billboard(a)}</a>
    <div class="heroCopy"><div class="heroInfo">${heroInfo(a)}</div>${filmActions(a,true)}</div>${control}
  </section>`;
}

function nextEpisode(a){
  const r=records[a.id];
  if(!r||r.status!=='watch'||a.eps===1)return '';
  if(a.eps&&r.progress>=a.eps)return '已追完';
  return '下一集 · 第 '+((r.progress??0)+1)+' 集';
}
// Same drawing box at every rank. The last glyph is a condensed pair, so the
// poster can overlap its right edge without hiding the zero or cropping the base.
const chartDigits=[
  'M7 24 39 3H57V101H33V34L7 49Z',
  'M4 33C4 14 18 2 38 2S71 14 71 31C71 50 57 58 36 81H70V101H4V85L39 48Q48 39 48 31A10.4 10.4 0 0 0 27 31V36H4Z',
  'M4 31Q4 2 37 2C55 2 69 11 69 29Q69 43 55 49 72 53 72 73C72 90 58 102 37 102Q3 102 3 69H26Q26 82 38 82A11.7 11.7 0 0 0 38 59H27V42H37C50 42 50 21 37 21Q27 21 27 31Z',
  'M2 62 34 3H61V62H72V81H61V101H39V81H2ZM39 31 22 62H39Z',
  'M9 3H66V23H28L26 40Q32 35 42 35C62 35 71 49 71 68 71 90 56 102 37 102S5 90 3 73H26C29 88 48 86 48 68 48 51 32 49 26 59L5 56Z',
  'M65 3 42 37C61 34 73 48 73 68 73 88 58 102 38 102S3 88 3 68C3 57 6 49 12 39L35 3ZM25 68A13 14 0 1 0 51 68 13 14 0 1 0 25 68Z',
  'M4 3H71V20L36 101H10L45 24H4Z',
  'M19 49C-1 37 3 2 37 2S75 37 55 49C81 61 75 102 37 102S-7 61 19 49ZM26 31A11 10 0 1 0 48 31 11 10 0 1 0 26 31ZM24 71A13 12 0 1 0 50 71 13 12 0 1 0 24 71Z',
  'M9 101 32 67C13 70 1 56 1 36 1 16 16 2 36 2S71 16 71 36C71 47 68 55 62 65L39 101ZM23 36A13 14 0 1 0 49 36 13 14 0 1 0 23 36Z',
  'M1 16 17 3H25V101H10V29L1 35ZM30 29Q30 2 51 2T72 29V75Q72 102 51 102T30 75ZM46 28V76Q46 84 51 84T56 76V28Q56 20 51 20T46 28Z'
];
function filmCard(a,key,n=0){
  const r=records[a.id],watch=r?.status==='watch';
  const resume=key==='library'&&watch;
  const position=watch?r.progress+' / '+(a.eps||'–')+' 集':sname(a.id);
  const flag=r&&!resume?`<span class="filmFlag ${r.status}">${icon(stateIcons[r.status],13)}${position}</span>`:'';
  const progress=watch&&a.eps?`<span class="filmProgress"><i style="width:${Math.min(100,r.progress/a.eps*100)}%"></i></span>`:'';
  const score=key==='myScores'?previewRating(a.score,r?.score):'';
  const rank=key==='annual'?n+1:0;
  const numeral=rank?`<svg aria-hidden="true" class="ordinal" viewBox="0 0 74 104"><path fill-rule="evenodd" d="${chartDigits[n]}"/></svg>`:'';
  const label=rank?'第 '+rank+' 名，'+a.title+'，'+a.score.toFixed(1)+' 分':a.title;
  const rating=rank?`<span class="rankScore">${a.score.toFixed(1)}</span>`:'';
  const art=rank?poster(a,'card'):tileImage(a);
  const hint=nextEpisode(a)||'观看进度';
  const caption=resume?btn('resume',a.id,`<b>${hint}</b><span>${position}</span>${icon('chevron-right',15)}`,
    'resumeLine','查看《'+a.title+'》观看进度，'+hint+'，已看 '+position):'';
  return `<article class="card film" data-meta="${a.id}" ${artDirection(a)}>
    <a class="entry" href="${detailURL(a)}" data-do="inspect" data-v="${a.id}" aria-expanded="false" aria-label="${esc(label)}">
      ${numeral}<div class="poster">${art}</div>${filmTitle(a,'h3')}${flag}${progress}${score}${rating}
    </a>${quickBar(a,false)}${caption}
  </article>`;
}
function strip(title,rows,key){
  return `<div class="filmTrack">
    <div class="grid rail" data-strip="${key}" role="region" tabindex="0" aria-label="${esc(title)}">${rows.slice(0,24).map((a,n)=>filmCard(a,key,n)).join('')}</div>
    <div class="railArrows" data-controls="${key}" hidden>
      ${btn('roll',key+':-1',icon('chevron-left',34),'',title+' · 上一组')}
      ${btn('roll',key+':1',icon('chevron-right',34),'',title+' · 下一组')}
    </div>
  </div>`;
}
function rail(title,rows,to){
  if(!rows.length)return '';
  const action={library:'全部在看',schedule:'查看当日',atlas:'本季评分排序',movies:'全部剧场版',classics:'浏览全部'}[to];
  const link=to==='classics'?'browse':to;
  return `<section class="shelf"><div class="dayHead"><h2>${title}</h2>${btn('shelf',link,action+' '+icon('chevron-right',15),'plain')}</div>
    ${strip(title,rows,to)}</section>`;
}


// A local catalogue can have very few cached ratings. Never fill out the chart
// with guesses, or describe an unscored collection as highly rated.
function byScore(a,b){
  return b.score-a.score||b.votes-a.votes||ranked(a,b);
}
function annualChart(){
  const rows=all.filter(a=>a.year===year&&a.score>=7&&a.votes>=30).sort(byScore).slice(0,10);
  if(rows.length<3)return '';
  return `<section class="shelf chart"><div class="dayHead"><h2>年度高分</h2>
    <span class="chartScope" title="按已载入的 Bangumi 评分排序，至少 30 人评分，7 分以上">${year} 年 · 仅统计已载入评分</span>
    ${btn('allYear',year,'查看全年 '+icon('chevron-right',15),'plain')}</div>
    ${strip(year+' 年度高分',rows,'annual')}</section>`;
}
const gemsSize=8;
let gemsPool,gemsOffset=0;
function finishedShows(){
  const date=localDate();
  const ended=all.filter(a=>['TV','ONA'].includes(a.type)&&a.eps>1&&a.end&&a.end<=date&&a.end>=a.date);
  const rated=ended.filter(a=>a.score>=7&&a.votes>=30);
  const high=rated.length>=gemsSize;
  // Give unseen titles outside the current year's shelves the first few places.
  const fresh=[],familiar=[];
  for(const a of high?rated:ended.filter(choose)){
    if(records[a.id]||a.rank<priority.length||a.year===currentYear)familiar.push(a);
    else fresh.push(a);
  }
  const withinGroup=high?byScore:ranked;
  const rows=fresh.sort(withinGroup).concat(familiar.sort(withinGroup));
  // A short list can still offer a fresh second page without repeating most of the first.
  const size=rows.length>gemsSize?Math.min(gemsSize,Math.floor(rows.length/2)):rows.length;
  return {title:high?'完结佳作':'完结补番',rows,size};
}
function gemBatch(){
  const {rows,size}=gemsPool;
  return Array.from({length:size},(_,i)=>rows[(gemsOffset+i)%rows.length]);
}
function gems(){
  gemsPool??=finishedShows();
  const {title,rows}=gemsPool;
  if(!rows.length)return '';
  const more=rows.length>gemsSize?btn('mixGems','',icon('refresh-ccw',15)+'换一批','plain mix'):'';
  return `<section class="shelf"><div class="dayHead"><h2>${title}</h2>${more}</div>
    ${strip(title,gemBatch(),'gems')}</section>`;
}
function mixGems(){
  if(inspector?.key==='gems'){
    window.addEventListener('popstate',()=>{if(page==='home'&&!inspector)mixGems()},{once:true});
    return closeInspector();
  }
  hidePreview();
  const row=$('[data-strip="gems"]');
  gemsOffset=(gemsOffset+gemsPool.size)%gemsPool.rows.length;
  for(const card of row.children){
    coverObserver.unobserve(card);
    observer.unobserve(card);
    queue.delete(card.dataset.meta);
  }
  row.innerHTML=gemBatch().map(a=>filmCard(a,'gems')).join('');
  row.scrollLeft=0;
  window.uiMotion?.enter(row,'list');
  for(const card of row.children){
    coverObserver.observe(card);
    observer.observe(card);
  }
  updateArrows(row);
  syncURL();
  $('.mix').focus({preventScroll:true});
}

// Only one shelf can be expanded. Its state lives alongside the ordinary history
// entry so Back closes it, and returning from a full detail restores its tab.
let inspector=null,inspectorBack=false;
const shelfTabs={overview:'概览',progress:'观看进度',similar:'更多推荐',credits:'作品资料'};
const sceneChecks=new Map();
let sceneGeneration=0;
function sceneURL(a){
  return '/scene/'+a.id+'?v='+a.sceneArt.version;
}
function inspectorSource(a,cacheOnly=false){
  const key=keyArtURL(a,cacheOnly||a.keyArt?.cached);
  if(key&&!a.keyArt.unavailable)return key;
  if(a.sceneArt)return sceneURL(a);
  if(!a.banner&&a.cachedOriginal&&coverMode!=='standard'&&/^\d+$/.test(a.id))return '/original/'+a.id+'?cached=1';
  return '';
}
// Decode the same local URL the panel will use, outside the click handler.
// A stale cache hint must not turn a hover into a network download.
function prepareInspectorArt(a){
  if(document.hidden||!artworkEnabled())return;
  const src=inspectorSource(a,true)||(a.banner&&bannerURL(a));
  if(!src)return;
  const image=new Image();
  image.fetchPriority='low';
  image.src=src;
  image.decode().catch(()=>{}); // Opening the panel still has the full fallback chain.
}
function inspectorArt(a,src=inspectorSource(a)){
  if(!src)return screenArt(a);
  if(src.startsWith('/keyart/'))return billboard(a,src);
  const attr=src.startsWith('/scene/')?'data-scene-art':'data-cover';
  return '<div class="scene fromPoster" data-scene="'+a.id+'" aria-hidden="true">'+
    '<img '+attr+'="'+a.id+'" src="'+esc(src)+'" alt="" fetchpriority="high"></div>';
}
// The local service checks the official page only when its entry is stale.
// Share in-flight work between hovering, a click and history navigation.
function checkScene(a,preload=false){
  if(!allowSceneDownload()||(a.keyArt&&!a.keyArt.unavailable)||a.nextSceneCheck>Date.now())return;
  return requestArtwork(a,preload?'preload':'refresh');
}
// A miss delays another remote lookup, but a background retry may already have
// filled the cache. A local lookup must never trigger an official-site request.
function requestArtwork(a,mode){
  const local=mode==='local',preload=mode==='preload';
  const key=(local?'/api/artwork/':'/api/scene/')+a.id;
  if(sceneChecks.has(key))return sceneChecks.get(key);
  const generation=sceneGeneration,previous=a.sceneArt;
  const request=fetch(key+(preload?'?preload=1':''),{priority:preload?'low':'high'})
    .then(r=>r.ok?r.json():null).then(data=>{
      if(generation!==sceneGeneration||!data)return;
      if(data.paused)return 'paused';
      if(local){
        if(data.cachedOriginal)a.cachedOriginal=true;
        if(data.cachedKeyArt&&a.keyArt)markKeyArtCached(a);
        if(a.sceneArt!==previous)return;
      }
      const art=local?data.sceneArt:data;
      const valid=/^[0-9a-f]{16}$/.test(art?.version);
      if(!local)a.nextSceneCheck=Date.now()+(valid?3600000:600000);
      if(valid&&art.version!==a.rejectedScene){
        a.sceneArt=art;
        if(local)a.nextSceneCheck=data.nextSceneCheck;
      }
    }).catch(()=>{}).finally(()=>{
      if(sceneChecks.get(key)===request)sceneChecks.delete(key);
    });
  sceneChecks.set(key,request);
  return request;
}
function forgetScenes(){
  sceneGeneration++;
  sceneChecks.clear();
  for(const a of all){
    delete a.sceneArt;
    delete a.nextSceneCheck;
    delete a.rejectedScene;
  }
}
const inspectorImage='img[data-scene-art],img[data-key-art],img[data-cover]';
async function upgradeInspector(a,panel,localOnly=false){
  if(!panel.isConnected||(!localOnly&&keyArtURL(a)&&!a.keyArt.unavailable))return;
  const generation=sceneGeneration;
  const current=()=>panel.isConnected&&generation===sceneGeneration;
  const deferred=a.nextSceneCheck>Date.now();
  const checkLocal=deferred?!a.sceneArt:!allowSceneDownload();
  if(localOnly||a.keyArt||checkLocal){
    await requestArtwork(a,'local');
    if(!current())return;
  }
  // A click can coincide with a speculative request rejected by the pause setting.
  if(!localOnly&&await checkScene(a)==='paused'&&current())await checkScene(a);
  if(current())return swapInspectorArt(a,panel,localOnly||!allowSceneDownload(),current);
}
async function swapInspectorArt(a,panel,cacheOnly,current){
  const source=inspectorSource(a,cacheOnly);
  if(!source)return;
  const scene=panel.querySelector('.scene');
  if(!scene)return;
  const previous=scene.querySelector(inspectorImage)?.getAttribute('src');
  if(previous===source||(previous?.startsWith('/original/')&&source===previous+'?cached=1'))return;
  // Use the same markup and crop as a fresh expansion. Keep the visible
  // fallback until the new image has decoded, even if the cache is stale.
  const holder=document.createElement('div');
  holder.innerHTML=inspectorArt(a,source);
  const next=holder.firstElementChild;
  const image=next.querySelector(inspectorImage);
  if(!image||image.getAttribute('src')!==source)return;
  const decoded=await image.decode().then(()=>true,()=>false);
  if(!current()||inspectorSource(a,cacheOnly)!==source||panel.querySelector('.scene')!==scene)return;
  if(!decoded){
    // Local availability is only a hint. Drop the failed candidate and try
    // the next cached file without another lookup or network download.
    if(source.startsWith('/keyart/')){
      a.keyArt.cached=false;
      a.keyArt.unavailable=true;
    }else if(source.startsWith('/scene/')){
      delete a.sceneArt;
      delete a.nextSceneCheck;
    }else{
      delete a.cachedOriginal;
      return;
    }
    return swapInspectorArt(a,panel,true,current);
  }
  scene.replaceWith(next);
  paintScene(next,image);
}

// Watch just the visible expansion. The tray can finish a retry while this
// panel stays open. Checking local metadata never starts another download.
let inspectorTimer;
const inspectorObserver=new IntersectionObserver(entries=>{
  for(const entry of entries){
    if(!entry.target.isConnected)continue;
    entry.target.classList.toggle('inView',entry.isIntersecting);
    scheduleInspectorCheck();
  }
});
function stopInspectorChecks(){
  clearTimeout(inspectorTimer);
  inspectorObserver.disconnect();
}
function scheduleInspectorCheck(delay=30000){
  clearTimeout(inspectorTimer);
  const panel=$('#inspector'),generation=sceneGeneration;
  const visible=()=>panel?.isConnected&&panel.classList.contains('inView')&&!document.hidden&&generation===sceneGeneration;
  if(!visible())return;
  const a=index[panel.dataset.id];
  const needsArt=()=>{
    const image=panel.querySelector('.scene')?.querySelector('img:not(.candidate,.coverPreview)');
    return !(image?.naturalWidth>=900&&image.naturalHeight>=720);
  };
  if(!needsArt())return;
  inspectorTimer=setTimeout(async()=>{
    if(!visible()||!needsArt())return;
    await upgradeInspector(a,panel,true);
    if(visible())scheduleInspectorCheck(Math.max(30000,Math.min(120000,delay*2)));
  },delay);
}
document.addEventListener('visibilitychange',()=>scheduleInspectorCheck(5000));

function inspectorTile(state){
  const row=[...document.querySelectorAll('.rail')].find(el=>el.dataset.strip===state.key);
  return row&&[...row.querySelectorAll('.entry')].find(el=>el.dataset.v===state.id);
}
function focusTile(selection){
  const entry=inspectorTile(selection);
  if(!entry)return;
  revealTile(entry);
  // Escape can give a clicked tile a keyboard ring without ever moving focus.
  // Reapply mouse focus only in that case and keep the tab order intact.
  if(selection.fromPointer&&entry===document.activeElement&&entry.matches(':focus-visible')){
    entry.blur();
    entry.focus({preventScroll:true,focusVisible:false});
  }else entry.focus({preventScroll:true});
  const bounds=entry.getBoundingClientRect();
  // Short windows intentionally show just the lower edge of the active row.
  // Preserve that position unless the header or viewport hides the entire tile.
  if(bounds.bottom<=$('header').offsetHeight||bounds.top>=innerHeight)
    entry.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
}
function focusInspector(action,value){
  const box=$('#inspector');
  if(!box)return;
  const control=[...box.querySelectorAll('[data-do]:not(:disabled)')].find(el=>
    el.dataset.do===action&&el.dataset.v===value);
  const target=control||box.querySelector('[aria-selected=true]');
  target.focus({preventScroll:true});
}
// A save can reorder a shelf, or remove it entirely when the last work is finished.
function captureInspector(){
  const {do:action,v:value}=document.activeElement.dataset;
  return {selection:{...inspector},top:$('#inspector').getBoundingClientRect().top,action,value};
}
function restoreInspector(before){
  if(!inspector)return;
  window.scrollBy(0,$('#inspector').getBoundingClientRect().top-before.top);
  focusInspector(before.action,before.value);
}
function revealTile(entry){
  const row=entry.closest('.rail');
  const {gutter,count,step}=railMetrics(row);
  const rect=entry.getBoundingClientRect(),bounds=row.getBoundingClientRect();
  // Scroll to a snap point. Aligning only the right edge can leave the tile
  // half outside the viewport when the row shows a fractional number of cards.
  if(rect.left<bounds.left+gutter-1)row.scrollLeft+=rect.left-bounds.left-gutter;
  else if(rect.right>bounds.right-gutter+1)row.scrollLeft+=rect.left-bounds.left-gutter-(count-1)*step;
}
function pointToTile(track){
  const entry=track.querySelector('[aria-expanded=true]');
  if(!entry)return;
  const r=entry.getBoundingClientRect(),bounds=track.getBoundingClientRect();
  const center=r.left+r.width/2-bounds.left;
  track.style.setProperty('--pointer',Math.max(16,Math.min(center,bounds.width-16))+'px');
  track.classList.toggle('beyond',r.right<bounds.left||r.left>bounds.right);
}
// Keep the slot at its full size until the last frame. Clip the panel and
// translate the neighbouring rows together, without laying out the page per frame.
let inspectorMotion;
window.matchMedia?.('(prefers-reduced-motion: reduce)').addEventListener?.('change',event=>{
  if(event.matches)finishInspectorMotion();
});
function finishInspectorMotion(shelf){
  if(!inspectorMotion)return;
  const {slot,clip,rows,from,to}=inspectorMotion;
  // A second click can reverse an unfinished reveal or close on this same row.
  const visible=shelf===slot.parentElement?from+(to-from)*(clip.effect.getComputedTiming().progress??0):undefined;
  inspectorMotion=null;
  clip.onfinish=clip.oncancel=null;
  clip.cancel();
  for(const row of rows)row.cancel();
  if(!to)slot.remove();
  return visible;
}
function moveInspector(slot,opening,target=scrollY,visible){
  const shelf=slot.parentElement,previous=finishInspectorMotion(shelf);
  const height=slot.getBoundingClientRect().height;
  const options=window.uiMotion?.expansion(opening);
  if(!height||!slot.animate||!options){
    if(!opening)slot.remove();
    return;
  }
  const from=Math.min(height,visible??previous??(opening?0:height)),to=opening?height:0;
  // Focus may have scrolled a partially hidden card out from under the header.
  // Start at its old screen position so a short window does not jump on Escape.
  const offset=opening?0:scrollY-target;
  // At the bottom of the page the browser will clamp scrollY when the slot
  // disappears. Move the preceding rows by that amount to avoid a final jump.
  const end=scrollY+innerHeight+height-document.documentElement.scrollHeight;
  const shift=opening?0:Math.min(scrollY,Math.max(0,end));
  const rows=[];
  const limit=innerHeight+height+Math.max(0,target-scrollY);
  for(let el=shelf.nextElementSibling;el&&el.getBoundingClientRect().top<limit;el=el.nextElementSibling){
    rows.push([el,offset+from-height,shift+to-height]);
  }
  for(let el=(shift||offset)&&shelf;el&&el.getBoundingClientRect().bottom>-Math.max(offset,shift);el=el.previousElementSibling){
    rows.push([el,offset,shift]);
  }
  const clip=slot.animate({clipPath:[from,to].map(h=>`inset(0 0 ${(1-h/height)*100}% 0)`)},options);
  const motions=rows.map(([el,y1,y2])=>el.animate({transform:[`translateY(${y1}px)`,`translateY(${y2}px)`]},options));
  inspectorMotion={slot,clip,rows:motions,from,to};
  clip.onfinish=clip.oncancel=finishInspectorMotion;
}
function discardInspector(animate=false,start=scrollY){
  stopInspectorChecks();
  const entry=inspector&&inspectorTile(inspector);
  if(entry){
    entry.setAttribute('aria-expanded','false');
    entry.removeAttribute('aria-controls');
    entry.closest('.filmTrack').classList.remove('isOpen','beyond');
  }
  const slot=$('#inspector')?.parentElement;
  inspector=null;
  if(!slot)return;
  if(!animate){
    finishInspectorMotion();
    return slot.remove();
  }
  slot.inert=true;
  slot.firstElementChild.removeAttribute('id');
  moveInspector(slot,false,start);
}
function returnToShelf(){
  const selection=inspector,start=scrollY;
  // Stop a still-running open scroll, but keep the user's current viewport.
  window.scrollTo({top:start,behavior:'instant'});
  focusTile(selection);
  discardInspector(true,start);
  syncURL();
}
function inspectTile(entry,tab='overview',fromPointer=false){
  if(inspectorBack)return;
  if(undo)delete undo.origin;
  const key=entry.closest('.rail').dataset.strip,id=entry.dataset.v;
  if(inspector?.key===key&&inspector.id===id){
    if(tab==='progress'&&inspector.tab!==tab)return showInspectorTab(tab);
    return closeInspector();
  }
  const first=!inspector,sameRow=inspector?.key===key;
  const before=entry.getBoundingClientRect().top;
  hidePreview();
  const visible=finishInspectorMotion(entry.closest('.shelf'));
  if(first)syncURL();
  else discardInspector();
  inspector={key,id,tab,fromPointer};
  mountInspector(true);
  const panel=$('#inspector'),head=$('header').offsetHeight;
  // If a previous panel was above the clicked row, compensate for its removal
  // before painting. Scroll only as far as needed to see the new panel.
  const tile=entry.getBoundingClientRect(),bounds=panel.getBoundingClientRect();
  const start=scrollY+tile.top-before;
  const minTop=scrollY+tile.top-head-12;
  const fit=scrollY+bounds.bottom-innerHeight+10;
  const target=Math.max(0,Math.min(scrollY+tile.bottom-head-32,Math.max(fit,Math.min(start,minTop))));
  if(!sameRow||visible!==undefined)moveInspector(panel.parentElement,true,target,visible);
  if(Math.abs(start-scrollY)>1)window.scrollTo({top:start,behavior:'instant'});
  const state={...routeState(),fromApp:true,scroll:target};
  if(first)history.pushState(state,'',url());
  else history.replaceState(state,'',url());
  if(Math.abs(scrollY-target)>1)window.scrollTo({top:target,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
}
function closeInspector(){
  if(!inspector||inspectorBack)return;
  // Capture the last selected title and scroll offsets for browser Forward.
  syncURL();
  inspectorBack=true;
  history.back();
}
function mountInspector(entering=false){
  const entry=inspectorTile(inspector);
  if(!entry){inspector=null;return}
  const a=index[inspector.id],track=entry.closest('.filmTrack');
  entry.setAttribute('aria-expanded','true');
  entry.setAttribute('aria-controls','inspector');
  track.classList.add('isOpen');
  revealTile(entry);
  pointToTile(track);
  track.insertAdjacentHTML('afterend',`<div class="inspectorSlot"><section id="inspector" class="inspector" ${artDirection(a)} aria-label="${esc(a.title)}">
    ${inspectorArt(a)}
    ${btn('collapse','',icon('x',27),'closeInspector','收起作品预览')}
    <div class="inspectorBody" id="shelfContent" role="tabpanel"></div>
    <div class="shelfNav">
      <div role="tablist" aria-label="作品内容">${Object.entries(shelfTabs).map(([key,name])=>
        `<button role="tab" id="shelf-${key}" type="button" data-do="shelfTab" data-v="${key}" aria-controls="shelfContent">${name}</button>`
      ).join('')}</div>
      <a data-do="open" data-v="${a.id}" href="${detailURL(a)}">完整详情 ${icon('chevron-right',16)}</a>
    </div>
  </section></div>`);
  const panel=$('#inspector');
  if(entering)panel.classList.add('entering');
  upgradeInspector(a,panel);
  if(panel.isConnected)inspectorObserver.observe(panel);
  showInspectorTab(inspector.tab,false);
}
function showInspectorTab(tab,sync=true){
  const a=index[inspector.id],box=$('#inspector');
  const move=sync?window.uiMotion?.track(box.querySelector('.shelfNav')):null;
  inspector.tab=tab;
  box.dataset.tab=tab;
  for(const button of box.querySelectorAll('[role=tab]')){
    const active=tab===button.dataset.v;
    button.setAttribute('aria-selected',String(active));
    button.tabIndex=active?0:-1;
  }
  $('#shelfContent').setAttribute('aria-labelledby','shelf-'+tab);
  paintInspector(a);
  move?.($('#shelfContent'));
  if(sync)syncURL();
  if(tab==='similar')part(a,'subjects');
  if(tab==='credits'){
    part(a,'characters');
    if(!detailParts.get(a.id)?.subject?.staff?.length)part(a,'persons');
  }
  part(a,'subject');
}
function refreshInspector(a,partName){
  if(a.id!==inspector?.id||!$('#inspector'))return;
  const tab=inspector.tab;
  if(partName==='subject'){
    $('#inspector').setAttribute('aria-label',a.title);
    const image=$('#inspector .scene.fromPoster');
    if(image&&!image.querySelector('img')&&coverURL(a,false,'scene'))image.innerHTML=poster(a,'scene');
  }
  if(partName==='subject'||partName==='persons'||tab==='similar'&&partName==='subjects'||tab==='credits'&&['characters','retry'].includes(partName)){
    paintInspector(a);
  }
}
function paintInspector(a){
  const body=$('#shelfContent'),tab=inspector.tab;
  const focus=body.contains(document.activeElement)?document.activeElement:null;
  const range=inspector.range;
  if(tab==='overview'){
    const studio=studioLinks(a),tags=displayTags(a).slice(0,4);
    const row=tags.map(t=>tagLink(t)).join('');
    const desc=story(a);
    body.innerHTML=`<div class="filmCopy">${formatLine(a)}${filmTitle(a,'h2',true)}${filmMeta(a,false)}
      ${desc?'<p>'+esc(desc)+'</p>':''}
      ${filmActions(a)}
      <div class="filmFacts">
        ${studio?'<div><span>制作</span><b>'+studio+'</b></div>':''}
        ${row?'<div><span>类型</span><div>'+row+'</div></div>':''}
      </div></div>`;
  }else{
    const title=`<h2 class="shelfTitle">${titleLink(a,esc(a.title))}</h2>`;
    if(tab==='progress')body.innerHTML=`<div class="shelfRecord">${progressPanel(a,title)}</div>`;
    if(tab==='similar')body.innerHTML=shelfRecommendations(a);
    if(tab==='credits')body.innerHTML=`<div class="shelfCredits">${title}${shelfCredits(a)}${detailNotice(a)}</div>`;
  }
  restoreEpisodeRange(a,range);
  if(focus){
    const next=[...body.querySelectorAll('button,a,select')].find(el=>el.tagName===focus.tagName&&
      el.dataset.do===focus.dataset.do&&el.dataset.v===focus.dataset.v);
    next?.focus({preventScroll:true});
  }
}
function shelfCredits(a){
  const info=detailParts.get(a.id)||{};
  const cast=info.characters||[],studio=studioLinks(a);
  const rows=[
    ['原名',a.jp!==a.title?a.jp:a.roman],['首播',a.date],['制作',studio,true],
    ...staffCredits(info).filter(([role])=>role!=='动画制作').slice(0,3),
    ['配音',cast.map(c=>c.cast).filter(Boolean).slice(0,6).join('、')]
  ];
  return `<dl>${rows.filter(([,value])=>value).map(([key,value,isStudio])=>'<div><dt>'+esc(key)+'</dt><dd>'+(isStudio?studio:esc(value))+'</dd></div>').join('')}</dl>
    ${/^\d+$/.test(a.id)?'<a href="https://bgm.tv/subject/'+a.id+'" target="_blank" rel="noreferrer">Bangumi 条目 '+icon('external-link',14)+'</a>':''}`;
}
function recommendations(a,related=relatedWorks(a),tags=displayTags(a)){
  // Only fill gaps with items sharing a genre. Never label guesses as sequels.
  const limit=5-related.length;
  if(limit<=0||!tags.length)return related.slice(0,5);
  const best=[];
  for(const item of all){
    if(item===a||related.includes(item))continue;
    let count=0;
    for(const tag of item.tags)if(tags.includes(tag))count++;
    if(!count||!choose(item))continue;
    // Keep only the few matches that can appear on the shelf.
    const pos=best.findIndex(x=>count>x.count||count===x.count&&ranked(item,x.item)<0);
    if(pos<0&&best.length===limit)continue;
    best.splice(pos<0?best.length:pos,0,{item,count});
    if(best.length>limit)best.pop();
  }
  return related.concat(best.map(x=>x.item));
}
function shelfRecommendations(a){
  const linked=relatedWorks(a),tags=displayTags(a),picks=recommendations(a,linked,tags);
  const items=picks.map(x=>`<a href="${detailURL(x)}" data-do="open" data-v="${x.id}">
    <div class="mini">${poster(x,'preview')}</div><b>${esc(x.title)}</b>
    <span>${linked.includes(x)?'关联作品':esc(x.tags.find(t=>tags.includes(t)))} · ${x.year}</span>
  </a>`).join('');
  return `<div class="filmPicks">${items||'<p>暂无关联或同题材作品</p>'+btn('nav','browse','浏览全部番剧','secondary')}</div>`;
}
document.addEventListener('keydown',e=>{
  if(e.defaultPrevented||!inspector||modal.open||resourceModal.open||e.isComposing||e.metaKey||e.ctrlKey||e.altKey)return;
  if(e.key==='Tab'){
    if(!e.shiftKey&&e.target.matches('.film .entry[aria-expanded=true]')){
      e.preventDefault();
      $('#inspector .closeInspector').focus({preventScroll:true});
    }else if(e.shiftKey&&e.target.matches('.closeInspector')){
      e.preventDefault();
      inspector.fromPointer=false;
      focusTile(inspector);
    }
    return;
  }
  if(e.key==='Escape'&&e.target!==$('#query')&&preview.hidden&&!$('.periodMenu:not([hidden])')){
    e.preventDefault();closeInspector();return;
  }
  const button=e.target.closest('#inspector [role=tab]');
  if(!button||!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
  e.preventDefault();
  const keys=Object.keys(shelfTabs);
  const pos=keys.indexOf(button.dataset.v)+(e.key==='ArrowRight'?1:-1);
  const tab=e.key==='Home'?keys[0]:e.key==='End'?keys.at(-1):keys[(pos+keys.length)%keys.length];
  showInspectorTab(tab);
  $('#shelf-'+tab).focus({preventScroll:true});
});
