"use strict";

/** Existing stock macOS methods can serve the original capability gates. */
function supportsAlwaysOnTop(electron,platform=process.platform){
  if(platform!=="darwin")return false;
  try{return typeof electron?.BrowserWindow?.prototype?.setAlwaysOnTop==="function"&&
    typeof electron.BrowserWindow.prototype.isAlwaysOnTop==="function";}catch{return false;}
}
function supportsCursorScreenPoint(electron,platform=process.platform){
  if(platform!=="darwin")return false;
  try{
    if(typeof electron?.screen?.getCursorScreenPoint!=="function")return false;
    const point=electron.screen.getCursorScreenPoint();
    return point!=null&&Number.isFinite(point.x)&&Number.isFinite(point.y);
  }catch{return false;}
}

function supportsSystemBackdrop(electron,platform=process.platform){
  if(platform!=="darwin")return false;
  try{
    return typeof electron?.BrowserWindow?.prototype?.setVibrancy==="function"&&
      typeof electron.BrowserWindow.prototype.setBackgroundColor==="function"&&
      electron.nativeTheme?.prefersReducedTransparency!==true;
  }catch{return false;}
}

function createSystemFontFamilyReader({platform=process.platform,
  loadBridge=()=>import("objc-js")}={}){
  let pending=null;
  async function read(){
    if(platform!=="darwin")throw Error("系统字体列表在当前平台不可用");
    const bridge=await loadBridge();
    if(typeof bridge?.NobjcLibrary!=="function"||typeof bridge.disposeNativeObject!=="function")
      throw Error("系统字体读取组件不可用");
    const appKit=new bridge.NobjcLibrary("/System/Library/Frameworks/AppKit.framework/AppKit");
    let manager,families;
    const values=[],seenFamilies=new Set();
    const countOf=value=>{
      const count=Number(value.count());
      if(!Number.isSafeInteger(count)||count<0)throw Error("系统字体列表无效");
      return count;
    };
    const textOf=value=>{
      const text=value.toString();
      if(typeof text!=="string"||!text)throw Error("系统字体名称无效");
      return text;
    };
    try{
      manager=appKit.NSFontManager.sharedFontManager();
      families=manager.availableFontFamilies();
      const count=countOf(families);
      for(let index=0;index<count;index++){
        let family,members;
        try{
          family=families.objectAtIndex$(index);
          const familyName=textOf(family);
          if(seenFamilies.has(familyName))continue;
          seenFamilies.add(familyName);
          members=manager.availableMembersOfFontFamily$(family);
          if(!members)continue;
          const faces=[],seenFaces=new Set();
          for(let memberIndex=0,memberCount=countOf(members);memberIndex<memberCount;memberIndex++){
            let member,name,style,font,fullName;
            try{
              member=members.objectAtIndex$(memberIndex);
              if(countOf(member)<2)throw Error("系统字体样式无效");
              name=member.objectAtIndex$(0);style=member.objectAtIndex$(1);
              const postscriptName=textOf(name),styleName=textOf(style);
              if(seenFaces.has(postscriptName))continue;
              font=appKit.NSFont.fontWithName$size$(name,12);
              if(!font)continue;
              fullName=font.displayName();
              const isMonospaced=font.isFixedPitch();
              if(typeof isMonospaced!=="boolean")throw Error("系统字体等宽信息无效");
              faces.push({postscriptName,styleName,fullName:textOf(fullName),isMonospaced});
              seenFaces.add(postscriptName);
            }finally{
              for(const value of [fullName,font,style,name,member])if(value)bridge.disposeNativeObject(value);
            }
          }
          if(faces.length)values.push({family:familyName,faces});
        }finally{
          if(members)bridge.disposeNativeObject(members);
          if(family)bridge.disposeNativeObject(family);
        }
      }
      return values;
    }finally{
      if(families)bridge.disposeNativeObject(families);
      if(manager)bridge.disposeNativeObject(manager);
    }
  }
  return function getFontFamilies(){
    if(pending)return pending;
    const own=read().finally(()=>{if(pending===own)pending=null;});
    pending=own;return own;
  };
}
const getFontFamilies=createSystemFontFamilyReader();
module.exports={supportsAlwaysOnTop,supportsCursorScreenPoint,supportsSystemBackdrop,createSystemFontFamilyReader,getFontFamilies};
