// This module owns a presentation mount, never Chrome's process or Tab target.
// DOM and AX requests belong to the main-process Chrome Page backend.
const MAX_FRAME_BASE64 = Math.ceil(8 * 1024 * 1024 / 3) * 4;
const MAX_INPUT_QUEUE = 128;
const IMMUTABLE_FIELDS = ["viewToken","profileId","mountId","engineGeneration","targetGeneration","mountGeneration"];
const integer = value => Number.isSafeInteger(value) && value >= 0;
const token = value => typeof value === "string" && value.length > 0 && value.length <= 512 && !/[\u0000-\u0020\u007f]/.test(value);
// Current official Chrome engines use a positive numeric incarnation. Earlier
// Page bindings used an opaque string. Preserve either native type and compare
// strictly so a numeric engine can never match a renderer-coerced string.
const engineGenerationValid = value => Number.isSafeInteger(value) && value > 0 || token(value);
export const sameChromeRoute = (a,b) => !!a && !!b && a.conversationId === b.conversationId && a.browserTabId === b.browserTabId;
const routeValid = route => token(route?.conversationId) && token(route?.browserTabId);
const finite = value => typeof value === "number" && Number.isFinite(value);

export function chromeViewport(value) {
  if (!integer(value?.width) || !integer(value?.height) || value.width < 1 || value.height < 1 ||
      value.width > 16384 || value.height > 16384 || !finite(value.deviceScaleFactor) || value.deviceScaleFactor <= 0 || value.deviceScaleFactor > 4)
    throw Error("网页显示尺寸无效。");
  return {width:value.width,height:value.height,deviceScaleFactor:value.deviceScaleFactor};
}
const viewportEqual = (a,b) => !!a && !!b && a.width === b.width && a.height === b.height && a.deviceScaleFactor === b.deviceScaleFactor;
const validBinding = value => value && routeValid(value.route) && ["viewToken","profileId","mountId","targetGeneration"].every(key=>token(value[key])) && engineGenerationValid(value.engineGeneration) &&
  ["mountGeneration","viewportGeneration","documentGeneration"].every(key=>integer(value[key])) && value.viewport;
const sameMount = (a,b) => sameChromeRoute(a?.route,b?.route) && IMMUTABLE_FIELDS.every(key=>a?.[key] === b?.[key]);
const sameDocument = (a,b) => sameMount(a,b) && a.viewportGeneration === b.viewportGeneration && a.documentGeneration === b.documentGeneration;
function copyBinding(value) {
  if (!validBinding(value)) throw Error("网页显示连接身份无效。");
  return Object.freeze({viewToken:value.viewToken,route:Object.freeze({conversationId:value.route.conversationId,browserTabId:value.route.browserTabId}),
    profileId:value.profileId,mountId:value.mountId,engineGeneration:value.engineGeneration,targetGeneration:value.targetGeneration,
    mountGeneration:value.mountGeneration,viewportGeneration:value.viewportGeneration,documentGeneration:value.documentGeneration,
    viewport:Object.freeze(chromeViewport(value.viewport))});
}
function sourceRectValid(rect) {
  return rect && ["x","y","width","height"].every(key=>finite(rect[key])) && rect.x >= 0 && rect.y >= 0 && rect.width > 0 && rect.height > 0;
}

