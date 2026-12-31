'use strict';

// Apply the mode before the stylesheets load so reopening the app doesn't flash the other theme.
const systemLight=window.matchMedia('(prefers-color-scheme: light)');
function applyAppearance(value){
  const root=document.documentElement;
  root.dataset.appearance=['light','system'].includes(value)?value:'dark';
  root.dataset.theme=value==='light'||(value==='system'&&systemLight.matches)?'light':'dark';
  if(document.body)document.querySelector('meta[name=theme-color]').content=getComputedStyle(root).backgroundColor;
}
try{applyAppearance(localStorage.getItem('appearance'))}catch{applyAppearance('dark')}
systemLight.addEventListener('change',()=>{
  if(document.documentElement.dataset.appearance==='system')applyAppearance('system');
});
document.addEventListener('DOMContentLoaded',()=>applyAppearance(document.documentElement.dataset.appearance));

const cacheGroups={thumbs:'缩略图',covers:'标准封面',originals:'原图'};
const cacheRetryNotice='暂时无法读取缓存状态，正在自动重试…';
let cacheTimer, cacheSequence=0, lastUsageCheck=0;
function cacheSize(bytes){
  if(bytes<1024)return bytes+' B';
  const unit=bytes>=1024**3?3:bytes>=1024**2?2:1;
  return (bytes/1024**unit).toFixed(1)+' '+['','KB','MB','GB'][unit];
}
function artworkProgress(hd){
  if(!hd)return '';
  const labels={checking:'正在核对本机缓存',running:'正在搜集',idle:'本轮检查完成',retry:'等待重试',
    disk:'磁盘剩余空间不足 2 GB',paused:'已暂停',disabled:'已按画质或省流设置暂停'};
  const count=n=>n.toLocaleString();
  const when=hd.next&&['retry','disk'].includes(hd.phase)?' · '+new Date(hd.next*1000).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})+' 重试':'';
  return `<section class="artworkProgress">
    <div class="line"><strong>全库高清图</strong><b>已检查 ${count(hd.checked)} / ${count(hd.total)}</b></div>
    <progress aria-label="全库高清图检查进度" max="${hd.total||1}" value="${hd.checked}"></progress>
    <div class="cacheState">${labels[hd.phase]}${when}</div>
    <div class="cacheState"><strong>已缓存高清 ${count(hd.cached)} 部</strong>${hd.missing?' · 暂无高清 '+count(hd.missing)+' 部':''}${hd.retry?' · 待重试 '+count(hd.retry)+' 部':''}</div>
  </section>`;
}
function paintCache(data){
  const {year,total,cached,missingId,phase,next,paused,usage,deleted}=data;
  const when=!paused&&next?new Date(next*1000).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):'';
  const labels={checking:'正在检查',running:'正在预加载',idle:cached===total?'已全部缓存':'已完成本轮检查',retry:'等待重试',disk:'磁盘剩余空间不足',paused:'已暂停'};
  $('#cacheProgress').innerHTML=`<div class="line"><strong>${year-9} – ${year} 年封面</strong><b>${cached.toLocaleString()} / ${total.toLocaleString()}</b></div>
    <progress aria-label="近十年封面缓存" max="${total||1}" value="${cached}"></progress>
    <div class="cacheState">${paused?labels.paused:labels[phase]}${missingId?' · '+missingId+' 部待匹配':''}${when?' · 下次检查 '+when:''}</div>`+artworkProgress(data.hd);
  const pause=$('#pausePreload');
  pause.hidden=false;
  pause.dataset.cache=paused?'resume':'pause';
  pause.textContent=paused?'开启预加载':'暂停预加载';
  if(usage){
    const bytes=Object.values(usage).reduce((n,x)=>n+x.bytes,0);
    $('#cacheTotal').textContent=cacheSize(bytes);
    $('#cacheUsage').innerHTML=Object.entries(cacheGroups).map(([key,name])=>{
      const {count,bytes}=usage[key];
      return `<div><span>${name}<small>${count.toLocaleString()} 张</small></span><strong>${cacheSize(bytes)}</strong>
        <button type="button" data-clear="${key}" aria-label="清理${name}" ${count?'':'disabled'}>清理</button></div>`;
    }).join('');
    $('[data-clear=all]').disabled=!Object.values(usage).some(x=>x.count);
  }
  if(deleted)$('#cacheNotice').textContent=`已清理 ${deleted.count} 张，释放 ${cacheSize(deleted.bytes)}${deleted.failed?'，'+deleted.failed+' 项清理失败':''}。`;
}
async function cacheProgress(command=null,progressOnly=false,retryDelay=5000){
  clearTimeout(cacheTimer);
  const panel=$('#storage');
  if(!modal.open||!panel||panel.hidden)return;
  const request=++cacheSequence,notice=$('#cacheNotice');
  const active=()=>request===cacheSequence&&panel.isConnected&&modal.open&&!panel.hidden;
  if(!progressOnly){
    panel.setAttribute('inert','');
    panel.setAttribute('aria-busy','true');
    notice.textContent=command?.action==='clear'?'正在清理…':'';
  }
  try{
    const usage=!command&&(!progressOnly||Date.now()-lastUsageCheck>=30000);
    const url=usage?'/api/cache?usage=1':'/api/cache';
    const r=await fetch(url,command?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(command)}:{});
    if(!r.ok)throw Error();
    const data=await r.json();
    if(command?.action==='clear'){
      if(['all','originals'].includes(command.scope))forgetScenes();
      for(const a of all){
        if(['all','originals'].includes(command.scope)){
          delete a.cachedOriginal;
          if(a.keyArt)a.keyArt.cached=false;
        }
        if(['all','thumbs'].includes(command.scope))delete a.cachedThumb;
      }
    }
    if(!active())return;
    if(data.usage)lastUsageCheck=Date.now();
    if(notice.textContent===cacheRetryNotice)notice.textContent='';
    paintCache(data);
    if(!data.paused)cacheTimer=setTimeout(()=>cacheProgress(null,true),3000);
  }catch{
    if(active()){
      // Keep the last good counts across a service restart. Only retry a
      // read, since a lost response does not mean a clear or pause failed.
      const progress=$('#cacheProgress');
      if(!progress.querySelector('progress'))progress.textContent='等待本机服务响应…';
      if(command)notice.textContent='未能确认操作结果，请核对刷新后的缓存状态。';
      else if(!notice.textContent)notice.textContent=cacheRetryNotice;
      lastUsageCheck=0;
      cacheTimer=setTimeout(()=>cacheProgress(null,true,Math.min(60000,retryDelay*2)),retryDelay);
    }
  }finally{
    if(request===cacheSequence){
      panel.removeAttribute('inert');
      panel.removeAttribute('aria-busy');
    }
  }
}
// Capture both controls together so a second click during the transition
// keeps the user's pending accent and light/dark selection.
function previewTheme(){
  const appearance=modal.querySelector('[data-appearance][aria-pressed=true]').dataset.appearance;
  const palette=modal.querySelector('[name=palette]:checked').value;
  const draw=()=>{
    const root=document.documentElement;
    if(root.dataset.appearance!==appearance)applyAppearance(appearance);
    if(root.dataset.palette!==palette)setPalette(palette);
  };
  if(window.uiMotion)window.uiMotion.replace(document,'theme',draw);
  else draw();
}
document.addEventListener('click',e=>{
  const button=e.target.closest('.settingsDialog button');
  if(!button)return;
  const {appearance,settings:tab,clear,cache}=button.dataset;
  if(appearance){
    if(button.getAttribute('aria-pressed')==='true')return;
    for(const b of modal.querySelectorAll('[data-appearance]'))b.setAttribute('aria-pressed',String(b===button));
    previewTheme();
    try{localStorage.setItem('appearance',appearance)}catch{}
  }
  if(tab){
    const move=window.uiMotion?.track($('.settingsTabs'));
    for(const b of modal.querySelectorAll('[data-settings]')){
      b.classList.toggle('active',b===button);
      b.setAttribute('aria-pressed',String(b===button));
    }
    for(const section of modal.querySelectorAll('.settingsBody>section'))section.hidden=section.id!==tab;
    $('.settingsBody').scrollTop=0;
    move?.($('.settingsBody'));
    clearTimeout(cacheTimer);
    $('#cacheConfirm').hidden=true;
    if(tab==='storage')cacheProgress();
  }
  if(clear){
    const confirm=$('#cacheConfirm');
    confirm.innerHTML=`<p>确定清理${cacheGroups[clear]||'全部图片缓存'}？清理后会暂停预加载，收藏、笔记和自定义横幅都会保留。</p>
      <div class="actions"><button type="button" class="secondary" data-cache="cancel">取消</button>
      <button type="button" class="primary" data-cache="clear" data-scope="${clear}">确认清理</button></div>`;
    confirm.hidden=false;
    $('#cacheNotice').textContent='';
    confirm.querySelector('[data-cache=cancel]').focus();
  }
  if(cache){
    $('#cacheConfirm').hidden=true;
    if(cache==='cancel')return;
    if(cache==='refresh')return cacheProgress();
    const command={action:cache};
    if(cache==='clear')command.scope=button.dataset.scope;
    cacheProgress(command);
  }
});
document.addEventListener('close',e=>{
  if(e.target.id==='modal')clearTimeout(cacheTimer);
},true);

