"use strict";
const failureNotice=receipt=>receipt.status==="unconfirmed"
  ? "这条提问的桌面执行结果尚未确认，可能已经开始。请在 ChatNPD 桌面查看对应聊天后继续；本应用不会自动重发这条提问。"
  : receipt.status==="failed"
    ? "这次回复没能完成。请在 ChatNPD 桌面查看对应聊天和错误，处理后再继续提问；本应用不会自动重发这条提问。"
    : null;
const publicFailureNotice=receipt=>receipt?.noticeText&&["failed","unconfirmed"].includes(receipt.status)
  ? {text:receipt.noticeText,deliveryStatus:receipt.noticeDeliveryStatus??"unconfirmed",...(receipt.noticeDeliveryError?{error:receipt.noticeDeliveryError}:{})}
  : undefined;

function createChannelFailureNotices({getChannel,getRuntime,isClosed,persist,timeoutMs=20000}) {
  async function notify(receipt,event,runtime){
    const message=failureNotice(receipt);
    // Only this newly admitted operation can initiate its notice. Old receipts
    // and duplicate callbacks keep the saved result without starting a send.
    if(!message||receipt.noticeDeliveryStatus||receipt.controlCommand||isClosed())return;
    const channel=getChannel(receipt.channelId);
    receipt.noticeText=message;
    if(channel.kind==="api"){receipt.noticeDeliveryStatus="available";persist();return;}
    const current=()=>!isClosed()&&getRuntime(receipt.channelId)===runtime&&!runtime?.abort?.signal.aborted
      &&getChannel(receipt.channelId)===channel&&channel.enabled&&channel.allowFrom.includes(event.actorId)
      &&receipt.actorId===event.actorId&&receipt.conversationId===event.conversationId&&receipt.messageId===event.messageId;
    if(!current()||typeof runtime.adapter?.reply!=="function"){
      receipt.noticeDeliveryStatus="unconfirmed";receipt.noticeDeliveryError="频道已断开或配置已变化，失败提醒未获送达确认。请在桌面查看，不会自动重发提醒。";persist();return;
    }
    receipt.noticeDeliveryStatus="pending";persist();let timer;
    try{
      const delivery=await Promise.race([
        Promise.resolve().then(()=>{if(!current())throw Error("changed");return runtime.adapter.reply(event,message,receipt.id+":failure-notice");}),
        new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("timeout")),timeoutMs);timer.unref?.();})
      ]);
      if(!current()||delivery?.complete!==true)throw Error("unconfirmed");
      receipt.noticeDeliveryStatus="sent";delete receipt.noticeDeliveryError;
    }catch{
      receipt.noticeDeliveryStatus="unconfirmed";receipt.noticeDeliveryError="失败提醒未获平台送达确认。请在桌面查看，不会自动重发提醒。";
    }finally{clearTimeout(timer);if(!isClosed())persist();}
  }
  return {notify};
}
module.exports={createChannelFailureNotices,publicFailureNotice};