// clientX/clientY and getBoundingClientRect use the same renderer CSS space,
// including window zoom/transforms. sourceRect is supplied by the real Page
// backend in Input CSS coordinates: no DPR, scroll offset or page scale guess.
export function fitChromeFrame(rect,sourceRect,imageSize = sourceRect) {
  const left = rect?.left ?? rect?.x,top = rect?.top ?? rect?.y;
  if (![left,top,rect?.width,rect?.height,imageSize?.width,imageSize?.height].every(finite) ||
      rect.width <= 0 || rect.height <= 0 || imageSize.width <= 0 || imageSize.height <= 0 || !sourceRectValid(sourceRect)) return null;
  const scale = Math.min(rect.width/imageSize.width,rect.height/imageSize.height);
  const width = imageSize.width*scale,height = imageSize.height*scale;
  return {left:left+(rect.width-width)/2,top:top+(rect.height-height)/2,width,height,
    scaleX:sourceRect.width/width,scaleY:sourceRect.height/height};
}
export function chromeFramePoint(point,rect,sourceRect,imageSize,{clamp = false} = {}) {
  const fitted = fitChromeFrame(rect,sourceRect,imageSize);
  if (!fitted || !finite(point?.clientX) || !finite(point?.clientY)) return null;
  let u = (point.clientX-fitted.left)/fitted.width,v = (point.clientY-fitted.top)/fitted.height;
  if (!clamp && (u < 0 || v < 0 || u > 1 || v > 1)) return null;
  u = Math.max(0,Math.min(1,u));v = Math.max(0,Math.min(1,v));
  return {x:sourceRect.x+Math.min(sourceRect.width-1e-6,u*sourceRect.width),
    y:sourceRect.y+Math.min(sourceRect.height-1e-6,v*sourceRect.height),fitted};
}
export function chromeWheelDelta(event,point,viewport) {
  if (!point?.fitted || !finite(event?.deltaX) || !finite(event?.deltaY)) return null;
  const unitX = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? point.fitted.width : 1;
  const unitY = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? point.fitted.height : 1;
  return {deltaX:Math.max(-20000,Math.min(20000,event.deltaX*unitX*point.fitted.scaleX)),
    deltaY:Math.max(-20000,Math.min(20000,event.deltaY*unitY*point.fitted.scaleY))};
}

