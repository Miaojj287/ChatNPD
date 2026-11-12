"use strict";

// The original contact-info Settings route is an actual Settings WebUI entry.
// Its matching SettingsUI constructor installs PeopleHandler for that Profile.
// This diagnostic validates the real native handler, never substitutes an HTML
// chrome.send shim or sends the sign-in action.
const {createNativeBrowserAccountReader,ADDRESSES_URL}=require("./rea-browser-google-account.cjs");
const {createNativeAccountGuest}=require("./rea-browser-account-guest.cjs");
async function readNativeSettingsAccountEntry({electron,profiles,pagePolicy,profileId,expectedOwnerKey=null}) {
  const result={schema:"ChatNPDNativeSettingsAccountEntry.v1",profileId,
    entry:"original-contact-info-settings-webui",originalManagerRoute:false,signInDispatched:false,
    ordinaryWebpageUsed:false,scope:"same-profile-native-settings-people-handler-read-only"};
  const gateBefore=pagePolicy.state();let reader,control,controlObservation;
  try {
    reader=createNativeBrowserAccountReader({electron,profiles,pagePolicy,settingsEntryURL:ADDRESSES_URL,
      beforeSignIn:()=>false,controlFactory:async options=>{
        control=await createNativeAccountGuest(options);
        controlObservation={sameSession:control.contents.session===control.session,contentsType:control.contents.getType()};
        return control;
      }});
    const state=await reader.read(profileId,{force:true});
    const key=state.native?.profileOwner?.key;
    const matched=typeof expectedOwnerKey==="string" && typeof key==="string" ? key===expectedOwnerKey : null;
    const observed=state.native?.observed===true && state.account?.observed===true && matched!==false;
    Object.assign(result,{status:observed?"observed":"unavailable",nativeHandlerObserved:observed,
      profileOwner:typeof key==="string"?{state:"observed",key,previousOwnerMatched:matched}:{state:"unavailable"},
      signInAllowed:state.signIn?.allowed??null,accountObserved:state.account?.observed===true,
      nativeFailureStage:state.native?.failureStage??null,nativeSnapshotFailureStage:state.native?.snapshotFailureStage??null,nativeFailurePage:state.native?.failurePage??null,error:state.error??null,
      sameSession:controlObservation?.sameSession??null,sameSessionObservedAt:controlObservation?"guest-attach":null,
      contentsType:controlObservation?.contentsType??null});
    if(matched===false)result.error={code:"native-profile-owner-changed"};
    return result;
  } finally {
    reader?.dispose();
    result.cleanup={ownerDestroyed:control ? control.owner.isDestroyed() : null,guestDestroyed:control ? control.contents.isDestroyed() : null};
    result.pageGate={before:gateBefore,after:pagePolicy.state()};
  }
}
module.exports={readNativeSettingsAccountEntry};
