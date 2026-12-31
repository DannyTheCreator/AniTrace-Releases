'use strict';

// Only explicit view changes animate. Background metadata, progress and search
// updates can repaint the same view many times without replaying an entrance.
window.uiMotion=(()=>{
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  const desktop=matchMedia('(min-width: 761px) and (pointer: fine)');
  const enabled=()=>!reduced.matches&&!document.hidden;
  // Read the same millisecond values and curves as CSS once, before any interaction.
  const css=getComputedStyle(document.documentElement);
  const duration=name=>parseFloat(css.getPropertyValue('--motion-'+name))||0;
  const curve=name=>css.getPropertyValue('--ease-'+name).trim()||'ease-out';
  const quick=duration('quick'),panel=duration('panel'),view=duration('view');
  const ease=curve('enter'),move=curve('move');
  const playing=new Map(),swaps=new Map();

  function play(el,frames,duration,pseudoElement=null){
    if(!el?.animate||!enabled())return;
    playing.get(el)?.cancel();
    const easing=pseudoElement?move:ease;
    const animation=el.animate(frames,{duration,easing,pseudoElement});
    playing.set(el,animation);
    animation.onfinish=animation.oncancel=()=>{
      if(playing.get(el)===animation)playing.delete(el);
    };
  }
  function enter(el,kind,direction=0){
    const page=kind==='page',list=kind==='list';
    if(page&&document.documentElement.dataset.motion==='page')return;
    const shift=direction?`${direction*8}px 0`:`0 ${page?10:list?6:4}px`;
    play(el,{opacity:[page ? .28 : .5,1],translate:[shift,'0 0']},
      page?view:list||direction?panel:quick);
  }

  // Measure a wrapping row at each end, including a partly completed fold.
  function resize(el,draw){
    if(!desktop.matches||!enabled()||!el?.animate)return draw();
    const from=el.getBoundingClientRect().height;
    playing.get(el)?.cancel();
    draw();
    const to=el.getBoundingClientRect().height;
    if(from!==to)play(el,{height:[from+'px',to+'px'],overflow:['clip','clip']},panel);
  }

  // Capture only the visible part of long catalogues. Search input and history
  // within the same view must still paint synchronously.
  function page(draw,animate){
    const current=document.documentElement.dataset.motion;
    if(current&&current!=='page')return draw();
    return replace(document,animate&&desktop.matches?'page':'',draw);
  }

  // Each group already paints its indicator with ::after. Measure that mark,
  // including any in-flight transform, so another press can reverse it in place.
  const selected=':is(nav,.tabs,.seg,.viewMode)>button.active,'+
    ':is(.airDays,#sources,.shareSwatches)>button[aria-pressed=true],.shelfNav button[aria-selected=true],'+
    '.facet button[aria-pressed=true]:not([data-do=tag])';
  const key=button=>button.dataset.do||'settings';
  const value=button=>button.dataset.v??button.dataset.settings??button.dataset.mode??button.value;
  function marker(button){
    const rect=button.getBoundingClientRect(),style=getComputedStyle(button,'::after');
    const matrix=style.transform!=='none'&&window.DOMMatrixReadOnly?new DOMMatrixReadOnly(style.transform):null;
    return {button,value:value(button),y:rect.top,x:rect.left+rect.width/2+(matrix?.e||0),
      width:(parseFloat(style.width)||rect.width)*(matrix?.a??1)};
  }
  function track(root){
    if(!root||!enabled())return;
    const previous=new Map();
    for(const button of root.querySelectorAll(selected))previous.set(key(button),marker(button));
    return content=>{
      let direction;
      for(const {button} of previous.values()){
        if(!button.isConnected||!button.matches(selected))playing.get(button)?.cancel();
      }
      for(const button of root.querySelectorAll(selected)){
        const before=previous.get(key(button));
        if(!before||before.value===value(button))continue;
        playing.get(button)?.cancel();
        const after=marker(button);
        direction=Math.sign(after.x-before.x);
        // Without pseudo-element support animate only the content, never the label.
        if(!window.KeyframeEffect||!('pseudoElement' in KeyframeEffect.prototype))continue;
        if(!before.width||!after.width||Math.abs(before.y-after.y)>button.offsetHeight)continue;
        const dx=before.x-after.x,scale=before.width/after.width;
        play(button,{transform:[`translateX(${dx}px) scaleX(${scale})`,'translateX(0) scaleX(1)']},
          Math.abs(dx)>160?view:panel,'::after');
      }
      if(direction!==undefined&&content)enter(content,'tab',desktop.matches?direction:0);
    };
  }

  // List changes keep the sticky days, controls and navigation live.
  function replace(region,action,draw){
    const surface=region===document?document.documentElement:region;
    swaps.get(region)?.skipTransition();
    swaps.delete(region);
    delete surface.dataset.motion;
    playing.get(region)?.cancel();
    if(!action||!enabled()||['bulk','selectAll'].includes(action))return draw();
    function fallback(){
      draw();
      if(region!==document)enter(region,'list');
    }
    if(!region.startViewTransition)return fallback();
    surface.dataset.motion=action;
    let transition;
    try{
      transition=region.startViewTransition(()=>{
        if(surface.isConnected&&swaps.get(region)===transition)draw();
      });
    }catch{
      delete surface.dataset.motion;
      return fallback();
    }
    swaps.set(region,transition);
    // Skipping an interrupted capture rejects ready, but still runs its callback.
    transition.ready.catch(()=>{});
    transition.finished.finally(()=>{
      if(swaps.get(region)!==transition)return;
      swaps.delete(region);
      delete surface.dataset.motion;
    });
    return transition;
  }

  // A native modal is in the top layer. Capture just its frame and artwork,
  // leaving the backdrop, scroll lock and the page underneath in place.
  function switchDialog(dialog,draw){
    if(!dialog.open||!enabled())return draw();
    if(!desktop.matches){draw();return enter(dialog)}
    const owner=dialog.firstElementChild;
    const before=dialog.getBoundingClientRect();
    const transition=replace(document,'dialog',()=>{
      // Escape or another popup may have won while Chrome captured the old view.
      if(dialog.open&&dialog.firstElementChild===owner)draw();
    });
    if(!transition){
      // Older browsers can reveal the new bounds without scaling the text.
      const after=dialog.getBoundingClientRect();
      const x=Math.max(0,(after.width-before.width)/2),y=Math.max(0,(after.height-before.height)/2);
      if(!x&&!y)return enter(dialog);
      return play(dialog,{opacity:[.65,1],clipPath:[`inset(${y}px ${x}px round 10px)`,'inset(0 round 10px)']},view);
    }
    const stop=()=>transition.skipTransition();
    dialog.addEventListener('close',stop,{once:true});
    transition.finished.finally(()=>dialog.removeEventListener('close',stop));
  }
  function expansion(opening){
    if(enabled())return {duration:opening?view:panel,easing:move,fill:'both'};
  }
  reduced.addEventListener('change',()=>{
    if(!reduced.matches)return;
    for(const animation of playing.values())animation.cancel();
    for(const transition of swaps.values())transition.skipTransition();
  });
  return {enter,track,replace,page,switchDialog,resize,expansion,desktop};
})();
