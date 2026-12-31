'use strict';
let now=new Date(), currentYear=now.getFullYear(), currentQ=Math.floor(now.getMonth()/3), today=now.getDay()||7;
const weekdays=['星期一','星期二','星期三','星期四','星期五','星期六','星期日'];
const paths={home:'/',atlas:'/season',schedule:'/schedule',movies:'/movies',browse:'/browse',library:'/library',stats:'/stats'};
const banners=['567896','555605','568244','400602','420628','411427','639938'];
const heroText={
  '639938':'乔尼和杰洛要横穿约 750 英里的沙漠。接连发生的怪事，似乎都与一片叫「恶魔的手掌」的险地有关。',
  '567896':'阿斯塔和魔法骑士们潜入黑桃王国，试图救出被俘的团长们。在新的战场上，他和尤诺再次向魔法帝的目标迈进。',
  '555605':'站在职业足球的门槛前，青井苇人开始从边后卫的位置重新理解整片球场。',
  '568244':'宫廷深处又起波澜。凭借对药草和毒物的了解，猫猫继续追索那些不合常理的细节。',
  '393010':'君塚君彦曾跟随名侦探希耶丝塔周游世界。名侦探离去后，新的相遇让他重新踏上寻找真相的旅程。'
};
const detailParts=new Map();
let full=false,channel=today,onlyMine=false,singleDay=false,activeId='',section='overview',menuYear=currentYear,heroItems=[],hoverTimer;
const seasonTitle=()=>year+' 年'+(q<0?'全年':seasons[q]);
const isCurrent=()=>year===currentYear&&q===currentQ;
const detailURL=a=>'/anime/'+(a.aid&&byAid.get(a.aid)===a?a.aid:'bgm-'+a.id);
const byAid=new Map();
const inSeason=a=>a.year===year&&(q<0||a.q===q);
const watched=a=>records[a.id]?.status;
function choose(a){
  if(watched(a))return true;
  if(a.type==='剧场版'||a.type==='OVA')return a.mikan||a.yuc||a.votes>=50||a.related.length>0||a.mid||a.tags.length>=2;
  if(a.yuc&&a.mikan)return true;
  if(a.votes>=150)return true;
  if(a.votes>0&&a.votes<20&&!a.yuc)return false;
  if(a.yuc||a.mikan)return true;
  return a.year<2017||!!(a.mid&&a.tags.length>=2&&a.eps>=6);
}
function weight(a){
  return (a.yuc?40:0)+(a.mikan?35:0)+(a.mid?6:0)+(a.initialScore||0)*4+
    Math.log(1+(a.initialVotes||0))*6+Math.min(a.related.length,8)+Math.min(a.tags.length,4)+(a.type==='TV'?3:0);
}
// Keep list order stable while individual cards fetch live scores.
function indexRanking(a){
  a.initialScore=a.score;
  a.initialVotes=a.votes;
  a.initialWeight=weight(a);
}
function ranked(a,b){return b.initialWeight-a.initialWeight||a.rank-b.rank||b.date.localeCompare(a.date)||a.id.localeCompare(b.id)}
function period(){
  return `<div class="seasonSelect">${btn('period','',icon('calendar-days',17)+seasonTitle()+icon('chevron-down',15),'periodButton')}
  <div class="periodMenu" hidden><div class="decade">${Array.from({length:10},(_,i)=>currentYear-i).map(y=>btn('pickYear',y,y+icon('chevron-right',14),y===year?'current':'')).join('')}</div><div class="quarters"></div></div></div>`;
}
function fillQuarters(y){
  const changed=menuYear!==y;
  menuYear=y;
  for(const b of document.querySelectorAll('.decade button'))b.classList.toggle('focus',+b.dataset.v===y);
  $('.quarters').innerHTML='<b>'+y+' 年</b>'+[3,2,1,0].map(n=>btn('pickSeason',n,icon(seasonsIcons[n],16)+seasons[n]+'番组',year===y&&q===n?'active':'')).join('')+btn('pickSeason',-1,icon('layout-grid',16)+'全年',year===y&&q===-1?'active':'');
  if(changed)window.uiMotion?.enter($('.quarters'));
}
function changePeriod(y,n){
  if(undo)delete undo.origin;
  if(inspector)discardInspector();
  year=y;q=n;hero=0;resetResults();prefs();refreshView('period');window.scrollTo(0,0);syncURL();
}
function filterToggle(){
  return `<div class="seg">${choiceButton('curate',0,'精选',!full)}${choiceButton('curate',1,'全部收录',full)}</div>`;
}
function toolbarHeading(){
  if(page==='movies')return `<div class="pageTop movieHeading"><h2>剧场版 <small>共 ${visible.length} 部</small></h2>
    <label class="picker movieQuality" title="调整全站封面画质">${icon('settings-2',16)}${coverModes[coverMode]}${icon('chevron-down',13)}
      <select id="movieQuality" aria-label="全站封面画质">${options(coverModes,coverMode)}</select></label>${toolbar()}</div>`;
  return `<div class="pageTop"><h2>季度番剧</h2>${period()}${filterToggle()}</div>
    <div class="bar seasonBar"><div class="tabs">${['',...formats].map(t=>choiceButton('format',t,t||'全部类型',type===t)).join('')}</div>${toolbar()}</div>
    <div class="guide shareGuide"><span>${visible.length} 部 · ${full?'展示该时段的所有收录':year<2019||year===2019&&q!==3?'参考蜜柑、Bangumi 与番剧关联信息':'参考 Yuc、蜜柑与 Bangumi 的收录和评价人数'}</span>${shareButton('season','分享追番')}</div>`;
}
const formats=['TV','ONA','OVA','剧场版'];
let foldPreference,browseStudio='';
try{
  const saved=localStorage.getItem('foldFilters');
  if(saved!==null)foldPreference=saved==='1';
}catch{}
// Leave room for results above the mobile keyboard until the user chooses a layout.
const foldFilters=()=>foldPreference??!!query.trim();
// The years and the most used topics share columns. Every other topic remains searchable.
const quickTopics='搞笑 恋爱 奇幻 战斗 校园 日常 百合 治愈 异世界 科幻 热血 悬疑 青春 音乐 冒险 后宫 运动 推理 机战'.split(' ');
function browseSlots(){
  if(!window.matchMedia?.('(min-width:761px) and (pointer:fine)').matches)return 0;
  const width=window.innerWidth;
  return width>=1600?19:width>=1400?16:width>=1220?14:width>=1000?12:8;
}
function browseHeading(){
  const filtersFolded=foldFilters();
  const slots=browseSlots();
  const paired=slots>=12&&detailTagGroups.has('原作来源')&&detailTagGroups.has('受众');
  function choice(action,value,text,active){
    return `<button type="button" data-do="${action}" data-v="${esc(value)}" aria-pressed="${active}">${esc(text)}</button>`;
  }
  function row(label,action,items,selected,extra='',side=''){
    return `<div class="facet${paired&&side?' '+side:''}" role="group" aria-label="${label}"><b>${label}</b><div>
      ${choice(action,'','全部',!selected.length)}
      ${items.map(t=>choice(action,t,action==='state'?states[t]||'未标记':t,selected.includes(t))).join('')}${extra}
    </div></div>`;
  }
  const recent=years.slice(0,slots||8).map(String);
  const older=browseYear&&!recent.includes(browseYear);
  const yearPicker=`<label class="picker ${older?'picked':''}">${older?browseYear+' 年':'更多年份'}${icon('chevron-down',14)}
    <select id="browseYear" aria-label="选择年份"><option value="">全部年份</option>${years.map(y=>`<option value="${y}" ${browseYear===String(y)?'selected':''}>${y} 年</option>`).join('')}</select></label>`;
  const applied=[
    ['clearStudio','',browseStudio],
    ['format','',type],['year','',browseYear&&browseYear+' 年'],
    ...selectedTags.map(t=>['tag',t,t]),['state','',states[status]||(status==='none'?'未标记':'')]
  ].filter(([, ,label])=>label);
  const chips=applied.map(([action,value,label])=>btn(action,value,esc(label)+icon('x',13),'applied','取消筛选「'+label+'」')).join('');
  const moreTags=detailTagNames.size?`<button type="button" class="moreTags" data-do="detailTags" aria-haspopup="dialog"
    title="浏览 ${detailTagNames.size} 个标签">详细标签${icon('chevron-down',14)}</button>`:'';
  const quick=slots&&detailTagNames.size?[...new Set([...quickTopics,...tagNames])]
    .filter(t=>detailTagNames.has(t)||tagNames.includes(t)).slice(0,slots):tagNames;
  const topics=selectedTags.filter(t=>!slots||!tagFacets.has(t));
  const extraTags=topics.filter(t=>!quick.includes(t)).map(t=>choice('tag',t,t,true)).join('');
  function category(label,group,action,side,max){
    const items=detailTagGroups.get(group);
    if(!slots||!items)return '';
    const picked=selectedTags.filter(t=>tagFacets.get(t)===action);
    // Keep a less common selection visible when a window gets narrower.
    const shown=items.slice(0,max);
    for(const tag of picked)if(!shown.includes(tag))shown[shown.length-1]=tag;
    return row(label,action,shown,picked,'',side);
  }
  const stateRow=row('状态','state',['none',...Object.keys(states)],[status].filter(Boolean),'','facetRight');
  const grid=slots?` style="--tracks:${slots+2};--split:${Math.floor((slots+2)/2)+1}"`:'';
  return `<div class="pageTop browseTop"><h2>全部番剧</h2>
    ${query.trim()&&!chips?btn('clearSearch','',icon('x',15)+'清空搜索','plain'):btn('resetBrowse','',icon('rotate-ccw',15)+'重置筛选','plain')}
    <button type="button" class="facetSwitch" data-do="foldFilters" aria-controls="browseFilters" aria-expanded="${!filtersFolded}">
      ${icon('sliders-horizontal',15)}<span>${filtersFolded?'展开':'收起'}筛选</span>${icon('chevron-down',14)}</button></div>
    ${chips?`<div class="appliedFilters" ${filtersFolded?'':'hidden'}>${chips}</div>`:''}
    <section id="browseFilters" class="facets" aria-label="筛选番剧" data-slots="${slots}"${grid} ${filtersFolded?'hidden':''}>
      ${browseStudio?'<div class="facet"><b>制作</b><div>'+btn('clearStudio','',esc(browseStudio)+icon('x',14),'studioFilter','取消制作公司筛选')+'</div></div>':''}
      ${row('类型','format',formats,[type].filter(Boolean),'','facetLeft')}
      ${paired?stateRow:''}
      ${category('来源','原作来源','sourceTag','facetLeft',slots===12?5:6)}
      ${category('受众','受众','audienceTag','facetRight',5)}
      ${row('年份','year',recent,[browseYear].filter(Boolean),yearPicker)}
      ${row('标签','tag',quick,topics,moreTags+(extraTags?'<span class="extraTags">'+extraTags+'</span>':''))}
      ${paired?'':stateRow}
    </section>
    <div class="bar browseResults"><div aria-live="polite">${query.trim()?`<span>“${esc(query.trim())}”</span> · `:''}共 <strong>${visible.length.toLocaleString()}</strong> 部
      <small>${filterHint()}</small></div>${toolbar()}</div>`;
}
function filterHint(){
  const topics=browseSlots()?selectedTags.filter(t=>!tagFacets.has(t)):selectedTags;
  return topics.length>1?'同时包含所选标签':foldFilters()?'':'标签可多选';
}
function toggleBrowseFilters(button){
  hidePreview();
  const filtersFolded=!foldFilters();
  foldPreference=filtersFolded;
  try{localStorage.setItem('foldFilters',filtersFolded?'1':'0')}catch{}
  button.setAttribute('aria-expanded',String(!filtersFolded));
  button.querySelector('span').textContent=filtersFolded?'展开筛选':'收起筛选';
  $('.browseResults small').textContent=filterHint();
  const filters=$('#browseFilters'),chips=$('.appliedFilters');
  for(const panel of [filters,chips]){
    if(!panel)continue;
    panel.classList.add('foldable');
    panel.hidden=panel.inert=panel===filters?filtersFolded:!filtersFolded;
  }
}
let expandedCards=false;
try{expandedCards=localStorage.getItem('cardView')==='wide'}catch{}
// Alternate credits found in the catalogue and Bangumi. Match whole names only.
const studioAliases=new Map();
for(const [key,...names] of [
  ['kyotoanimation','京都アニメーション','京都动画','京阿尼','京アニ','kyoani'],
  ['toeianimation','東映アニメーション','東映動画','东映动画','东映'],['sunrise','サンライズ','日本サンライズ'],
  ['dogakobo','動画工房','动画工房'],['bones','ボンズ','骨头社'],['madhouse','マッドハウス'],
  ['studiodeen','スタジオディーン'],['pierrot','studiopierrot','スタジオぴえろ','studioぴえろ','ぴえろ'],
  ['studiogokumi','studio五組','studio五组'],['brainsbase',"brain'sbase",'ブレインズ・ベース'],
  ['shineianimation','shin-eianimation','shin-ei','シンエイ動画'],['tmsentertainment','トムス・エンタテインメント','tms'],
  ['ashiproductions','葦プロダクション','苇production','productionreed','プロダクション リード'],['nipponanimation','日本アニメーション'],
  ['tatsunokoproduction','タツノコプロ'],['ajiado','ajia-do','亜細亜堂'],['beetrain','beetrainproductions'],
  ['8bit','8-bit','8bitcorp','エイトビット'],['lidenfilms','ライデンフィルム'],['a-1pictures','a1pictures'],
  ['lerche','ラルケ'],['actas','アクタス'],['bridge','ブリッジ'],['ufotable','ユーフォーテーブル','飞碟社'],
  ['aic','animeinternational'],['bnpictures','bandainamcopictures'],['studiopalette','studioぱれっと'],
  ['studiomassket','スタジオマスケット'],['akatsukimediastudio','アカツキメディアスタジオ'],['studioelle','スタジオエル'],
  ['dle','ディー・エル・イー'],['olm','オー・エル・エム'],['3xcube','3×cube'],['studiohibari','スタジオ雲雀','Studio云雀'],
  ['smde','小学館ミュージック&デジタルエンタテイメント','shogakukan music & digital entertainment','shougakukan music & digital entertainment'],
  ['satelight','サテライト'],['passione','パッショーネ'],['studiocolorido','スタジオコロリド'],['nomad','ノーマッド'],
  ['tezukaproductions','手塚プロダクション'],['fanworks','ファンワークス'],['studiocomet','スタジオコメット'],
  ['magicbus','マジックバス'],['sanzigen','サンジゲン'],['studiopuyukai','スタジオぷYUKAI'],['tnk','ティー・エヌ・ケー'],
  ['grouptac','グループ・タック'],['mushiproduction','虫プロダクション','虫Production'],['asahiproduction','旭プロダクション'],
  ['gallop','ぎゃろっぷ','スタジオぎゃろっぷ','StudioGallop'],['zero-g','ゼロジー'],['polygonpictures','ポリゴン・ピクチュアズ'],
  ['sciencesaru','サイエンスSARU'],['studioghibli','スタジオジブリ','吉卜力'],['studiokai','スタジオKAI'],
  ['arvoanimation','アルボアニメーション'],['signalmd','シグナル・エムディ'],['lay-duce','レイ・デュース'],
  ['w-toonstudio','ダブトゥーンスタジオ'],['halfilmmaker','ハルフィルムメーカー'],['shirogumi','白組']
])for(const name of names)studioAliases.set(normalizeStudio(name),key);
const studioCache=new Map(),knownStudios=new Set();
function normalizeStudio(value){
  return value.normalize('NFKC').trim().toLowerCase()
    .replace(/^(?:株式会社|有限会社|アニメーション制作\s*:\s*)/,'')
    .replace(/\s*[(\[〔].*$/,'').replace(/[,\s]+(?:co\.?[\s,]*)?(?:ltd|inc|k\.?k)\.?$/,'')
    .replace(/^olm\s+(?:division\s*\d+|team\s+[a-z]+)$/,'olm')
    .replace(/[.\s・]/g,'').replace(/[’‘`]/g,"'").replaceAll('ō','o').replaceAll('é','e');
}
function studioKey(value){
  const key=normalizeStudio(value);
  return studioAliases.get(key)||key;
}
function studioParts(source=''){
  if(!studioCache.has(source)){
    const parts=new Map();
    // Don't split company names like 3×Cube or notes such as (Death / Rebirth).
    const names=source.replace(/\bn\/a\b/gi,'').split(/(?:[、/／→]|(?<!3)×|\s[xX+＋]\s)(?![^()（）]*[)）])/);
    for(const raw of names){
      const name=raw.trim(),key=studioKey(name);
      if(/[\p{L}\d]/u.test(key)&&key!=='无表记'&&!parts.has(key))parts.set(key,name);
    }
    studioCache.set(source,parts);
  }
  return studioCache.get(source);
}
function creditParts(source){
  // The middle dot and ampersand can also belong to a single name (A・C・G・T,
  // DONGWOO A&E). Split them only between independently credited studios.
  if(!/[・&＆+＋]/.test(source))return studioParts(source);
  const parts=new Map();
  for(const [key,name] of studioParts(source)){
    const names=name.split(/[・＆＋]|[&+](?![A-Z]\b)/).map(s=>s.trim());
    if(names.length>1&&names.every(n=>knownStudios.has(studioKey(n)))){
      for(const n of names)parts.set(studioKey(n),n);
    }else parts.set(key,name);
  }
  return parts;
}
function animationCredit(a){
  const info=detailParts.get(a.id);
  return info?.subject?.staff?.filter(([role])=>role==='动画制作').map(([,name])=>name).join(' / ')||
    info?.persons?.filter(p=>p.role==='动画制作').map(p=>p.name).join(' / ')||a.animationStudio||'';
}
function indexStudios(a){
  for(const source of [a.studio,animationCredit(a)]){
    for(const key of studioParts(source).keys())if(key.length>1&&/\p{L}/u.test(key))knownStudios.add(key);
  }
}
function subjectTags(a){
  const tags=detailParts.get(a.id)?.subject?.tags;
  return tags?.length?tags:a.subjectTags||[];
}
// Keep the discovery index separate from the genres used for ranking and card layout.
const detailTagGroups=new Map(),detailTagNames=new Set(),tagFacets=new Map(),tagAliases=new Map();
const canonicalTag=t=>tagAliases.get(t)||t;
function indexDetailTags(groups){
  if(!recordMap(groups))return;
  for(const [label,entries] of Object.entries(groups)){
    if(label.startsWith('_')||!recordMap(entries))continue;
    const names=[];
    const facet=label==='原作来源'?'sourceTag':label==='受众'?'audienceTag':'';
    for(const [tag,ids] of Object.entries(entries)){
      if(!Array.isArray(ids)||!tag.trim()||detailTagNames.has(tag))continue;
      names.push(tag);
      detailTagNames.add(tag);
      if(facet)tagFacets.set(tag,facet);
      for(const id of ids)if(Object.hasOwn(index,id))(index[id].detailTags??=[]).push(tag);
    }
    if(names.length)detailTagGroups.set(label,names);
  }
  if(recordMap(groups._aliases))for(const [alias,tag] of Object.entries(groups._aliases)){
    if(detailTagNames.has(tag)&&!detailTagNames.has(alias))tagAliases.set(alias,tag);
  }
  if(recordMap(groups._bangumi))for(const [id,tags] of Object.entries(groups._bangumi)){
    if(Object.hasOwn(index,id)&&Array.isArray(tags))index[id].bangumiTags=tags.filter(t=>detailTagNames.has(t));
  }
}
function changeTags(tags,value,action=tagFacets.get(value)||'tag'){
  if(value&&tags.includes(value))return tags.filter(t=>t!==value);
  if(value&&action==='tag')return [...tags,value];
  const position=tags.findIndex(t=>tagFacets.get(t)===action);
  const remaining=tags.filter(t=>(tagFacets.get(t)||'tag')!==action);
  if(value)remaining.splice(position<0?remaining.length:position,0,value);
  return remaining;
}
const liveTagCache=new WeakMap();
function liveTags(a){
  const tags=subjectTags(a);
  if(!tags.length||!detailTagNames.size)return tags;
  const cached=liveTagCache.get(a);
  if(cached?.source===tags&&cached.length===tags.length&&cached.index===a.detailTags)return cached.names;
  // An explicit source or audience wins over conflicting user tags. A more
  // specific light novel tag is compatible with the broader novel category.
  const names=tags.map(canonicalTag).filter(t=>{
    const facet=tagFacets.get(t);
    return !facet||!a.detailTags||a.detailTags.includes(t)||
      t==='轻小说改'&&a.detailTags.includes('小说改')||!a.detailTags.some(n=>tagFacets.get(n)===facet);
  });
  if(names.includes('轻小说改')&&!names.includes('小说改'))names.push('小说改');
  liveTagCache.set(a,{source:tags,length:tags.length,index:a.detailTags,names});
  return names;
}
function hasTag(a,tag){
  return a.tags.includes(tag)||!!a.detailTags?.includes(tag)||liveTags(a).includes(tag);
}
function browseTags(tags=[]){
  const requested=[...new Set(tags.map(canonicalTag))].filter(t=>t.trim());
  // Keep the common genre row compact. Extra tags can come from cached or
  // just-loaded details and should survive a direct link or a reload.
  if(requested.every(t=>tagNames.includes(t)||detailTagNames.has(t)))return requested;
  const known=new Set([...tagNames,...detailTagNames]);
  for(const a of all)for(const t of subjectTags(a))known.add(t);
  return requested.filter(t=>known.has(t));
}
// Several sources can list the same tag. Count it once per title without
// creating a separate Set for every title in the catalog.
function addTitleTags(tallies,tags,row,missing){
  if(!tags)return;
  for(const tag of tags){
    const tally=tallies.get(tag);
    if(tally?.last===row||missing&&tagFacets.get(tag)!==missing)continue;
    if(tally){tally.last=row;tally.count++}
    else if(detailTagNames.has(tag))tallies.set(tag,{last:row,count:1});
  }
}
function tagCounts(tallies){
  return new Map(Array.from(tallies,([tag,tally])=>[tag,tally.count]));
}
function previewTagsForSelection(pool,picked){
  const tallies=new Map();
  let total=0,row=0;
  titles:for(const a of pool){
    row++;
    // Source and audience switch in place. Other topics are always intersections.
    let missing='';
    for(const tag of picked){
      if(hasTag(a,tag))continue;
      const facet=tagFacets.get(tag);
      if(!facet||missing&&missing!==facet)continue titles;
      missing=facet;
    }
    if(!missing)total++;
    addTitleTags(tallies,a.detailTags,row,missing);
    addTitleTags(tallies,liveTags(a),row,missing);
    addTitleTags(tallies,a.tags,row,missing);
  }
  return {total,counts:tagCounts(tallies)};
}
// Rank by the number of distinct titles marked on Bangumi. Only the match
// counts change while picking, so the choices stay in place under the pointer.
function popularTags(pool){
  const tallies=new Map();
  let row=0;
  for(const a of pool)addTitleTags(tallies,a.bangumiTags,row++);
  const counts=tallies.size?tagCounts(tallies):previewTagsForSelection(pool,[]).counts;
  return [...detailTagNames].filter(tag=>counts.has(tag)).sort((a,b)=>counts.get(b)-counts.get(a)).slice(0,20);
}
const tagTerm=text=>text.normalize('NFKC').trim().toLowerCase();
function searchTags(term){
  const matches=new Set();
  for(const [alias,tag] of tagAliases)if(tagTerm(alias).includes(term))matches.add(tag);
  for(const [group,tags] of detailTagGroups){
    const groupMatch=tagTerm(group).includes(term);
    for(const tag of tags)if(groupMatch||tagTerm(tag).includes(term))matches.add(tag);
  }
  return [...matches];
}
function openTagPicker(){
  hidePreview();
  const pool=filteredTitles([]),popular=popularTags(pool);
  let picked=[...selectedTags],mode='popular';
  const current=[...detailTagGroups].find(([,tags])=>tags.includes(picked.at(-1)));
  let group=current?.[0]||(detailTagGroups.has('基础题材')?'基础题材':detailTagGroups.keys().next().value);
  const groups=[...detailTagGroups.keys()].map(name=>
    `<button type="button" data-group="${esc(name)}">${esc(name)}</button>`).join('');
  popup('详细标签',`<div class="tagChooser">
    <div class="tagBar">
      <div class="tabs" role="group" aria-label="标签浏览方式">
        <button type="button" data-mode="popular" title="按本地番剧的 Bangumi 标签出现频次排列">热门标签</button>
        <button type="button" data-mode="category">分类标签</button>
      </div>
      <small class="tagCount" aria-live="polite"></small>
    </div>
    <div class="tagPane">
      <div class="tagCategories" role="group" aria-label="选择分类" hidden>${groups}</div>
      <div class="tagOptions" role="group"></div>
      <div class="tagEmpty" hidden></div>
    </div>
    <div class="tagFooter">
      <div class="tagSelection"></div><button type="button" class="plain clearTags">清空标签</button>
      <button type="button" class="primary applyTags" aria-live="polite"></button>
    </div></div>`,'tagDialog',modal,`<label class="tagSearch">${icon('search',16)}
      <input type="search" id="tagQuery" aria-label="搜索标签、别名或分类" placeholder="搜索全部 ${detailTagNames.size} 个标签" autocomplete="off" autofocus></label>`);
  const body=$('.tagChooser'),search=$('#tagQuery'),apply=body.querySelector('.applyTags');
  const pane=body.querySelector('.tagPane'),options=body.querySelector('.tagOptions');
  const categories=body.querySelector('.tagCategories'),empty=body.querySelector('.tagEmpty');
  let preview=previewTagsForSelection(pool,picked);
  function paintCounts(){
    for(const button of options.querySelectorAll('button')){
      const tag=button.dataset.pick,count=preview.counts.get(tag)||0,active=picked.includes(tag);
      button.setAttribute('aria-pressed',String(active));
      button.disabled=!active&&!count;
      button.querySelector('small').textContent=count.toLocaleString();
      button.title=active?'取消「'+tag+'」':count?'匹配 '+count.toLocaleString()+' 部':'当前条件下没有匹配的番剧';
    }
  }
  function showOptions(){
    const term=tagTerm(search.value);
    const view=term?'search':mode;
    const tags=term?searchTags(term):mode==='popular'?popular:detailTagGroups.get(group)||[];
    for(const button of body.querySelectorAll('[data-mode]')){
      const active=button.dataset.mode===view;
      button.classList.toggle('active',active);
      button.setAttribute('aria-pressed',String(active));
    }
    categories.hidden=view!=='category';
    for(const button of categories.children)button.setAttribute('aria-pressed',String(button.dataset.group===group));
    body.querySelector('.tagCount').textContent=(term?'找到 '+tags.length+' 个标签 · ':'')+'数字表示匹配的番剧数';
    pane.dataset.view=view;
    options.setAttribute('aria-label',term?'搜索结果':view==='popular'?'热门标签':group);
    options.innerHTML=tags.map(t=>`<button type="button" data-pick="${esc(t)}">${esc(t)}<small></small></button>`).join('');
    empty.hidden=tags.length>0;
    empty.textContent=term?'没有找到这个标签，试试其他名称或分类':'当前筛选条件下暂无热门标签';
    pane.scrollTop=0;
    paintCounts();
  }
  function paintSelection(){
    body.querySelector('.tagSelection').innerHTML=picked.length?picked.map(t=>
      `<button type="button" class="applied" data-pick="${esc(t)}" aria-label="取消标签「${esc(t)}」">${esc(t)}${icon('x',13)}</button>`
    ).join(''):'来源和受众各选一项，其他标签可多选';
    body.querySelector('.clearTags').hidden=!picked.length;
    const total=preview.total;
    apply.disabled=!total&&picked.length>0;
    apply.textContent=total?'查看 '+total.toLocaleString()+' 部':apply.disabled?'没有匹配的番剧':'应用筛选';
  }
  search.oninput=showOptions;
  search.onkeydown=e=>{
    if(e.isComposing||e.keyCode===229)return;
    if(e.key==='Escape'){
      e.preventDefault();
      modal.close();
    }else if(e.key==='Enter'){
      e.preventDefault();
      const matches=[...options.querySelectorAll('button')],term=tagTerm(search.value);
      const alias=[...tagAliases].find(([name])=>tagTerm(name)===term);
      const exact=alias?tagTerm(alias[1]):term;
      // Never substitute a partial match for a disabled exact match.
      const button=matches.find(b=>tagTerm(b.dataset.pick)===exact);
      if(button)return button.click();
      const enabled=matches.filter(b=>!b.disabled);
      if(term&&enabled.length===1)enabled[0].click();
    }
  };
  body.onclick=e=>{
    const button=e.target.closest('button');
    if(!button||button.disabled)return;
    if(button===apply){
      modal.close();
      selectedTags=picked;resetResults();
      return refreshView('tag');
    }
    if(button.dataset.mode||button.dataset.group){
      const move=window.uiMotion?.track(body.querySelector('.tabs'));
      const changed=button.dataset.group&&button.dataset.group!==group;
      if(button.dataset.mode)mode=button.dataset.mode;
      if(button.dataset.group)group=button.dataset.group;
      search.value='';
      showOptions();
      move?.(pane);
      if(changed)window.uiMotion?.enter(options);
      return;
    }
    if(button.dataset.pick)picked=changeTags(picked,button.dataset.pick);
    else if(button.classList.contains('clearTags'))picked=[];
    else return;
    preview=previewTagsForSelection(pool,picked);
    paintCounts();
    paintSelection();
    if(!button.isConnected||button.hidden)search.focus();
  };
  showOptions();
  paintSelection();
}
function studios(a){
  const catalog=studioParts(a.studio),credit=creditParts(animationCredit(a));
  if(credit.size){
    // A supplemental credit can name just one partner of a joint production.
    if(catalog.size>credit.size&&[...credit.keys()].every(k=>catalog.has(k)))return new Map([...catalog,...credit]);
    return credit;
  }
  if(catalog.size)return catalog;
  // Only use a tag as a last resort. A genre, person or the single-character
  // tag 萌 is not evidence for an animation credit.
  const matches=new Map();
  for(const tag of [...a.tags,...subjectTags(a)]){
    const key=studioKey(tag);
    if(knownStudios.has(key))matches.set(key,tag);
  }
  return matches;
}
function studioName(a){
  return [...studios(a).values()].join(' / ');
}
function browseLink(field,value,newTab){
  const label=esc(value),studio=field==='studio';
  const action=newTab?'target="_blank" rel="noopener"':`data-do="${studio?'browseStudio':'browseTag'}" data-v="${label}"`;
  const title=studio?'查看 '+label+' 制作的动画':'查看标签「'+label+'」';
  return `<a class="${field}Link" href="/browse?${field}=${encodeURIComponent(value)}" ${action} title="${title}">${label}</a>`;
}
function tagLink(tag,newTab=false){return browseLink('tag',tag,newTab)}
function studioLink(name,newTab=false){return browseLink('studio',name,newTab)}
function studioLinks(a,newTab=false){
  return Array.from(studios(a).values(),name=>studioLink(name,newTab)).join(' / ');
}
function displayTags(a){
  // Recommendations depend on the original genre names, even for a title
  // with only cached labels. Exclude contradictory source/audience links.
  const tags=a.tags.length?a.tags:subjectTags(a);
  const items=studios(a);
  return [...new Set(tags)].filter(tag=>{
    if(!tag.trim()||tag===a.type||/^\d{4}(?:年(?:\d{1,2}月)?)?$/.test(tag))return false;
    const name=canonicalTag(tag);
    if(tagFacets.has(name)&&!hasTag(a,name))return false;
    const key=studioKey(tag);
    return !items.has(key)&&!knownStudios.has(key);
  });
}
function titleTags(a){
  const tags=displayTags(a);
  if(!browseSlots())return tags;
  return [...new Set([...(a.bangumiTags||[]),...tags.map(canonicalTag)])];
}
function cardFacts(a){
  const description=descriptions[a.id]||a.summary||a.jp;
  const studio=bulk?esc(studioName(a)):studioLinks(a);
  return `<div class="cardFacts"><div class="factLine"><span>${releaseStatus(a)}</span><span>${seasonName(a)}</span></div>
    ${studio?'<div class="studio">'+studio+'</div>':''}
    <p>${esc(description)}</p>
    <div class="tags">${titleTags(a).slice(0,4).map(t=>bulk?'<span>'+esc(t)+'</span>':tagLink(t)).join('')}</div></div>`;
}
function resultGroups(items){
  if(page!=='movies')return [['',items]];
  const groups=new Map();
  for(const a of items){
    const y=a.date.slice(0,4);
    if(!groups.has(y))groups.set(y,[]);
    groups.get(y).push(a);
  }
  return [...groups];
}
function resultGrid(y,items){
  const title=y?`<h2 class="movieYear">${esc(y)} 年</h2>`:'';
  return title+`<div class="grid ${expandedCards?'wideCards':''}" data-group="${esc(y)}">${items.map(card).join('')}</div>`;
}
function resultEnd(shown,total){
  if(total<=30)return '';
  const more=shown<total;
  const count=more?`${shown.toLocaleString()} / ${total.toLocaleString()}`:`共 ${total.toLocaleString()} 部`;
  const next=more?btn('more','','继续浏览'+icon('chevron-down',16),'continueList','再显示 '+Math.min(total-shown,30)+' 部'):'';
  return `<footer class="resultEnd">
    <span role="status">${count}</span>${next}
    ${btn('toTop','','回到顶部'+icon('chevron-down',15),'backTop')}
  </footer>`;
}
function results(){
  if(page==='library'&&!Object.keys(records).length)return empty('还没有收藏番剧');
  if(!visible.length){
    const searching=page==='browse'&&query.trim();
    const filtered=type||browseYear||browseStudio||selectedTags.length||status;
    const action=page!=='browse'?'unfilter':searching&&!filtered?'clearSearch':'resetBrowse';
    const label=searching?(filtered?'在全部番剧中搜索':'清空搜索'):'清除筛选';
    return `<div class="empty">${icon('search-x',34)}<h3>${searching&&filtered?'当前筛选下没有匹配的番剧':'没有匹配的番剧'}</h3>${btn(action,'',label,'secondary')}</div>`;
  }
  const shown=visible.slice(0,limit);
  return resultGroups(shown).map(([y,items])=>resultGrid(y,items)).join('')+resultEnd(shown.length,visible.length);
}
// Stop at every 90 titles in the full catalogue. A short season flows through
// without an extra click. In batch mode the set covered by "select all" is stable.
const endObserver=new IntersectionObserver(entries=>{
  if(entries.some(e=>e.isIntersecting&&e.target.isConnected)&&!bulk&&!modal.open&&!resourceModal.open)appendResults();
},{rootMargin:'0px 0px 420px'});
function watchResultEnd(){
  endObserver.disconnect();
  const more=$('.resultEnd .continueList');
  if(more&&!bulk&&limit%90)endObserver.observe(more);
}
function appendResults(keyboard=false){
  const end=$('.resultEnd'),items=visible.slice(limit,limit+30);
  if(!end||end.parentElement?.inert||!items.length)return;
  const added=[];
  for(const [y,batch] of resultGroups(items)){
    const last=end.previousElementSibling;
    if(last.dataset.group===y)last.insertAdjacentHTML('beforeend',batch.map(card).join(''));
    else end.insertAdjacentHTML('beforebegin',resultGrid(y,batch));
    const children=end.previousElementSibling.children;
    for(let i=children.length-batch.length;i<children.length;i++)added.push(children[i]);
  }
  limit+=30;
  end.outerHTML=resultEnd(Math.min(limit,visible.length),visible.length);
  observeCards(added);
  watchResultEnd();
  syncURL();
  if(keyboard)added[0].querySelector('.entry').focus();
}
function quickBar(a,wide){
  const r=records[a.id], label=a.title+' · ';
  const canAdvance=r?.status==='watch'&&(!a.eps||r.progress<a.eps);
  const rate=btn('rate',a.id,icon('star',17)+(wide?'<span>'+(r?.score?r.score+' 分':'评分')+'</span>':''),r?.score?'rated':'',label+'评分');
  const follow=btn(r?'mark':'follow',a.id,icon(r?'check':'plus',19)+(wide?'<span>'+(r?sname(a.id):'追番')+'</span>':''),r?'following':'followBtn',label+(r?'管理追番':'追番'));
  const download=btn('downloads',a.id,icon('download',16),'cardDownload',label+'磁力资源');
  const advance=canAdvance?btn('advance',a.id,'+1','addEpisode',label+'看完下一集'):'';
  return `<div class="quickBar">${download}${rate}${follow}${advance}</div>`;
}
function quickPanel(a){
  const r=records[a.id];
  popup('快捷标记',`<div class="quickTitle"><div class="mini">${poster(a,'preview')}</div><div>
      <h3 id="workTitle">${esc(a.title)}</h3><p>${seasonName(a)} · ${esc(a.type)} · ${ep(a)}</p></div></div>
    <div class="markOptions" role="group" aria-label="观看状态">${Object.entries(states).map(([k,t])=>
      `<button type="button" data-do="quick" data-v="${a.id}:${k}" aria-pressed="${r?.status===k}">${icon(stateIcons[k],17)}${t}</button>`
    ).join('')}</div>
    <div class="rateHead">个人评分 ${r?.score?btn('setRate',a.id+':0','清除评分','plain'):''}</div>
    <div class="rateLine" role="group" aria-label="个人评分">${Array.from({length:10},(_,i)=>btn('setRate',a.id+':'+(i+1),icon('star',22)+'<span>'+(i+1)+'</span>',r?.score>i?'rated':'',(i+1)+' 分')).join('')}</div>
    ${r?'':'<p>首次评分会将这部番剧加入「在看」。</p>'}
    <div class="end">${r?btn('remove',a.id,icon('trash-2',15)+'移出收藏','danger'):''}${btn('edit',a.id,'编辑进度与笔记 '+icon('chevron-right',16),'plain')}</div>`,'quickDialog');
}
function bannerURL(a){
  return a.banner?'/art/'+a.id+'.jpg':coverURL(a);
}
function homepage(){
  const picked=all.filter(a=>inSeason(a)&&choose(a)).sort(ranked);
  const watching=all.filter(a=>watched(a)==='watch').sort((a,b)=>records[b.id].updated-records[a.id].updated);
  const onAir=picked.filter(a=>a.type!=='剧场版'&&a.type!=='OVA');
  const films=picked.filter(a=>a.type==='剧场版');
  const highlights=banners.map(k=>index[k]).filter(a=>a&&inSeason(a));
  // The special cover opens its own quarter without displacing the usual four.
  const cover=q>=0&&picked.find(a=>a.id==='493016');
  const rotation=cover?picked.filter(a=>a!==cover):picked;
  const withArt=rotation.filter(a=>a.banner&&!highlights.includes(a));
  heroItems=[...highlights,...withArt].slice(0,4);
  if(!heroItems.length)heroItems=rotation.filter(a=>a.keyArt&&!a.keyArt.shelfOnly).slice(0,4);
  if(!heroItems.length)heroItems=rotation.filter(a=>a.pic?.includes('lain.bgm.tv')).slice(0,4);
  if(!heroItems.length)heroItems=rotation.slice(0,4);
  // Keep the shelves and manually selected past seasons tied to their own dates.
  const classic=featured.map(k=>index[k]).find(a=>(a?.banner||a?.keyArt&&!a.keyArt.shelfOnly)&&!inSeason(a));
  if(isCurrent()&&classic)heroItems=[classic,...heroItems.slice(0,3)];
  if(isCurrent()&&!heroItems.length)heroItems=banners.slice(0,3).map(k=>index[k]).filter(Boolean);
  if(cover)heroItems.unshift(cover);
  if(hero>=heroItems.length)hero=0;
  const todayRows=scheduleItems(false,false).filter(a=>airDay(a)===today);
  // Alternate the featured key art with ranked picks, leaving season filters intact.
  const lead=picked.filter(a=>a.banner||(a.keyArt&&highlights.includes(a))).slice(0,3);
  const selection=picked.filter(a=>!lead.includes(a));
  lead.forEach((a,i)=>selection.splice(1+i*2,0,a));
  const classics=isCurrent()?priority.map(k=>index[k]).filter(a=>a&&!inSeason(a)):[];
  return feature()+`<section class="shelf"><div class="homeBar"><h2>季度精选</h2>${period()}${btn('nav','atlas','查看本季 '+icon('chevron-right',15),'plain')}</div>`+
    (picked.length?strip('季度精选',selection,'picked'):empty('暂无该季度精选'))+'</section>'+
    rail('继续追番',watching,'library')+rail(isCurrent()?'今日放送':weekdays[today-1]+'放送',todayRows,'schedule')+
    (picked.length?annualChart():'')+rail('剧场版',films,'movies')+
    rail('本季高分',onAir.filter(a=>a.score&&a.votes>=30).sort(byScore),'atlas')+
    (isCurrent()?gems():'')+rail('经典回顾',classics,'classics');
}
function listedDay(a){
  const day=isCurrent()&&a.day||a.mday;
  return Number.isInteger(day)&&day>=1&&day<=7?day:0;
}
function airDay(a){return listedDay(a)||new Date(a.date+'T12:00:00').getDay()||7}
function localDate(){
  const d=new Date();
  return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
}
function updateLocalDay(date){
  if(date.toDateString()===now.toDateString())return false;
  const followSeason=isCurrent(),followToday=followSeason&&channel===today;
  now=date;
  today=now.getDay()||7;
  currentYear=now.getFullYear();
  currentQ=Math.floor(now.getMonth()/3);
  if(followToday)channel=today;
  if(followSeason&&!isCurrent()){
    year=currentYear;q=currentQ;hero=0;limit=30;
    prefs();
  }
  return true;
}
function releaseStatus(a){
  const date=localDate();
  if(a.type==='剧场版')return a.date>date?'待上映':'已上映';
  if(a.date>date)return '未开播';
  if(a.end)return a.end<=date?'已完结':'连载中';
  return a.day?'连载中':'已开播';
}
const preview=document.getElementById('cardPreview');
let previewEntry,previewTimer,leaveTimer;
function hidePreview(){
  clearTimeout(previewTimer);
  clearTimeout(leaveTimer);
  previewEntry?.removeAttribute('aria-describedby');
  previewEntry=null;
  preview.hidden=true;
  delete preview.dataset.id;
}
function bangumiLink(a,body,cls=''){
  if(!/^\d+$/.test(a.id))return body;
  return `<a class="${cls}" href="https://bgm.tv/subject/${a.id}" target="_blank" rel="noopener noreferrer" title="在 Bangumi 查看《${esc(a.title)}》">${body}</a>`;
}
function sourceRating(a){
  const score=a.score?`<strong>${icon('star',16)}${a.score.toFixed(1)}</strong>`:'';
  if(!/^\d+$/.test(a.id))return score;
  const missing=detailParts.get(a.id)?.failed?.has('subject')?'评分暂未载入':'暂无评分';
  const votes=a.votes?a.votes.toLocaleString('zh-CN')+' 人评分':a.score?'':missing;
  return bangumiLink(a,`${score}<span>Bangumi ${icon('external-link',13)}</span>${votes?'<small>'+votes+'</small>':''}`,'sourceRating');
}
function previewRating(score,mine){
  const value=mine||score;
  if(!value)return '';
  const mood=value>8?'happy':value<6?'sad':'neutral';
  return `<span class="faceScore ${mood}">${icon('star',15)}${mine?'我评 '+esc(mine):score.toFixed(1)}</span>`;
}
function previewStill(a,poster){
  // Never start an external image search just to decorate a hover card.
  if(!artworkEnabled())return '';
  const key=(a.keyArt?.tile||a.keyArt?.frame>150)&&!a.keyArt.unavailable&&keyArtURL(a,true);
  const scene=a.sceneArt;
  const wide=key||(scene?.w>scene?.h&&sceneURL(a))||(a.banner&&bannerURL(a));
  // Reuse an already decoded local cover when this title has no wide artwork.
  const cover=poster?.complete&&poster.naturalWidth>=180*(window.devicePixelRatio||1)&&poster.getAttribute('src');
  const src=wide||(cover&&/^\/(?:original|cover|thumb)\//.test(cover)&&cover);
  if(!src)return '';
  const focus=key?keyPosition(a.keyArt,true):wide?'center':'50% '+(posterPosition(a)??22)+'%';
  const crop=key&&a.keyArt.crop?keyCropStyle(a.keyArt.crop):'';
  return `<span class="peekFrame" aria-hidden="true" style="${crop}"><img class="peekStill" src="${esc(src)}" style="object-position:${focus}" alt="" decoding="async" fetchpriority="low"></span>`;
}
function previewStudio(a){
  const links=studioLinks(a);
  return links?'<div class="peekStudio"><span>制作</span><div>'+links+'</div></div>':'';
}
function previewTags(a){
  const tags=titleTags(a).slice(0,4);
  return tags.length?'<div class="peekTags">'+tags.map(t=>tagLink(t)).join(' · ')+'</div>':'';
}
function previewBody(a,poster){
  const mine=records[a.id]?.score;
  const rating=sourceRating(a);
  const status=[releaseStatus(a),a.type==='剧场版'?'':ep(a)].filter(Boolean);
  return `${previewStill(a,poster)}<div class="peekHead"><span>${seasonName(a)}</span><span>${esc(a.type)}</span>${mine?previewRating(0,mine):''}</div>
    <h3><a href="${detailURL(a)}" data-do="open" data-v="${a.id}">${esc(a.title)}</a></h3>
    <div class="peekStatus">${status.join(' · ')}</div>
    ${previewTags(a)}
    ${previewStudio(a)}
    ${rating?'<div class="peekRating">'+rating+'</div>':''}`;
}
function positionPreview(){
  const box=(previewEntry.closest('.airWeek,.chart')?previewEntry:previewEntry.querySelector('.poster')).getBoundingClientRect();
  const screenWidth=document.documentElement.clientWidth;
  const edge=10,gap=12;
  const space=screenWidth-edge-gap-box.right;
  const room=Math.max(space,box.left-gap-edge);
  preview.style.width=room>=264?Math.min(304,Math.floor(room))+'px':'';
  const w=preview.offsetWidth,h=preview.offsetHeight;
  const right=w<=space;
  const left=!right&&box.left-gap-w>=edge;
  const above=box.top>=h+gap+edge;
  const side=right?'right':left?'left':above?'above':'below';
  const x=right?box.right+gap:left?box.left-gap-w:Math.min(screenWidth-edge-w,Math.max(edge,box.left));
  const y=right||left?box.top:above?box.top-gap-h:box.bottom+gap;
  const top=Math.max(edge,Math.min(y,innerHeight-h-edge));
  preview.dataset.side=side;
  preview.style.left=x+'px';
  preview.style.top=top+'px';
  preview.style.setProperty('--bridge',gap+1+'px');
  preview.style.setProperty('--bridge-top',Math.min(0,box.top-top)+'px');
  preview.style.setProperty('--bridge-bottom',Math.min(0,top+h-box.bottom)+'px');
}
// A cancelled click can leave a link focused long after the pointer has left.
function previewHasKeyboardFocus(){
  return preview.matches(':has(:focus-visible)');
}
function refreshPreview(a){
  if(!previewEntry?.isConnected||previewEntry.dataset.v!==a.id||preview.hidden)return;
  // Keep a link under the pointer or keyboard stable as metadata arrives.
  if(preview.dataset.id===a.id&&(preview.matches(':hover')||previewHasKeyboardFocus())){
    const tags=preview.querySelector('.peekTags')?'':previewTags(a);
    const studio=preview.querySelector('.peekStudio')?'':previewStudio(a);
    if(tags||studio){
      preview.querySelector('.peekContent').insertAdjacentHTML('beforeend',tags+studio);
      positionPreview();
    }
    return;
  }
  preview.dataset.id=a.id;
  const poster=previewEntry.querySelector('.poster img[data-cover]');
  preview.innerHTML='<div class="peekContent">'+previewBody(a,poster)+'</div>';
  positionPreview();
}
function queuePreview(entry){
  if(!entry||bulk||modal.open||resourceModal.open||entry.closest('.wideCards,.dragging,.filmTrack.isOpen'))return;
  clearTimeout(leaveTimer);
  if(entry===previewEntry)return;
  hidePreview();
  previewEntry=entry;
  previewTimer=setTimeout(()=>{
    if(!entry.isConnected||modal.open||resourceModal.open)return hidePreview();
    const a=index[entry.dataset.v];
    // Home shelves already open a full panel. Keep the dwell prefetch without
    // showing a second preview or moving keyboard focus into a floating card.
    if(page==='home'&&entry.dataset.do==='inspect'){
      prepareInspectorArt(a);
      if(a.hasOfficialSite)checkScene(a,true);
      return;
    }
    preview.hidden=false;
    refreshPreview(a);
    entry.setAttribute('aria-describedby','cardPreview');
    if(!a.studio||!a.tags.length)part(a,'subject');
  },220);
}
function inPreview(target){
  return target instanceof Node&&(preview.contains(target)||previewEntry?.closest('.card')?.contains(target));
}
document.addEventListener('pointerover',e=>{
  if(e.pointerType!=='mouse')return;
  if(inPreview(e.target))clearTimeout(leaveTimer);
  else if(!previewHasKeyboardFocus())queuePreview(e.target.closest('.card .entry'));
});
document.addEventListener('pointerout',e=>{
  if(e.pointerType!=='mouse'||!previewEntry||!inPreview(e.target)||inPreview(e.relatedTarget))return;
  if(preview.hidden)return hidePreview();
  clearTimeout(leaveTimer);
  leaveTimer=setTimeout(()=>{if(!previewHasKeyboardFocus())hidePreview()},160);
});
document.addEventListener('focusin',e=>{
  if(preview.contains(e.target))clearTimeout(leaveTimer);
  else queuePreview(e.target.closest('.card .entry:focus-visible'));
});
document.addEventListener('focusout',e=>{
  if((e.target===previewEntry||preview.contains(e.target))&&e.relatedTarget!==previewEntry&&!preview.contains(e.relatedTarget))hidePreview();
});
document.addEventListener('keydown',e=>{
  if(preview.hidden||!previewEntry||e.defaultPrevented||e.isComposing)return;
  if(e.key==='Escape'){
    e.preventDefault();
    if(preview.contains(e.target))previewEntry.focus({preventScroll:true});
    hidePreview();
  }else if(e.key==='Tab'){
    const links=preview.querySelectorAll('a');
    if(!e.shiftKey&&e.target===previewEntry){
      e.preventDefault();links[0].focus({preventScroll:true});
    }else if(e.shiftKey&&e.target===links[0]){
      e.preventDefault();previewEntry.focus({preventScroll:true});
    }else if(!e.shiftKey&&e.target===links[links.length-1]){
      // Resume the native tab sequence at the card's quick actions.
      previewEntry.focus({preventScroll:true});
      hidePreview();
    }
  }
});
// Replacing an anchor between pointerdown and pointerup cancels the native
// click, including Ctrl+click. Let the click finish before repainting metadata.
let linkUpdates=null;
function finishLinkPress(){
  const updates=linkUpdates;
  linkUpdates=null;
  if(updates?.length)setTimeout(()=>updates.forEach(updateMetadataLinks),0);
}
document.addEventListener('pointerdown',e=>{
  if(!preview.contains(e.target))hidePreview();
  if(!e.isPrimary)return;
  finishLinkPress();
  if(e.target.closest('.tagLink,.studioLink,.moreTitleTags'))linkUpdates=[];
});
for(const event of ['pointerup','pointercancel'])window.addEventListener(event,e=>{
  if(e.isPrimary)finishLinkPress();
},true);
window.addEventListener('blur',finishLinkPress);
function updateMetadataLinks(paint){
  if(linkUpdates){linkUpdates.push(paint);return}
  const link=document.activeElement;
  if(!link?.matches?.('.tagLink,.studioLink'))return paint();
  // A company may be linked from both the title and the credits. Restore
  // keyboard focus to the same occurrence if it survived the refresh.
  const matches=()=>[...document.links].filter(a=>a.href===link.href);
  const position=matches().indexOf(link);
  paint();
  if(!link.isConnected)matches()[position]?.focus({preventScroll:true});
}
// Focusing an offscreen entry scrolls the page or its shelf before the preview opens.
function movePreview(){
  if(previewEntry?.isConnected&&(previewEntry.matches(':focus-visible')||previewHasKeyboardFocus())){
    const box=previewEntry.getBoundingClientRect();
    if(box.bottom>0&&box.top<innerHeight&&box.right>0&&box.left<innerWidth){
      if(!preview.hidden)positionPreview();
      return;
    }
  }
  hidePreview();
}
window.addEventListener('resize',movePreview);
window.addEventListener('scroll',movePreview);
window.addEventListener('blur',hidePreview);
function scheduleItems(includeAll,savedOnly){
  return all.filter(a=>{
    if(!inSeason(a)&&!(isCurrent()&&a.day))return false;
    if(a.type==='OVA'||a.type==='剧场版')return false;
    if(savedOnly)return savedOnly==='watch'?watched(a)==='watch':!!watched(a);
    return includeAll||choose(a);
  }).sort(ranked);
}
function changeSchedule(el){
  const {do:action,v}=el.dataset;
  if(action==='channel'){
    channel=v==='today'?today:+v;
    if(v!=='today')singleDay=true;
    window.scrollTo(0,0);
  }else{
    onlyMine=v==='watch'?'watch':v==='saved';
    if(!onlyMine)full=v==='all';
  }
}
function scheduleLine(a){
  const record=records[a.id],estimate=!listedDay(a);
  const badge=estimate?'<small class="estimated" title="缺少放送星期，按首播日推算">推算</small>':'';
  const premiere=esc(a.date.slice(5).replace('-','/'))+' 首播';
  if(singleDay)return previewRating(a.score)+badge+'<span>'+premiere+'</span>';
  const progress=record?.status==='watch'?`${record.progress} / ${a.eps||'–'} 集`:sname(a.id);
  const facts=record?`<b class="airProgress">${icon(stateIcons[record.status],12)}${esc(progress)}</b>`:
    previewRating(a.score)+(estimate?'':'<span>'+(a.eps?esc(a.eps)+' 集':releaseStatus(a))+'</span>');
  return facts+badge;
}
function scheduleDate(day){
  const d=new Date(now);
  d.setDate(d.getDate()+day-today);
  return (d.getMonth()+1)+'/'+d.getDate();
}
function schedule(present=(heading,body)=>heading+body){
  const rows=scheduleItems(full,onlyMine),days=weekdays.map(()=>[]);
  // Keep the ranked order within each group while surfacing active series first.
  const watching=a=>watched(a)==='watch';
  rows.sort((a,b)=>watching(b)-watching(a));
  for(const a of rows)days[airDay(a)-1].push(a);
  const current=isCurrent(),shown=singleDay?days[channel-1]:rows;
  const selected=onlyMine==='watch'?'watch':onlyMine?'saved':full?'all':'featured';
  const filters=Object.entries({featured:'精选',all:'全部收录',saved:'我的收藏',watch:'在看'})
    .map(([key,label])=>choiceButton('mine',key,label,selected===key)).join('');
  const controls=weekdays.map((name,i)=>{
    const day=i+1,isToday=current&&today===day,date=current?scheduleDate(day):'';
    const count=days[i].length,active=days[i].filter(watching).length;
    return `<button type="button" data-do="channel" data-v="${day}"
      aria-label="查看${isToday?'今天 ':''}${name} ${date} 的 ${count} 部番剧" aria-pressed="${channel===day}"
      ${isToday?'aria-current="date"':''}><b>${isToday?'今天':'周'+name.at(-1)}</b>${date?`<span>${date}</span>`:''}
      <small>${count} 部${active&&onlyMine!=='watch'?`<em>在看 ${active}</em>`:''}</small></button>`;
  }).join('');
  const sections=days.map((items,i)=>{
    const day=i+1;
    if(singleDay&&channel!==day)return '';
    const isToday=current&&day===today;
    return `<section class="airDay${isToday?' isToday':''}" aria-label="${weekdays[i]}" style="--day-order:${(day-channel+7)%7}">
      <div class="dayHead"><h2>${weekdays[i]}</h2>${isToday?'<strong>今天</strong>':''}<span>${items.length} 部</span><hr>
      ${singleDay?'':btn('channel',day,'查看单日 '+icon('chevron-right',14),'plain dayLink')}</div>
      ${items.length?`<div class="grid">${items.map(card).join('')}</div>`:'<p class="airNone">暂无放送</p>'}</section>`;
  }).join('');
  const none=(singleDay?weekdays[channel-1]:q<0?'全年':'本季')+(onlyMine==='watch'?'没有在看的番剧':onlyMine?'没有收藏的番剧':'没有符合条件的放送记录');
  const reset=singleDay&&rows.length?btn('scope','week','查看全周','secondary'):onlyMine||!full?btn('mine','all','查看全部收录','secondary'):btn('nav','atlas','浏览季度番剧','primary');
  const estimated=shown.filter(a=>!listedDay(a)).length;
  const heading=`<div class="pageTop scheduleTop"><h2>放送表</h2>${period()}
      ${btn('nav','movies',icon('clapperboard',17)+'剧场版'+icon('chevron-right',15),'plain')}</div>
    <div class="airTools"><div class="seg" role="group" aria-label="显示范围">
      ${choiceButton('scope','week',icon('calendar-days',16)+'全周',!singleDay)}${choiceButton('scope','day',icon('layout-grid',16)+'单日',singleDay)}</div>
      <div class="seg" role="group" aria-label="放送筛选">${filters}</div>
      <div class="airSummary">${current&&channel!==today?btn('channel','today','回到今天','plain'):''}
        <span role="status">共 ${shown.length} 部${estimated?' · '+estimated+' 部按首播日推算':''}</span></div></div>
    <div class="airDays" role="group" aria-label="选择放送日">${controls}</div>`;
  return present(heading,shown.length?`<div class="${singleDay?'airSingle':'airWeek'}">${sections}</div>`:
    '<div class="empty">'+icon('calendar-days',34)+'<h3>'+none+'</h3>'+reset+'</div>');
}

function relatedWorks(a){
  const linked=detailParts.get(a.id)?.subjects||[];
  return [...new Set([...linked,...a.related])].map(k=>index[k]).filter(x=>x&&x!==a);
}
function detailNotice(a){
  const info=detailParts.get(a.id);
  if(!info?.failed?.size)return '';
  const failures=[...info.failed.keys()];
  const snapshot=failures.some(k=>info.archived?.includes(k));
  const cached=failures.some(k=>info[k]);
  const source=snapshot?'部分资料来自 '+esc(info.date)+' 快照':cached?'部分资料来自本机缓存':'部分资料暂未载入';
  const waiting=failures.some(k=>info.failed.get(k).until>Date.now()&&!info.loading.has(k));
  const busy=failures.some(k=>info.loading.has(k));
  const message=waiting?'Bangumi 请求受限，稍后重试':busy?'正在更新 Bangumi 资料…':source;
  return `<div class="detailNotice" role="status"><span>${message}</span>${waiting||busy?'':btn('retryDetails',a.id,'重试','plain','重试未更新的 Bangumi 资料')}</div>`;
}
function staffCredits(info){
  return info.subject?.staff?.length?info.subject.staff:(info.persons||[]).map(t=>[t.role,t.name]);
}
function detailBlock(a){
  const info=detailParts.get(a.id)||{},cast=info.characters||[];
  const rel=relatedWorks(a);
  const staffRows=staffCredits(info);
  const studio=section==='staff'&&!staffRows.some(([role])=>role==='动画制作')&&studioLinks(a);
  const supplemental=studio?'<div><small>制作公司'+(a.studio||animationCredit(a)?'':'（标签）')+'</small><b>'+studio+'</b></div>':'';
  const sourceText=(a.summary||info.subject?.summary||'').trim().replace(/\r\n?/g,'\n');
  const [summary,original]=sourceText.split(/\n+\s*\[简介原文\]\s*\n/);
  const about=heroText[a.id]||descriptions[a.id]||shortStories[a.id]||summary;
  const extra=summary!==about?sourceText:original;
  const moreText=extra?`<details class="sourceBio"><summary>${summary!==about?'Bangumi 简介':'简介原文'}</summary><p class="bio">${esc(extra.trim())}</p></details>`:'';
  const show=(k)=>section==='overview'||section===k;
  const intro=info.failed?.has('subject')?'简介暂未载入':!a.fetched&&/^\d+$/.test(a.id)?'正在读取 Bangumi 资料…':'暂无简介';
  const bio=section==='overview'?`<section><h2>作品简介</h2><p class="bio">${esc(about||intro)}</p>${moreText}</section>`:'';
  const wait=k=>info.failed?.has(k)?'资料暂未载入':info[k]===undefined&&/^\d+$/.test(a.id)?'正在读取…':'暂无对应资料';
  const roles=show('cast')?`<section><h2>角色与配音</h2>
    <div class="cast">${cast.slice(0,section==='overview'?6:40).map(c=>`<div>${c.photo?.startsWith('https://lain.bgm.tv/')?'<img src="'+esc(c.photo)+'" loading="lazy" referrerpolicy="no-referrer" alt="">':icon('user-round',25)}<div><strong>${esc(c.name)}</strong><small>${esc(c.cast||c.role)}</small></div></div>`).join('')||'<p class="muted">'+wait('characters')+'</p>'}</div></section>`:'';
  const credit=show('staff')?`<section><h2>制作人员</h2><div class="credit">${supplemental}${staffRows.slice(0,section==='overview'?6:40).map(([role,value])=>{
    const links=role==='动画制作'&&[...creditParts(value).values()].map(name=>studioLink(name)).join(' / ');
    return '<div><small>'+esc(role)+'</small><b>'+(links||esc(value))+'</b></div>';
  }).join('')||'<p class="muted">'+wait('persons')+'</p>'}</div></section>`:'';
  const relation=show('related')?`<section><h2>关联作品</h2><div class="grid">${rel.slice(0,section==='overview'?6:36).map(card).join('')||'<p class="muted">'+wait('subjects')+'</p>'}</div></section>`:'';
  return detailNotice(a)+bio+roles+credit+relation;
}
const episodesPerPage=24;
function restoreEpisodeRange(a,range){
  const select=range!==undefined&&+range<a.eps&&$('#episodeRange');
  if(!select)return;
  select.value=range;
  $('.episodeNumbers').innerHTML=episodeNumbers(a,+range);
}
function episodeNumbers(a,start){
  const seen=records[a.id]?.progress||0;
  const length=Math.min(episodesPerPage,a.eps-start);
  return Array.from({length},(_,i)=>{
    const n=start+i+1;
    const state=n===seen?'current':n<seen?'seen':'';
    return `<button type="button" data-do="watchedTo" data-v="${a.id}:${n}" class="${state}"
      ${n===seen?'aria-current="step" disabled':''} aria-label="标记看到第 ${n} 集" title="标记看到第 ${n} 集">${n}</button>`;
  }).join('');
}
function progressPanel(a,title='<h3>观看记录</h3>'){
  const r=records[a.id],seen=r?.progress||0,total=a.eps;
  const start=Math.floor(Math.min(seen,Math.max(0,total-1))/episodesPerPage)*episodesPerPage;
  const ranges=total>episodesPerPage?Array.from({length:Math.ceil(total/episodesPerPage)},(_,i)=>{
    const n=i*episodesPerPage;
    return `<option value="${n}" ${n===start?'selected':''}>${n+1} – ${Math.min(total,n+episodesPerPage)} 集</option>`;
  }).join(''):'';
  const select=ranges?`<select id="episodeRange" data-id="${a.id}" aria-label="选择集数范围">${ranges}</select>`:'';
  const picker=total>1?`<div class="episodeNumbers" role="group" aria-label="标记已看到的集数">${episodeNumbers(a,start)}</div>`:'';
  const complete=total&&seen>=total;
  const action=complete?'标记看完':total===1?'看过了':'看完第 '+(seen+1)+' 集';
  const next=r?.status==='done'?'':btn(complete?'quick':'advance',complete?a.id+':done':a.id,
    icon('check',16)+action,'nextWatch',complete?'标记看完':'标记看到第 '+(seen+1)+' 集');
  const edit=btn('edit',a.id,icon('settings-2',15)+'编辑记录','editWatch');
  const count=total?`<b>${seen}</b> / ${total} 集`:`已看 <b>${seen}</b> 集`;
  const status=r?`<span class="${r.status}">${sname(a.id)}</span>`:'';
  const shares=(r?.note?.trim()?shareButton('review','分享观后感',a.id):'')+
    (r?.score?shareButton('rating','分享评分',a.id):'');
  return `<section class="progressBox">
    <div class="progressTitle">${title}${status}${edit}</div>
    <div class="watchSummary">
      <span class="watchCount" aria-label="已看 ${seen} 集，${ep(a)}">${count}</span>${select}${next}
    </div>
    ${picker}
    ${r?.note?'<p class="note">'+esc(r.note)+'</p>':''}
    ${shares?'<div class="recordShares">'+shares+'</div>':''}
  </section>`;
}
function detailTagList(a,expanded=false){
  const labels=titleTags(a);
  if(!browseSlots()){
    const links=labels.slice(0,6).map(t=>tagLink(t));
    links.splice(2,0,...[...studios(a).values()].map(name=>studioLink(name)));
    return `<div class="tags">${links.join('')}</div>`;
  }
  const tags=[...new Set([...labels,...(a.detailTags||[])].map(canonicalTag))];
  const limit=Math.min(5,Math.max(3,a.bangumiTags?.length||5));
  const links=tags.map(t=>tagLink(t));
  let html=links.join('');
  if(tags.length>limit+1){
    html=links.slice(0,limit).join('')+
      `<div id="extraTitleTags"${expanded?'':' hidden'}>${links.slice(limit).join('')}</div>
      <button type="button" class="moreTitleTags" data-do="toggleTitleTags" aria-expanded="${expanded}" aria-controls="extraTitleTags">
        <b>全部 ${tags.length} 个标签</b><b>收起</b>${icon('chevron-down',14)}</button>`;
  }
  return `<div class="tags titleTags" role="group" aria-label="作品标签">${html}</div>`;
}
function detailView(a,expanded=false){
  const r=records[a.id];
  const subtitle=[a.jp,a.roman].find(name=>name?.trim()&&name.trim()!==a.title);
  return `<div class="breadcrumbs">${btn('back','',icon('chevron-left',16)+'返回','plain')}<span>/</span>${btn('heat',a.year+'-'+a.q,seasonName(a))}<span>/</span>${a.type}</div>
  <div class="titleBanner" ${artDirection(a)}>${screenArt(a,true)}
    <button type="button" class="titlePoster" data-do="artwork" data-v="${a.id}" aria-label="查看《${esc(a.title)}》封面原图">
      ${poster(a)}<span class="zoomLabel">${icon('search',14)} 查看原图</span>
    </button><div class="titleCopy">
      <div class="eyebrow">${esc(a.type)} · ${seasonName(a)} · ${releaseStatus(a)} · ${ep(a)}</div>
      ${filmTitle(a)}${subtitle?'<p>'+esc(subtitle)+'</p>':''}
      <div class="summaryLine">${sourceRating(a)}</div>
      ${detailTagList(a,expanded)}
      <div class="actions">${btn(r?'mark':'follow',a.id,icon(r?'check':'plus')+(r?sname(a.id):'追番'),'primary')}
        ${btn('rate',a.id,icon('star',16)+(r?.score?r.score+' 分':'评分'),'glass')}
        ${btn('downloads',a.id,icon('download',16)+'磁力资源','glass')}</div>
    </div>
  </div>
  <div class="detailBody"><div class="primaryColumn"><div class="tabs sections" role="group" aria-label="作品详情">${Object.entries({overview:'概览',cast:'角色',staff:'制作',related:'关联作品'}).map(([k,v])=>choiceButton('section',k,v,k===section)).join('')}</div>
    <div id="detailContent">${detailBlock(a)}</div></div>
    <aside>${progressPanel(a)}
      <section class="facts"><h3>番剧信息</h3>${[['类型',a.type],['季度',seasonName(a)],['首播',a.date],['集数',a.eps||'待定']].map(([s,t])=>'<div class="line"><span>'+s+'</span><strong>'+esc(t)+'</strong></div>').join('')}
      <div class="line"><span>制作</span><strong>${studioLinks(a)||'待定'}</strong></div>
      ${a.coverSource?'<div class="line"><span>封面来源</span><strong>'+esc(a.coverSource)+'</strong></div>':''}
      </section>
    </aside></div>`;
}
function showSection(next){
  if(next===section)return;
  hidePreview();
  const tabs=$('.sections'),move=window.uiMotion?.track(tabs);
  section=next;
  for(const button of tabs.children){
    const active=button.dataset.v===section;
    button.classList.toggle('active',active);
    button.setAttribute('aria-pressed',String(active));
  }
  const body=$('#detailContent');
  body.innerHTML=detailBlock(index[activeId]);
  hydrate();
  move?.(body);
  syncURL();
}
function applySubject(a,d,archived=false){
  const previousPic=a.pic;
  indexStudios(a);
  syncNames(a,d);
  if(d.eps&&(!a.eps||!archived&&d.epsConfirmed))a.eps=d.eps;
  if(d.pic)a.pic=d.pic;
  if(d.summary&&(!archived||!a.summary))a.summary=d.summary;
  if(d.score&&(!archived||!a.score)){a.score=d.score;a.votes=d.votes}
  a.fetched=true;
  refreshMetadata(a,previousPic);
}
function repaintDetails(a,k){
  updateMetadataLinks(()=>paintDetails(a,k));
}
function paintDetails(a,k){
  if(inspector?.id===a.id)refreshInspector(a,k);
  if(page==='detail'&&activeId===a.id){
    const expanded=$('.sourceBio')?.open;
    const range=$('#episodeRange')?.value;
    if(k==='subject'||k==='persons')render(undefined,range);
    else{
      $('#detailContent').innerHTML=detailBlock(a);
      hydrate();
    }
    if(expanded&&$('.sourceBio'))$('.sourceBio').open=true;
  }
}
const detailRetryMs=[3000,15000,60000];
const detailVisible=a=>a&&(page==='detail'&&activeId===a.id||inspector?.id===a.id);
function scheduleDetailRetry(a,k,error){
  if(error.timer||!detailVisible(a)||document.hidden||window.navigator?.onLine===false)return;
  if(error.permanent)return;
  const exhausted=error.attempt>=detailRetryMs.length;
  if(exhausted&&error.until<=Date.now())return;
  error.timer=setTimeout(()=>{
    error.timer=null;
    if(!detailVisible(a))return;
    if(exhausted)repaintDetails(a,'retry');
    else if(!document.hidden&&window.navigator?.onLine!==false)part(a,k,error.attempt+1);
  },Math.max(error.next-Date.now(),0));
}
function retryDetails(a){
  if(!detailVisible(a))return;
  const info=detailParts.get(a.id);
  if(!info?.failed?.size)return;
  for(const [k,error] of info.failed){
    if(error.until<=Date.now())part(a,k,0);
  }
  repaintDetails(a,'retry');
}
function currentDetail(){
  return index[page==='detail'?activeId:inspector?.id];
}
window.addEventListener('online',()=>retryDetails(currentDetail()));
document.addEventListener('visibilitychange',()=>{
  const a=currentDetail();
  if(!document.hidden&&a)for(const [k,error] of detailParts.get(a.id)?.failed||[])scheduleDetailRetry(a,k,error);
});
async function readLocalDetails(a,info){
  let data;
  try{
    const response=await fetch('/api/series/'+a.id+'/local',{priority:'high',signal:window.AbortSignal?.timeout?.(4000)});
    if(!response.ok)return;
    data=await response.json();
  }catch{return}
  if(!data?.parts||!Array.isArray(data.fresh)||!Array.isArray(data.archived))return;
  for(const [k,value] of Object.entries(data.parts)){
    if(!info.fresh.has(k))info[k]=value;
  }
  info.date=data.date;
  info.archived=data.archived;
  for(const k of data.fresh){
    info.fresh.add(k);
    const timer=info.failed.get(k)?.timer;
    if(timer)clearTimeout(timer);
    info.failed.delete(k);
  }
  if(info.subject)applySubject(a,info.subject,info.archived.includes('subject'));
  repaintDetails(a,'subject');
  return true;
}
async function part(a,k,attempt){
  if(!/^\d+$/.test(a.id))return;
  if(!detailParts.has(a.id))detailParts.set(a.id,{loading:new Set(),fresh:new Set(),failed:new Map()});
  const info=detailParts.get(a.id);
  if(info.fresh.has(k)||info.loading.has(k))return;
  const previous=info.failed.get(k);
  if(previous&&attempt===undefined)return scheduleDetailRetry(a,k,previous);
  if(previous?.timer)clearTimeout(previous.timer);
  info.loading.add(k);
  // All tabs share one loopback read. Render it before starting slow remote lookups.
  info.local??=readLocalDetails(a,info);
  if(!await info.local)info.local=null;
  if(info.fresh.has(k)){info.loading.delete(k);return}
  let response,value;
  try{
    if(window.navigator?.onLine===false)throw Error();
    response=await fetch('/api/series/'+a.id+'/'+k+'?live=1',{signal:window.AbortSignal?.timeout?.(12000)});
    if(!response.ok)throw Error();
    const data=await response.json();
    const valid=k==='subject'?data&&typeof data==='object'&&!Array.isArray(data):Array.isArray(data);
    if(!valid)throw Error();
    value=data;
  }catch{
    const count=attempt??0,now=Date.now();
    const delay=Number(response?.headers?.get('Retry-After'))||0;
    const until=now+delay*1000;
    const next=Math.max(until,now+(detailRetryMs[count]||0));
    const permanent=[400,401,403,404,410].includes(response?.status);
    const error={attempt:count,next,until,permanent};
    info.failed.set(k,error);
    info[k]??=null;
    scheduleDetailRetry(a,k,error);
  }finally{
    info.loading.delete(k);
  }
  if(value!==undefined){
    info[k]=value;
    info.failed.delete(k);
    info.fresh.add(k);
    if(k==='subject')applySubject(a,value);
    if(k==='persons'){indexStudios(a);refreshMetadata(a,a.pic)}
  }
  repaintDetails(a,k);
}
// Reuse the colour sample to spot transparent layers from official sites.
// CSS fixes contrast for text and controls.
const coverHues=new Map();
function coverHue(image){
  const key=image.currentSrc||image.src;
  if(key&&coverHues.has(key))return coverHues.get(key);
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=24;
  // Reading GPU pixels back here can stall the first frame of a dialog or slide.
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  ctx.drawImage(image,0,0,24,24);
  const pixels=ctx.getImageData(0,0,24,24).data;
  const bins=Array(24).fill(0);
  let transparent=0;
  for(let i=0;i<pixels.length;i+=4){
    if(pixels[i+3]<32){transparent++;continue}
    const r=pixels[i],g=pixels[i+1],b=pixels[i+2];
    const high=Math.max(r,g,b),low=Math.min(r,g,b),c=high-low;
    if(c<36||high<80||low>185)continue;
    const h=high===r?(g-b)/c:high===g?2+(b-r)/c:4+(r-g)/c;
    bins[(Math.round(h*4)+24)%24]+=c;
  }
  const peak=Math.max(...bins);
  const layer=image.dataset.sceneArt&&transparent>pixels.length/4*.8;
  const hue=layer?null:peak>1200?bins.indexOf(peak)*15:188;
  if(key)coverHues.set(key,hue);
  return hue;
}
function paintScene(surface,image){
  sizeBillboard(image);
  if(image.dataset.cover&&surface.classList.contains('fromPoster')){
    surface.style.setProperty('--art-width',image.naturalWidth*1.1+'px');
    surface.querySelector('.coverPreview')?.remove();
  }
  try{
    const hue=coverHue(image);
    if(hue===null&&image.dataset.sceneArt){
      const a=index[image.dataset.sceneArt];
      if(a){
        // Keep the recheck time. Retrying a valid but empty file immediately
        // would loop, and a late load must not erase a newer version.
        if(a.sceneArt&&image.getAttribute('src')===sceneURL(a)){
          a.rejectedScene=a.sceneArt.version;
          delete a.sceneArt;
        }
        surface.outerHTML=inspectorArt(a);
      }
      return;
    }
    surface.style.setProperty('--hue',hue);
    if(image.closest('.scene.fromPoster'))framePoster(image,surface);
  }catch{
    // A redirect or an inaccessible canvas should not prevent the art from displaying.
  }
}
document.addEventListener('load',e=>{
  const image=e.target;
  if(image.matches?.('.film .poster img,.slideImage')&&image.isConnected){
    if(image.dataset.tileArt)return visibleTiles.observe(image);
    try{framePoster(image)}catch{} // Cross-origin art keeps the CSS fallback.
    return;
  }
  if(!image.matches?.('.scene img:is([data-cover],[data-banner],[data-key-art],[data-scene-art],.coverPreview),.titlePoster img[data-cover],.workCover img[data-cover]')||!image.isConnected)return;
  if(!image.currentSrc.startsWith(location.origin+'/'))return sizeBillboard(image);
  const surface=image.closest('.scene,.recordWork')||image.closest('.titleBanner')?.querySelector('.scene.fromPoster');
  if(!surface||surface.closest('.outgoing'))return;
  if(image.dataset.banner)checkBanner(image);
  const work=index[image.dataset.keyArt];
  if(work?.keyArt)markKeyArtCached(work);
  paintScene(surface,image);
  if(work?.keyArt)prepareNextArtwork(surface.closest('.spotlight'));
},true);

let slidesPaused=false;
try{slidesPaused=localStorage.getItem('pauseHome')==='yes'}catch{}
function pauseButton(){
  return btn('pauseHero','',slidesPaused?icon('play',15):'<i></i>','pauseHero',slidesPaused?'继续轮播':'暂停轮播');
}
function toggleSlides(){
  slidesPaused=!slidesPaused;
  try{localStorage.setItem('pauseHome',slidesPaused?'yes':'no')}catch{}
  const focus=$('.pauseHero').matches(':focus-visible');
  $('.pauseHero').outerHTML=pauseButton();
  $('.spotlight').classList.toggle('paused',slidesPaused);
  prepareNextArtwork($('.spotlight'));
  if(focus)$('.pauseHero').focus({preventScroll:true});
}
function syncHeader(){document.body.classList.toggle('scrolled',window.scrollY>22)}
window.addEventListener('scroll',syncHeader,{passive:true});
const spotlightObserver=new IntersectionObserver(entries=>{
  for(const e of entries){
    e.target.classList.toggle('inView',e.isIntersecting);
    if(e.isIntersecting)prepareNextArtwork(e.target);
  }
});
function showSlide(n){
  const stage=$('.spotlight');
  if(!stage||!heroItems.length)return;
  const active=stage.contains(document.activeElement)&&document.activeElement.matches(':focus-visible');
  const fromRail=active&&document.activeElement.closest('.heroRail');
  hero=(n+heroItems.length)%heroItems.length;
  stage.outerHTML=feature();
  // Keep only the outgoing artwork through the dissolve. Moving its node also
  // keeps the decoded image without duplicating controls or focus targets.
  if(!matchMedia('(prefers-reduced-motion: reduce)').matches){
    const previous=document.createElement('div');
    previous.className='outgoing';
    previous.dataset.id=stage.dataset.id;
    previous.style.cssText=stage.style.cssText;
    previous.setAttribute('aria-hidden','true');
    previous.append(stage.querySelector('.scene'));
    $('.storyArt').append(previous);
    previous.addEventListener('animationend',()=>previous.remove(),{once:true});
    previous.addEventListener('animationcancel',()=>previous.remove(),{once:true});
  }
  watchSpotlight();
  if(active)$(fromRail?'.heroRail .on':'.slideControls .selected')?.focus({preventScroll:true});
}
function watchSpotlight(){
  spotlightObserver.disconnect();
  const stage=$('.spotlight');
  if(!stage)return;
  stage.classList.toggle('paused',slidesPaused);
  stage.classList.toggle('away',document.hidden);
  spotlightObserver.observe(stage);
  if(heroItems.length<2)return;
  let gesture;
  const horizontalDrag=(start,end)=>{
    const dx=end.clientX-start.clientX;
    return Math.abs(dx)>Math.abs(end.clientY-start.clientY)*1.5?dx:0;
  };
  stage.onpointerdown=e=>{
    gesture=e.pointerType==='touch'&&e.isPrimary&&!e.target.closest('button')?e:null;
    stage.classList.toggle('touching',!!gesture);
  };
  // Native flings can consume the next tap on a slide number. Claim only a
  // clear, single-finger horizontal drag, leaving scroll and pinch to the page.
  stage.ontouchmove=e=>{
    if(gesture&&e.cancelable&&e.touches.length===1&&Math.abs(horizontalDrag(gesture,e.touches[0]))>8)
      e.preventDefault();
  };
  stage.onpointerup=stage.onpointercancel=e=>{
    const start=gesture;
    gesture=null;
    stage.classList.remove('touching');
    if(!start||e.type==='pointercancel'||start.pointerId!==e.pointerId)return;
    const dx=horizontalDrag(start,e);
    if(Math.abs(dx)>48)showSlide(hero+(dx<0?1:-1));
  };
}
document.addEventListener('visibilitychange',()=>{
  const stage=$('.spotlight');
  stage?.classList.toggle('away',document.hidden);
  if(!document.hidden)prepareNextArtwork(stage);
});
document.addEventListener('animationend',e=>{
  if(e.animationName==='slideTime'&&e.target.isConnected)showSlide(hero+1);
});
document.addEventListener('keydown',e=>{
  if(!e.target.closest('.spotlight,.rail')||!['ArrowRight','ArrowLeft'].includes(e.key))return;
  e.preventDefault();
  const dir=e.key==='ArrowRight'?1:-1;
  const strip=e.target.closest('.rail');
  if(!strip){
    const from=e.target.closest('[data-do="slide"]');
    return showSlide((from?+from.dataset.v:hero)+dir);
  }
  const next=e.target.closest('.card');
  if(next){
    const entry=(dir>0?next.nextElementSibling:next.previousElementSibling)?.querySelector('.entry');
    if(!entry)return;
    entry.focus({preventScroll:true});
    revealTile(entry);
    if(inspector?.key===strip.dataset.strip)inspectTile(entry);
  }
  else strip.scrollBy({left:dir*(strip.children[1]?.offsetLeft-strip.children[0].offsetLeft||0)});
});
function stripOffsets(){
  return Object.fromEntries([...document.querySelectorAll('.rail')].map(row=>[row.dataset.strip,row.scrollLeft]));
}
function updateArrows(row){
  const controls=$('[data-controls="'+row.dataset.strip+'"]');
  if(!controls)return;
  const end=row.scrollWidth-row.clientWidth;
  controls.hidden=end<=1;
  controls.firstElementChild.disabled=row.scrollLeft<1;
  controls.lastElementChild.disabled=row.scrollLeft>=end-1;
  const track=row.closest('.filmTrack');
  if(track.classList.contains('isOpen'))pointToTile(track);
}
const railObserver=new ResizeObserver(entries=>entries.forEach(({target})=>{
  const active=target.querySelector('.entry[aria-expanded=true]');
  if(active)revealTile(active);
  updateArrows(target);
}));
function railMetrics(row){
  const style=getComputedStyle(row);
  const gutter=parseFloat(style.paddingInlineStart),gap=parseFloat(style.columnGap);
  const step=row.children[0].getBoundingClientRect().width+gap;
  const count=Math.max(1,Math.floor((row.clientWidth-2*gutter+gap+1)/step));
  return {gutter,count,step};
}
function rollRail(value){
  const [key,direction]=value.split(':');
  const row=$('[data-strip="'+key+'"]');
  if(!row?.children[1])return;
  const {count,step}=railMetrics(row);
  row.scrollBy({left:+direction*count*step,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
}
function setupShowcase(offsets){
  finishInspectorMotion();
  syncHeader();watchSpotlight();
  stopInspectorChecks();
  railObserver.disconnect();
  for(const row of document.querySelectorAll('.rail')){
    row.scrollLeft=offsets[row.dataset.strip]||0;
    railObserver.observe(row);
    updateArrows(row);
    let start,dragged=false;
    row.ondragstart=e=>e.preventDefault();
    row.onpointerdown=e=>{
      dragged=false;
      if(e.pointerType!=='mouse'||e.button!==0||e.target.closest('button')||row.scrollWidth<=row.clientWidth)return;
      start={x:e.clientX,left:row.scrollLeft};
    };
    row.onpointermove=e=>{
      if(!start||!(e.buttons&1))return;
      const dx=e.clientX-start.x;
      if(!dragged&&Math.abs(dx)<7)return;
      if(!dragged){
        dragged=true;
        hidePreview();
        row.setPointerCapture(e.pointerId);
        row.classList.add('dragging');
      }
      row.scrollLeft=start.left-dx;
    };
    row.onpointerup=row.onpointercancel=row.onlostpointercapture=()=>{
      start=null;
      row.classList.remove('dragging');
    };
    row.addEventListener('click',e=>{
      if(dragged&&e.detail){e.preventDefault();e.stopPropagation()}
      dragged=false;
    },true);
    row.onscroll=()=>{movePreview();updateArrows(row)};
  }
  if(inspector)mountInspector();
}

function routeState(){
  return {page,activeId,inspector,year,q,section,hero,limit,query,status,type,selectedTags,browseYear,browseStudio,sort,full,channel,onlyMine,singleDay,gemsOffset,strips:stripOffsets(),scroll:window.scrollY,fromApp:!!history.state?.fromApp};
}
function url(){
  if(page==='detail')return detailURL(index[activeId]);
  const path=paths[page];
  const seasonal=page==='atlas'||page==='schedule';
  const params=new URLSearchParams(seasonal?{year,q}:{});
  if(page==='browse'){
    if(query.trim())params.set('q',query.trim());
    if(type)params.set('type',type);
    if(browseYear)params.set('year',browseYear);
    if(browseStudio)params.set('studio',browseStudio);
    for(const t of selectedTags)params.append('tag',t);
  }else if(page==='schedule'){
    if(channel!==today||singleDay)params.set('day',channel);
    if(singleDay)params.set('view','day');
    if(onlyMine)params.set('mine',onlyMine==='watch'?'watch':'1');
  }
  if((page==='browse'||page==='library')&&status)params.set('status',status);
  if(['browse','library','atlas'].includes(page)&&sort!=='rank')params.set('sort',sort);
  if(seasonal&&full)params.set('full','1');
  const search=params.toString();
  return search?path+'?'+search:path;
}
function syncURL(){history.replaceState(routeState(),'',url())}
function navigate(next,id='',push=true,filters={}){
  // Commit the route, URL and DOM together. If a newer click interrupts a
  // capture, the skipped destination should never enter browser history.
  const animate=push&&!Object.hasOwn(filters,'query')&&(page!==next||activeId!==id);
  const draw=()=>openPage(next,id,push,filters);
  if(window.uiMotion)window.uiMotion.page(draw,animate);
  else draw();
}
function openPage(next,id,push,filters){
  if(undo)delete undo.origin;
  if(push)syncURL();
  closePopups();inspector=null;reset();query='';
  if(next==='browse'){
    query=filters.query||'';
    browseStudio=(filters.studio||'').trim().slice(0,180);
    selectedTags=browseTags(filters.tags);
    if(years.includes(+filters.year))browseYear=filters.year;
    if(formats.includes(filters.type))type=filters.type;
    if(filters.status==='none'||Object.hasOwn(states,filters.status))status=filters.status;
  }
  syncSearchInput();
  page=next;activeId=id;section='overview';hero=0;onlyMine=false;channel=today;singleDay=false;
  if(next==='library'&&Object.hasOwn(states,filters.status))status=filters.status;
  if(['browse','library','atlas'].includes(next)&&Object.hasOwn(sorts,filters.sort))sort=filters.sort;
  if(next==='atlas'&&filters.full!==undefined)full=filters.full;
  if(next==='atlas'&&filters.period){[year,q]=filters.period;prefs()}
  if(next==='schedule'&&filters.singleDay){singleDay=true;full=false}
  if(next==='schedule'&&!push){
    const params=new URLSearchParams(location.search);
    if(/^[1-7]$/.test(params.get('day')))channel=+params.get('day');
    singleDay=params.get('view')==='day';
    onlyMine=params.get('mine')==='watch'?'watch':params.get('mine')==='1';
    full=params.get('full')==='1';
  }
  if(next==='home'&&year<currentYear-9){year=currentYear;q=currentQ}
  if(push)history.pushState({...routeState(),scroll:0,fromApp:true},'',url());
  render();window.scrollTo(0,0);
}
function route(){
  inspectorBack=false;
  if(undo)delete undo.origin;
  const state=history.state;
  if(state&&(Object.hasOwn(paths,state.page)||(state.page==='detail'&&index[state.activeId]))&&state.selectedTags){
    // Back/Forward within an existing shelf must not rebuild the carousel,
    // re-fetch covers, or restore the scroll offsets from a different row.
    if(state.page===page&&['home','stats'].includes(page)&&state.year===year&&state.q===q){
      if(!state.inspector&&inspector&&$('#inspector')){
        closePopups();hidePreview();return returnToShelf();
      }
      const entry=state.inspector&&!inspector&&inspectorTile(state.inspector);
      if(entry){
        closePopups();hidePreview();
        const before=entry.getBoundingClientRect().top;
        const visible=finishInspectorMotion(entry.closest('.shelf'));
        inspector=state.inspector;
        mountInspector();
        if(visible!==undefined)window.scrollBy({top:entry.getBoundingClientRect().top-before,behavior:'instant'});
        moveInspector($('#inspector').parentElement,true,state.scroll,visible);
        window.scrollTo({top:state.scroll,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
        return focusInspector();
      }
    }
    const restore=()=>{
      inspector=state.inspector&&['stats','home'].includes(state.page)?state.inspector:null;
      ({page,activeId,year,q,section,hero,limit,query,status,type,selectedTags,browseYear,browseStudio='',sort,full,channel,onlyMine,singleDay=false,gemsOffset=0}=state);
      syncSearchInput();bulk=false;chosen.clear();closePopups();render(state.strips);window.scrollTo(0,state.scroll||0);
      if(inspector)focusInspector();
    };
    if(window.uiMotion)return window.uiMotion.page(restore,state.page!==page||state.activeId!==activeId);
    return restore();
  }
  const slug=location.pathname.split('/')[2],a=slug?.startsWith('bgm-')?index[slug.slice(4)]:byAid.get(slug);
  const params=new URLSearchParams(location.search);
  if(location.pathname===paths.browse)return navigate('browse','',false,{
    query:params.get('q'),tags:params.getAll('tag'),year:params.get('year'),studio:params.get('studio'),
    type:params.get('type'),status:params.get('status'),sort:params.get('sort')
  });
  if(params.has('year')&&years.includes(+params.get('year'))&&[-1,0,1,2,3].includes(+params.get('q'))){
    year=+params.get('year');q=+params.get('q');
  }
  if(location.pathname===paths.library||location.pathname===paths.atlas){
    return navigate(location.pathname===paths.library?'library':'atlas','',false,{
      status:params.get('status'),sort:params.get('sort'),full:params.get('full')==='1'
    });
  }
  navigate(a?'detail':Object.keys(paths).find(k=>paths[k]===location.pathname)||'home',a?.id,false);
  syncURL();
}
history.scrollRestoration='manual';
window.addEventListener('popstate',route);
document.addEventListener('mouseover',e=>{
  clearTimeout(hoverTimer);
  const el=e.target.closest('[data-do="pickYear"]');
  if(!el||+el.dataset.v===menuYear)return;
  const menu=el.closest('.periodMenu');
  hoverTimer=setTimeout(()=>{
    if(menu.isConnected&&!menu.hidden&&!menu.dataset.pinned&&el.matches(':hover'))fillQuarters(+el.dataset.v);
  },130);
});
document.addEventListener('keydown',e=>{
  const open=$('.periodMenu:not([hidden])');
  if(e.key==='Escape'&&open&&!modal.open&&!resourceModal.open){
    e.preventDefault();
    open.hidden=true;
    $('.periodButton').focus({preventScroll:true});
  }
});
document.addEventListener('click',e=>{
  if(!e.target.closest('.seasonSelect')&&$('.periodMenu'))$('.periodMenu').hidden=true;
});
