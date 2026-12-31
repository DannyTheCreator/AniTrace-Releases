'use strict';

const shareKinds={season:'当季追番',rating:'个人评分',review:'观后感',watched:'看过的番',year:'年度总结'};
const shareEmpty={
  season:'这段时间还没有在看或看过的番剧。可以换个时段，或先标记观看状态。',
  rating:'在观看记录里为作品打分后，就能分享个人评分。',
  review:'在观看记录里写下随手记后，就能分享观后感。',
  watched:'标记为「看过」的番剧会出现在这里。',
  year:'把番剧标记为「看过」，并填写看完日期，就能回顾这一年。'
};
const shareSeason=a=>a.year+'-'+(a.q<0?'all':a.q);
const sharePeriod=s=>s.slice(0,4)+(s.endsWith('-all')?' 全年':' 年'+seasons[s.slice(-1)]);
const shareYear=r=>r.date?.slice(0,4)||(r.updated?String(new Date(r.updated).getFullYear()):'');

// The library's generic share button may be the first one a new viewer tries.
// Pick a non-empty period once, leaving explicit template and atlas choices alone.
function libraryShareDefaults(kind,saved,period){
  const watching=saved.filter(r=>r.status==='watch');
  if(!watching.length)return {kind,season:period};
  if(kind==='watched'&&!saved.some(r=>r.status==='done'))kind='season';
  const current=watching.find(r=>shareSeason(r)===period);
  const pick=current||watching.reduce((a,b)=>b.updated>a.updated?b:a);
  return {kind,season:shareSeason(pick)};
}

// Keep private notes out of every template except the explicitly selected review.
function sharePlan(kind,saved,choice,period){
  const recent=(a,b)=>b.updated-a.updated;
  const highest=(a,b)=>b.score-a.score||recent(a,b);
  let items=saved.filter(r=>({
    season:r.status==='watch'||r.status==='done',rating:r.score>0,review:!!r.note?.trim(),
    watched:r.status==='done',year:r.status==='done'&&!!shareYear(r)
  })[kind]).sort(kind==='rating'||kind==='year'?highest:recent);
  let options=[],title=shareKinds[kind],label='',hint='';
  if(kind==='season'){
    label='播出时段';
    const periods=[...new Set([period,...items.flatMap(r=>[r.year+'-all',shareSeason(r)])])].sort().reverse();
    options=periods.map(s=>[s,sharePeriod(s)]);
    choice??=period;
    const fullYear=choice.endsWith('-all');
    items=items.filter(r=>fullYear?r.year+'-all'===choice:shareSeason(r)===choice);
    title=sharePeriod(choice)+'追番';
    hint=fullYear?'按作品播出年份汇总全年在看和看过的番剧，包含观看进度。':'按作品所属季度汇总在看和看过的番剧，包含观看进度。';
  }else if(kind==='year'){
    label='看完年份';
    options=[...new Set(items.map(shareYear))].sort().reverse().map(y=>[y,y+' 年']);
    choice??=options[0]?.[0];
    items=items.filter(r=>shareYear(r)===choice);
    if(choice)title=choice+' 年度总结';
    hint='仅统计看过的作品。未填看完日期时，按最后更新年份统计。';
  }else if(kind==='rating'||kind==='review'){
    label='选择作品';
    options=items.map(r=>[r.id,r.title]);
    if(kind==='rating'&&items.length)options.unshift(['','全部评分 · '+items.length+' 部']);
    choice??=options[0]?.[0];
    if(choice){
      items=items.filter(r=>r.id===choice);
      if(!items.length)options.unshift([choice,'这部作品还没有'+(kind==='rating'?'评分':'随手记')]);
    }
    hint=kind==='rating'?(choice?'分享这部作品的个人评分。':'按我的评分从高到低排列。'):'图片包含所选作品的随手记，已评分时也会显示个人评分。保存前请确认内容。';
  }else hint='按记录更新时间倒序排列，只展示已看完的作品。';
  const rated=items.filter(r=>r.score);
  const stats={
    average:rated.length?(rated.reduce((n,r)=>n+r.score,0)/rated.length).toFixed(1):'—',
    episodes:items.reduce((n,r)=>n+r.progress,0),estimated:items.filter(r=>!r.date).length
  };
  const entries=items.map(({id,title,year,q,type,status,progress,eps,score,note,cachedOriginal})=>({
    id,title,year,q,type,status,progress,eps,cachedOriginal,
    score:['rating','review','year'].includes(kind)?score:0,
    review:kind==='review'?note.trim():''
  }));
  return {kind,title,options,choice,label,hint,entries,stats};
}