export function createChromeSurfaceController({bridge,route,profileId,mountId,onState = ()=>{},onFrame = ()=>{},onInvalidate = ()=>{}}) {
  if (!routeValid(route) || !token(profileId) || !token(mountId)) throw Error("缺少网页标签或资料归属。");
  const requestIdentity = {route:{conversationId:route.conversationId,browserTabId:route.browserTabId},profileId,mountId};
  let epoch = 0,closed = false,binding = null,offFrame,earlyFrame = null;
  let mounted = false,resizing = false,resizeTask = null,wantedViewport = null;
  let visible = true,inputAllowed = true,highestSequence = 0,displayed = null,inputReady = false;
  let inputs = [],sending = false,status = "idle",error = "",releasing = null,releaseBlocked = false;
  const releaseError = "网页输入状态未确认，请重新打开此标签。";
  const report = () => onState({status,error,binding,inputReady:inputReady && visible && inputAllowed && !resizing && !releaseBlocked,
    frameSequence:displayed?.sequence ?? null,visible});
  const active = ticket => !closed && ticket === epoch;
  const fail = message => {error=message;status="error";report();};
  function clearInputs() {for(const item of inputs)item.resolve(false);inputs=[];}
  function invalidate() {inputReady=false;displayed=null;clearInputs();onInvalidate();report();}
  function fitsIdentity(value) {return value?.profileId === profileId && value.mountId === mountId && sameChromeRoute(value.route,route);}
  function frameValid(frame) {
    return frame?.schemaVersion === 1 && validBinding(frame) && integer(frame.sequence) && frame.sequence > 0 && frame.format === "jpeg" &&
      typeof frame.data === "string" && frame.data.length > 0 && frame.data.length <= MAX_FRAME_BASE64 &&
      sourceRectValid(frame.sourceRect) && frame.sourceRect.x+frame.sourceRect.width <= frame.viewport.width+1e-4 &&
      frame.sourceRect.y+frame.sourceRect.height <= frame.viewport.height+1e-4;
  }
  function receive(frame) {
    if (closed || !fitsIdentity(frame) || !frameValid(frame)) return false;
    if (!binding) {if(!earlyFrame || frame.sequence>earlyFrame.sequence)earlyFrame=frame;return false;}
    if (resizing || !sameMount(binding,frame) || binding.viewportGeneration !== frame.viewportGeneration ||
        !viewportEqual(binding.viewport,frame.viewport) || frame.documentGeneration < binding.documentGeneration || frame.sequence <= highestSequence) return false;
    if (frame.documentGeneration > binding.documentGeneration) {
      binding=copyBinding(frame);invalidate();
    }
    highestSequence=frame.sequence;
    onFrame(frame);return true;
  }
  function releaseInput() {
    clearInputs();
    const value=binding;
    if(closed || !value)return Promise.resolve(false);
    if(releasing?.promise && sameMount(releasing.binding,value))return releasing.promise;
    const ticket=epoch,task={binding:value,promise:null};releasing=task;
    task.promise=(async()=>{
      try {
        // Immutable view ownership is sufficient for releasing this target's
        // actual main-held input, including an inactive old Tab. Never send a
        // renderer-synthesized ledger of key-ups/buttons/composition.
        const receipt=await bridge.releaseInput(value);
        if(receipt?.released!==true)throw Error("网页输入释放未确认。");
        if(!active(ticket)||!sameMount(binding,value))return false;
        releaseBlocked=false;if(error===releaseError){error="";status="ready";}report();return true;
      }catch {
        if(active(ticket)&&sameMount(binding,value)){releaseBlocked=true;clearInputs();fail(releaseError);}
        return false;
      }finally{if(releasing===task)releasing=null;}
    })();
    return task.promise;
  }
  async function requestFirstFrame(value,ticket) {
    if(!active(ticket) || resizing || !sameDocument(binding,value))return false;
    try {
      // Zero is a mount-ready handshake, never a painted frame or input grant.
      // It lets main replay the current real Chrome frame after this binding
      // is installed, including a static page's frame that arrived too early.
      const receipt=await bridge.ackFrame({...value,frameSequence:0});
      if(receipt?.accepted!==true)throw Error("网页首帧请求未确认。");
      return active(ticket) && sameDocument(binding,value);
    }catch {
      if(active(ticket) && sameDocument(binding,value) && !displayed)
        fail("网页首帧尚未就绪，请重新打开此标签。");
      return false;
    }
  }
  async function painted(frame) {
    if (closed || resizing || !binding || !sameDocument(binding,frame) || !frameValid(frame)) return false;
    const ticket=epoch;
    displayed=frame;inputReady=false;report();
    try {
      const receipt=await bridge.ackFrame({...binding,frameSequence:frame.sequence});
      if(receipt?.accepted!==true)throw Error("网页绘制回执未确认。");
      if (!active(ticket) || resizing || displayed !== frame || !sameDocument(binding,frame)) return false;
      inputReady=true;status="ready";error="";report();void flushInputs();return true;
    } catch {
      if(active(ticket) && displayed===frame){clearInputs();fail("网页画面确认失败，操作暂未发送。");}
      return false;
    }
  }
  async function flushInputs() {
    if (sending || closed) return;
    sending=true;
    try {
      while(inputs.length && !closed) {
        const item=inputs[0];
        if (resizing || !visible || !inputAllowed || !sameDocument(binding,item.binding)) {inputs.shift();item.resolve(false);continue;}
        if (!inputReady || !displayed || releaseBlocked) break;
        inputs.shift();
        const ticket=epoch,dispatchedBinding=binding;
        try {
          // The root frame ledger follows the currently painted image. In one
          // document/viewport its Input CSS space is unchanged; a frame paint
          // must not leave a queued key release carrying a retired sequence.
          const receipt=await bridge.input({...dispatchedBinding,frameSequence:displayed.sequence,event:item.event});
          if(receipt?.accepted!==true)throw Error("网页输入回执未确认。");
          item.resolve(active(ticket) && sameDocument(binding,dispatchedBinding));
        } catch {
          item.resolve(false);
          if(active(ticket) && sameDocument(binding,dispatchedBinding)) {
            clearInputs();inputReady=false;
            fail("网页未确认这次操作，请查看当前画面后再继续。");
          }
        }
      }
    } finally {sending=false;}
  }
  function input(event) {
    if (closed || !binding || !displayed || resizing || !visible || !inputAllowed || releaseBlocked) return Promise.resolve(false);
    return new Promise(resolve=>{
      const item={binding,sequence:displayed.sequence,event,resolve};
      const previous=inputs.at(-1);
      // Coalesce motion only within one displayed document, never through
      // a press/release, key event, composition commit or wheel boundary.
      if (event.kind === "mouse" && event.type === "mouseMoved" && previous?.event.kind === "mouse" &&
          previous.event.type === "mouseMoved" && sameDocument(previous.binding,binding)) {previous.resolve(false);inputs[inputs.length-1]=item;}
      else if(inputs.length >= MAX_INPUT_QUEUE) {resolve(false);fail("网页输入过快，请稍候再继续。");return;}
      else inputs.push(item);
      void flushInputs();
    });
  }
  async function resize(viewport) {
    const next=chromeViewport(viewport);wantedViewport=next;
    if (!binding || closed || !mounted) return null;
    if (resizeTask) return resizeTask;
    if (viewportEqual(binding.viewport,next)) {wantedViewport=null;return binding;}
    const ticket=epoch;
    resizing=true;status="resizing";invalidate();
    resizeTask=(async()=>{
      try {
        while(active(ticket) && wantedViewport) {
          const desired=wantedViewport;wantedViewport=null;
          if(viewportEqual(binding.viewport,desired))continue;
          const previous=binding,nextBinding=copyBinding(await bridge.resize({...previous,viewport:desired}));
          if(!active(ticket))return null;
          if(!sameMount(previous,nextBinding) || nextBinding.viewportGeneration < previous.viewportGeneration ||
              nextBinding.documentGeneration < previous.documentGeneration)throw Error("网页调整尺寸身份已改变。");
          binding=nextBinding;
        }
        if(active(ticket)){resizing=false;status="ready";error="";report();void requestFirstFrame(binding,ticket);}
        return binding;
      } catch {if(active(ticket)){resizing=false;fail("网页显示尺寸未确认，请重新打开此标签。");}return null;}
      finally {resizeTask=null;}
    })();
    return resizeTask;
  }
  async function mount(viewport) {
    if (closed) return null;
    let next;
    try {next=chromeViewport(viewport);}catch{fail("网页显示尺寸无效。");return null;}
    if (mounted) {
      if(!binding)wantedViewport=next;
      else if(!viewportEqual(binding.viewport,next))void resize(next);
      return binding;
    }
    if (!["mount","resize","input","ackFrame","releaseInput","detach","onFrame"].every(key=>typeof bridge?.[key] === "function")) {
      fail("网页显示连接尚未就绪。");return null;
    }
    mounted=true;status="mounting";error="";report();
    const ticket=++epoch;
    try {
      offFrame=bridge.onFrame(receive);
      const value=copyBinding(await bridge.mount({...requestIdentity,viewport:next}));
      if(!fitsIdentity(value))throw Error("网页显示归属已改变。");
      if(!active(ticket)){void Promise.resolve(bridge.detach(value)).catch(()=>{});return null;}
      binding=value;status="ready";report();
      const first=earlyFrame;earlyFrame=null;if(first)receive(first);
      if(wantedViewport && !viewportEqual(value.viewport,wantedViewport))void resize(wantedViewport);
      else {wantedViewport=null;void requestFirstFrame(binding,ticket);}
      return binding;
    } catch {if(active(ticket))fail("无法建立此资料的网页显示连接。");return null;}
  }
  function dispose() {
    if(closed)return;
    const previous=binding;closed=true;epoch++;status="detached";
    offFrame?.();offFrame=undefined;earlyFrame=null;wantedViewport=null;invalidate();binding=null;
    if(previous)void Promise.resolve(bridge.detach(previous)).catch(()=>{});
  }
  return {mount,resize,input,painted,receive,releaseInput,dispose,
    presentation({visible:nextVisible=visible,inputAllowed:nextAllowed=inputAllowed}) {
      const wasAllowed=inputAllowed;visible=nextVisible===true;inputAllowed=nextAllowed===true;
      if(!visible || !inputAllowed)clearInputs();
      if(wasAllowed && !inputAllowed)void releaseInput();
      report();
    },
    getState:()=>({status,error,binding,inputReady:inputReady&&visible&&inputAllowed&&!resizing&&!releaseBlocked,
      frame:displayed,closed,resizing}),fitsFrame:frame=>!closed&&!resizing&&sameDocument(binding,frame),
    frameFailed(){if(!closed){invalidate();fail("网页画面暂时无法显示，操作未发送。");}}};
}
