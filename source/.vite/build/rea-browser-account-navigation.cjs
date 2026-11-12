"use strict";

// The fixed 156 FQe handler reads event.url first, then its legacy URL argument.
// A programmatic loadURL does not emit will-navigate; WebUI-initiated navigation
// does. Preserve the original main-frame gate and the caller's fixed allowlist.
function navigationTarget(event,legacyURL) {
  const value=event?.url??legacyURL;
  return typeof value==="string"?value:null;
}
function allowControlledNavigation(event,legacyURL,allowed,stats) {
  if(event?.isMainFrame===false)return true;
  const target=navigationTarget(event,legacyURL);
  stats.observed+=1;
  if(typeof event?.url==="string")stats.eventURLObserved+=1;
  if(target===null)stats.missingTarget+=1;
  if(target!==null && allowed(target))return true;
  stats.blocked+=1;event.preventDefault();return false;
}
function navigationStats() {return {observed:0,eventURLObserved:0,missingTarget:0,blocked:0};}
module.exports={navigationTarget,allowControlledNavigation,navigationStats};
