import {afterEach, vi} from 'vitest';
import {cleanup} from '@testing-library/react';
afterEach(()=>{cleanup();vi.useRealTimers();});
// Reduced motion: Fluid's springs then settle at once.
const warn=console.warn.bind(console);
console.warn=(...args:unknown[])=>{if(!String(args[0]).includes('Reduced Motion enabled'))warn(...args);};
window.matchMedia=(query:string)=>({matches:query.includes('prefers-reduced-motion'),media:query,onchange:null,addListener(){},removeListener(){},addEventListener(){},removeEventListener(){},dispatchEvent(){return false;}});
globalThis.ResizeObserver=class{observe(){}unobserve(){}disconnect(){}};
// jsdom has no IntersectionObserver; motion's useInView needs one. Everything is in view.
globalThis.IntersectionObserver=class{
  root=null;rootMargin='';thresholds=[];
  private active=true;
  constructor(private callback:IntersectionObserverCallback){}
  observe(target:Element){queueMicrotask(()=>{if(this.active)this.callback([{target,isIntersecting:true,intersectionRatio:1} as unknown as IntersectionObserverEntry],this as unknown as IntersectionObserver);});}
  unobserve(){}
  disconnect(){this.active=false;}
  takeRecords(){return [];}
} as unknown as typeof IntersectionObserver;
HTMLElement.prototype.scrollIntoView=vi.fn();
// jsdom has no top layer, yet its selector engine answers :modal by walking the document for :fullscreen
// again and again. floating-ui asks it of every ancestor each time a tooltip is placed, so one click in a
// narrow window took seconds and the test outran its timeout on a busy runner. Nothing is ever on top here.
const matches=Element.prototype.matches;
const topLayer=new Set([':modal',':fullscreen',':popover-open']);
Element.prototype.matches=function(this:Element,selectors:string){return topLayer.has(selectors)?false:matches.call(this,selectors);};
if(!(globalThis as {CSS?:unknown}).CSS)(globalThis as {CSS?:unknown}).CSS={escape:(value:string)=>value.replace(/[^a-zA-Z0-9_-]/g,'\\$&')};
// jsdom has no PointerEvent; Base UI builds one for every press.
if(!(globalThis as {PointerEvent?:unknown}).PointerEvent)(globalThis as {PointerEvent?:unknown}).PointerEvent=class extends MouseEvent{
  pointerId:number;pointerType:string;
  constructor(type:string,init:PointerEventInit={}){super(type,init);this.pointerId=init.pointerId??1;this.pointerType=init.pointerType??'mouse';}
};
// jsdom runs no animations; Base UI asks every element for its own before it unmounts one.
if(!Element.prototype.getAnimations)Element.prototype.getAnimations=()=>[];
