"use strict";

// This inventory reads only API descriptor names/types from a fixed native
// binding and the already-owned application main frame. It invokes no candidate
// API, getter, navigation or account action and returns no stored values.
const MATCH=/chrome|settings|profile|account|signin|google|sync|navigat|agent/i;
const MAX_LAYERS=8,MAX_MATCHES=256;
const object=value=>value!==null && ["object","function"].includes(typeof value);
function ownData(value,key) {
  const descriptor=object(value)?Object.getOwnPropertyDescriptor(value,key):null;
  return descriptor && Object.hasOwn(descriptor,"value") ? descriptor.value : undefined;
}
function layers(value) {
  const seen=new Set(),members=[];let depth=0,current=value,truncated=false;
  while(object(current) && current!==Object.prototype && current!==Function.prototype && !seen.has(current) && depth<MAX_LAYERS) {
    seen.add(current);
    const descriptors=Object.getOwnPropertyDescriptors(current);
    for(const name of Object.keys(descriptors).filter(name=>MATCH.test(name)).sort()) {
      if(members.length===MAX_MATCHES){truncated=true;break;}
      const descriptor=descriptors[name],data=Object.hasOwn(descriptor,"value");
      let nativeFormat=null;
      if(data && typeof descriptor.value==="function") {
        try {nativeFormat=/\[native code\]/.test(Function.prototype.toString.call(descriptor.value));} catch {nativeFormat=null;}
      }
      members.push({name,depth,kind:data?"data":"accessor",valueType:data?typeof descriptor.value:null,nativeFormat});
    }
    if(truncated)break;
    current=Object.getPrototypeOf(current);depth++;
  }
  if(object(current) && current!==Object.prototype && current!==Function.prototype && depth===MAX_LAYERS)truncated=true;
  return {status:object(value)?"observed":"unavailable",members,truncated};
}
function inspectNativeBrowserContentsSurface(contents) {
  const result={schema:"ChatNPDNativeBrowserContentsSurface.v1",scope:"fixed-binding-and-owned-main-frame-matching-descriptor-names-types-only",
    gettersInvoked:false,candidateMethodsInvoked:false,storedValuesReturned:false,pageContentRead:false,accountStateRead:false,navigation:false};
  try {
    if(ownData(process,"type")!=="browser" || !object(contents))return {...result,status:"unavailable",reason:"owned-main-frame-required"};
    const binding=process._linkedBinding("electron_browser_web_contents"),constructor=ownData(binding,"WebContents"),prototype=ownData(constructor,"prototype");
    return {...result,status:"observed",bindingName:"electron_browser_web_contents",bindingExports:layers(binding),
      nativeConstructorPrototype:layers(prototype),ownedMainFrame:layers(contents),
      constructorPrototypeInOwnerChain:object(prototype)?Object.prototype.isPrototypeOf.call(prototype,contents):null};
  } catch {return {...result,status:"unavailable",reason:"native-contents-descriptor-projection-unavailable"};}
}

module.exports={inspectNativeBrowserContentsSurface};
