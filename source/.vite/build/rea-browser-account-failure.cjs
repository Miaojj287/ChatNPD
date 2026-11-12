"use strict";

// Keep native failure identity without copying its message, private URL or
// document text into a profile snapshot. The caller records this before its
// owned control is destroyed; it never invokes a candidate account method.
function failureIdentity(error,fallback="native-people-page-unavailable") {
  let name,code,message;
  try {name=error?.name;code=error?.code;message=error?.message;} catch {}
  const stageCode=typeof message==="string" && /^native-[a-z0-9-]{1,110}$/.test(message)?message:null;
  const symbolic=typeof code==="string" && /^ERR_[A-Z0-9_]{1,100}$/.test(code)?code:
    typeof message==="string"?message.match(/\b(ERR_[A-Z0-9_]{1,100})\b/)?.[1]??null:null;
  const numeric=Number.isInteger(code) && Math.abs(code)<=65535?code:null;
  const errorName=typeof name==="string" && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(name)?name:null;
  return {code:stageCode??symbolic??fallback,errorName,symbolicCode:symbolic,numericCode:numeric};
}

function pageFailureState(contents,session,expectedEntry) {
  const result={contentsAlive:false,sameSession:null,expectedEntry:null,documentKind:"unavailable",documentPath:null,expectedEntryMatched:null};
  try {
    if(!contents || contents.isDestroyed())return result;
    result.contentsAlive=true;result.sameSession=contents.session===session;
    const url=new URL(contents.getURL()),expected=new URL(expectedEntry);
    const known=new Set(["/","/people","/addresses"]);
    result.expectedEntry=expected.protocol==="chrome:"&&expected.hostname==="settings"&&known.has(expected.pathname)?expected.pathname:null;
    if(url.protocol==="chrome:" && url.hostname==="settings") {
      result.documentKind="native-settings";
      const pathname=url.pathname.replace(/\/+$/,"")||"/";
      result.documentPath=known.has(pathname)?pathname:"other-settings-path";
      result.expectedEntryMatched=url.protocol===expected.protocol&&url.hostname===expected.hostname&&url.pathname===expected.pathname&&url.search===expected.search;
      result.normalizedPathMatched=pathname===(expected.pathname.replace(/\/+$/,"")||"/");
      result.hasQuery=!!url.search;result.hasFragment=!!url.hash;
    } else if(url.protocol==="chrome:" && url.hostname==="version")result.documentKind="native-version";
    else if(url.protocol==="about:")result.documentKind="blank-or-error";
    else if(url.protocol==="chrome-error:")result.documentKind="native-error";
    else result.documentKind="other-document";
  } catch {result.documentKind="unavailable";}
  return result;
}

module.exports={failureIdentity,pageFailureState};
