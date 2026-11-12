"use strict";

// SettingsUI is registered by native scheme/host. In matching Chromium 156 its
// constructor installs PeopleHandler without a path condition. A fixed owned
// control may be routed inside that same WebUI; its real Session and native
// Profile owner are still checked by the reader before any account operation.
function isTrustedNativeSettingsPage(value) {
  try {
    const url=new URL(value);
    return url.protocol==="chrome:" && url.hostname==="settings" && !url.port &&
      !url.username && !url.password && !url.search;
  } catch {return false;}
}
module.exports={isTrustedNativeSettingsPage};
