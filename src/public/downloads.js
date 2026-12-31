'use strict';
const sites={dmhy:'动漫花园',mikan:'蜜柑计划',nyaa:'Nyaa',garden:'AnimeGarden'};
const batchSize=24;
let releaseView=null;

// Keep these web searches in step with the feed terms in releases.search().
function sourceSearch(site,v){
  const term=v.query||v.a.title;
  switch(site){
    case 'dmhy':return 'https://share.dmhy.org/topics/list?'+new URLSearchParams({keyword:term,sort_id:2});
    case 'mikan':return 'https://mikanani.me/Home/Search?'+new URLSearchParams({searchstr:term});
    case 'nyaa':return 'https://nyaa.si/?'+new URLSearchParams({q:v.query||v.a.roman||term,c:'1_0',f:0});
    case 'garden':{
      const params=new URLSearchParams({type:'动画'});
      for(const word of term.trim().split(/\s+/))params.append('search',word);
      return 'https://animes.garden/resources?'+params;
    }
    default:return '';
  }
}

function downloads(a){
  const tabs=Object.entries({all:'全部',...sites}).map(([key,label])=>
    `<button type="button" data-do="site" data-v="${key}" aria-pressed="${key==='all'}">${label}<small>…</small></button>`
  ).join('');
  const back=modal.open||page==='detail'&&activeId===a.id;
  const subject=btn(back?'close':'open',a.id,'<span>'+esc(a.title)+'</span>'+icon('chevron-right',14),
    'releaseSubject',modal.open?'返回编辑记录':'查看《'+a.title+'》详情');
  popup('磁力资源',`<div class="releaseControls">
      <div class="releaseSearch"><label>${icon('search',18)}
        <input type="search" aria-label="资源搜索词" id="custom" autocomplete="off" maxlength="100" placeholder="输入番名或别名"></label>
        ${btn('find','','搜索','primary')}</div>
      <div class="releaseAliases"></div>
      <div id="sources" role="group" aria-label="资源来源">${tabs}</div>
      <div class="releaseFilters">
        <label>${icon('list-filter',17)}<input type="search" id="needle" aria-label="筛选集数、字幕组或关键词" placeholder="集数、字幕组"></label>
        <select id="resolution" aria-label="分辨率"><option value="">全部画质</option><option>2160P</option><option>1080P</option><option>720P</option></select>
        <select id="subtitle" aria-label="字幕"><option value="">全部字幕</option><option>简中</option><option>繁中</option><option>双语</option></select>
      </div>
    </div>
    <div id="sourceStatus" role="status"></div>
    <div id="releaseList" tabindex="0" role="region" aria-label="资源列表"></div>
    <div class="releaseFooter"><span id="releaseCount" role="status"></span><span>请核对季数和字幕，仅获取有权使用的内容。</span></div>`,'wide downloadDialog',resourceModal,subject);
  $('#releaseList').onscroll=event=>{
    const choice=releaseView?.choice;
    if(choice&&choice.scrollTop!==event.target.scrollTop)choice.menu.hidePopover();
  };
  $('#needle').oninput=$('#resolution').onchange=$('#subtitle').onchange=resetReleases;
  $('#custom').onkeydown=e=>{
    if(e.key==='Enter'&&!e.isComposing){e.preventDefault();searchReleases(a,e.target.value.trim())}
    // Chrome otherwise clears an already submitted query but leaves its results onscreen.
    if(e.key==='Escape'&&!e.isComposing&&e.target.value===(releaseView?.query||a.title)){
      e.preventDefault();e.stopPropagation();resourceModal.close();
    }
  };
  if(!matchMedia('(pointer: coarse) and (hover: none)').matches)pauseCardLoading();
  searchReleases(a,'','all');
}
resourceModal.addEventListener('close',()=>{
  if(resourceModal.open)return;
  releaseView?.controller.abort();
  releaseView=null;
  resumeCardLoading();
  afterDialogClose(resourceModal,()=>resourceModal.replaceChildren());
});