const shareFont=(size,weight=500)=>weight+' '+size+'px "Segoe UI","PingFang SC","Microsoft YaHei",sans-serif';
function shareLines(ctx,content,width){
  const segmenter=Intl.Segmenter?new Intl.Segmenter('zh',{granularity:'grapheme'}):null;
  return content.split(/\r\n?|\n/).flatMap(paragraph=>{
    const lines=[];
    let text='',previous='';
    for(const part of segmenter?segmenter.segment(paragraph):paragraph){
      const char=part.segment??part;
      if(text&&ctx.measureText(text+char).width>width){
        // Move a whole grapheme with closing punctuation to the next line.
        if(text!==previous&&/^[，。？、！：；）》」』】…]/u.test(char)&&ctx.measureText(previous+char).width<=width){
          lines.push(text.slice(0,-previous.length));text=previous;
        }else{lines.push(text);text=''}
      }
      text+=char;
      previous=char;
    }
    return [...lines,text];
  });
}
function sharePages(ctx,plan){
  const pages=[];
  if(plan.kind==='review'&&plan.entries.length){
    ctx.font=shareFont(40);
    const lines=shareLines(ctx,plan.entries[0].review,900);
    for(let i=0;i<lines.length;i+=14)pages.push({rows:plan.entries,lines:lines.slice(i,i+14)});
  }else{
    for(let i=0;i<plan.entries.length;i+=6)pages.push({rows:plan.entries.slice(i,i+6),lines:[]});
  }
  return pages;
}

// Never put a remote URL on the canvas or trigger a full-size download for an export.
async function shareCover(id,large,signal,cachedOriginal=false){
  const key=encodeURIComponent(id);
  const urls=large?['/cover/'+key,'/thumb/'+key]:['/thumb/'+key,'/cover/'+key];
  if(cachedOriginal&&/^\d+$/.test(id))urls.unshift('/original/'+key+'?cached=1');
  for(const url of urls){
    if(signal.aborted)break;
    try{
      const res=await fetch(url,{mode:'same-origin',redirect:'error',signal});
      if(res.ok){
        const blob=await res.blob();
        return await createImageBitmap(blob,url.startsWith('/original/')?{resizeWidth:480}:undefined);
      }
    }catch{}
  }
  return null;
}

// Reuse the header paths so the exported lettering is independent of local fonts.
async function shareMark(light){
  const svg=document.querySelector('.logo .brandType')?.cloneNode(true);
  if(!svg)return null;
  svg.setAttribute('width','186');
  svg.setAttribute('height','53');
  svg.setAttribute('color',light?'#24242a':'#f9f7f2');
  const image=new Image();
  image.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(new XMLSerializer().serializeToString(svg));
  try{await image.decode();return image}catch{return null}
}

