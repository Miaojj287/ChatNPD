"use strict";

// Names and types only: never invoke a candidate method or a property getter.
// The earlier App prototype inventory omitted the singleton's own methods.
const MATCH = /browser|chrome|signin|sync|profile|google|account/i;
function inspectBrowserAccountAppSurface(electron) {
  const schema="ChatNPDNativeAccountAppSurface.v1";
  if(process.type!=="browser")return {schema,status:"unavailable",reason:"main-process-required"};
  try {
    const binding=process._linkedBinding("electron_browser_app");
    const descriptor=Object.getOwnPropertyDescriptor(binding,"app");
    const app=descriptor&&Object.hasOwn(descriptor,"value")?descriptor.value:null;
    if(!app||app!==electron.app)return {schema,status:"unavailable",reason:"native-app-owner-unconfirmed"};
    const members=[],seen=new Set();let current=app,depth=0,truncated=false;
    while(current&&current!==Object.prototype&&depth<8){
      const descriptors=Object.getOwnPropertyDescriptors(current);
      for(const name of Object.keys(descriptors).sort()){
        if(seen.has(name)||!MATCH.test(name))continue;seen.add(name);
        if(members.length===128){truncated=true;break;}
        const row=descriptors[name];
        if(Object.hasOwn(row,"value")){
          const value=row.value;
          members.push({name,depth,kind:"data",valueType:typeof value,
            nativeFormat:typeof value==="function"?/\[native code\]/.test(Function.prototype.toString.call(value)):null});
        }else members.push({name,depth,kind:"accessor",getter:typeof row.get==="function",setter:typeof row.set==="function"});
      }
      if(truncated)break;current=Object.getPrototypeOf(current);depth++;
    }
    return {schema,status:"observed",members,truncated:truncated||!!current&&current!==Object.prototype&&depth===8,
      coverage:"native-app-singleton-own-and-inherited-matching-descriptor-names-and-types-only",
      methodsInvoked:false,gettersInvoked:false,accountStateRead:false,profileStateRead:false};
  }catch{return {schema,status:"unavailable",reason:"native-app-surface-unavailable"};}
}
module.exports={inspectBrowserAccountAppSurface};