function searchReleases(a,query,site=releaseView.site){
  releaseView?.controller.abort();
  if(query===a.title)query='';
  const view={a,query,site,groups:{},errors:{},pending:new Set(Object.keys(sites)),
    choose:'showPopover' in resourceModal&&!matchMedia('(pointer: coarse) and (hover: none)').matches,
    limit:batchSize,shown:[],controller:new AbortController()};
  releaseView=view;
  const term=query||a.title;
  $('#custom').value=term;
  const terms=[...new Set([a.title,a.jp,a.roman,...a.aliases])].filter(t=>t&&t.length<=100&&t!==term).slice(0,4);
  $('.releaseAliases').innerHTML=terms.length?'<span>换个译名</span>'+terms.map(t=>btn('aliasSearch',t,esc(t),'',t)).join(''):'';
  resetReleases();
  for(const key of Object.keys(sites))querySource(view,key);
}
async function querySource(view,site,retry=false){
  try{
    const params=new URLSearchParams({id:view.a.id,q:view.query});
    if(retry)params.set('refresh','1');
    const response=await fetch('/api/releases/'+site+'?'+params,{signal:view.controller.signal});
    const data=await response.json();
    if(response.ok&&Array.isArray(data)){
      delete view.errors[site];
      if(site==='dmhy')view.dmhyMirrorReason=response.headers?.get('X-DMHy-Direct-Error');
      view.groups[site]=data.filter(r=>typeof r?.title==='string'&&/^magnet:\?xt=urn:btih:[a-f0-9]{40}(?:&|$)/i.test(r.magnet));
    }else view.errors[site]=data?.direct?data:{direct:response.status===502?'unknown':'http_'+response.status};
  }catch(e){
    if(view.controller.signal.aborted)return;
    view.errors[site]={direct:e instanceof SyntaxError?'format':'connection'};
  }
  view.pending.delete(site);
  paintReleases(view);
}
function failureText(reason){
  if(/^http_\d{3}$/.test(reason))return 'HTTP '+reason.slice(5);
  return ({dns:'域名解析失败',timeout:'连接超时',format:'响应格式异常',internal:'本地处理异常',
    connection:'连接失败',query:'搜索词过长',unknown:'未返回错误详情，可重启应用后再试'})[reason]||'查询失败';
}

