"use strict";
// Protocols translated from QwenPaw qrcode_auth_handler.py; no platform login on import.
const crypto=require("node:crypto");
const QR=require("./rea-channel-qr-vendor/lib/core/qrcode.js"),SVG=require("./rea-channel-qr-vendor/lib/renderer/svg-tag.js");
const QR_KINDS=new Set(["wechat","wecom","dingtalk","feishu","qq"]);
const fail=(code,message,retryable=false)=>Object.assign(Error(message),{code,status:400,retryable});
const clean=v=>typeof v==="string"?v.trim():"";
const ILINK="https://ilinkai.weixin.qq.com";
function ilinkBase(value){const u=new URL(value||ILINK);if(u.protocol!=="https:"||!(u.hostname==="ilinkai.weixin.qq.com"||u.hostname.endsWith(".ilinkai.weixin.qq.com"))||u.username||u.password||u.port)throw fail("qr_origin","微信返回的服务地址无效");return u.origin;}
function ilinkHeaders(token){return {"content-type":"application/json",AuthorizationType:"ilink_bot_token","X-WECHAT-UIN":Buffer.from(String(crypto.randomInt(0,0xffffffff))).toString("base64"),...(token?{authorization:"Bearer "+token}:{})};}
function createQrAuth({fetch:fetchImpl=globalThis.fetch,encode,now=Date.now}){
  const sessions=new Map();let closed=false;
  async function request(url,{body,form,signal,html=false,oauthPoll=false,timeout=15000,headers={}}={}){
    const controller=new AbortController(),abort=()=>controller.abort();if(signal?.aborted)throw fail("qr_canceled","扫码已取消");signal?.addEventListener("abort",abort,{once:true});
    const timer=setTimeout(abort,timeout);timer.unref?.();
    try{let target=url,response;for(let redirects=0;redirects<5;redirects++){response=await fetchImpl(target,{method:body!=null||form!=null?"POST":"GET",headers:{...(body!=null?{"content-type":"application/json"}:{}),...(form!=null?{"content-type":"application/x-www-form-urlencoded"}:{}),...headers},body:form!=null?new URLSearchParams(form).toString():body!=null?JSON.stringify(body):undefined,signal:controller.signal,redirect:html?"manual":"error"});if(!html||![301,302,303,307,308].includes(response.status))break;const next=new URL(response.headers.get("location"),target);if(next.origin!==new URL(url).origin||next.protocol!=="https:")throw fail("qr_origin","平台扫码页面跳转来源无效");await response.body?.cancel();target=next.href;}if(!response.ok&&(!oauthPoll||response.status===408||response.status===429||response.status>=500))throw fail("qr_service","平台扫码服务暂不可用（HTTP "+response.status+"）",response.status===408||response.status===429||response.status>=500);const text=await response.text();if(Buffer.byteLength(text)>1024*1024)throw fail("qr_response","扫码服务返回内容过大");if(html)return text;let data;try{data=JSON.parse(text);}catch{throw fail("qr_response","平台扫码服务返回格式无效，请重新获取二维码或手动配置");}if(!response.ok){if(!data||typeof data!=="object"||Array.isArray(data)||!clean(data.error||data.status))throw fail("qr_response","飞书扫码服务返回状态无效");return {error:clean(data.error||data.status)};}return data;}
    catch(e){if(controller.signal.aborted)throw fail(signal?.aborted?"qr_canceled":"qr_timeout",signal?.aborted?"扫码已取消":"扫码请求超时，请稍后重试",!signal?.aborted);if(typeof e.code==="string"&&e.code.startsWith("qr_"))throw e;throw fail("qr_service","平台扫码服务暂不可用，请稍后重试",true);}
    finally{clearTimeout(timer);signal?.removeEventListener("abort",abort);}
  }
  const post=(url,body,s)=>request(url,{body,signal:s});
  const form=(url,body,s,oauthPoll=false)=>request(url,{form:body,signal:s,oauthPoll});
  const publicState=s=>({sessionId:s.id,kind:s.kind,status:s.status,expiresAt:s.expiresAt,...s.status==="pending"||s.status==="scanned"?{qrcodeImage:s.image}: {},...(s.error?{message:s.error}:{}),...(["pending","scanned"].includes(s.status)&&s.nextPollAt?{pollAfterMs:Math.max(250,s.nextPollAt-now())}:{}),credentialsReady:s.status==="confirmed",allowActorAvailable:s.status==="confirmed"&&clean(s.grant?.allowActor).length>0&&clean(s.grant?.allowActor).length<=256&&!/[\x00-\x1f\x7f]/.test(clean(s.grant?.allowActor))});
  function get(sessionId,owner){const s=sessions.get(sessionId);if(closed||!s||s.owner!==owner)throw fail("qr_owner","扫码会话已关闭或属于另一窗口");if(s.expiresAt<=now()&&s.status!=="saved"){s.status="expired";s.controller.abort();delete s.grant;delete s.token;delete s.image;}return s;}
  function feishuTiming(s,data){
    if(!data||typeof data!=="object"||Array.isArray(data))throw fail("qr_response","飞书扫码服务返回内容无效");
    for(const [field,max] of [["interval",3600],["expires_in",86400]]){
      if(!Object.hasOwn(data,field))continue;
      const value=data[field];if(typeof value!=="number"||!Number.isInteger(value)||value<=0||value>max)throw fail("qr_response","飞书扫码服务返回时间参数无效");
      if(field==="interval")s.pollIntervalMs=value*1000;else s.expiresAt=now()+value*1000;
    }
  }
  async function start({kind,channelId=null,revision=null},owner){
    if(closed||!QR_KINDS.has(kind))throw fail("qr_kind","该平台没有扫码配置入口");
    for(const s of sessions.values())if(s.owner===owner)cancel(s.id,owner);
    if(sessions.size>=16)throw fail("qr_limit","扫码会话过多，请关闭不用的窗口");
    const s={id:crypto.randomUUID(),owner,kind,channelId,revision,status:"pending",expiresAt:now()+10*60*1000,controller:new AbortController(),busy:false,...kind==="feishu"?{pollIntervalMs:5000}: {}};sessions.set(s.id,s);
    try{let scanUrl,token;
      if(kind==="wechat"){const d=await request(ILINK+"/ilink/bot/get_bot_qrcode?bot_type=3",{signal:s.controller.signal,headers:ilinkHeaders()});token=clean(d.qrcode);scanUrl=clean(d.qrcode_img_content).startsWith("https:")?d.qrcode_img_content:"https://liteapp.weixin.qq.com/q/7GiQu1?qrcode="+encodeURIComponent(token)+"&bot_type=3";if(!token)throw fail("qr_response","微信未返回二维码");}
      if(kind==="wecom"){const d=await request("https://work.weixin.qq.com/ai/qc/gen?source=chatnpd&state="+crypto.randomBytes(16).toString("base64url")+"&timestamp="+now(),{signal:s.controller.signal,html:true});const match=d.match(/window\.settings\s*=\s*(\{[^<]+\})/);if(!match)throw fail("qr_response","企业微信扫码页面格式已改变，请手动填写凭据");const v=JSON.parse(match[1]);token=clean(v.scode);scanUrl=clean(v.auth_url);}
      if(kind==="dingtalk"){const init=await post("https://oapi.dingtalk.com/app/registration/init",{source:"CHATNPD"},s.controller.signal);if(init.errcode!==0||!clean(init.nonce))throw fail("qr_response","钉钉扫码注册暂不可用，请手动填写凭据");const d=await post("https://oapi.dingtalk.com/app/registration/begin",{nonce:init.nonce},s.controller.signal);if(d.errcode!==0)throw fail("qr_response","钉钉未接受扫码注册");token=clean(d.device_code);scanUrl=clean(d.verification_uri_complete);}
      if(kind==="feishu"){const endpoint="https://accounts.feishu.cn/oauth/v1/app/registration",init=await form(endpoint,{action:"init"},s.controller.signal);if(!init?.supported_auth_methods?.includes("client_secret"))throw fail("qr_response","飞书未开放此扫码配置，请手动填写凭据");feishuTiming(s,init);const d=await form(endpoint,{action:"begin",archetype:"PersonalAgent",auth_method:"client_secret",request_user_info:"open_id"},s.controller.signal);feishuTiming(s,d);token=clean(d.device_code);scanUrl=clean(d.verification_uri_complete);s.nextPollAt=now()+s.pollIntervalMs;}
      if(kind==="qq"){s.aes=crypto.randomBytes(32);const d=await post("https://q.qq.com/lite/create_bind_task",{key:s.aes.toString("base64")},s.controller.signal);if(d.retcode!==0)throw fail("qr_response","QQ扫码绑定服务暂不可用，请手动填写凭据");token=String(d.data?.task_id??"");scanUrl="https://q.qq.com/qqbot/openclaw/connect.html?task_id="+encodeURIComponent(token)+"&_wv=2&source=ChatNPD";}
      const u=new URL(scanUrl);if(!token||token.length>8192||u.protocol!=="https:"||u.username||u.password||u.href.length>8192)throw fail("qr_response","平台没有返回有效扫码地址");
      const allowed={wechat:["weixin.qq.com"],wecom:["weixin.qq.com"],dingtalk:["dingtalk.com"],feishu:["feishu.cn"],qq:["qq.com"]}[kind];if(!allowed.some(host=>u.hostname===host||u.hostname.endsWith("."+host)))throw fail("qr_origin","平台返回的扫码地址不属于该平台");
      if(s.controller.signal.aborted)throw fail("qr_canceled","扫码已取消");s.token=token;s.image="data:image/svg+xml;base64,"+Buffer.from(SVG.render(QR.create(u.href,{errorCorrectionLevel:"M"}),{margin:2,width:224})).toString("base64");return publicState(s);
    }catch(e){s.status="failed";s.error=e.message;s.controller.abort();delete s.token;delete s.aes;throw e;}
  }
  async function status(sessionId,owner){
    const s=get(sessionId,owner);if(!["pending","scanned"].includes(s.status)||s.busy||now()<s.nextPollAt)return publicState(s);s.busy=true;
    const recoveryMessage=s.retryCount?s.error:null;
    try{let d,grant,rawStatus;
      if(s.kind==="wechat"){d=await request(ILINK+"/ilink/bot/get_qrcode_status?qrcode="+encodeURIComponent(s.token),{signal:s.controller.signal,headers:ilinkHeaders(),timeout:60000});get(s.id,owner);if(s.status==="expired")return publicState(s);if(s.controller.signal.aborted)throw fail("qr_canceled","扫码已取消");rawStatus=clean(d?.status).toLowerCase();delete s.error;delete s.nextPollAt;delete s.retryCount;if(rawStatus==="confirmed"){if(!clean(d.bot_token))throw fail("qr_response","微信确认授权后未返回凭据，请重新获取二维码");grant={appId:clean(d.ilink_bot_id)||clean(d.bot_id)||"wechat-bot",appSecret:clean(d.bot_token),baseUrl:ilinkBase(d.baseurl),allowActor:clean(d.ilink_user_id)};}}
      if(s.kind==="wecom"){d=await request("https://work.weixin.qq.com/ai/qc/query_result?scode="+encodeURIComponent(s.token),{signal:s.controller.signal});rawStatus=d.data?.status;const b=d.data?.bot_info;if(clean(b?.botid)&&clean(b?.secret))grant={appId:b.botid,appSecret:b.secret};}
      if(s.kind==="dingtalk"){d=await post("https://oapi.dingtalk.com/app/registration/poll",{device_code:s.token},s.controller.signal);rawStatus=d.status;if(clean(d.client_id)&&clean(d.client_secret))grant={appId:d.client_id,appSecret:d.client_secret};}
      if(s.kind==="feishu"){
        d=await form("https://accounts.feishu.cn/oauth/v1/app/registration",{action:"poll",device_code:s.token},s.controller.signal,true);
        get(s.id,owner);if(s.status==="expired")return publicState(s);if(s.controller.signal.aborted)throw fail("qr_canceled","扫码已取消");
        if(!d||typeof d!=="object"||Array.isArray(d)||d.error!=null&&typeof d.error!=="string"||d.status!=null&&typeof d.status!=="string")throw fail("qr_response","飞书扫码服务返回状态无效");
        const error=clean(d.error).toLowerCase(),state=clean(d.status).toLowerCase();rawStatus=error||state;
        if(error==="slow_down"){s.pollIntervalMs+=5000;s.error="飞书要求降低查询频率，正在等待授权确认。";rawStatus="pending";}
        else if(error==="authorization_pending"){delete s.error;rawStatus="pending";}
        else if(error&&!['expired','expired_token','invalid_grant','access_denied','canceled'].includes(error))rawStatus="failed";
        else if(!error&&clean(d.client_id)&&clean(d.client_secret)&&!['expired','expired_token','invalid_grant','fail','failed','access_denied','canceled'].includes(state))grant={appId:d.client_id,appSecret:d.client_secret,allowActor:clean(d.user_info?.open_id)};
        else if(!error&&state&&!['pending','waiting','authorization_pending','scanned','scaned','expired','expired_token','invalid_grant','fail','failed','access_denied','canceled'].includes(state))rawStatus="failed";
        s.nextPollAt=now()+s.pollIntervalMs;
      }
      if(s.kind==="qq"){d=await post("https://q.qq.com/lite/poll_bind_result",{task_id:s.token},s.controller.signal);if(d.retcode!==0)throw fail("qr_failed","QQ扫码绑定失败，请重新发起");rawStatus=d.data?.status===3?"expired":"pending";if(d.data?.status===2){const raw=Buffer.from(d.data.bot_encrypt_secret??"","base64");if(raw.length<28)throw fail("qr_failed","QQ返回的绑定凭据无效");const decipher=crypto.createDecipheriv("aes-256-gcm",s.aes,raw.subarray(0,12));decipher.setAuthTag(raw.subarray(-16));const secret=Buffer.concat([decipher.update(raw.subarray(12,-16)),decipher.final()]).toString("utf8");grant={appId:String(d.data.bot_appid??""),appSecret:secret,allowActor:clean(d.data.user_openid)};}}
      // A successful platform poll replaces a transient transport notice, while
      // keeping a new OAuth slow_down message and its required interval.
      if(recoveryMessage&&s.error===recoveryMessage)delete s.error;
      delete s.retryCount;
      if(s.kind!=="feishu")delete s.nextPollAt;
      if(s.controller.signal.aborted)throw fail("qr_canceled","扫码已取消");
      if(grant?.appId&&grant.appSecret){const encrypted=await encode(grant.appSecret);get(s.id,owner);if(s.controller.signal.aborted)throw fail("qr_canceled","扫码已取消");s.grant={...grant,secret:encrypted};delete s.grant.appSecret;s.status="confirmed";delete s.error;delete s.token;delete s.aes;delete s.image;}
      else if(["expired","expired_token","invalid_grant"].includes(String(rawStatus).toLowerCase())){s.status="expired";s.controller.abort();delete s.token;delete s.aes;delete s.image;}
      else if(["fail","failed","access_denied","canceled"].includes(String(rawStatus).toLowerCase())){
        s.status="failed";s.error="平台没有确认授权，请重新扫码或手动配置";
        if(s.kind==="feishu"){
          const code=clean(d?.error||d?.status).toLowerCase();
          s.error=code==="access_denied"?"飞书授权已被拒绝，请重新扫码或改用填写凭据。":code==="canceled"?"飞书授权已取消，请重新扫码或改用填写凭据。":"飞书扫码授权失败"+(/^[a-z][a-z0-9_]{0,63}$/.test(code)?"（"+code+"）":"")+"，请重新扫码或改用填写凭据。";
        }
        s.controller.abort();delete s.token;delete s.aes;delete s.image;
      }
      else s.status=["scanned","scaned"].includes(String(rawStatus).toLowerCase())?"scanned":"pending";
      return publicState(s);
    }catch(e){
      if(e.code==="qr_timeout"||e.code==="qr_service"&&e.retryable===true){
        if(closed||sessions.get(s.id)!==s||s.owner!==owner)throw e;
        get(s.id,owner);if(s.status==="expired")return publicState(s);
        if(s.controller.signal.aborted)throw e;
        s.retryCount=Math.min((s.retryCount??0)+1,4);
        s.nextPollAt=now()+Math.max(s.pollIntervalMs??0,Math.min(15000,3000*2**(s.retryCount-1)));
        const platform={wechat:"微信",feishu:"飞书",qq:"QQ",wecom:"企业微信",dingtalk:"钉钉"}[s.kind];
        s.error=e.code==="qr_timeout"?platform+"扫码仍在等待确认，将继续查询。":platform+"扫码查询暂时失败，保留本次二维码，稍后自动继续；也可重新获取或取消。";return publicState(s);
      }
      if(s.kind!=="feishu")throw e;
      if(closed||sessions.get(s.id)!==s||s.owner!==owner)throw e;
      get(s.id,owner);if(s.status==="expired")return publicState(s);
      if(s.controller.signal.aborted)throw e;
      s.status="failed";s.error=e.code==="qr_timeout"?"扫码请求超时，请重新获取二维码或手动配置":"飞书扫码状态查询失败，请重新获取二维码或手动配置";
      s.controller.abort();delete s.grant;delete s.token;delete s.aes;delete s.image;return publicState(s);
    }finally{s.busy=false;}
  }
  function consume(sessionId,owner,{kind,channelId,revision}){const s=get(sessionId,owner);if(s.status!=="confirmed"||!s.grant||s.kind!==kind||s.channelId!==(channelId??null)||s.revision!==(revision??null))throw fail("qr_changed","扫码凭据或频道配置已变化，请重新扫码");return {...s.grant};}
  function markSaved(sessionId,owner){const s=get(sessionId,owner);s.status="saved";delete s.grant;delete s.token;delete s.image;s.controller.abort();sessions.delete(s.id);}
  function cancel(sessionId,owner){const s=get(sessionId,owner);s.controller.abort();delete s.grant;delete s.token;delete s.aes;delete s.image;sessions.delete(s.id);return {status:"canceled",sessionId};}
  function cancelOwner(owner){for(const s of sessions.values())if(s.owner===owner)cancel(s.id,owner);}
  function close(){closed=true;for(const s of sessions.values())s.controller.abort();sessions.clear();}
  return {start,status,cancel,consume,markSaved,cancelOwner,close};
}
module.exports={createQrAuth,QR_KINDS,ilinkBase,ilinkHeaders};
