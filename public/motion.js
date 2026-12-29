'use strict';

// Only explicit view changes animate. Background metadata, progress and search
// updates can repaint the same view many times without replaying an entrance.
window.uiMotion=(()=>{
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  const enabled=()=>!reduced.matches&&!document.hidden;
  const ease='cubic-bezier(.2, .75, .25, 1)';
  const playing=new Map(),swaps=new Map();

  function play(el,frames,duration,pseudoElement=null){
    if(!el?.animate||!enabled())return;
    playing.get(el)?.cancel();
    const easing=pseudoElement?'cubic-bezier(.28, .12, .18, 1)':ease;
    const animation=el.animate(frames,{duration,easing,pseudoElement});
    playing.set(el,animation);
    animation.onfinish=animation.oncancel=()=>{
      if(playing.get(el)===animation)playing.delete(el);
    };
  }
  function enter(el,kind){
    const page=kind==='page',list=kind==='list';
    play(el,{opacity:[page ? .35 : .5,1],translate:[`0 ${page?8:list?6:4}px`,'0 0']},
      page?220:list?180:150);
  }

  // Each group already paints its indicator with ::after. Measure that mark,
  // including any in-flight transform, so another press can reverse it in place.
  const selected=':is(nav,.tabs,.seg,.viewMode)>button.active,'+
    ':is(.airDays,#sources,.shareSwatches)>button[aria-pressed=true],.shelfNav button[aria-selected=true],'+
    '.facet button[aria-pressed=true]:not([data-do=tag])';
  const key=button=>button.dataset.do||'settings';
  const value=button=>button.dataset.v??button.dataset.settings??button.value;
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
    return panel=>{
      let changed=false;
      for(const {button} of previous.values()){
        if(!button.isConnected||!button.matches(selected))playing.get(button)?.cancel();
      }
      for(const button of root.querySelectorAll(selected)){
        const before=previous.get(key(button));
        if(!before||before.value===value(button))continue;
        changed=true;
        // Without pseudo-element support animate only the content, never the label.
        if(!window.KeyframeEffect||!('pseudoElement' in KeyframeEffect.prototype))continue;
        playing.get(button)?.cancel();
        const after=marker(button);
        if(!before.width||!after.width||Math.abs(before.y-after.y)>button.offsetHeight)continue;
        const dx=before.x-after.x,scale=before.width/after.width;
        play(button,{transform:[`translateX(${dx}px) scaleX(${scale})`,'translateX(0) scaleX(1)']},
          Math.abs(dx)>160?240:200,'::after');
      }
      if(changed&&panel)enter(panel);
    };
  }

  // List changes keep the sticky days, controls and navigation live. Only a
  // change of color scheme spans the document, including the settings dialog.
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
  }
  reduced.addEventListener('change',()=>{
    if(!reduced.matches)return;
    for(const animation of playing.values())animation.cancel();
    for(const transition of swaps.values())transition.skipTransition();
  });
  return {enter,track,replace};
})();
