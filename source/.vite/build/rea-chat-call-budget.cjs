"use strict";
const fail=(code,message)=>Object.assign(Error(message),{code});
function createChatCallBudget(parent,{activeMs=30000,waitMs=5*60*1000}={}){
 const controller=new AbortController();let timer=null,waitTimer=null,started=0,remaining=activeMs,waiting=false,waitingStarted=0,closed=false;
 const abort=()=>controller.abort(parent?.reason??fail("ABORTED","工具操作已停止"));
 function arm(){if(closed||controller.signal.aborted||waiting)return;started=Date.now();timer=setTimeout(()=>controller.abort(fail("MCP_TIMEOUT","工具操作超时，结果未确认；没有自动重试")),Math.max(0,remaining));timer.unref?.();}
 if(parent?.aborted)abort();else{parent?.addEventListener("abort",abort,{once:true});arm();}
 return{signal:controller.signal,remainingWaitMs:()=>Math.max(0,waitMs-(waiting?Date.now()-waitingStarted:0)),assertCurrent(){if(closed||controller.signal.aborted)throw controller.signal.reason??fail("MCP_CALL_ENDED","本次工具调用已结束");},
  async userWait(operation){
   if(closed||controller.signal.aborted||waiting)throw fail("MCP_INPUT_BUSY","本次工具已有信息请求在等待");
   remaining=Math.max(0,remaining-(Date.now()-started));if(remaining===0||waitMs<=0){controller.abort(fail("MCP_TIMEOUT","本次工具等待预算已结束"));throw controller.signal.reason;}
   clearTimeout(timer);timer=null;waiting=true;const waitStarted=Date.now();waitingStarted=waitStarted;
   waitTimer=setTimeout(()=>controller.abort(fail("MCP_INPUT_TIMEOUT","补充表单等待已结束，工具未取得回答")),Math.max(0,waitMs));waitTimer.unref?.();
   try{return await operation(controller.signal);}finally{waitMs=Math.max(0,waitMs-(Date.now()-waitStarted));clearTimeout(waitTimer);waitTimer=null;waiting=false;arm();}
  },
  close(){if(closed)return;closed=true;clearTimeout(timer);clearTimeout(waitTimer);parent?.removeEventListener("abort",abort);controller.abort(fail("MCP_CALL_ENDED","原工具调用已结束"));}
 };
}
module.exports={createChatCallBudget};
