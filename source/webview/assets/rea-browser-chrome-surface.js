import {XVt as reactRuntime,YNt as jsxRuntime} from "./app-shared-2cae01273bae.js";
import {createChromeSurfaceController,chromeFramePoint,chromeWheelDelta,fitChromeFrame,chromeViewport} from "./rea-browser-chrome-surface-controller.js";

const MAX_TEXT = 65536,MAX_IMAGE_PIXELS = 16777216;
const modifiers = event => (event.altKey?1:0)|(event.ctrlKey?2:0)|(event.metaKey?4:0)|(event.shiftKey?8:0);
const buttonName = value => ["left","middle","right","back","forward"][value] ?? "none";
const hostShortcut = event => (event.metaKey || event.ctrlKey) && !event.altKey && ["l","w","t","n"].includes(String(event.key).toLowerCase());
const validText = value => typeof value === "string" && value.length <= MAX_TEXT && !value.includes("\0");

async function decodeFrame(frame) {
  if(Math.min(8192,Math.ceil(frame.sourceRect.width*frame.viewport.deviceScaleFactor))*
      Math.min(8192,Math.ceil(frame.sourceRect.height*frame.viewport.deviceScaleFactor))>MAX_IMAGE_PIXELS)
    throw Error("网页画面超过显示容量。");
  if(!/^[A-Za-z0-9+/]*={0,2}$/.test(frame.data))throw Error("网页画面数据无效。");
  const decoded=atob(frame.data),bytes=new Uint8Array(decoded.length);
  if(bytes.length>8*1024*1024)throw Error("网页画面超过显示容量。");
  for(let i=0;i<decoded.length;i++)bytes[i]=decoded.charCodeAt(i);
  const blob=new Blob([bytes],{type:"image/jpeg"});
  if(typeof createImageBitmap==="function")return await createImageBitmap(blob);
  const url=URL.createObjectURL(blob),image=new Image();
  try {image.src=url;await image.decode();return image;} finally {URL.revokeObjectURL(url);}
}
function createPainter({host,canvas,controller,onError}) {
  let disposed=false,epoch=0,pending=null,busy=false,image=null,frame=null;
  const context=canvas.getContext("2d",{alpha:true});
  if(!context)throw Error("网页画面显示尚未就绪。");
  function clear() {
    epoch++;pending=null;frame=null;image?.close?.();image=null;
    context.clearRect(0,0,canvas.width,canvas.height);
  }
  function draw() {
    if(disposed || !image || !frame || !controller.fitsFrame(frame))return false;
    const rect={left:0,top:0,width:host.clientWidth,height:host.clientHeight};
    const imageSize={width:image.width ?? image.naturalWidth,height:image.height ?? image.naturalHeight};
    const fitted=fitChromeFrame(rect,frame.sourceRect,imageSize);
    if(!fitted)return false;
    const dpr=Math.max(1,Math.min(4,window.devicePixelRatio || 1));
    const width=Math.max(1,Math.round(rect.width*dpr)),height=Math.max(1,Math.round(rect.height*dpr));
    if(width*height>MAX_IMAGE_PIXELS)throw Error("网页显示区域超过画面容量。");
    if(canvas.width!==width || canvas.height!==height){canvas.width=width;canvas.height=height;}
    context.setTransform(dpr,0,0,dpr,0,0);
    context.clearRect(0,0,rect.width,rect.height);
    context.drawImage(image,fitted.left,fitted.top,fitted.width,fitted.height);
    void controller.painted(frame);return true;
  }
  async function drain() {
    if(busy || disposed)return;
    busy=true;
    try {
      while(pending && !disposed) {
        const next=pending,ticket=epoch;pending=null;
        let decoded;
        try {
          decoded=await decodeFrame(next);
          const width=decoded.width ?? decoded.naturalWidth,height=decoded.height ?? decoded.naturalHeight;
          if(width*height>MAX_IMAGE_PIXELS)throw Error("网页画面超过显示容量。");
          if(disposed || ticket!==epoch || !controller.fitsFrame(next)){decoded.close?.();continue;}
          image?.close?.();image=decoded;frame=next;draw();
        } catch(error) {
          decoded?.close?.();
          if(!disposed && ticket===epoch){controller.frameFailed();onError(error?.message || "网页画面暂时无法显示。");}
        }
      }
    } finally {busy=false;}
  }
  return {offer(next){if(disposed)return;pending=next;void drain();},clear,redraw:draw,
    point(event,clamp=false){
      if(!image || !frame || !controller.fitsFrame(frame))return null;
      return chromeFramePoint(event,host.getBoundingClientRect(),frame.sourceRect,
        {width:image.width ?? image.naturalWidth,height:image.height ?? image.naturalHeight},{clamp});
    },dispose(){disposed=true;clear();}};
}

