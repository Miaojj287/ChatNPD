// A saved enabled configuration owns its connection request. Saving credentials
// disconnects the former runtime; reconnect only the exact saved channel.
export async function saveChannelConfiguration({request,draft,channels,qrSessionId,onSaved,onConnectionState}) {
  const previousIds=new Set(channels.map(channel=>channel.id));
  const channelInput={...draft,allowFrom:draft.allowFrom.map(value=>value.trim()).filter(Boolean)};
  if(draft.kind==="slack"){
    const botToken=typeof draft.slackBotToken==="string"?draft.slackBotToken.trim():"",appToken=typeof draft.slackAppToken==="string"?draft.slackAppToken.trim():"";
    if(botToken||appToken){if(!botToken||!appToken)throw Error("更换 Slack 授权时请同时填写两个令牌。");channelInput.appSecret=JSON.stringify({botToken,appToken});}
    delete channelInput.slackBotToken;delete channelInput.slackAppToken;
  }
  if(qrSessionId){channelInput.qrSessionId=qrSessionId;delete channelInput.appSecret;}
  const state=await request({type:"save",channel:channelInput});
  const matches=state.channels.filter(channel=>draft.id?channel.id===draft.id:channel.kind===draft.kind&&!previousIds.has(channel.id));
  if(matches.length!==1)throw Error("频道配置已保存，但未能确定本次频道，请关闭后刷新列表。");
  const channel=matches[0];
  onSaved(state,channel);
  if(!channel.enabled||!state.desktopReady)return {state,channel,connectionRequested:false};
  const connectedState=await request({type:"connect",channelId:channel.id});
  const connection=connectedState.channels.find(item=>item.id===channel.id);
  onConnectionState(connectedState,channel);
  if(connection?.status==="failed")throw Error(connection.detail||"频道连接失败，请检查接入凭据与平台权限。");
  if(!["connecting","reconnecting","connected"].includes(connection?.status))throw Error("频道连接未启动，请检查配置后重试。");
  return {state:connectedState,channel,connectionRequested:true};
}