function releaseTags(title){
  const tags=[];
  const quality=title.match(/(?:^|\D)(2160|1080|720)(?!\d)/i);
  if(quality)tags.push(quality[1]+'P');
  else if(/(?:^|[^a-z\d])4k(?!\d)/i.test(title))tags.push('2160P');
  if(/[简簡](?=[体體繁中日英字内內外]|[^\u3400-\u9fff]|$)|(?:^|[^a-z])(?:chs|zh-hans)(?![a-z])|(?:^|[\[【(])gb(?![a-z])/i.test(title))tags.push('简中');
  if(/繁(?=[体體简簡中日英字内內外]|[^\u3400-\u9fff]|$)|(?:^|[^a-z])(?:cht|big5|zh-hant)(?![a-z])/i.test(title))tags.push('繁中');
  if(/[双雙][语語]|[简簡繁中]日|日[简簡繁中]/.test(title))tags.push('双语');
  return tags;
}
const releaseKey=row=>row.magnet.split('&')[0].toLowerCase();
function releaseRows(v,{filter='',quality='',sub=''}={}){
  const groups={...v.groups},errors={...v.errors};
  // An empty RSS response is authoritative. Never label an in-flight direct query as a mirror.
  if(errors.dmhy&&!groups.dmhy?.length){
    const fallback=groups.garden?.filter(r=>r.provider==='dmhy');
    if(fallback?.length){
      groups.dmhy=fallback.map(r=>({...r,mirror:'garden',directError:errors.dmhy.direct}));
      delete errors.dmhy;
    }
  }
  const mirrored=!!v.dmhyMirrorReason||groups.dmhy?.[0]?.mirror==='garden';
  const merged=new Map(),torrents=new Map();
  for(const site of Object.keys(sites)){
    for(const r of groups[site]||[]){
      const hash=releaseKey(r);
      // A matching feed can supply a seed file even on a magnet-only source tab.
      if(!torrents.get(hash))torrents.set(hash,r.torrent||'');
      if(v.site!=='all'&&v.site!==site)continue;
      const entry=merged.get(hash);
      if(!entry){
        merged.set(hash,{...r,sources:[site],tags:releaseTags(r.title),keywords:[r.title,r.group]});
        continue;
      }
      if(!entry.sources.includes(site))entry.sources.push(site);
      entry.keywords.push(r.title,r.group);
      for(const tag of releaseTags(r.title))if(!entry.tags.includes(tag))entry.tags.push(tag);
      entry.size||=r.size;
      entry.group||=r.group;
      entry.date||=r.date;
      if(!entry.magnet.includes('&tr=')&&r.magnet.includes('&tr='))entry.magnet=r.magnet;
    }
  }
  for(const [hash,row] of merged)row.torrent||=torrents.get(hash);
  const normalized=s=>s.normalize('NFKC').toLowerCase();
  const words=normalized(filter.trim()).split(/\s+/).filter(Boolean);
  const rows=[...merged.values()].filter(r=>{
    if(quality&&!r.tags.includes(quality)||sub&&!r.tags.includes(sub))return false;
    const haystack=normalized(r.keywords.join(' '));
    return words.every(word=>haystack.includes(word));
  }).sort((a,b)=>(b.date||'').localeCompare(a.date||''));
  return {groups,errors,mirrored,rows,total:torrents.size,filtering:!!(quality||sub||words.length)};
}

function releaseItem(r,i,mirrored,choose){
  const names=r.sources.map(s=>s==='dmhy'&&mirrored?'动漫花园（镜像）':sites[s]);
  const tags=r.tags.map(tag=>'<b>'+tag+'</b>').join('');
  const meta=[r.size,r.date,r.group&&!r.title.includes(r.group)?r.group:''].filter(Boolean).join(' · ');
  const trigger=choose?`<button type="button" class="get" data-index="${i}" popovertarget="download-${i}">${icon('download',15)}<span aria-live="polite">下载</span>${icon('chevron-down',13)}</button>
    <div id="download-${i}" class="downloadMenu" popover role="group" aria-label="选择下载方式"></div>`:
    `<a class="get" href="${esc(r.magnet)}">${icon('download',15)}下载</a>`;
  return `<article class="release"><div class="releaseInfo"><strong>${esc(r.title)}</strong>
    <div class="releaseMeta">${tags}<span>${esc(meta)}</span><small>${names.join(' / ')}</small></div></div>
    <div class="releaseActions">${btn('copy',i,'复制磁力','plain')}${trigger}</div></article>`;
}

const downloadClients={thunder:'迅雷',qbittorrent:'qBittorrent'};
function torrentOption(url){
  const label=icon('download',16)+'浏览器下载';
  if(!/^https:\/\/(?:mikanani\.me\/Download\/(?:[0-9]{8}\/)?[a-f0-9]{40}|nyaa\.si\/download\/[0-9]+)\.torrent$/i.test(url)){
    return `<button type="button" disabled>${label}<small>未提供种子</small></button>`;
  }
  return `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer" download>${label}<small>.torrent 种子</small></a>`;
}
function downloadOptions(row){
  return `${torrentOption(row.torrent)}
    <button type="button" data-client="thunder">${icon('cloud-download',16)}${downloadClients.thunder}</button>
    <button type="button" data-client="qbittorrent"><b aria-hidden="true">qb</b>${downloadClients.qbittorrent}</button>
    <a class="defaultClient" href="${esc(row.magnet)}">${icon('external-link',16)}系统默认应用</a>
    <div role="status"></div>`;
}
// A late feed can reorder or replace every button. Track the transfer by info hash.
const deliveries=new Map();
function showDeliveries(){
  if(!releaseView?.choose)return;
  for(const button of resourceModal.querySelectorAll('.get[data-index]')){
    const current=deliveries.get(releaseKey(releaseView.shown[button.dataset.index]));
    const label=button.querySelector('span');
    const text=!current?'下载':current.sent?'已发送':'发送中';
    if(label.textContent!==text)label.textContent=text;
  }
}
async function launchDownload({menu,row},client){
  if(menu.hasAttribute('aria-busy'))return;
  const name=downloadClients[client],status=menu.querySelector('[role=status]');
  const key=releaseKey(row),previous=deliveries.get(key);
  if(previous&&(!previous.sent||previous.client===client)){
    status.textContent=previous.sent?'已发送至'+name+'，请在客户端确认。':'正在发送至'+downloadClients[previous.client]+'…';
    status.className='deliveryNote';
    return;
  }
  const delivery={client,sent:false};
  deliveries.set(key,delivery);
  showDeliveries();
  status.className='';
  menu.setAttribute('aria-busy','true');
  status.textContent='正在打开'+name+'…';
  try{
    const response=await fetch('/api/download',{method:'POST',priority:'high',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({client,magnet:row.magnet})});
    const result=await response.json();
    if(!response.ok||!result.opened){
      status.textContent=result.missing?'未找到'+name+'，请确认已安装或复制磁力链接。':
        response.status===403?'请重启放課後并刷新页面后再试。':'无法打开'+name+'，请尝试复制磁力链接。';
      return;
    }
    delivery.sent=true;
    if(status.isConnected)menu.hidePopover();
    setTimeout(()=>{
      if(deliveries.get(key)!==delivery)return;
      deliveries.delete(key);
      showDeliveries();
    },2200);
  }catch{
    status.textContent='无法连接放課後，请检查本地服务。';
  }finally{
    if(!delivery.sent)deliveries.delete(key);
    showDeliveries();
    if(status.isConnected)menu.removeAttribute('aria-busy');
  }
}
resourceModal.addEventListener('click',event=>{
  const view=releaseView,trigger=event.target.closest('.get[popovertarget]');
  if(!view)return;
  if(trigger){
    const menu=trigger.popoverTargetElement,row=view.shown[trigger.dataset.index];
    if(menu.matches(':popover-open'))return;
    menu.innerHTML=downloadOptions(row);
    menu.removeAttribute('aria-busy');
    const choice={menu,row,scrollTop:$('#releaseList').scrollTop};
    view.choice=choice;
    menu.ontoggle=()=>{
      if(menu.matches(':popover-open')||view.choice!==choice)return;
      view.choice=null;
      if(view.deferred){view.deferred=false;paintReleases(view)}
    };
    return;
  }
  const menu=event.target.closest('.downloadMenu');
  if(!menu||menu!==view.choice?.menu)return;
  if(event.target.closest('a'))menu.hidePopover();
  const option=event.target.closest('[data-client]');
  if(option)launchDownload(view.choice,option.dataset.client);
});
function sourceNote(site,v,{groups,errors,mirrored}){
  const all=site==='all',error=errors[site],mirror=site==='dmhy'&&mirrored;
  const waiting=all?v.pending.size:v.pending.has(site);
  const total=Object.keys(sites).length,failed=Object.keys(errors).length;
  const direct=error?.direct||groups[site]?.[0]?.directError||(mirror&&v.dmhyMirrorReason);
  let state='origin',message,action=all?'刷新全部':'刷新';
  if(waiting){
    state='loading';
    message=all?'正在查询 '+waiting+' 个来源':'正在查询 '+sites[site];
  }else if(all){
    message=failed?(total-failed)+' / '+total+' 个来源可用':'已汇总 '+total+' 个来源';
    if(failed)state='partial';
  }else if(error){
    state='issue';
    message=sites[site]+' · '+failureText(direct)+(error.mirror?'，镜像'+failureText(error.mirror):'');
    if(groups[site]?.length)message+=mirror?'，保留上次镜像结果':'，保留上次结果';
    action=mirror?'重试直连':'重试';
  }else if(mirror){
    state='partial';
    message='动漫花园 · '+(direct?failureText(direct)+'，':'')+
      (groups.dmhy?.length?'使用 AnimeGarden 镜像':'AnimeGarden 镜像暂无结果');
    action='重试直连';
  }else if(!groups[site]?.length){
    message=sites[site]+' · 暂无结果';
  }else{
    message=sites[site]+' · '+(site==='garden'?'API':'RSS');
  }
  const symbol=waiting?'refresh-ccw':state==='origin'?'circle-check':'info';
  const original=all?'':`<a target="_blank" rel="noopener noreferrer" href="${esc(sourceSearch(site,v))}" aria-label="在${sites[site]}原站搜索">原站搜索${icon('external-link',13)}</a>`;
  const label=action+(all?'来源':' '+sites[site]);
  const retry=`<button type="button" class="plain" data-do="retrySource" data-v="${site}" aria-label="${label}" aria-disabled="${!!waiting}">${icon('refresh-ccw',14)}${action}</button>`;
  return `<div class="sourceNote ${state}"><span>${icon(symbol,15)}${esc(message)}</span><div>${retry}${original}</div></div>`;
}
function resetReleases(){
  releaseView.limit=batchSize;
  $('#releaseList').scrollTop=0;
  paintReleases(releaseView);
}
function paintReleases(v){
  const list=$('#releaseList');
  if(v!==releaseView||!list||!resourceModal.open)return;
  const result=releaseRows(v,{
    filter:$('#needle').value,quality:$('#resolution').value,sub:$('#subtitle').value
  });
  const {groups,errors,mirrored,rows,total,filtering}=result;
  // A late source must not move the selected item or change the target mid-click.
  if(v.choice?.menu.matches(':popover-open')){
    const {row,menu}=v.choice,key=releaseKey(row);
    const match=rows.find(item=>releaseKey(item)===key);
    if(match?.torrent&&menu.firstElementChild.disabled)menu.firstElementChild.outerHTML=torrentOption(match.torrent);
    v.deferred=true;
    return;
  }
  const relevant=k=>v.site==='all'||k===v.site;
  const waiting=[...v.pending].filter(relevant);
  if(v.site==='dmhy'&&errors.dmhy&&v.pending.has('garden'))waiting.push('garden');
  for(const tab of $('#sources').children){
    const k=tab.dataset.v;
    tab.setAttribute('aria-pressed',String(k===v.site));
    tab.classList.toggle('failed',!!errors[k]);
    tab.querySelector('small').textContent=k==='all'?total:errors[k]?'失败':groups[k]?.length??'…';
  }
  const status=sourceNote(v.site,v,result);
  if(v.status!==status){
    const bar=$('#sourceStatus');
    const focus=bar.contains(document.activeElement)?document.activeElement.localName:'';
    bar.innerHTML=status;
    if(focus==='a'||focus==='button')bar.querySelector(focus)?.focus({preventScroll:true});
    v.status=status;
  }
  let notices=v.site==='all'?Object.keys(sites)
    .filter(k=>errors[k]||k==='dmhy'&&mirrored)
    .map(k=>sourceNote(k,v,result)).join(''):'';
  $('#releaseCount').innerHTML=(filtering?'匹配 ':'共 ')+`<b>${rows.length}</b> 条`+(filtering?btn('clearReleases','','清除筛选','plain'):'');
  v.shown=rows.slice(0,v.limit);
  if(!rows.length&&!waiting.length){
    const failed=v.site==='all'?Object.keys(errors).length===Object.keys(sites).length:errors[v.site];
    const message=failed?'来源暂时无法连接':filtering?'没有符合筛选条件的资源':'未找到资源，试试其他译名';
    notices+=`<div class="releaseEmpty">${icon('search-x',30)}${message}
      ${filtering?btn('clearReleases','','清除筛选','secondary'):''}</div>`;
  }
  const content=notices+v.shown.map((r,i)=>releaseItem(r,i,mirrored,v.choose)).join('')+
    (rows.length>v.limit?btn('loadReleases','','再显示 '+Math.min(batchSize,rows.length-v.limit)+' 条'+icon('chevron-down',15),'continueList'):'');
  if(content!==v.rendered){
    list.innerHTML=content;
    v.rendered=content;
    if(deliveries.size)showDeliveries();
  }
}
async function releaseAction(action,v,el){
  const r=releaseView;
  if(!r)return;
  if(action==='site'){
    const move=window.uiMotion?.track($('#sources'));
    r.site=v;
    resetReleases();
    move?.($('#releaseList'));
    return;
  }
  if(action==='retrySource'){
    if(el?.getAttribute('aria-disabled')==='true')return;
    const keys=Object.keys(sites).filter(k=>(v==='all'||k===v)&&!r.pending.has(k));
    if(!keys.length)return;
    for(const key of keys){
      r.pending.add(key);
      delete r.errors[key];
    }
    paintReleases(r);
    return Promise.all(keys.map(k=>querySource(r,k,true)));
  }
  if(action==='aliasSearch')return searchReleases(r.a,v===r.a.title?'':v);
  if(action==='find')return searchReleases(r.a,$('#custom').value.trim());
  if(action==='clearReleases'){
    $('#resolution').value=$('#subtitle').value=$('#needle').value='';
    resetReleases();
    return $('#needle').focus();
  }
  if(action==='loadReleases'){r.limit+=batchSize;return paintReleases(r)}
  if(action==='copy'){
    const magnet=r.shown[v].magnet;
    try{
      await navigator.clipboard.writeText(magnet);
      el.textContent='已复制';
      setTimeout(()=>{el.textContent='复制磁力'},2200);
    }catch{
      const row=el.closest('.release');
      let field=row.querySelector('input');
      if(!field){
        field=document.createElement('input');
        field.value=magnet;field.readOnly=true;
        field.setAttribute('aria-label','手动复制磁力链接');
        row.append(field);
      }
      el.textContent='手动复制';
      field.select();
    }
  }
}
