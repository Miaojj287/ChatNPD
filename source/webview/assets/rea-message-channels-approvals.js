import {YNt as jsxRuntime} from "./app-shared-2cae01273bae.js";
export function ChannelApprovals({channelId,receipt,request,button,onDecision}){
 const J=jsxRuntime(),h=J.jsx,hs=J.jsxs;
 const decide=async(row,approved)=>{await request({type:"approve",channelId,receiptId:receipt.id,approvalId:row.approvalId,approved});onDecision?.(approved);};
 return receipt.approvals?.length?hs("section",{className:"rea-message-channels-record-content",children:[h("h3",{className:"rea-message-channels-section-label",children:"等待你的批准"}),...receipt.approvals.map(row=>hs("div",{className:"rea-message-channels-approval",children:[
 h("p",{className:"rea-message-channels-label",children:row.title}),row.serverName?h("p",{className:"rea-message-channels-hint",children:row.serverName}):null,
 h("pre",{className:"rea-message-channels-record-text",children:JSON.stringify(row.arguments,null,2)}),
 row.actionable===false?h("p",{className:"rea-message-channels-hint",children:"请到对应桌面聊天查看完整内容并处理。"}):row.outcomeUnknown?h("p",{role:"status",className:"rea-message-channels-hint",children:"审批结果未确认，请到对应桌面聊天查看；此处不会重复提交。"}):hs("div",{className:"rea-message-channels-inline-actions",children:[button("仅允许这次",()=>decide(row,true),{color:"primary",disabled:row.deciding}),button("拒绝",()=>decide(row,false),{color:"secondary",disabled:row.deciding})]}),
 h("p",{className:"rea-message-channels-hint",children:"批准仅对这一次操作有效；也可以在对应桌面聊天处理。"})
 ]},row.approvalId))]}):null;
}
