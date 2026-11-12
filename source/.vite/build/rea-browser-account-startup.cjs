"use strict";

// Matching 156 AccountConsistencyModeManager caches this policy when each
// Profile is built. The launcher supplies the user's browser sign-in choice;
// apply it before the application constructs browser Sessions, never hot-edit
// an initialized Profile or its token service.
function configureBrowserSigninBeforeProfiles(electron) {
  if (process.type !== "browser" || !/^156\./.test(process.versions.chrome ?? "")) return {configured:false,reason:"native-browser-version-unavailable"};
  if (electron.app.isReady()) return {configured:false,reason:"browser-profile-initialization-already-started"};
  const commandLine=electron.app.commandLine;
  const value=commandLine.getSwitchValue("allow-browser-signin");
  if (typeof value !== "string" || value.toLowerCase() !== "true") return {configured:false,reason:"browser-signin-not-requested"};
  // This opt-in is for Chrome's experimental AI extension APIs. The upstream
  // 156 code explicitly forces browser sign-in off whenever it is present.
  // Current application browser tools use the host APIs, not this extension
  // opt-in. Retain all other browser feature and security switches.
  const removedAiStableMarker=commandLine.hasSwitch("experimental-ai-stable-channel");
  if (removedAiStableMarker) commandLine.removeSwitch("experimental-ai-stable-channel");
  return {configured:true,scope:"new-browser-profiles",removedAiStableMarker};
}
module.exports={configureBrowserSigninBeforeProfiles};