function installInput({host,proxy,controller,painter,onError,delegateShortcut}) {
  const listeners=[],heldKeys=new Map(),pressed=new Map();
  let composing=false,endingComposition=null,lastDown=null;
  const listen=(element,type,callback,options)=>{element.addEventListener(type,callback,options);listeners.push(()=>element.removeEventListener(type,callback,options));};
  const send=event=>{void controller.input(event);};
  function proxyPosition(event) {
    const rect=host.getBoundingClientRect();
    proxy.style.left=Math.max(0,Math.min(host.clientWidth-1,(event.clientX-rect.left)*host.clientWidth/rect.width))+"px";
    proxy.style.top=Math.max(0,Math.min(host.clientHeight-1,(event.clientY-rect.top)*host.clientHeight/rect.height))+"px";
  }
  function reset() {
    heldKeys.clear();pressed.clear();composing=false;endingComposition=null;lastDown=null;proxy.value="";
  }
  listen(host,"pointerdown",event=>{
    if(event.pointerType && !["mouse","pen"].includes(event.pointerType))return;
    const point=painter.point(event);
    if(!point || !controller.getState().binding)return;
    event.preventDefault();event.stopPropagation();proxyPosition(event);proxy.focus({preventScroll:true});
    try {host.setPointerCapture(event.pointerId);} catch {}
    const count=event.detail>0 ? Math.min(3,event.detail) : lastDown && lastDown.button===event.button &&
      event.timeStamp-lastDown.at<500 && Math.hypot(event.clientX-lastDown.x,event.clientY-lastDown.y)<4 ? lastDown.count%3+1 : 1;
    lastDown={button:event.button,at:event.timeStamp,x:event.clientX,y:event.clientY,count};
    const value={x:point.x,y:point.y,button:buttonName(event.button),count};pressed.set(event.pointerId,value);
    send({kind:"mouse",type:"mousePressed",x:point.x,y:point.y,button:value.button,clickCount:count,buttons:event.buttons,modifiers:modifiers(event)});
  });
  listen(host,"pointermove",event=>{
    const point=painter.point(event,pressed.has(event.pointerId));if(!point)return;
    const value=pressed.get(event.pointerId);if(value){value.x=point.x;value.y=point.y;}
    send({kind:"mouse",type:"mouseMoved",x:point.x,y:point.y,button:value?.button ?? "none",buttons:event.buttons,modifiers:modifiers(event)});
  });
  const release=event=>{
    const value=pressed.get(event.pointerId);if(!value)return;
    const point=event.type==="pointerup" ? painter.point(event,true) ?? value : value;
    pressed.delete(event.pointerId);
    event.preventDefault();event.stopPropagation();
    send({kind:"mouse",type:"mouseReleased",x:point.x,y:point.y,button:value.button,buttons:event.type==="pointerup" ? event.buttons ?? 0 : 0,clickCount:value.count,modifiers:modifiers(event)});
    try {host.releasePointerCapture(event.pointerId);} catch {}
  };
  listen(host,"pointerup",release);listen(host,"pointercancel",release);listen(host,"lostpointercapture",release);
  listen(host,"contextmenu",event=>{if(controller.getState().binding){event.preventDefault();event.stopPropagation();}});
  listen(host,"wheel",event=>{
    const point=painter.point(event),binding=controller.getState().binding;
    if(!point || !binding)return;
    const delta=chromeWheelDelta(event,point,binding.viewport);if(!delta)return;
    event.preventDefault();event.stopPropagation();
    send({kind:"wheel",x:point.x,y:point.y,...delta,modifiers:modifiers(event)});
  },{passive:false});
  function keyData(event,type) {
    const data={kind:"key",type,key:event.key,code:event.code,modifiers:modifiers(event),autoRepeat:event.repeat===true,location:event.location};
    if(Number.isInteger(event.keyCode)&&event.keyCode>=0&&event.keyCode<=65535)data.windowsVirtualKeyCode=event.keyCode;
    // DOM keyCode is not the native macOS scan code. Forward a native code
    // only when the host actually supplies it, never synthesize one.
    if(Number.isInteger(event.nativeVirtualKeyCode))data.nativeVirtualKeyCode=event.nativeVirtualKeyCode;
    return data;
  }
  listen(proxy,"keydown",event=>{
    if(delegateShortcut?.(event)===true || hostShortcut(event))return;
    if(composing || event.isComposing || event.keyCode===229 || ["Dead","Process","Unidentified","Compose"].includes(event.key))return;
    endingComposition=null;
    // Let the local user-gesture paste event supply plaintext once. Chrome's
    // Page backend receives it; the frame DOM is not the page's DOM.
    if((event.metaKey || event.ctrlKey) && !event.altKey && String(event.key).toLowerCase()==="v")return;
    event.preventDefault();event.stopPropagation();
    const data=keyData(event,"keyDown");
    if(!event.ctrlKey&&!event.metaKey&&!event.altKey&&Array.from(event.key ?? "").length===1)data.text=event.key;
    else if(event.key==="Enter")data.text="\r";
    else if(event.key==="Tab")data.text="\t";
    const releaseData={...data,type:"keyUp"};delete releaseData.text;
    heldKeys.set(event.code || event.key,releaseData);send(data);
  });
  listen(proxy,"keyup",event=>{
    const key=event.code || event.key;if(!heldKeys.has(key))return;
    heldKeys.delete(key);event.preventDefault();event.stopPropagation();send(keyData(event,"keyUp"));
  });
  listen(proxy,"paste",event=>{
    const value=event.clipboardData?.getData("text/plain");event.preventDefault();event.stopPropagation();
    if(!validText(value)){onError("网页粘贴内容暂不支持或超过输入容量。");return;}
    if(composing){send({kind:"ime",phase:"cancel",text:"",selectionStart:0,selectionEnd:0});composing=false;}
    proxy.value="";endingComposition=null;if(value)send({kind:"text",text:value});
  });
  listen(proxy,"compositionstart",()=>{
    composing=true;endingComposition=null;proxy.value="";
    send({kind:"ime",phase:"start",text:"",selectionStart:0,selectionEnd:0});
  });
  listen(proxy,"compositionupdate",event=>{
    if(!composing || !validText(event.data))return;
    send({kind:"ime",phase:"update",text:event.data,selectionStart:event.data.length,selectionEnd:event.data.length});
  });
  listen(proxy,"compositionend",event=>{
    if(!composing)return;composing=false;endingComposition=validText(event.data)?event.data:"";
    if(validText(event.data) && event.data)send({kind:"ime",phase:"end",text:event.data});
    else send({kind:"ime",phase:"cancel",text:"",selectionStart:0,selectionEnd:0});
    proxy.value="";
  });
  listen(proxy,"beforeinput",event=>{
    if(composing || event.isComposing)return;
    if(endingComposition!==null && (["insertFromComposition","insertCompositionText"].includes(event.inputType) || event.data===endingComposition)) {
      event.preventDefault();endingComposition=null;proxy.value="";return;
    }
    endingComposition=null;
    if(["insertText","insertFromComposition","insertReplacementText"].includes(event.inputType) && validText(event.data)) {
      event.preventDefault();if(event.data)send({kind:"text",text:event.data});proxy.value="";
    }
  });
  listen(proxy,"input",()=>{
    if(composing)return;
    if(endingComposition!==null && (!proxy.value || proxy.value===endingComposition)){endingComposition=null;proxy.value="";return;}
    endingComposition=null;
    const value=proxy.value;proxy.value="";
    if(value && validText(value))send({kind:"text",text:value});
  });
  listen(proxy,"blur",()=>{reset();void controller.releaseInput();});
  return {reset,dispose(){reset();for(const remove of listeners)remove();}};
}