function paintShare(canvas,plan,pages,pos,images,light,brand,mark){
  const {kind,title,entries,stats}=plan,{rows,lines}=pages[pos];
  const single=rows.length===1,annual=kind==='year';
  const columns=rows.length===2||rows.length===4?2:3;
  const w=single?398:(944-(columns-1)*26)/columns,h=single?540:Math.round(w*1.36);
  const top=annual?460:296;
  const bottom=top+(single?h+(lines.length?80+lines.length*62:0):Math.ceil(rows.length/columns)*(h+175)-32);
  canvas.width=1080;
  canvas.height=Math.round(bottom+150);
  const ctx=canvas.getContext('2d');
  const paper=light?'#fcf8ee':'#15171c',ink=light?'#24242a':'#f9f7f2',sub=light?'#64636b':'#babfc9';
  const accent=light?'#865307':'#ffce48',rule=light?'#d8d2c7':'#3c3e45';
  let shortened=false;
  function text(value,x,y,size,weight=500,color=ink,align='left',width=1080){
    ctx.fillStyle=color;ctx.font=shareFont(size,weight);ctx.textAlign=align;
    ctx.fillText(value,x,y,width);
  }
  function block(x,y,width,height,color){
    ctx.fillStyle=color;ctx.fillRect(x,y,width,height);
  }
  function name(value,x,y,width,size,maxLines){
    ctx.font=shareFont(size,700);
    let parts=shareLines(ctx,value,width);
    if(parts.length>maxLines||parts.length===2&&parts[1].length===1){
      size=Math.round(size*.88);
      ctx.font=shareFont(size,700);
      parts=shareLines(ctx,value,width);
    }
    if(parts.length>maxLines){
      shortened=true;
      parts.length=maxLines;
      const last=shareLines(ctx,parts.at(-1),width-ctx.measureText('…').width)[0];
      parts[maxLines-1]=last+'…';
    }
    parts.forEach((s,i)=>text(s,x,y+i*size*1.32,size,700));
  }
  function posterAt(i,x,y){
    const image=images[i];
    ctx.save();
    ctx.beginPath();ctx.roundRect(x,y,w,h,12);ctx.clip();
    if(image){
      const scale=Math.max(w/image.width,h/image.height);
      const sx=(image.width-w/scale)/2,sy=(image.height-h/scale)*.32;
      ctx.drawImage(image,sx,sy,w/scale,h/scale,x,y,w,h);
    }else{
      block(x,y,w,h,light?'#efe8da':'#252932');
      text(String(pos*6+i+1).padStart(2,'0'),x+w/2,y+h/2+35,102,700,sub,'center');
    }
    ctx.restore();
  }
  block(0,0,1080,canvas.height,paper);
  if(mark)ctx.drawImage(mark,68,51);
  else text(brand,68,93,38,800);
  text(pages.length>1?(pos+1)+'  /  '+pages.length:'ANIME LOG',1012,92,29,600,sub,'right');
  block(68,136,944,2,rule);
  text(title,64,244,76,750);
  if(!annual&&entries.length>1)text('共 '+entries.length+' 部',1012,240,34,600,sub,'right');
  if(annual){
    [[entries.length,'看过作品'],[stats.episodes,'已看集数'],[stats.average,'个人均分']].forEach(([n,label],i)=>{
      const x=68+324*i;
      text(n,x,352,58,700,i===2?accent:ink);
      text(label,x,402,31,500,sub);
    });
  }
  function caption(a){
    if(kind==='season')return a.status==='watch'?'已看 '+a.progress+(a.eps?' / '+a.eps:'')+' 集':'已看完';
    if(a.score)return '我评 '+a.score+' 分';
    return a.year+' 年 · '+a.type;
  }
  if(single){
    const a=rows[0];
    posterAt(0,68,top);
    text(sharePeriod(shareSeason(a))+'  ·  '+a.type,518,top+48,32,500,sub);
    name(a.title,516,top+136,496,50,4);
    if(a.score){
      text(a.score,516,top+478,108,750,accent);
      text('/ 10',537+ctx.measureText(String(a.score)).width,top+473,44,600,sub);
      for(let i=0;i<10;i++)block(518+50*i,top+520,40,10,i<a.score?accent:rule);
    }else if(kind!=='review')text(kind==='season'?caption(a):'已看完',518,top+482,44,650,sub);
    if(lines.length){
      block(68,top+h+72,6,lines.length*62,accent);
      lines.forEach((line,i)=>text(line,110,top+h+116+i*62,40));
    }
  }else rows.forEach((a,i)=>{
    const x=68+i%columns*(w+26),y=top+Math.floor(i/columns)*(h+175);
    posterAt(i,x,y);
    name(a.title,x,y+h+48,w,32,2);
    text(caption(a),x,y+h+135,29,600,a.score?accent:sub,'left',w);
  });
  block(68,bottom+42,944,2,rule);
  const foot=annual?(stats.estimated?'含 '+stats.estimated+' 部按记录更新年份统计':'按看完日期统计'):
    kind==='rating'?(entries.length===1?'我的评分  ·  10 分制':'个人均分  '+stats.average+' / 10'):
    kind==='review'?'我的随手记':'已看 '+stats.episodes+' 集';
  text(foot,68,bottom+102,29,500,sub);
  text(new Date().toLocaleDateString('sv-SE'),1012,bottom+102,29,500,sub,'right');
  return shortened;
}