function openArtwork(a){
  const original=/^\d+$/.test(a.id)?'/original/'+a.id+(window.navigator?.onLine===false?'?cached=1':''):null;
  const sources=[...new Set([original,standardCover(a),standardCover(a,true)].filter(Boolean))];
  popup(a.title,`<div class="artViewport"><img alt="${esc(a.title)}"></div>
    <div class="artBar"><span role="status">正在载入封面…</span><button type="button" class="secondary" hidden>实际大小</button></div>`,'artDialog',resourceModal);
  const img=resourceModal.querySelector('img'),status=resourceModal.querySelector('[role=status]'),zoom=resourceModal.querySelector('.artBar button');
  function load(){
    const src=sources.shift();
    if(!src){
      img.hidden=true;
      status.textContent='暂无可用封面，请检查网络后重试。';
      return;
    }
    img.onload=()=>{
      if(src===original)a.cachedOriginal=true;
      const label=src===original?'原图':original?'原图暂不可用，已显示备用封面':'当前可用封面';
      status.textContent=label+' · '+img.naturalWidth+' × '+img.naturalHeight;
      zoom.hidden=false;
    };
    img.onerror=load;
    img.src=src;
  }
  zoom.onclick=img.onclick=()=>{
    const real=img.classList.toggle('nativeSize');
    zoom.textContent=real?'适应窗口':'实际大小';
  };
  load();
}