// Root inserts this into the existing BrowserHost content slot. Toolbar,
// profile menu, original overlays and Agent DOM/AX remain owned elsewhere.
export function ChromePageSurface({conversationId,browserTabId,route,profileId,bridge,isVisible=true,inert=false,
  viewportSize,deviceScaleFactor,presentationKey,onStatus,onError,onHostShortcut,className,style}) {
  const R=reactRuntime(),J=jsxRuntime(),host=R.useRef(null),canvas=R.useRef(null),proxy=R.useRef(null);
  const latest=R.useRef(null);latest.current={viewportSize,deviceScaleFactor,inert,onStatus,onError,onHostShortcut};
  const active=R.useRef(null);
  const conversation=route?.conversationId ?? conversationId,tab=route?.browserTabId ?? browserTabId;
  R.useLayoutEffect(()=>{
    if(!isVisible || !host.current || !canvas.current || !proxy.current)return;
    const transport=bridge ?? globalThis.electronBridge?.reaChromePage;
    const element=host.current;let controller,painter,inputs,observer,disposed=false,queuedResize=0;
    const reportError=message=>{if(!disposed)latest.current.onError?.(message);};
    try {controller=createChromeSurfaceController({bridge:transport,route:{conversationId:conversation,browserTabId:tab},profileId,
      mountId:crypto.randomUUID(),onState:value=>{if(disposed)return;element.dataset.chromeSurfaceState=value.status;latest.current.onStatus?.(value);},
      onFrame:frame=>painter?.offer(frame),onInvalidate:()=>{painter?.clear();inputs?.reset();}});
    }catch(error){reportError(error?.message || "网页资料尚未就绪。");return;}
    active.current=controller;
    try {painter=createPainter({host:element,canvas:canvas.current,controller,onError:reportError});
      inputs=installInput({host:element,proxy:proxy.current,controller,painter,onError:reportError,
        delegateShortcut:event=>latest.current.onHostShortcut?.(event)});
    }catch(error){inputs?.dispose();painter?.dispose();controller.dispose();active.current=null;reportError(error?.message || "网页显示尚未就绪。");return;}
    const measure=()=>{
      const options=latest.current;
      const width=Math.round(options.viewportSize?.width ?? element.clientWidth),height=Math.round(options.viewportSize?.height ?? element.clientHeight);
      if(width<1 || height<1)return;
      try {
        const viewport=chromeViewport({width,height,deviceScaleFactor:options.deviceScaleFactor ?? Math.max(1,Math.min(4,window.devicePixelRatio || 1))});
        controller.presentation({visible:true,inputAllowed:!options.inert});
        if(controller.getState().binding)void controller.resize(viewport);else void controller.mount(viewport);
        painter.redraw();
      }catch(error){reportError(error?.message || "网页显示尺寸无效。");}
    };
    const schedule=()=>{if(!queuedResize)queuedResize=requestAnimationFrame(()=>{queuedResize=0;if(!disposed)measure();});};
    observer=new ResizeObserver(schedule);observer.observe(element);window.addEventListener("resize",schedule);
    window.visualViewport?.addEventListener("resize",schedule);
    measure();
    return()=>{
      disposed=true;if(queuedResize)cancelAnimationFrame(queuedResize);observer.disconnect();window.removeEventListener("resize",schedule);
      window.visualViewport?.removeEventListener("resize",schedule);inputs.dispose();painter.dispose();controller.dispose();
      if(active.current===controller)active.current=null;
    };
  },[bridge,conversation,tab,profileId,presentationKey,isVisible]);
  R.useLayoutEffect(()=>{active.current?.presentation({visible:isVisible,inputAllowed:!inert});
    if(active.current?.getState().binding && viewportSize && viewportSize.width>0 && viewportSize.height>0) {
      try {void active.current.resize(chromeViewport({width:Math.round(viewportSize.width),height:Math.round(viewportSize.height),
        deviceScaleFactor:deviceScaleFactor ?? Math.max(1,Math.min(4,window.devicePixelRatio || 1))}));
      }catch(error){latest.current.onError?.(error?.message || "网页显示尺寸无效。");}
    }
  },[isVisible,inert,viewportSize?.width,viewportSize?.height,deviceScaleFactor]);
  return J.jsxs("div",{ref:host,"data-chrome-page-surface":"",inert:inert || !isVisible,className:className ?? "relative h-full min-h-0 min-w-0 overflow-hidden",
    style:{position:"absolute",inset:0,...style},children:[
      J.jsx("canvas",{ref:canvas,role:"img","aria-label":"网页画面",style:{display:"block",width:"100%",height:"100%"}}),
      J.jsx("textarea",{ref:proxy,tabIndex:0,disabled:inert || !isVisible,"aria-label":"网页键盘输入",autoComplete:"off",autoCapitalize:"off",spellCheck:false,
        style:{position:"absolute",left:0,top:0,width:1,height:1,opacity:0,pointerEvents:"none",resize:"none",border:0,padding:0,overflow:"hidden",caretColor:"transparent"}})
    ]});
}