function openShare(kind='season',id=''){
  $('#shareDialog:not([open])')?.remove();
  if(!Object.hasOwn(shareKinds,kind))kind='season';
  const brand=appName;
  const period=page==='atlas'?shareSeason({year,q}):shareSeason({year:currentYear,q:currentQ});
  const saved=all.filter(a=>records[a.id]).map(({id,title,year,q,type,eps,cachedOriginal})=>({id,title,year,q,type,eps,cachedOriginal,...records[id]}));
  const choices=id?{review:id,rating:id}:{};
  if(page==='library'&&!id){
    const initial=libraryShareDefaults(kind,saved,period);
    kind=initial.kind;
    choices.season=initial.season;
  }
  const dialog=document.createElement('dialog');
  dialog.id='shareDialog';
  document.body.append(dialog);
  popup('生成分享图片',`
    <div class="shareOptions">
      <label>分享内容<select id="shareKind">${options(shareKinds,kind)}</select></label>
      <label><span id="shareLabel"></span><select id="shareScope"></select></label>
      <div class="shareSwatches" role="group" aria-label="图片配色">
        <button type="button" value="dark">${icon('moon',16)}深色</button>
        <button type="button" value="light">${icon('sun',16)}浅色</button>
      </div>
      <p id="shareHint"></p>
    </div>
    <div class="shareStage">
      <div class="sharePreview">
        <canvas role="img"></canvas>
        <p id="shareEmpty" role="status"></p>
      </div>
      <div id="sharePager">
        <button type="button" class="icon" aria-label="上一张">${icon('chevron-left')}</button>
        <span aria-live="polite"></span>
        <button type="button" class="icon" aria-label="下一张">${icon('chevron-right')}</button>
      </div>
    </div>
    <div class="shareActions">
      <p id="shareStatus" role="status"></p>
      <button class="primary" type="button" id="shareSave" disabled>${icon('download')}保存 PNG</button>
    </div>`,'shareDialog',dialog);
  const get=s=>dialog.querySelector(s);
  const canvas=get('canvas'),empty=get('#shareEmpty'),status=get('#shareStatus'),save=get('#shareSave');
  const scope=get('#shareScope'),pager=get('#sharePager'),swatches=dialog.querySelectorAll('.shareSwatches button');
  let light=document.documentElement.dataset.theme==='light',pos=0,plan,pages,loading;
  function resetPlan(){
    plan=sharePlan(kind,saved,choices[kind],period);
    get('#shareLabel').textContent=plan.label;
    scope.parentElement.hidden=!plan.options.length;
    scope.innerHTML=plan.options.map(([value,name])=>`<option value="${esc(value)}">${esc(name)}</option>`).join('');
    scope.value=plan.choice??'';
    get('#shareHint').textContent=plan.hint;
    pages=sharePages(canvas.getContext('2d'),plan);
    pos=0;
    draw();
  }
  async function draw(){
    loading?.abort();
    const job=loading=new AbortController();
    const current=pages[pos];
    for(const b of swatches)b.setAttribute('aria-pressed',(b.value==='light')===light);
    // Keep the previous preview while covers for the next page are decoded.
    const keep=current&&canvas.hasAttribute('aria-label')&&!canvas.hidden;
    save.disabled=true;
    canvas.hidden=!keep;
    empty.hidden=!!keep;
    status.textContent=keep?'正在生成预览…':'';
    pager.hidden=pages.length<2;
    empty.textContent=current?'正在生成预览…':shareEmpty[kind];
    if(!current)return;
    pager.firstElementChild.disabled=pos===0;
    pager.lastElementChild.disabled=pos===pages.length-1;
    get('#sharePager span').textContent='第 '+(pos+1)+' / '+pages.length+' 张';
    const timeout=setTimeout(()=>job.abort(),5500);
    const [mark,...images]=await Promise.all([shareMark(light),
      ...current.rows.map(r=>shareCover(r.id,current.rows.length===1,job.signal,r.cachedOriginal))]);
    clearTimeout(timeout);
    try{
      if(loading!==job||!dialog.open)return;
      const short=paintShare(canvas,plan,pages,pos,images,light,brand,mark);
      const warnings=[];
      if(images.includes(null))warnings.push('缺失封面用序号代替');
      if(short)warnings.push('长标题已缩略');
      if(pages.length>1)warnings.push('每次保存当前一张');
      status.textContent=warnings.join(' · ')||'图片在本机生成';
      canvas.setAttribute('aria-label',plan.title+' · '+current.rows.map(r=>r.title).join('、'));
      empty.hidden=true;
      canvas.hidden=save.disabled=false;
      if(keep)window.uiMotion?.enter(canvas);
    }catch{
      canvas.hidden=true;
      empty.hidden=false;
      status.textContent='';
      empty.textContent='生成图片失败，请重新打开分享窗口。';
    }finally{
      for(const image of images)image?.close();
    }
  }
  save.onclick=()=>{
    const job=loading;
    save.disabled=true;
    canvas.toBlob(blob=>{
      if(!dialog.open||loading!==job)return;
      save.disabled=false;
      if(!blob){status.textContent='保存图片失败，请重试。';return}
      const link=document.createElement('a');
      link.href=URL.createObjectURL(blob);
      link.download=brand+'-'+plan.title+(pages.length>1?'-'+(pos+1):'')+'.png';
      link.click();
      setTimeout(()=>URL.revokeObjectURL(link.href),5000);
    },'image/png');
  };
  pager.firstElementChild.onclick=()=>{pos--;draw()};
  pager.lastElementChild.onclick=()=>{pos++;draw()};
  get('#shareKind').onchange=e=>{kind=e.target.value;resetPlan()};
  scope.onchange=()=>{choices[kind]=scope.value;resetPlan()};
  for(const button of swatches)button.onclick=()=>{
    if(light===(button.value==='light'))return;
    const move=window.uiMotion?.track(get('.shareSwatches'));
    light=button.value==='light';
    draw();
    move?.();
  };
  dialog.onkeydown=e=>e.stopPropagation();
  dialog.onclose=()=>{
    loading?.abort();
    afterDialogClose(dialog,()=>dialog.remove());
  };
  resetPlan();
}
