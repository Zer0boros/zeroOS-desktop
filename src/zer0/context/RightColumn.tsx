import {useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import {CODEX_COPY} from '../chat/codexCopy';
import {CHAT_COLUMN_MIN,RIGHT_COLUMN_MAX,RIGHT_COLUMN_MIN,rightColumnWidth} from '../presentation';

export function RightColumn({kind,width,onWidth,children}:{kind:'review'|'files';width:number;onWidth:(width:number)=>void;children:ReactNode}){
 const column=useRef<HTMLDivElement>(null);
 const drag=useRef<{x:number;width:number}|null>(null);
 const [bounds,setBounds]=useState({actual:width,maximum:RIGHT_COLUMN_MAX});
 useLayoutEffect(()=>{
  const node=column.current,parent=node?.parentElement;
  if(!node||!parent)return;
  function measure(){
   if(!node||!parent)return;
   const css=getComputedStyle(parent);
   const px=(value:string)=>parseFloat(value)||0;
   const space=parent.clientWidth-px(css.paddingLeft)-px(css.paddingRight)-px(css.columnGap)*2-px(css.getPropertyValue('--zer0-nav-width'));
   const maximum=rightColumnWidth(RIGHT_COLUMN_MAX,Math.floor(space-CHAT_COLUMN_MIN));
   const actual=rightColumnWidth(Math.round(node.getBoundingClientRect().width),maximum);
   setBounds(previous=>previous.actual===actual&&previous.maximum===maximum?previous:{actual,maximum});
  }
  measure();
  const observer=typeof ResizeObserver==='undefined'?null:new ResizeObserver(measure);
  observer?.observe(node);observer?.observe(parent);
  return()=>observer?.disconnect();
 },[width]);
 const resize=(desired:number)=>onWidth(rightColumnWidth(desired,bounds.maximum));
 return <div ref={column} className="zer0-right-column" data-column-surface={kind}>
  <div className="zer0-right-divider" role="separator" tabIndex={0} aria-label={CODEX_COPY.panel.resizeRight}
   aria-orientation="vertical" aria-valuemin={RIGHT_COLUMN_MIN} aria-valuemax={bounds.maximum} aria-valuenow={bounds.actual}
   onPointerDown={event=>{
    if(event.button!==0)return;
    drag.current={x:event.clientX,width:bounds.actual};
    event.currentTarget.setPointerCapture(event.pointerId);
   }}
   onLostPointerCapture={()=>{drag.current=null;}}
   onPointerMove={event=>{const start=drag.current;if(start)resize(start.width+start.x-event.clientX);}}
   onKeyDown={event=>{
    const key=event.key;
    if(!['ArrowLeft','ArrowRight','Home','End'].includes(key))return;
    event.preventDefault();
    resize(key==='Home'?RIGHT_COLUMN_MIN:key==='End'?bounds.maximum:bounds.actual+(key==='ArrowLeft'?24:-24));
   }}/>
  {children}
 </div>;
}
